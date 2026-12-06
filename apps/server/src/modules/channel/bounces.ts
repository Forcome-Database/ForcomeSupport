import { eq, inArray } from 'drizzle-orm';
import type { Email } from 'postal-mime';
import type { Tx } from '../core';
import { outboundFailedEvent } from './events';
import { outbound } from './schema';

/*
 * 退信（PRD 7.3、AC-TK-30、E-31，规格 3.5「失败归类与退信关联」，待办 09）：
 * - 认法：`multipart/report; report-type=delivery-status`（RFC 3464 的投递状态报告，Gmail 与网易都是），或带 message/delivery-status 段，
 *   或发件人是 mailer-daemon、postmaster（PRD 7.3 原文的两条）；
 * - 关联：退信自己的 In-Reply-To、References，与报告里附带的原信头（text/rfc822-headers 或 message/rfc822 段）里的 Message-ID，
 *   对上我方的发信记录（channel.outbound.message_id）就是那一封被退回了——发信记录转失败、标退信（退信时刻、拒收原因取报告的
 *   Diagnostic-Code、退信那封的 id 供「查看退信原文」），发 channel.outbound_failed（原因 bounced，ticket 通知发送人）；
 *   这封退信不建客户工单（不发「来信已接收」）。
 * - 对不上发信记录的退信（坐席在邮箱里直接回的、上线前发的）：入库时按原因「退信」归档、不建客户工单（PRD 7.3；合并期待办 15，
 *   协调者 2026-12-06 定在入库时归档，不等流水线——那时工单已经建了），可在 P04「已归档来信」恢复。
 */

/** 退信报告里认出的东西：被退回的那封可能的 Message-ID（带尖括号）、拒收原因 */
export interface BounceReport {
  readonly referencedIds: readonly string[];
  readonly reason: string;
}

const BOUNCE_SENDERS = /^(mailer-daemon|postmaster)@/i;

function partText(content: string | ArrayBuffer | Uint8Array): string {
  return typeof content === 'string' ? content : new TextDecoder().decode(content);
}

/** 一段头里某个头的值（第一处，折行接上） */
function headerIn(text: string, name: string): string | null {
  const unfolded = text.replace(/\r?\n[ \t]+/g, ' ');
  const line = unfolded
    .split(/\r?\n/)
    .find((l) => l.toLowerCase().startsWith(`${name.toLowerCase()}:`));
  return line ? line.slice(name.length + 1).trim() : null;
}

/**
 * 是不是退信；是的话给出可能指向原信的 Message-ID 与拒收原因。headers 为整封信的头（解析后的小写键）
 */
export function bounceReportOf(
  parsed: Email,
  headers: readonly { readonly key: string; readonly value: string }[],
  fromAddress: string,
  messageIdsIn: (value: string | undefined) => string[],
): BounceReport | null {
  const contentType = headers.find((h) => h.key === 'content-type')?.value.toLowerCase() ?? '';
  const statusParts = parsed.attachments.filter((a) => a.mimeType === 'message/delivery-status');
  const isReport =
    (contentType.startsWith('multipart/report') && contentType.includes('delivery-status')) ||
    statusParts.length > 0 ||
    BOUNCE_SENDERS.test(fromAddress);
  if (!isReport) return null;
  const originals = parsed.attachments
    .filter((a) => a.mimeType === 'text/rfc822-headers' || a.mimeType === 'message/rfc822')
    .map((a) => headerIn(partText(a.content), 'Message-ID'))
    .flatMap((value) => messageIdsIn(value ?? undefined));
  const referencedIds = [
    ...new Set([
      ...messageIdsIn(parsed.inReplyTo),
      ...messageIdsIn(parsed.references),
      ...originals,
    ]),
  ];
  const status = statusParts.map((a) => partText(a.content)).join('\n');
  const diagnostic = headerIn(status, 'Diagnostic-Code')?.replace(/^[a-z0-9-]+;\s*/i, '');
  const fallback = (parsed.text ?? '').trim().split(/\r?\n/)[0]?.trim();
  const reason = diagnostic || headerIn(status, 'Status') || fallback || parsed.subject || '';
  return { referencedIds, reason: reason.slice(0, 500) };
}

/**
 * 退信关联回原发信记录（在入库的同一事务里）：对上了返回发信记录 id，这封退信不再当客户来信；对不上返回 null。
 * 同一封发信只记第一次退信（之后的退信照样不建工单）
 */
export async function linkBounce(
  tx: Tx,
  report: BounceReport,
  bounceMessageId: string,
): Promise<string | null> {
  if (report.referencedIds.length === 0) return null;
  const [row] = await tx.db
    .select()
    .from(outbound)
    .where(inArray(outbound.messageId, [...report.referencedIds]))
    .limit(1)
    .for('update');
  if (!row) return null;
  if (row.bouncedAt) return row.id;
  await tx.db
    .update(outbound)
    .set({
      status: 'failed',
      nextAttemptAt: null,
      bouncedAt: tx.now,
      bounceReason: report.reason,
      bounceMessageId,
      lastError: report.reason,
      updatedAt: tx.now,
    })
    .where(eq(outbound.id, row.id));
  await tx.publish(outboundFailedEvent, {
    outboundId: row.id,
    ticketId: row.ticketId,
    inboundMessageId: row.inboundMessageId,
    senderId: row.senderId,
    draftId: row.draftId,
    approvalId: row.approvalId,
    autoSendId: row.autoSendId,
    cause: 'bounced',
    error: report.reason,
  });
  return row.id;
}
