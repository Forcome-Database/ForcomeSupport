import {
  defaultReplyLanguage,
  isOpenStatus,
  type ComposerOutbound,
  type ReplyComposer,
  type Site,
  type TicketChannel,
} from '@forcome/contracts';
import { and, count, desc, eq, gt, max } from 'drizzle-orm';
import {
  findInboundMessage,
  latestOutboundDetailOf,
  outboundDetail,
  storeNamesById,
  type OutboundDetail,
} from '../channel';
import { SYSTEM_STORE_SCOPE, type DbExecutor, type StoreScope } from '../core';
import { memberNamesById } from '../org';
import { editLockOf } from './edit-lock';
import { findTicketByNumber, type TicketRow } from './queries';
import { ticketMessage } from './schema';

/*
 * 回复框要的工单（合并期待办 10）：P01–P03 与 P05 的回复框读它（GET /api/inbox/tickets/{number}/reply，只读取、没有副作用），
 * ai 的检查与发送（ai.checkReply、ai.sendReply）经 findReplyTicket 拿工单、要回复的来信与客户语言。
 * - 要回复的来信：最近归入工单的客户来信（按归入时刻，同一时刻按到达时刻）；没有客户来信时取最近一封来信（生产厂、其他供应商的工单）。
 * - 客户语言：那封来信的原文语言（译文依据的语言，R-LG-01；分析结果的语言随第 12 张写入），都没有为 null（交检查按正文判）。
 * - 底栏的那封我方回复（待办 11，I5 ①–⑤）：工单标着「发送结果不明」的那封（新来信之后也照给，等人选「已发出」或「重新发送」）；
 *   否则最近提交的一封——「未发出 · 客户又来信」照给（拦下它的就是之后的来信），别的要在最近一封客户来信之后提交的才算。
 *   正文只在要保留草稿的状态给（失败、等自动重试、待发队列、结果不明）；⑤ 的正文只给发送人。
 */

/** 底栏要保留草稿的状态：等自动重试（排队、尝试过）、待发队列、失败、结果不明 */
function keepsDraft(detail: OutboundDetail): boolean {
  if (detail.status === 'failed' || detail.status === 'unknown') return true;
  return detail.status === 'queued' && (detail.outbox || detail.attempts > 0);
}

async function composerOutbound(
  db: DbExecutor,
  detail: OutboundDetail,
  customer: string,
  viewerId: string,
): Promise<ComposerOutbound> {
  const names = detail.senderId
    ? await memberNamesById(db, [detail.senderId])
    : new Map<string, string>();
  const heldMessageId = detail.status === 'held_new_inbound' ? detail.heldMessageId : null;
  const held = heldMessageId !== null;
  const letter = heldMessageId
    ? await findInboundMessage(db, SYSTEM_STORE_SCOPE, heldMessageId)
    : null;
  const mine = detail.senderId === viewerId;
  return {
    id: detail.id,
    status: detail.status,
    submittedAt: detail.submittedAt.toISOString(),
    outbox: detail.outbox,
    bounced: detail.bounced,
    mailbox: detail.mailbox,
    sender: detail.senderId
      ? { id: detail.senderId, name: names.get(detail.senderId) ?? '' }
      : null,
    customer,
    body: keepsDraft(detail) || (held && mine) ? detail.body : null,
    attempts: detail.attempts,
    attemptTimes: detail.attemptTimes.map((at) => at.toISOString()),
    nextAttemptAt: detail.nextAttemptAt?.toISOString() ?? null,
    reason: detail.reason,
    permanent: detail.permanent,
    remedy: detail.remedy,
    changedAt: detail.updatedAt.toISOString(),
    resultUnknownAt: detail.resultUnknownAt?.toISOString() ?? null,
    queuePosition: detail.queuePosition,
    mailboxDownSince: detail.mailboxDownSince?.toISOString() ?? null,
    heldBy: letter ? { messageId: letter.id, receivedAt: letter.receivedAt.toISOString() } : null,
  };
}

/** 底栏的那封我方回复（见文件头）；没有为 null */
async function composerOutboundOf(
  db: DbExecutor,
  row: TicketRow,
  letter: ReplyLetter | null,
  viewerId: string,
): Promise<ComposerOutbound | null> {
  const unknown = row.sendUnknownOutboundId
    ? await outboundDetail(db, row.sendUnknownOutboundId)
    : null;
  const detail = unknown ?? (await latestOutboundDetailOf(db, row.id));
  if (!detail) return null;
  const shown =
    detail === unknown ||
    detail.status === 'held_new_inbound' ||
    !letter ||
    detail.submittedAt.getTime() >= letter.attachedAt.getTime();
  return shown ? composerOutbound(db, detail, row.customerName, viewerId) : null;
}

/** 工单里要回复的那封来信 */
export interface ReplyLetter {
  /** channel.message 的 id（发信的 inReplyTo） */
  readonly channelMessageId: string;
  readonly attachedAt: Date;
  readonly receivedAt: Date;
  /** 原文语言（ISO 639-1）；中文来信与还没译的为 null */
  readonly language: string | null;
}

/** 检查与发送用的工单 */
export interface ReplyTicket {
  readonly id: string;
  readonly number: string;
  readonly storeId: string;
  readonly channel: TicketChannel;
  /** 工单的站点（规则项判电话号码的默认国家） */
  readonly site: Site;
  readonly open: boolean;
  readonly customerName: string;
  /** 要回复的来信；没有来信为 null */
  readonly letter: ReplyLetter | null;
}

export async function replyLetterOf(db: DbExecutor, ticketId: string): Promise<ReplyLetter | null> {
  const pick = (customerOnly: boolean) =>
    db
      .select({
        channelMessageId: ticketMessage.channelMessageId,
        attachedAt: ticketMessage.attachedAt,
        receivedAt: ticketMessage.receivedAt,
        translationLanguage: ticketMessage.translationSourceLanguage,
        language: ticketMessage.language,
      })
      .from(ticketMessage)
      .where(
        and(
          eq(ticketMessage.ticketId, ticketId),
          eq(ticketMessage.direction, 'inbound'),
          customerOnly ? eq(ticketMessage.source, 'customer') : undefined,
        ),
      )
      .orderBy(desc(ticketMessage.attachedAt), desc(ticketMessage.receivedAt))
      .limit(1);
  const [row] = (await pick(true)).concat(await pick(false));
  if (!row) return null;
  return {
    channelMessageId: row.channelMessageId,
    attachedAt: row.attachedAt,
    receivedAt: row.receivedAt,
    language: row.translationLanguage ?? row.language ?? null,
  };
}

async function replyTicketOf(db: DbExecutor, row: TicketRow): Promise<ReplyTicket> {
  return {
    id: row.id,
    number: row.number,
    storeId: row.storeId,
    channel: row.channel,
    site: row.site,
    open: isOpenStatus(row.status),
    customerName: row.customerName,
    letter: await replyLetterOf(db, row.id),
  };
}

/** 店铺范围内按工单号取检查与发送用的工单；没有或范围外为 null（范围外的越权审计由接口的 findOwned 记） */
export async function findReplyTicket(
  db: DbExecutor,
  scope: StoreScope,
  number: string,
): Promise<ReplyTicket | null> {
  const row = await findTicketByNumber(db, scope, number);
  return row ? replyTicketOf(db, row) : null;
}

/** 回复框的状态（见文件头）；viewerId 是查看的成员（G7「编辑期间又来的信」只给持锁的人） */
export async function replyComposer(
  db: DbExecutor,
  row: TicketRow,
  viewerId: string,
  now: Date,
): Promise<ReplyComposer> {
  const target = await replyTicketOf(db, row);
  const lock = await editLockOf(db, row.id, now);
  const inbound = target.letter
    ? await findInboundMessage(db, SYSTEM_STORE_SCOPE, target.letter.channelMessageId)
    : null;
  const names = await storeNamesById(db, [row.storeId]);
  const last = await composerOutboundOf(db, row, target.letter, viewerId);
  let newInbound: ReplyComposer['newInbound'] = null;
  if (lock && lock.holder.id === viewerId) {
    const [fresh] = await db
      .select({ count: count(), lastAt: max(ticketMessage.receivedAt) })
      .from(ticketMessage)
      .where(
        and(
          eq(ticketMessage.ticketId, row.id),
          eq(ticketMessage.direction, 'inbound'),
          eq(ticketMessage.source, 'customer'),
          gt(ticketMessage.attachedAt, new Date(lock.since)),
        ),
      );
    if (fresh && fresh.count > 0 && fresh.lastAt) {
      newInbound = {
        count: fresh.count,
        lastAt: fresh.lastAt.toISOString(),
        customer: target.customerName,
      };
    }
  }
  return {
    open: target.open,
    editLock: lock,
    mailbox: inbound?.mailbox ?? null,
    viaAmazon: row.channel === 'amazon',
    storeName: names.get(row.storeId) ?? '',
    replyLanguage: defaultReplyLanguage(target.letter?.language ?? null, row.site),
    ticketStatus: row.status,
    lastOutbound: last,
    newInbound,
    now: now.toISOString(),
  };
}
