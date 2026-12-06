import type { TicketStatus } from '@forcome/contracts';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { countSentReplies, systemReplyCopies } from '../channel';
import { lockForUpdate, type DbExecutor, type Tx } from '../core';
import { earliestPendingLetters, slaShownFor } from './queries';
import { ticket, ticketMessage } from './schema';
import { enteredCurrentStatusAt } from './ticket-status';

/*
 * 给 ai 流水线与 ai.triage_watchdog 的工单事实（规格 4.0、4.1 ⓪、1.8 前两行；合并期待办 13）：
 * - lockTicketForPipeline：开始计算与提交段各调一次，在调用方的事务里锁住工单行（加锁顺序 1.2：工单最先）后读状态与两个水位——
 *   已归入的来信封数、已发出的我方回复封数。来信归入（归并、合并）、回复发出（ticket.on_outbound_sent）与识别到系统外回复都要锁这
 *   一行，所以锁住之后读到的水位不会漏掉已开始、未提交的那一次；提交时水位比开始计算时多了，就是「计算开始之后」有新来信（前提 ②）、
 *   有回复发出（前提 ③）。按归入顺序比，不按到达时刻（第五轮 M-2），也不受 tx.now 取在事务开始的影响（ADR 0014 第 10 片修订）；
 * - listInTriageSince：分诊中满一段时间、或 SLA 将到的工单，带进入分诊中的时刻、最早的 SLA 截止（收件箱 R-SL-04 同一口径：
 *   earliestPendingLetters 与 slaShownFor）与「本封」（按归入顺序最后一封来信）；
 * - pendingSlaDueAt：一张工单最早的 SLA 截止（同上口径），流水线等模型重试前判「SLA 剩余不足 2 小时」用。
 */

export interface PipelineTicketState {
  readonly status: TicketStatus;
  readonly number: string;
  /** 已归入本工单的来信封数（前提 ② 的水位） */
  readonly inbound: number;
  /** 已发出的我方回复封数：本系统发出的（发信记录有发出时刻）与识别到的系统外回复（不含自动回复）；前提 ③ 的水位 */
  readonly replies: number;
  /** 按归入顺序，这封来信之后还有别的来信归入本工单（「本封」已不是它；不在本工单里也算） */
  readonly newerInbound: boolean;
}

/** 锁住工单行后读流水线要核对的状态与水位（见文件头）；工单不在返回 null */
export async function lockTicketForPipeline(
  tx: Tx,
  { ticketId, messageId }: { readonly ticketId: string; readonly messageId: string },
): Promise<PipelineTicketState | null> {
  const [row] = await lockForUpdate(tx, 'ticket', ticket, ticketId);
  if (!row) return null;
  const messages = await tx.db
    .select({
      channelMessageId: ticketMessage.channelMessageId,
      direction: ticketMessage.direction,
      autoReply: ticketMessage.autoReply,
      attachedAt: ticketMessage.attachedAt,
      receivedAt: ticketMessage.receivedAt,
    })
    .from(ticketMessage)
    .where(eq(ticketMessage.ticketId, ticketId));
  const inbound = messages.filter((m) => m.direction === 'inbound');
  const self = inbound.find((m) => m.channelMessageId === messageId);
  const newerInbound = self
    ? inbound.some(
        (m) =>
          m.attachedAt > self.attachedAt ||
          (m.attachedAt.getTime() === self.attachedAt.getTime() && m.receivedAt > self.receivedAt),
      )
    : true;
  // 我方回复里的系统外回复：除去自动回复与系统发出的回信同步回来的那封（那封已按发信记录计过）
  const outboundIds = messages
    .filter((m) => m.direction === 'outbound' && !m.autoReply)
    .map((m) => m.channelMessageId);
  const copies = await systemReplyCopies(tx.db, outboundIds);
  const external = outboundIds.filter((id) => !copies.has(id)).length;
  return {
    status: row.status,
    number: row.number,
    inbound: inbound.length,
    replies: (await countSentReplies(tx.db, ticketId)) + external,
    newerInbound,
  };
}

/** listInTriageSince 的一行 */
export interface TriageTicket {
  readonly ticketId: string;
  readonly number: string;
  /** 这次进入分诊中的时刻（最近一条状态变更的发生时刻；分诊中又来信是追加、不记状态变更） */
  readonly enteredAt: Date;
  /** 未回复的应回复来信里最早的 SLA 截止（R-SL-04 同一口径）；没有为空 */
  readonly slaDueAt: Date | null;
  /** 本封：按归入顺序最后一封来信（同一时刻归入的按到达时刻排）；没有来信为空 */
  readonly latestInboundId: string | null;
}

/**
 * 分诊中的工单里，进入分诊中不晚于 enteredBy、或最早的 SLA 截止不晚于 slaDueBy 的（ai.triage_watchdog ① ②，规格 4.0），
 * 按进入分诊中的先后，最多 limit 张
 */
export async function listInTriageSince(
  db: DbExecutor,
  options: { readonly enteredBy: Date; readonly slaDueBy: Date; readonly limit: number },
): Promise<TriageTicket[]> {
  const pending = earliestPendingLetters(db);
  const tickets = await db
    .select({
      id: ticket.id,
      number: ticket.number,
      status: ticket.status,
      dueAt: pending.dueAt,
    })
    .from(ticket)
    .leftJoin(pending, eq(pending.ticketId, ticket.id))
    .where(eq(ticket.status, 'triage'));
  if (tickets.length === 0) return [];
  const ids = tickets.map((t) => t.id);
  const [enteredAt, latest] = await Promise.all([
    enteredCurrentStatusAt(db, ids),
    db
      .selectDistinctOn([ticketMessage.ticketId], {
        ticketId: ticketMessage.ticketId,
        messageId: ticketMessage.channelMessageId,
      })
      .from(ticketMessage)
      .where(and(inArray(ticketMessage.ticketId, ids), eq(ticketMessage.direction, 'inbound')))
      .orderBy(
        ticketMessage.ticketId,
        desc(ticketMessage.attachedAt),
        desc(ticketMessage.receivedAt),
        desc(ticketMessage.id),
      ),
  ]);
  const latestInbound = new Map(latest.map((l) => [l.ticketId, l.messageId]));
  return tickets
    .flatMap((t): TriageTicket[] => {
      const at = enteredAt.get(t.id);
      if (!at) return [];
      const slaDueAt = slaShownFor(t.status) && t.dueAt !== null ? new Date(t.dueAt) : null;
      const due = slaDueAt !== null && slaDueAt <= options.slaDueBy;
      if (at > options.enteredBy && !due) return [];
      return [
        {
          ticketId: t.id,
          number: t.number,
          enteredAt: at,
          slaDueAt,
          latestInboundId: latestInbound.get(t.id) ?? null,
        },
      ];
    })
    .sort((a, b) => a.enteredAt.getTime() - b.enteredAt.getTime())
    .slice(0, options.limit);
}

/** 一张工单最早的 SLA 截止（R-SL-04 同一口径：未回复的应回复来信里最早的；不计时的状态与没有这样的来信为空） */
export async function pendingSlaDueAt(db: DbExecutor, ticketId: string): Promise<Date | null> {
  const pending = earliestPendingLetters(db);
  const [row] = await db
    .select({ status: ticket.status, dueAt: pending.dueAt })
    .from(ticket)
    .leftJoin(pending, eq(pending.ticketId, ticket.id))
    .where(eq(ticket.id, ticketId));
  if (!row || !slaShownFor(row.status) || row.dueAt === null) return null;
  return new Date(row.dueAt);
}
