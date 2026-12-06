import {
  acknowledgementsNeeded,
  replyCheckItemKinds,
  ruleCheckFailed,
  ticketStatusLabels,
  type ComposerOutbound,
  type MyOutbound,
  type ReplyCheckResult,
  type TicketStatus,
} from '@forcome/contracts';
import { businessDayClock, formatLastInbound } from '@/lib/tickets';
import { CHECK, SEND_FAILURE, SEND_OUTCOME_TOAST, SENT } from './reply-copy';

/*
 * 回复框拼句子（合并期待办 10）：时刻、底栏的发信状态行、回复检查的计数与「发送」能不能点；I5 发送失败的状态框与离开页面后的浮层
 * （待办 11）。纯函数，reply-words.test.ts 覆盖。
 */

/** I6 的「10:12 开始编辑回复」：当天只写时分，否则写「月-日 时:分」（北京时间，与 P04「最近来信」同一个写法） */
export function clockWords(iso: string, now: Date): string {
  return formatLastInbound(iso, now);
}

/** G7 的「09-11 10:18」：一律写「月-日 时:分」 */
export function dayClockWords(iso: string): string {
  const at = businessDayClock(new Date(iso));
  return `${at.day} ${at.clock}`;
}

/**
 * 底栏的发信状态行「10:21 发送 · 已发出」（状态名用 09 的写法）：排队、发送中、已发出、退信，与别人看到的「未发出 · 客户又来信」。
 * 失败、等自动重试、待发队列、结果不明与发送人看到的 ⑤ 按 I5 写（sendStateOf）
 */
export function outboundStatusWords(
  last: Pick<ComposerOutbound, 'status' | 'submittedAt' | 'outbox' | 'bounced'>,
  now: Date,
): string {
  const { states } = SENT;
  let state: string;
  if (last.bounced) state = states.bounced;
  else if (last.status === 'queued') state = last.outbox ? states.outbox : states.queued;
  else if (last.status === 'held_new_inbound') state = states.heldNewInbound;
  else if (last.status === 'held_unsynced') state = states.held;
  else state = states[last.status];
  return SENT.status(clockWords(last.submittedAt, now), state);
}

/**
 * 底栏那封回复处在 I5 的哪一种（没有为 null，照常写发信状态行）：① 发送失败、等自动重试（排队且尝试过）；② 待发队列；③ 失败——
 * 其中不可重试的（failed_permanent）单作 permanent，不给「立即重试」；④ 结果不明；⑤ 未发出 · 客户又来信——只给发送人（正文只给
 * 发送人），别人写状态行。退信的已经发出，不算
 */
export type SendStateKind = 'retrying' | 'outbox' | 'failed' | 'permanent' | 'unknown' | 'held';

export function sendStateOf(last: ComposerOutbound | null, viewerId: string): SendStateKind | null {
  if (!last || last.bounced) return null;
  switch (last.status) {
    case 'queued':
      if (last.outbox) return 'outbox';
      return last.attempts > 0 && last.nextAttemptAt !== null ? 'retrying' : null;
    case 'failed':
      return last.permanent ? 'permanent' : 'failed';
    case 'unknown':
      return 'unknown';
    case 'held_new_inbound':
      return last.sender?.id === viewerId && last.body !== null && last.heldBy !== null
        ? 'held'
        : null;
    default:
      return null;
  }
}

/** ① 倒计时还剩几秒（向上取整，到点及以后为 0） */
export function secondsUntil(iso: string | null, now: Date): number {
  if (iso === null) return 0;
  return Math.max(0, Math.ceil((Date.parse(iso) - now.getTime()) / 1000));
}

/** 状态框：标题一行（色调随种类）与第二行说明 */
export interface SendStatusBox {
  readonly tone: 'bad' | 'warn' | 'unknown';
  readonly title: string;
  readonly detail: string;
}

/** 最近一次尝试的时刻（①③ 的「10:21 发送失败」「10:42 发送失败」）；没尝试过用提交时刻（② 进待发队列） */
function lastAttemptAt(last: ComposerOutbound): string {
  return last.attemptTimes.at(-1) ?? last.submittedAt;
}

/** I5 ①–④ 底栏右侧的状态框（⑤ 是单独的卡片）；不可重试的失败第二行写怎么办 */
export function sendStatusBox(
  kind: Exclude<SendStateKind, 'held'>,
  last: ComposerOutbound,
  ticketStatus: TicketStatus,
  now: Date,
): SendStatusBox {
  const status = ticketStatusLabels[ticketStatus];
  const reason = last.reason ?? '';
  const notified = last.sender !== null;
  switch (kind) {
    case 'retrying':
      return {
        tone: 'bad',
        title: SEND_FAILURE.failed(clockWords(lastAttemptAt(last), now), reason),
        detail: SEND_FAILURE.retrying(last.attempts, status),
      };
    case 'outbox':
      return {
        tone: 'warn',
        title: SEND_FAILURE.outbox(clockWords(lastAttemptAt(last), now), last.mailbox),
        detail: SEND_FAILURE.outboxDetail(last.queuePosition, status),
      };
    case 'failed': {
      const retries = last.attemptTimes.slice(1).map((at) => clockWords(at, now));
      return {
        tone: 'bad',
        title: SEND_FAILURE.failed(
          clockWords(lastAttemptAt(last), now),
          retries.length > 0 ? SEND_FAILURE.exhausted(retries.length) : reason,
        ),
        detail: SEND_FAILURE.exhaustedDetail(retries, notified),
      };
    }
    case 'permanent':
      return {
        tone: 'bad',
        title: SEND_FAILURE.failed(clockWords(lastAttemptAt(last), now), reason),
        detail: last.remedy ?? '',
      };
    case 'unknown':
      return {
        tone: 'unknown',
        title: SEND_FAILURE.unknown(clockWords(last.resultUnknownAt ?? lastAttemptAt(last), now)),
        detail: SEND_FAILURE.unknownDetail(reason, clockWords(last.changedAt, now), notified),
      };
  }
}

/** ② 置灰主按钮的悬停说明（中断时刻按 clockWords 写） */
export function outboxReason(last: ComposerOutbound, now: Date): string {
  return SEND_FAILURE.outboxReason(
    last.mailbox,
    last.mailboxDownSince ? clockWords(last.mailboxDownSince, now) : null,
  );
}

/**
 * 离开页面后的浮层（I5「坐席离开本页后才弹右上浮层」）：这一刻要不要弹、弹什么。key 相同的只弹一次（同一种情形、同一次尝试）；
 * terminal 为之后不会再变的（失败、结果不明、未发出），弹过就不再盯着它
 */
export interface SendOutcomeToast {
  readonly key: string;
  readonly tone: 'error' | 'warning';
  readonly title: string;
  readonly description: string;
  readonly retry: boolean;
  readonly terminal: boolean;
}

export function sendOutcomeToast(outbound: MyOutbound): SendOutcomeToast | null {
  const { customer, ticketNumber: number } = outbound;
  const reason = outbound.reason ?? '';
  switch (outbound.status) {
    case 'queued':
      if (outbound.outbox || outbound.attempts === 0 || outbound.nextAttemptAt === null)
        return null;
      return {
        key: `retrying-${outbound.attempts}`,
        tone: 'error',
        title: SEND_OUTCOME_TOAST.failed(reason),
        description: SEND_OUTCOME_TOAST.retrying(customer, number),
        retry: true,
        terminal: false,
      };
    case 'failed':
      // 不可重试的：不给「立即重试」（重试只会当场再失败），说明写怎么办
      if (outbound.permanent) {
        return {
          key: 'failed',
          tone: 'error',
          title: SEND_OUTCOME_TOAST.failed(reason),
          description: SEND_OUTCOME_TOAST.permanent(customer, number, outbound.remedy ?? ''),
          retry: false,
          terminal: true,
        };
      }
      return {
        key: 'failed',
        tone: 'error',
        title: SEND_OUTCOME_TOAST.failed(
          outbound.attempts > 1 ? SEND_FAILURE.exhausted(outbound.attempts - 1) : reason,
        ),
        description: SEND_OUTCOME_TOAST.kept(customer, number),
        retry: true,
        terminal: true,
      };
    case 'unknown':
      return {
        key: 'unknown',
        tone: 'warning',
        title: SEND_OUTCOME_TOAST.unknown,
        description: SEND_OUTCOME_TOAST.unknownDetail(customer, number),
        retry: false,
        terminal: true,
      };
    case 'held_new_inbound':
      return {
        key: 'held',
        tone: 'warning',
        title: SEND_OUTCOME_TOAST.held,
        description: SEND_OUTCOME_TOAST.heldDetail(customer, number),
        retry: false,
        terminal: true,
      };
    default:
      return null;
  }
}

/** I31 ③ 底栏右侧的计数「规则项 3 / 3 通过 · 模型项 1 项可疑」 */
export function checkSummary(result: ReplyCheckResult): string {
  const rules = result.items.filter((item) => replyCheckItemKinds[item.item] === 'rule');
  const passed = rules.filter((item) => item.status === 'passed').length;
  const suspicious = result.items.filter((item) => item.status === 'suspicious').length;
  return CHECK.summary(passed, rules.length, suspicious);
}

/** 检查过的这一版正文能不能发：规则项不通过不能发；要勾的没勾全不能发（返回置灰的原因，能发为 null） */
export function checkedSendBlock(
  result: ReplyCheckResult,
  acknowledged: ReadonlySet<string>,
): string | null {
  if (ruleCheckFailed(result)) return CHECK.failedReason;
  const missing = acknowledgementsNeeded(result).filter((item) => !acknowledged.has(item));
  return missing.length > 0 ? CHECK.needsAcknowledge : null;
}
