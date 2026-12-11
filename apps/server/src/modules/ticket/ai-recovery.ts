import { EDIT_LOCK_IDLE_MS } from '@forcome/contracts';
import { and, asc, eq, sql, type SQL } from 'drizzle-orm';
import type { DbExecutor } from '../core';
import { editLock, ticket, ticketMessage } from './schema';

/*
 * 「AI 未处理」的恢复补跑要的工单（E-03、PRD 6.1，ADR 0014；合并期待办 18）：模型恢复后，ai 把满足条件的工单排进补跑队列，
 * 看门狗 ③ 兜底，补跑任务开始时再核一次——三处用同一个条件：
 * ① 工单仍是「转人工 · AI 未处理」；② 仍有未回复来信（来信、没有首次回复、没被标记无需回复，规格 1.4）；③ 没人持编辑锁——坐席
 * 「开始手写」就是持锁（第一次输入即加锁，R-TK-06，口径 #75），满 5 分钟没有操作的算已释放。不满足的留在转人工、保留「AI 未处理」。
 */

function recoverable(now: Date): SQL {
  const alive = new Date(now.getTime() - EDIT_LOCK_IDLE_MS).toISOString();
  return and(
    eq(ticket.status, 'handoff'),
    ticket.aiUnprocessed,
    sql`EXISTS (
      SELECT 1 FROM ${ticketMessage}
       WHERE ${ticketMessage.ticketId} = ${ticket.id}
         AND ${ticketMessage.direction} = 'inbound'
         AND ${ticketMessage.firstReplyAt} IS NULL
         AND ${ticketMessage.noReplyAt} IS NULL)`,
    sql`NOT EXISTS (
      SELECT 1 FROM ${editLock}
       WHERE ${editLock.ticketId} = ${ticket.id}
         AND ${editLock.lastActivityAt} > ${alive}::timestamptz)`,
  )!;
}

export interface RecoverableTicket {
  readonly ticketId: string;
  /** 补跑的那封：按归入顺序最后一封来信（流水线只为它提交） */
  readonly messageId: string;
}

/** 满足补跑条件的工单，按最近来信从早到晚 */
export async function listRecoverableTickets(
  db: DbExecutor,
  now: Date,
): Promise<RecoverableTicket[]> {
  const latest = db
    .select({ messageId: ticketMessage.channelMessageId })
    .from(ticketMessage)
    .where(and(eq(ticketMessage.ticketId, ticket.id), eq(ticketMessage.direction, 'inbound')))
    .orderBy(
      sql`${ticketMessage.attachedAt} DESC, ${ticketMessage.receivedAt} DESC, ${ticketMessage.id} DESC`,
    )
    .limit(1)
    .as('latest_inbound');
  return db
    .select({ ticketId: ticket.id, messageId: latest.messageId })
    .from(ticket)
    .innerJoinLateral(latest, sql`true`)
    .where(recoverable(now))
    .orderBy(asc(ticket.lastInboundAt), asc(ticket.id));
}

/** 这张工单此刻还满足补跑条件吗（补跑任务开始时，在锁住工单的事务里核） */
export async function isRecoverable(
  db: DbExecutor,
  ticketId: string,
  now: Date,
): Promise<boolean> {
  const [row] = await db
    .select({ id: ticket.id })
    .from(ticket)
    .where(and(eq(ticket.id, ticketId), recoverable(now)));
  return Boolean(row);
}
