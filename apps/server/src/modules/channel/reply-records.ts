import type { ReplyType } from '@forcome/contracts';
import { and, asc, desc, eq, inArray, lt } from 'drizzle-orm';
import type { DbExecutor } from '../core';
import { message, outbound } from './schema';

/*
 * 经本系统发出的回复的读服务（合并期待办 14；规格 3.6「回复已发出」记回复类型与重复联系计数、PRD R-TK-03、I24 ③）：
 * - latestSentReplyBefore：某张工单在某一时刻之前最近一封真正发出的回复（发出时刻、回复类型），ticket 归并来信时判重复联系；
 * - sentReplyInfo：「已发送」同步回来的消息对上的发信记录（发送人、回复类型），ticket 拼我方回复卡；
 * - sentBodiesOfDrafts：由草稿发出的回复的正文（处理说明的每周修改建议对照 AI 草稿与实际发出的，合并期待办 43）。
 * 只读，不改发信记录。
 */

/** 一封真正发出的系统回复：发出时刻与回复类型（系统替人发、还没定类型的为空） */
export interface SentReply {
  readonly sentAt: Date;
  readonly replyType: ReplyType | null;
}

/** 工单在 before 之前最近一封真正发出（sent）的系统回复；没有为 null */
export async function latestSentReplyBefore(
  db: DbExecutor,
  ticketId: string,
  before: Date,
): Promise<SentReply | null> {
  const [row] = await db
    .select({ sentAt: outbound.sentAt, replyType: outbound.replyType })
    .from(outbound)
    .where(
      and(
        eq(outbound.ticketId, ticketId),
        eq(outbound.status, 'sent'),
        lt(outbound.sentAt, before),
      ),
    )
    .orderBy(desc(outbound.sentAt))
    .limit(1);
  return row?.sentAt ? { sentAt: row.sentAt, replyType: row.replyType } : null;
}

/** 我方回复卡要的发信记录信息：发送人（成员 id；系统替人发的为空）与回复类型；由哪一版草稿、哪一次自动发送来的（都为空即手写） */
export interface SentReplyInfo {
  readonly senderId: string | null;
  readonly replyType: ReplyType | null;
  readonly draftId: string | null;
  readonly autoSendId: string | null;
}

/** 「已发送」消息（channel.message 的 id）对上的发信记录；对不上的（系统外发出的）不在结果里 */
export async function sentReplyInfo(
  db: DbExecutor,
  messageIds: readonly string[],
): Promise<Map<string, SentReplyInfo>> {
  if (messageIds.length === 0) return new Map();
  const rows = await db
    .select({
      id: message.id,
      senderId: outbound.senderId,
      replyType: outbound.replyType,
      draftId: outbound.draftId,
      autoSendId: outbound.autoSendId,
    })
    .from(message)
    .innerJoin(outbound, eq(outbound.messageId, message.rfcMessageId))
    .where(and(inArray(message.id, [...messageIds]), eq(message.direction, 'outbound')));
  return new Map(rows.map(({ id, ...info }) => [id, info]));
}

/** 由这些草稿发出（已发送）的回复正文：草稿 id → 发出的纯文本正文；没发出的不在结果里，同一版发了几次取最后一次 */
export async function sentBodiesOfDrafts(
  db: DbExecutor,
  draftIds: readonly string[],
): Promise<Map<string, string>> {
  if (draftIds.length === 0) return new Map();
  const rows = await db
    .select({ draftId: outbound.draftId, body: outbound.textBody })
    .from(outbound)
    .where(and(inArray(outbound.draftId, [...draftIds]), eq(outbound.status, 'sent')))
    .orderBy(asc(outbound.sentAt));
  return new Map(rows.flatMap((row) => (row.draftId ? [[row.draftId, row.body] as const] : [])));
}
