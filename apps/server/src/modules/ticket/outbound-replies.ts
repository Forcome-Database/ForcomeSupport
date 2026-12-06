import type { TicketWaitingOn } from '@forcome/contracts';
import { and, eq } from 'drizzle-orm';
import type { z } from 'zod';
import {
  findInboundMessage,
  outboundFailedEvent,
  outboundSentEvent,
  ReplyTargetError,
  sendReply as channelSendReply,
  type OutboundFailureCause,
  type SendReplyInput,
  type SentReply,
} from '../channel';
import {
  subscribe,
  SYSTEM_STORE_SCOPE,
  systemActor,
  transaction,
  type JobContext,
  type Tx,
} from '../core';
import { notifyByRule } from '../org';
import { ticketsChanged } from './changes';
import { assertEditLockHolder } from './edit-lock';
import { ticketReplySentEvent } from './events';
import { outboundFollowUp, ticket, ticketMessage } from './schema';
import { endTimersForSentReply, hasUnrepliedInbound } from './sla';
import { transitionIfAllowed } from './ticket-status';

/*
 * 工单这一侧的发信（规格 3.6「回复已发出」M-03、`sendReply`，合并期待办 09）：
 * - sendReply：上层（ai.sendReply、approval 的绑定回复、自动发送，随各自的待办接上）经它发回复：核对回复的来信在这张工单里，
 *   带上工单所在的店铺交给 channel（R-ST-03 在 channel 校验）。坐席手动发送（manual，ai.sendReply，合并期待办 10）另核对发送人
 *   持着这张工单的编辑锁（R-TK-06）；系统发送（绑定回复、自动发送）不看锁，到点核对「有没有人持锁」由各自的待办做；
 * - 订阅 channel.outbound_sent（「回复已发出」不当普通迁移）：一律结束这封回复覆盖的来信的 SLA（提交之前归入工单的来信，M-2），
 *   之后没有未回复来信、且当前状态在迁移表里有「回复发出」这一行才迁移，否则状态不变、记日志；一律发 ticket.reply_sent。
 *   发信从点发送到真正发出可能隔着重试与待发队列，期间客户又来信把工单转回分诊中——这时不迁移，但 SLA 照样结束、reply_sent 照样发；
 * - 订阅 channel.outbound_failed：通知发送人（E-04 重试用尽、不可重试的失败为「回复发送失败」，退信为「回复被退信」，11.4）。
 *   系统替人发的（没有发送人）由 ai、approval 的订阅接手（第 11 张之后）。
 */

/** 订阅 channel「回复已发出」：结束 SLA、按「回复已发出」规则迁移、发 ticket.reply_sent（队列 ticket.on_outbound_sent） */
export const onOutboundSent = subscribe(outboundSentEvent, 'ticket');

/** 订阅 channel「回复发送失败」：通知发送人（队列 ticket.on_outbound_failed） */
export const onOutboundFailed = subscribe(outboundFailedEvent, 'ticket');

/**
 * 上层发回复的入参：同 channel 的 sendReply，店铺由工单给出；manual 为坐席手动发送（要持编辑锁）；waitingOn 为发送时勾选了
 * 「发送后转『等外部』」写的在等谁（I24 ②、6.1 补充说明 5），随发信记录记在 outbound_follow_up，回复真正发出时按它转等外部
 */
export type TicketReplyInput = Omit<SendReplyInput, 'storeId'> & {
  readonly manual: boolean;
  readonly waitingOn?: TicketWaitingOn | null;
};

/**
 * 给工单发一封回复（在调用方的事务里）：回复的来信必须在这张工单里，发件店铺取工单所在的店铺。返回发信记录 id；
 * 同一个幂等键第二次调用返回原来那条
 */
export async function sendReply(tx: Tx, input: TicketReplyInput): Promise<SentReply> {
  const [row] = await tx.db
    .select({ storeId: ticket.storeId })
    .from(ticket)
    .where(eq(ticket.id, input.ticketId))
    .limit(1);
  if (!row) throw new ReplyTargetError(`没有这张工单：${input.ticketId}`);
  const [linked] = await tx.db
    .select({ id: ticketMessage.id })
    .from(ticketMessage)
    .where(
      and(
        eq(ticketMessage.ticketId, input.ticketId),
        eq(ticketMessage.channelMessageId, input.inReplyTo),
        eq(ticketMessage.direction, 'inbound'),
      ),
    )
    .limit(1);
  if (!linked) throw new ReplyTargetError('回复的来信不在这张工单里');
  const { manual, waitingOn, ...reply } = input;
  if (manual) {
    if (!reply.senderId) throw new ReplyTargetError('坐席手动发送要有发送人');
    await assertEditLockHolder(tx, input.ticketId, reply.senderId);
  }
  const sent = await channelSendReply(tx, { ...reply, storeId: row.storeId });
  if (waitingOn && sent.created) {
    await tx.db
      .insert(outboundFollowUp)
      .values({
        outboundId: sent.outboundId,
        ticketId: input.ticketId,
        waitingOn,
        createdAt: tx.now,
      })
      .onConflictDoNothing();
  }
  return sent;
}

/** 发送时选的在等谁（发送后转「等外部」）；没选为空 */
async function waitingOnOf(tx: Tx, outboundId: string): Promise<TicketWaitingOn | null> {
  const [row] = await tx.db
    .select({ waitingOn: outboundFollowUp.waitingOn })
    .from(outboundFollowUp)
    .where(eq(outboundFollowUp.outboundId, outboundId))
    .limit(1);
  return row?.waitingOn ?? null;
}

type OutboundSent = z.infer<(typeof outboundSentEvent)['payload']>;
type OutboundFailed = z.infer<(typeof outboundFailedEvent)['payload']>;

/** 「回复已发出」（M-03）：见文件头 */
export async function handleOutboundSent(
  payload: OutboundSent,
  { runtime, logger }: JobContext,
): Promise<void> {
  await transaction(runtime, async (tx) => {
    const [current] = await tx.db
      .select({ id: ticket.id, number: ticket.number, status: ticket.status })
      .from(ticket)
      .where(eq(ticket.id, payload.ticketId))
      .for('update');
    if (!current) throw new Error(`工单 ${payload.ticketId} 不在了`);
    const sentAt = new Date(payload.sentAt);
    await endTimersForSentReply(tx, current.id, new Date(payload.createdAt), sentAt);
    const moved =
      !(await hasUnrepliedInbound(tx, current.id)) &&
      (await transitionIfAllowed(tx, current.id, 'reply_sent', {
        actor: systemActor,
        // 等客户的 7 天从回复真正发出的时刻起算；发送时选了等外部的转等外部（补充说明 5）
        cause: { at: sentAt, waitingOn: await waitingOnOf(tx, payload.outboundId) },
      }));
    await ticketsChanged(tx);
    await tx.publish(ticketReplySentEvent, {
      ticketId: current.id,
      outboundId: payload.outboundId,
      inboundMessageId: payload.inboundMessageId,
      senderId: payload.senderId,
      draftId: payload.draftId,
      approvalId: payload.approvalId,
      autoSendId: payload.autoSendId,
      sentAt: payload.sentAt,
    });
    logger.info(
      {
        outboundId: payload.outboundId,
        ticket: current.number,
        status: moved ? moved.status : current.status,
      },
      moved
        ? '回复已发出：结束 SLA 并迁移'
        : '回复已发出：结束 SLA，工单状态不变（还有未回复来信或当前状态没有这一行，M-03）',
    );
  });
}

/** 通知的写法（G10；退信没有原型小样，照「回复发送失败」那条的格式写拒收原因） */
export const outboundFailureNotices = {
  failed: {
    title: '回复发送失败',
    body: (customer: string) => `${customer} · 3 次自动重试均失败，草稿已保留，请手动重试`,
  },
  permanent: {
    title: '回复发送失败',
    body: (customer: string) => `${customer} · 未能发出，草稿已保留，请手动重试`,
  },
  bounced: {
    title: '回复被退信',
    body: (customer: string, reason: string) => `${customer} · ${reason}`,
  },
} as const;

function noticeOf(cause: OutboundFailureCause, customer: string, error: string) {
  switch (cause) {
    case 'exhausted':
      return {
        type: 'reply_send_failed' as const,
        title: outboundFailureNotices.failed.title,
        body: outboundFailureNotices.failed.body(customer),
      };
    case 'permanent':
      return {
        type: 'reply_send_failed' as const,
        title: outboundFailureNotices.permanent.title,
        body: outboundFailureNotices.permanent.body(customer),
      };
    case 'bounced':
      return {
        type: 'reply_bounced' as const,
        title: outboundFailureNotices.bounced.title,
        body: outboundFailureNotices.bounced.body(customer, error),
      };
  }
}

/** 「回复发送失败」：通知发送人（没有发送人的系统发送留给 ai、approval 的订阅） */
export async function handleOutboundFailed(
  payload: OutboundFailed,
  { runtime, logger }: JobContext,
): Promise<void> {
  if (!payload.senderId) {
    logger.info({ outboundId: payload.outboundId }, '系统替人发的回复发送失败，不通知发送人');
    return;
  }
  const senderId = payload.senderId;
  const inbound = await findInboundMessage(
    runtime.db,
    SYSTEM_STORE_SCOPE,
    payload.inboundMessageId,
  );
  const sender = inbound?.recognition?.sender;
  const customer = sender?.name || sender?.address || '客户';
  await transaction(runtime, async (tx) => {
    const [current] = await tx.db
      .select({ number: ticket.number, storeId: ticket.storeId })
      .from(ticket)
      .where(eq(ticket.id, payload.ticketId))
      .limit(1);
    if (!current) throw new Error(`工单 ${payload.ticketId} 不在了`);
    const notice = noticeOf(payload.cause, customer, payload.error);
    await notifyByRule(
      tx,
      notice.type,
      { storeId: current.storeId, people: { sender: [senderId] } },
      {
        title: notice.title,
        body: notice.body,
        object: { type: 'ticket', id: current.number, label: current.number },
      },
    );
  });
  logger.info(
    { outboundId: payload.outboundId, cause: payload.cause },
    '回复发送失败，已通知发送人',
  );
}
