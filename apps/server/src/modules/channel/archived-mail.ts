import { isArchivedSource, type ArchivedMail } from '@forcome/contracts';
import { and, desc, eq, gt, isNotNull, isNull } from 'drizzle-orm';
import { z } from 'zod';
import {
  recordAudit,
  storeScopeCondition,
  type Actor,
  type DbExecutor,
  type Logger,
  type StoreScope,
  type Tx,
} from '../core';
import { inboundReceivedEvent } from './events';
import { recipientsOf } from './recognition';
import { message } from './schema';
import { customerOf, notifyUnassignedMail } from './unassigned';

/*
 * P04「已归档来信」（PRD 7.3 表下、I33 ②、AC-TK-21、AC-TK-32；合并期待办 15；归档见 archive.ts）：
 * - 列表（listArchivedMail）：还在 30 天内、没恢复过的，按到达时间倒序，成员的店铺范围内（ADR 0010；店铺为空的只在不受限的范围里）。
 *   过了 30 天的不再列出，原文照旧保留（规格 1.6 规-16、ADR 0004）。
 * - 恢复成工单（restoreArchived）：不留痕迹一类（规格 1.3），5 秒撤销窗口结束后才调到这里，接口按 (操作, request_id) 幂等。
 *   锁住来信、确认还能恢复，记恢复时刻、来源按客户（归档的来源规则误判了），记审计（「归档规则误判已记入审计」），
 *   再发「来信已接收」交 ticket 归并——新建、追加或重开都进分诊中、按五步重新处理；没有店铺的进未归属店铺队列（E-13）。
 *   恢复过的客户自动回复照普通来信归并（ticket 不再按自动回复追加）。
 */

/** 还能在「已归档来信」里查到与恢复的：来信、不是副本、已归档、没恢复过、没过保留至 */
function listed(now: Date) {
  return and(
    eq(message.direction, 'inbound'),
    isNull(message.duplicateOfId),
    isNotNull(message.archivedReason),
    isNull(message.restoredAt),
    gt(message.archivedUntil, now),
  );
}

/** P04「已归档来信」（I33 ②） */
export async function listArchivedMail(
  db: DbExecutor,
  scope: StoreScope,
  now: Date,
): Promise<ArchivedMail[]> {
  const rows = await db
    .select({
      id: message.id,
      fromName: message.fromName,
      fromAddress: message.fromAddress,
      subject: message.subject,
      reason: message.archivedReason,
      receivedAt: message.receivedAt,
      archivedUntil: message.archivedUntil,
    })
    .from(message)
    .where(and(listed(now), storeScopeCondition(scope, message.storeId)))
    .orderBy(desc(message.receivedAt), desc(message.id));
  return rows.map((row) => ({
    id: row.id,
    from: { name: row.fromName, address: row.fromAddress },
    subject: row.subject,
    reason: row.reason!,
    receivedAt: row.receivedAt.toISOString(),
    archivedUntil: row.archivedUntil!.toISOString(),
  }));
}

/**
 * 恢复的结果（接口按 (操作, request_id) 存下第一次的结果，要能存成 JSON）：已交回归并；已不在「已归档来信」里（已恢复、过了 30 天、
 * 或不在成员的店铺范围内）为 not_archived
 */
export const restoreArchivedOutcomeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('restored'), id: z.uuid() }),
  z.object({ kind: z.literal('not_archived') }),
]);
export type RestoreArchivedOutcome = z.infer<typeof restoreArchivedOutcomeSchema>;

/** 恢复成工单（在调用方的事务里做：接口把它包在 runClientRequest 里，幂等记录与恢复同一个事务） */
export async function restoreArchived(
  tx: Tx,
  input: { readonly actor: Actor; readonly scope: StoreScope; readonly messageId: string },
  logger: Logger,
): Promise<RestoreArchivedOutcome> {
  const [row] = await tx.db
    .select()
    .from(message)
    .where(
      and(
        eq(message.id, input.messageId),
        listed(tx.now),
        storeScopeCondition(input.scope, message.storeId),
      ),
    )
    .for('update');
  if (!row?.archivedReason) return { kind: 'not_archived' };
  // 来源按客户：平台通知、营销是来源规则误判；退信与自动回复本来就记的是客户（或识别不出来源时按客户）
  const source = row.source && !isArchivedSource(row.source) ? row.source : 'customer';
  await tx.db.update(message).set({ restoredAt: tx.now, source }).where(eq(message.id, row.id));
  const sender = row.fromName || row.fromAddress;
  await recordAudit(tx, input.actor, {
    action: 'message.restore_archived',
    objectType: 'message',
    objectId: row.id,
    objectLabel: `${sender} · ${row.subject}`,
    storeId: row.storeId,
    before: {
      sender,
      subject: row.subject,
      reason: row.archivedReason,
      source: row.source ?? 'customer',
      archived: true,
    },
    after: { sender, subject: row.subject, reason: row.archivedReason, source, archived: false },
  });
  if (!row.storeId) {
    // 认不出店铺的来信（E-13）：进未归属店铺队列，由客服主管指定店铺后再归并
    const recipients = recipientsOf(row.headers, row.mailbox);
    await notifyUnassignedMail(tx, {
      id: row.id,
      customer: customerOf({
        address: row.senderAddress ?? row.fromAddress,
        name: row.senderName ?? row.fromName,
      }),
      basis: recipients[0] ?? { header: 'to', address: row.mailbox },
    });
  } else {
    await tx.publish(inboundReceivedEvent, { messageId: row.id });
  }
  logger.info(
    { messageId: row.id, reason: row.archivedReason, storeId: row.storeId },
    '已归档来信已恢复成工单，交回归并',
  );
  return { kind: 'restored', id: row.id };
}
