import { and, count, eq, inArray, isNotNull } from 'drizzle-orm';
import type { DbExecutor } from '../core';
import { message, outbound } from './schema';

/*
 * 发信记录的几个只读事实（合并期待办 13；规格 4.0 提交段前提 ③、`ai.triage_watchdog` 排除「排队中或发送中的自动发送」S-2）。
 * 读不锁：调用方在锁住工单之后读（ticket 的 lockTicketForPipeline），发信事务在那之前提交的都看得到。
 */

/** 一张工单已发出的系统回复封数（发信记录有发出时刻的，含之后退信的） */
export async function countSentReplies(db: DbExecutor, ticketId: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(outbound)
    .where(and(eq(outbound.ticketId, ticketId), isNotNull(outbound.sentAt)));
  return row?.n ?? 0;
}

/**
 * 给定的我方邮件（channel.message 的 id）里，哪些是系统发出的回信「已发送」同步回来的那封（Message-ID 对上发信记录，同
 * findOutboundMessage）：工单里这些不算系统外回复
 */
export async function systemReplyCopies(
  db: DbExecutor,
  messageIds: readonly string[],
): Promise<Set<string>> {
  if (messageIds.length === 0) return new Set();
  const rows = await db
    .select({ id: message.id })
    .from(message)
    .innerJoin(outbound, eq(outbound.messageId, message.rfcMessageId))
    .where(inArray(message.id, [...messageIds]));
  return new Set(rows.map((row) => row.id));
}

/**
 * 有排队中或发送中（含 E-04 重试期间）的自动发送的工单（S-2）：发信记录带自动发送记录 id、状态为排队中或发送中。
 * 自动发送记录本身（ai.auto_send 的排队中，4.7）随第 49 张并进这一判断
 */
export async function ticketsWithLiveAutoSend(
  db: DbExecutor,
  ticketIds: readonly string[],
): Promise<Set<string>> {
  if (ticketIds.length === 0) return new Set();
  const rows = await db
    .selectDistinct({ ticketId: outbound.ticketId })
    .from(outbound)
    .where(
      and(
        inArray(outbound.ticketId, [...ticketIds]),
        isNotNull(outbound.autoSendId),
        inArray(outbound.status, ['queued', 'sending']),
      ),
    );
  return new Set(rows.map((row) => row.ticketId));
}
