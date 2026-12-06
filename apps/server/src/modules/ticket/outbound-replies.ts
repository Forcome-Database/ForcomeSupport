import { businessDateTime } from '@forcome/calendar';
import type { TicketWaitingOn } from '@forcome/contracts';
import { and, asc, eq, gt, inArray, isNull } from 'drizzle-orm';
import type { z } from 'zod';
import type { MyOutbound } from '@forcome/contracts';
import {
  confirmOutboundSent,
  failureRemedy,
  findInboundMessage,
  listOutboundOutcomes,
  outboundDetails,
  outboundFailedEvent,
  outboundHeldEvent,
  outboundSentEvent,
  outboundUnknownEvent,
  ReplyTargetError,
  resendOutbound,
  retryOutboundNow,
  sendFailureReason,
  sendReply as channelSendReply,
  type OutboundFailureCause,
  type OutboundGate,
  type OutboundOutcome,
  type SendReplyInput,
  type SentReply,
} from '../channel';
import {
  lockForUpdate,
  storeScopeCondition,
  subscribe,
  SYSTEM_STORE_SCOPE,
  systemActor,
  transaction,
  type DbExecutor,
  type JobContext,
  type Logger,
  type Runtime,
  type StoreScope,
  type Tx,
} from '../core';
import { notifyByRule } from '../org';
import { ticketsChanged } from './changes';
import { assertEditLockHolder } from './edit-lock';
import { ticketReplySentEvent } from './events';
import {
  customer,
  outboundFollowUp,
  outboundNotice,
  ticket,
  ticketMessage,
  type OutboundNoticeKind,
} from './schema';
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
 *   系统替人发的（没有发送人）由 ai、approval 的订阅接手；
 * - 发出前复核新来信的端口 OutboundGate（ticketOutboundGate，组装根注入 channel，待办 11）：锁住工单行，按归入本工单的时刻（attached_at）
 *   找这封回复提交之后归入、仍未回复的客户来信——与「回复已发出」结束哪几封（endTimersForSentReply：attached_at ≤ 提交时刻）同一口径；
 * - 订阅 channel.outbound_unknown（E-35、AC-TK-35，待办 11）：工单标「发送结果不明」（send_unknown_outbound_id），通知发送人（自动发送的
 *   发工单负责人，没有负责人发客服主管）；人选「已发出」（confirmSentReply）或「重新发送」（resendReply，经 ai 的接口）后清标记；
 * - 订阅 channel.outbound_held（AC-TK-34，待办 11）：原因为客户又来信、坐席手动发送的通知发送人（「回复未发出 · 客户又来信」）；
 *   工单已因新来信回到分诊中、照常重新处理，正文留在发信记录上（回复框的「未发出」卡可填回）；
 * - 失败、结果不明、未发出各只处理一次（ticket.outbound_notice）：事件丢了由 ticket.time_limits 按发信记录对账补上（规格 1.8，
 *   reconcileOutboundOutcomes），两边同时到也只发一条。
 */

/** 订阅 channel「回复已发出」：结束 SLA、按「回复已发出」规则迁移、发 ticket.reply_sent（队列 ticket.on_outbound_sent） */
export const onOutboundSent = subscribe(outboundSentEvent, 'ticket');

/** 订阅 channel「回复发送失败」：通知发送人（队列 ticket.on_outbound_failed） */
export const onOutboundFailed = subscribe(outboundFailedEvent, 'ticket');

/** 订阅 channel「回复发送结果不明」：标记工单、通知发送人（队列 ticket.on_outbound_unknown，待办 11） */
export const onOutboundUnknown = subscribe(outboundUnknownEvent, 'ticket');

/** 订阅 channel「回复未发出」：客户又来信、坐席手动发送的通知发送人（队列 ticket.on_outbound_held，待办 11） */
export const onOutboundHeld = subscribe(outboundHeldEvent, 'ticket');

/**
 * 发出前复核新来信（channel 的端口 OutboundGate，组装根注入；规格 3.5 M-2）：在 channel 的事务里先锁工单行（加锁顺序工单在前），
 * 与来信归并（applyTransition 锁同一行）串行；返回 since 之后归入本工单、还没回复（没有首次回复、没标无需回复）的第一封客户来信
 */
export const ticketOutboundGate: OutboundGate = {
  async newInboundSince(tx, ticketId, since) {
    await lockForUpdate(tx, 'ticket', ticket, ticketId);
    const [row] = await tx.db
      .select({
        messageId: ticketMessage.channelMessageId,
        attachedAt: ticketMessage.attachedAt,
      })
      .from(ticketMessage)
      .where(
        and(
          eq(ticketMessage.ticketId, ticketId),
          eq(ticketMessage.direction, 'inbound'),
          eq(ticketMessage.source, 'customer'),
          gt(ticketMessage.attachedAt, since),
          isNull(ticketMessage.firstReplyAt),
          isNull(ticketMessage.noReplyAt),
        ),
      )
      .orderBy(asc(ticketMessage.attachedAt), asc(ticketMessage.receivedAt))
      .limit(1);
    return row ?? null;
  },
};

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
    // 结果不明的那封经人确认「已发出」：清掉工单上的标记（待办 11）
    await tx.db
      .update(ticket)
      .set({ sendUnknownOutboundId: null })
      .where(and(eq(ticket.id, current.id), eq(ticket.sendUnknownOutboundId, payload.outboundId)));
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

/**
 * 通知的写法（G10；退信没有原型小样，照「回复发送失败」那条的格式写拒收原因）。不可重试的失败不写「请手动重试」（重试只会当场
 * 再失败），写原因与怎么办（待办 11 验收，登记 prototype.md）
 */
export const outboundFailureNotices = {
  failed: {
    title: '回复发送失败',
    body: (customer: string) => `${customer} · 3 次自动重试均失败，草稿已保留，请手动重试`,
  },
  permanent: {
    title: '回复发送失败',
    body: (customer: string, error: string) =>
      `${customer} · ${sendFailureReason(null, error)}，未能发出，草稿已保留。${failureRemedy(error)}`,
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
        body: outboundFailureNotices.permanent.body(customer, error),
      };
    case 'bounced':
      return {
        type: 'reply_bounced' as const,
        title: outboundFailureNotices.bounced.title,
        body: outboundFailureNotices.bounced.body(customer, error),
      };
  }
}

/** 结果不明、未发出的通知（11.4 v2.53 的两行；说明原型没有，照 G10 ⑧「回复发送失败」的格式自拟，待办 11 登记 prototype.md） */
export const outboundOutcomeNotices = {
  unknown: {
    title: '回复发送结果不明',
    body: (customer: string) =>
      `${customer} · 可能已经发出，系统无法确认，请核对后选「已发出」或「重新发送」`,
  },
  held: {
    title: '回复未发出 · 客户又来信',
    body: (customer: string, at: string) =>
      `${customer} ${at} 又来了一封信，这封回复没有发出，正文已保留`,
  },
} as const;

/** 回复的那封来信的客户（通知说明的开头）：姓名，没有用地址 */
async function customerOf(db: DbExecutor, inboundMessageId: string): Promise<string> {
  const inbound = await findInboundMessage(db, SYSTEM_STORE_SCOPE, inboundMessageId);
  const sender = inbound?.recognition?.sender;
  return sender?.name || sender?.address || '客户';
}

/** 记一种发信结果已处理；之前处理过（主键冲突）返回 false */
async function claimNotice(
  tx: Tx,
  outboundId: string,
  kind: OutboundNoticeKind,
  ticketId: string,
): Promise<boolean> {
  const rows = await tx.db
    .insert(outboundNotice)
    .values({ outboundId, kind, ticketId, createdAt: tx.now })
    .onConflictDoNothing()
    .returning({ outboundId: outboundNotice.outboundId });
  return rows.length > 0;
}

/** 交给工单这一侧的一条发信结果（事件与对账共用） */
type Outcome = Pick<
  OutboundOutcome,
  'outboundId' | 'ticketId' | 'senderId' | 'inboundMessageId' | 'approvalId' | 'autoSendId'
> &
  (
    | { readonly kind: 'failed'; readonly cause: OutboundFailureCause; readonly error: string }
    | { readonly kind: 'unknown' }
    | { readonly kind: 'held'; readonly newMessageId: string | null }
  );

/**
 * 处理一条发信结果（在一个事务里，先记 outbound_notice，处理过的不再做）：
 * - 失败：有发送人的通知发送人（系统替人发的由 ai、approval）；
 * - 结果不明：工单标「发送结果不明」，通知发送人（自动发送的发工单负责人，没有负责人发客服主管）；
 * - 未发出 · 客户又来信：坐席手动发送（有发送人、不是自动发送与绑定回复）的通知发送人。
 * 返回做了没有
 */
async function handleOutcome(tx: Tx, outcome: Outcome, customer: string): Promise<boolean> {
  const [current] = await tx.db
    .select({ number: ticket.number, storeId: ticket.storeId, ownerId: ticket.ownerId })
    .from(ticket)
    .where(eq(ticket.id, outcome.ticketId))
    .limit(1);
  if (!current) throw new Error(`工单 ${outcome.ticketId} 不在了`);
  const object = { type: 'ticket' as const, id: current.number, label: current.number };
  switch (outcome.kind) {
    case 'failed': {
      if (!outcome.senderId) return false;
      if (!(await claimNotice(tx, outcome.outboundId, 'failed', outcome.ticketId))) return false;
      const notice = noticeOf(outcome.cause, customer, outcome.error);
      await notifyByRule(
        tx,
        notice.type,
        { storeId: current.storeId, people: { sender: [outcome.senderId] } },
        { title: notice.title, body: notice.body, object },
      );
      return true;
    }
    case 'unknown': {
      await lockForUpdate(tx, 'ticket', ticket, outcome.ticketId);
      // 标记补上之前人已经在回复框里选了「已发出」或「重新发送」：不再标、不再通知
      const [still] = await outboundDetails(tx.db, [outcome.outboundId]);
      if (still?.status !== 'unknown' || still.resentAsId !== null) return false;
      if (!(await claimNotice(tx, outcome.outboundId, 'unknown', outcome.ticketId))) return false;
      await tx.db
        .update(ticket)
        .set({ sendUnknownOutboundId: outcome.outboundId })
        .where(eq(ticket.id, outcome.ticketId));
      await ticketsChanged(tx);
      await notifyByRule(
        tx,
        'reply_send_unknown',
        {
          storeId: current.storeId,
          people: {
            sender: outcome.senderId ? [outcome.senderId] : [],
            ticket_owner: current.ownerId ? [current.ownerId] : [],
          },
        },
        {
          title: outboundOutcomeNotices.unknown.title,
          body: outboundOutcomeNotices.unknown.body(customer),
          object,
        },
      );
      return true;
    }
    case 'held': {
      // 系统替人发的（自动发送、绑定回复，含「照常发送」）由 ai、approval 处理（4.7、5.1）
      if (!outcome.senderId || outcome.autoSendId || outcome.approvalId) return false;
      if (!outcome.newMessageId) return false;
      if (!(await claimNotice(tx, outcome.outboundId, 'held', outcome.ticketId))) return false;
      const letter = await findInboundMessage(tx.db, SYSTEM_STORE_SCOPE, outcome.newMessageId);
      const at = letter ? businessDateTime(letter.receivedAt).slice(11, 16) : '';
      await notifyByRule(
        tx,
        'reply_held_new_inbound',
        { storeId: current.storeId, people: { sender: [outcome.senderId] } },
        {
          title: outboundOutcomeNotices.held.title,
          body: outboundOutcomeNotices.held.body(customer, at),
          object,
        },
      );
      return true;
    }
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
  const customer = await customerOf(runtime.db, payload.inboundMessageId);
  const done = await transaction(runtime, (tx) =>
    handleOutcome(
      tx,
      { ...payload, kind: 'failed', cause: payload.cause, error: payload.error },
      customer,
    ),
  );
  logger.info(
    { outboundId: payload.outboundId, cause: payload.cause, notified: done },
    done ? '回复发送失败，已通知发送人' : '回复发送失败，之前已通知过',
  );
}

/** 「回复发送结果不明」（E-35）：标记工单、通知发送人 */
export async function handleOutboundUnknown(
  payload: z.infer<(typeof outboundUnknownEvent)['payload']>,
  { runtime, logger }: JobContext,
): Promise<void> {
  const customer = await customerOf(runtime.db, payload.inboundMessageId);
  const done = await transaction(runtime, (tx) =>
    handleOutcome(tx, { ...payload, kind: 'unknown' }, customer),
  );
  logger.info(
    { outboundId: payload.outboundId, marked: done },
    done ? '回复发送结果不明：已标记工单并通知' : '回复发送结果不明：之前已处理过',
  );
}

/** 「回复未发出」（AC-TK-34）：客户又来信、坐席手动发送的通知发送人 */
export async function handleOutboundHeld(
  payload: z.infer<(typeof outboundHeldEvent)['payload']>,
  { runtime, logger }: JobContext,
): Promise<void> {
  if (payload.reason !== 'new_inbound') {
    logger.info(
      { outboundId: payload.outboundId },
      '系统替人发的回复等邮箱同步满 15 分钟，由 ai、approval 处理',
    );
    return;
  }
  const customer = await customerOf(runtime.db, payload.inboundMessageId);
  const done = await transaction(runtime, (tx) =>
    handleOutcome(tx, { ...payload, kind: 'held', newMessageId: payload.newMessageId }, customer),
  );
  logger.info(
    { outboundId: payload.outboundId, notified: done },
    done
      ? '回复未发出 · 客户又来信：已通知发送人'
      : '回复未发出：不归工单这一侧通知，或之前已通知过',
  );
}

/** 对账的回看窗口：状态变化在这之内的发信记录（规格 1.8 兜底；之前的早已处理或交给了人） */
const RECONCILE_LOOKBACK_MS = 7 * 24 * 3_600_000;
/** 状态变化之后多久还没处理才补（事件正常一般几秒就到） */
const RECONCILE_GRACE_MS = 2 * 60_000;
/** 一轮最多看几条 */
const RECONCILE_LIMIT = 200;

/**
 * 按发信记录对账（规格 1.8「发信记录 · 失败、结果不明、未发出」的兜底，ticket.time_limits 每分钟；待办 11）：状态已是失败、结果不明、
 * 未发出，状态变化满 2 分钟（7 天内）而工单这一侧还没处理的，补标记与通知。返回补了几条
 */
export async function reconcileOutboundOutcomes(
  runtime: Runtime,
  now: Date,
  logger: Logger,
): Promise<number> {
  const outcomes = await listOutboundOutcomes(runtime.db, {
    from: new Date(now.getTime() - RECONCILE_LOOKBACK_MS),
    to: new Date(now.getTime() - RECONCILE_GRACE_MS),
    limit: RECONCILE_LIMIT,
  });
  if (outcomes.length === 0) return 0;
  const done = await runtime.db
    .select({ outboundId: outboundNotice.outboundId, kind: outboundNotice.kind })
    .from(outboundNotice)
    .where(
      inArray(
        outboundNotice.outboundId,
        outcomes.map((o) => o.outboundId),
      ),
    );
  const handled = new Set(done.map((d) => `${d.outboundId}:${d.kind}`));
  const at: Runtime = { ...runtime, clock: { now: () => now } };
  let fixed = 0;
  for (const outcome of outcomes) {
    const kind: OutboundNoticeKind =
      outcome.status === 'failed' ? 'failed' : outcome.status === 'unknown' ? 'unknown' : 'held';
    if (handled.has(`${outcome.outboundId}:${kind}`)) continue;
    if (outcome.status === 'held_unsynced') continue;
    const customer = await customerOf(runtime.db, outcome.inboundMessageId);
    const typed: Outcome =
      kind === 'failed'
        ? {
            ...outcome,
            kind,
            // 失败的种类以发信记录记下的为准（failure_cause，待办 11 验收后），与事件里的同一个
            cause: outcome.cause ?? 'exhausted',
            error: outcome.lastError ?? '',
          }
        : kind === 'unknown'
          ? { ...outcome, kind }
          : { ...outcome, kind, newMessageId: outcome.heldMessageId };
    if (await transaction(at, (tx) => handleOutcome(tx, typed, customer))) fixed += 1;
  }
  if (fixed > 0) {
    logger.warn({ fixed }, '发信结果对账：补上了没跟上的标记与通知（事件没送到）');
  }
  return fixed;
}

/** 结果不明的那封要在这张工单上（工单标着的那封，或标记还没补上的这张工单的那封） */
async function lockUnknown(tx: Tx, ticketId: string, outboundId: string): Promise<void> {
  const [current] = await lockForUpdate(tx, 'ticket', ticket, ticketId);
  if (!current) throw new ReplyTargetError(`没有这张工单：${ticketId}`);
  if (current.sendUnknownOutboundId === outboundId) return;
  // 标记由订阅随后补上（回复框可能先看到结果不明）：这封是这张工单的就行，状态由 channel 核对
  const [detail] = await outboundDetails(tx.db, [outboundId]);
  if (detail?.ticketId !== ticketId) {
    throw new ReplyTargetError('这张工单上没有这封结果不明的回复');
  }
}

/**
 * 「已发出」（E-35、AC-TK-35，I5 ④；在调用方的事务里）：持编辑锁的人核对过「已发送」——发信记录置已发送并发 channel.outbound_sent，
 * 之后照「回复已发出」处理（结束 SLA、按规则转等客户、清标记，handleOutboundSent）。不是这张工单标着的那封、或已不是结果不明的抛错
 */
export async function confirmSentReply(
  tx: Tx,
  input: { readonly ticketId: string; readonly outboundId: string; readonly memberId: string },
): Promise<void> {
  await lockUnknown(tx, input.ticketId, input.outboundId);
  await assertEditLockHolder(tx, input.ticketId, input.memberId);
  await confirmOutboundSent(tx, input.outboundId);
}

/**
 * 「重新发送」（E-35、AC-TK-35，I5 ④；ai 的接口在客户端二次确认后调，在调用方的事务里）：持编辑锁的人照原样再发一次——新的发信记录、
 * 新的 Message-ID 与幂等键（客户端 request_id），按坐席手动发送处理；工单上的「发送结果不明」随之清掉（新的那封再结果不明会再标）
 */
export async function resendReply(
  tx: Tx,
  input: {
    readonly ticketId: string;
    readonly outboundId: string;
    readonly memberId: string;
    readonly idempotencyKey: string;
  },
): Promise<SentReply> {
  await lockUnknown(tx, input.ticketId, input.outboundId);
  await assertEditLockHolder(tx, input.ticketId, input.memberId);
  const sent = await resendOutbound(tx, {
    outboundId: input.outboundId,
    senderId: input.memberId,
    idempotencyKey: input.idempotencyKey,
  });
  await tx.db
    .update(ticket)
    .set({ sendUnknownOutboundId: null })
    .where(eq(ticket.id, input.ticketId));
  await ticketsChanged(tx);
  return sent;
}

/**
 * 「立即重试」（I5 ①③；在调用方的事务里）：持编辑锁的人让这张工单上发送失败、在等自动重试的那封马上再试（同一条发信记录，
 * 幂等键与 Message-ID 不变，照样过发出前复核）。重试用尽的重新排上时删掉 failed 的处理记录（再失败要再通知一次）
 */
export async function retryReplyNow(
  tx: Tx,
  input: { readonly ticketId: string; readonly outboundId: string; readonly memberId: string },
): Promise<void> {
  const [current] = await lockForUpdate(tx, 'ticket', ticket, input.ticketId);
  if (!current) throw new ReplyTargetError(`没有这张工单：${input.ticketId}`);
  await assertEditLockHolder(tx, input.ticketId, input.memberId);
  await retryOutboundNow(tx, input.outboundId, input.ticketId);
  await tx.db
    .delete(outboundNotice)
    .where(and(eq(outboundNotice.outboundId, input.outboundId), eq(outboundNotice.kind, 'failed')));
  await ticketsChanged(tx);
}

/**
 * 本人提交的几封回复此刻的发信状态（离开页面的浮层轮询，待办 11）：只返回发送人是本人、工单在店铺范围内的；别的不返回
 */
export async function myOutbounds(
  db: DbExecutor,
  scope: StoreScope,
  memberId: string,
  ids: readonly string[],
): Promise<MyOutbound[]> {
  const mine = (await outboundDetails(db, ids)).filter((d) => d.senderId === memberId);
  if (mine.length === 0) return [];
  const tickets = await db
    .select({ id: ticket.id, number: ticket.number, customer: customer.name })
    .from(ticket)
    .innerJoin(customer, eq(customer.id, ticket.customerId))
    .where(
      and(
        inArray(
          ticket.id,
          mine.map((d) => d.ticketId),
        ),
        storeScopeCondition(scope, ticket.storeId),
      ),
    );
  const byId = new Map(tickets.map((row) => [row.id, row]));
  return mine.flatMap((d) => {
    const owner = byId.get(d.ticketId);
    if (!owner) return [];
    return [
      {
        id: d.id,
        ticketNumber: owner.number,
        customer: owner.customer,
        status: d.status,
        outbox: d.outbox,
        attempts: d.attempts,
        nextAttemptAt: d.nextAttemptAt?.toISOString() ?? null,
        reason: d.reason,
        permanent: d.permanent,
        remedy: d.remedy,
      },
    ];
  });
}
