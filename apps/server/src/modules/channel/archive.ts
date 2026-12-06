import { ARCHIVED_MAIL_DAYS, type ArchivedReason } from '@forcome/contracts';
import { and, eq, isNull } from 'drizzle-orm';
import type { Tx } from '../core';
import { message } from './schema';

/*
 * 归档来信（PRD 7.3 表下「非业务消息与规则短路」，合并期待办 15）：入库时来源为平台通知、营销的（来源规则表）与对不上发信记录的
 * 退信（bounces.ts），归并时找不到原工单的客户自动回复（ticket 的 mergeInbound 经 archiveInboundMail）。都不建工单，记归档原因与
 * 保留至（归档时刻 + 30 天，只决定 P04「已归档来信」里能不能查到与恢复，原文长期保留；列表与恢复见 archived-mail.ts）。
 */

/** 保留至：归档时刻 + 30 天 */
export function archivedUntilOf(at: Date): Date {
  return new Date(at.getTime() + ARCHIVED_MAIL_DAYS * 24 * 60 * 60_000);
}

/** 把一封来信记为已归档（同一事务；已归档的不重记） */
export async function archiveMessage(
  tx: Tx,
  messageId: string,
  reason: ArchivedReason,
): Promise<void> {
  await tx.db
    .update(message)
    .set({ archivedReason: reason, archivedUntil: archivedUntilOf(tx.now) })
    .where(and(eq(message.id, messageId), isNull(message.archivedReason)));
}
