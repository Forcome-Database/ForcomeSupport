import { and, inArray, isNotNull } from 'drizzle-orm';
import type { DbExecutor } from '../core';
import { outbound } from './schema';

/*
 * 发信记录的只读事实（合并期待办 13；规格 4.0 `ai.triage_watchdog` 排除「排队中或发送中的自动发送」S-2）。
 * 读不锁：调用方在锁住工单之后读，发信事务在那之前提交的都看得到。
 */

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
