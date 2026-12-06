import { autoClosesAfterIdle, ticketAutoCloseStatuses } from '@forcome/contracts';
import { and, eq, gt, gte, inArray, isNotNull, lte, min } from 'drizzle-orm';
import { listMergeableInboundIds, mailSyncedThrough } from '../channel';
import {
  defineScan,
  lockForUpdate,
  storeScopeCondition,
  SYSTEM_STORE_SCOPE,
  systemActor,
  toMilliseconds,
  transaction,
  type AppEnv,
  type DbExecutor,
  type Logger,
  type Runtime,
  type Tx,
} from '../core';
import { releaseIdleEditLocks } from './edit-lock';
import { settleNoReplyMarks, ticketsWithUnsettledMarks } from './no-reply';
import { reconcileOutboundOutcomes } from './outbound-replies';
import { expireWaitingReplies, REPLY_WAIT_HOURS } from './replies';
import { pendingReply, ticket, ticketMessage } from './schema';
import { markOverdue, missUnrepliedOnClose } from './sla';
import { applyTransition, settleStatusChanges, ticketsWithUnsettledChanges } from './ticket-status';
import { remindAwaitingExternal } from './waiting-reminders';

/*
 * 每分钟的时限扫描（规格 ticket「时限扫描」，ADR 0008：时限靠每分钟扫描与表里的时间列，不挂延迟任务；PRD 6.1、R-SL-07，待办 16）：
 * 1. 应回复来信过了 SLA 截止仍未回复：未到期 → 未达标；
 * 2. 按时关闭（R-TK-05，待办 02）：等客户、已解决 7 天无来信 → 已关闭（客户未回复 / 已解决后无来信）。从进入该状态的时刻起算
 *    （工单的 status_change_due_at = 进入时刻 + 7 天，由 ticket-status.ts 随迁移维护；第一期从最近来信起算、另有待回复 14 天规则，都已去掉），
 *    满 7 × 24 小时即关；期间来信会把工单转回分诊中、到期时刻随之清空。关闭时仍未回复的应回复来信计未达标。
 *    前提是到期前的来信都已看到（待办 33，ADR 0008 修订）：店铺的进线邮箱都已同步到到期时刻（回放按回放时钟，不看）、
 *    店铺在最近来信与到期之间到达的来信都已归并；没看到就本轮不关，等之后的扫描——否则同步滞后、归并排队时会先关再按 30 天内重开。
 *    关闭时把到期时刻记进状态变更（P05 状态流转这一步的业务时刻）；
 * 3. 等对应来信的我方回复满 24 小时的不再等（replies.ts）；
 * 4. 留痕迹操作的 settle（规格 1.3、1.4，合并期待办 04）：标记无需回复、标记解决、关闭生效已过 10 秒、没被撤销的，逐张工单锁住后
 *    条件更新置 settle 时刻，同一事务里发 ticket.no_reply_marked、ticket.status_changed（撤销先提交的已不在候选里，整组不发）。
 *    每轮最多 SETTLE_LIMIT 张，剩下的下一分钟接着来。
 * 5. 编辑锁 5 分钟无操作释放（R-TK-06，合并期待办 10）：删掉最后一次用户操作满 5 分钟的锁并推送变化（读时本来就按时刻判，
 *    这一步让别人的只读横幅及时消失）。
 * 6. 等外部每满 3 个工作日提醒负责人（没有负责人提醒客服主管），不自动关闭（R-SL-09，合并期待办 14，waiting-reminders.ts）。
 * 7. 发信结果对账：失败、结果不明、未发出的发信记录补上漏掉的标记与通知（规格 1.8，待办 11，outbound-replies.ts）。
 * 接收显式的「当前时间」（回放时注入为邮件时间，ADR 0008）：状态变更记录的时刻即它——关闭的业务时刻，R-TK-01 的 30 天重开按它判断。
 * 第一期不产生 SLA 提醒。一张工单一个事务，锁住后按当时的状态与最近来信再判断一次（并发的归并可能刚追加了来信）。
 */

// 每分钟的扫描（规格 1.4）：同时最多一个排队、一个在跑；失败了下一分钟照常再扫
export const ticketTimeLimitsJob = defineScan('ticket.time_limits', '* * * * *');

type TicketRow = typeof ticket.$inferSelect;

/**
 * 入库后最多等它归并多久：归并通常几秒，大批补拉后的积压也在几十分钟内；入库超过 1 小时仍没归并的（归并任务重试用完失败了，
 * 另有 worker 自检的失败任务告警）不再挡住按时关闭，免得一封信让整个店铺的工单一直不关
 */
const MERGE_WAIT_MS = toMilliseconds({ hours: 1 });

/** 按时关闭被挡住超过这么久（到期之后）记一条警告：多半是邮箱同步一直失败或有来信归并不了，要人去看 */
const HELD_WARN_MS = toMilliseconds({ hours: 1 });

/** 每轮最多 settle 多少张工单（规格 1.4 ticket.time_limits 每轮上限） */
export const SETTLE_LIMIT = 500;

/**
 * 到期前的来信是否都已看到（见文件头）：店铺的进线邮箱都同步到了到期时刻（回放里按回放时钟，回放逐封入库、跑完流水线才扫描，
 * 不看同步记录），且店铺在 (最近来信, 到期) 之间到达、要归并的来信都已在工单里（入库超过 MERGE_WAIT_MS 仍没归并的不等）。
 * 只看店铺：还没归并的信归哪张工单要归并了才知道
 */
async function mailSeenBefore(
  tx: Tx,
  appEnv: AppEnv,
  current: Pick<TicketRow, 'storeId' | 'lastInboundAt'>,
  dueAt: Date,
): Promise<boolean> {
  if (!tx.replay && !(await mailSyncedThrough(tx.db, appEnv, current.storeId, dueAt))) {
    return false;
  }
  const ids = await listMergeableInboundIds(
    tx.db,
    current.storeId,
    { after: current.lastInboundAt, before: dueAt },
    new Date(tx.now.getTime() - MERGE_WAIT_MS),
  );
  if (ids.length === 0) return true;
  const merged = await tx.db
    .select({ id: ticketMessage.channelMessageId })
    .from(ticketMessage)
    .where(inArray(ticketMessage.channelMessageId, ids));
  return merged.length === ids.length;
}

/** 一张工单这一轮的结果：关闭了、到期了但来信还没看全（挡住，到期时刻随附）、没到期 */
type IdleOutcome =
  { readonly kind: 'closed' } | { readonly kind: 'held'; readonly dueAt: Date } | null;

/**
 * 锁住一张工单，到了时限、到期前的来信也都看到了，就按迁移表关闭（同时把仍未回复的应回复来信计未达标）。
 * 关闭原因由迁移表按当时的状态给出（等客户 → 客户未回复，已解决 → 已解决后无来信）
 */
async function closeIfIdle(
  tx: Tx,
  appEnv: AppEnv,
  ticketId: string,
  now: Date,
): Promise<IdleOutcome> {
  const [current] = await tx.db
    .select()
    .from(ticket)
    .where(and(eq(ticket.id, ticketId), storeScopeCondition(SYSTEM_STORE_SCOPE, ticket.storeId)))
    .for('update');
  if (!current) return null;
  const dueAt = current.statusChangeDueAt;
  if (!autoClosesAfterIdle(current.status) || !dueAt || dueAt.getTime() > now.getTime()) {
    return null;
  }
  if (!(await mailSeenBefore(tx, appEnv, current, dueAt))) return { kind: 'held', dueAt };
  await applyTransition(tx, current.id, 'idle_7_days', { actor: systemActor });
  await missUnrepliedOnClose(tx, ticketId);
  return { kind: 'closed' };
}

export interface TimeLimitScan {
  /** 过了截止改为未达标的来信封数 */
  readonly overdue: number;
  /** 按时关闭的工单张数 */
  readonly closed: number;
  /** 到期了、但到期前的来信还没看全，这一轮没关的工单张数 */
  readonly held: number;
  /** 不再等的我方回复封数 */
  readonly expiredReplies: number;
  /** settle 了的「标记无需回复」封数 */
  readonly settledMarks: number;
  /** settle 了的状态变更条数（发出的 ticket.status_changed） */
  readonly settledChanges: number;
  /** 5 分钟无操作释放的编辑锁把数 */
  readonly releasedLocks: number;
  /** 等外部满 3 个工作日提醒了的工单张数 */
  readonly waitingReminders: number;
  /** 按发信记录对账补上的标记与通知条数（失败、结果不明、未发出，规格 1.8，待办 11） */
  readonly outboundOutcomes: number;
}

/** 这一轮要 settle 的工单：有满 10 秒的「标记无需回复」或留痕迹迁移的，按 id 去重，最多 SETTLE_LIMIT 张 */
async function ticketsToSettle(db: DbExecutor, now: Date): Promise<string[]> {
  const marks = await ticketsWithUnsettledMarks(db, now, SETTLE_LIMIT);
  const changes = await ticketsWithUnsettledChanges(db, now, SETTLE_LIMIT);
  return [...new Set([...marks, ...changes])].slice(0, SETTLE_LIMIT);
}

interface SettleCount {
  /** settle 了的「标记无需回复」封数 */
  readonly marks: number;
  /** settle 了的状态变更条数 */
  readonly changes: number;
}

/** 锁住一张工单，settle 它上面到期的「标记无需回复」与留痕迹迁移（同一事务发事件） */
async function settleTicket(tx: Tx, ticketId: string): Promise<SettleCount> {
  const [current] = await lockForUpdate(tx, 'ticket', ticket, ticketId);
  if (!current) return { marks: 0, changes: 0 };
  return {
    marks: await settleNoReplyMarks(tx, ticketId),
    changes: await settleStatusChanges(tx, ticketId),
  };
}

/**
 * 时限扫描的第 4 步（见文件头）：按给定的「当前时间」settle 留痕迹的操作，一张工单一个事务（settle 时刻即这个时间）。
 * 单独导出给两事务屏障的测试（撤销与 settle 交错，规格 5.3）
 */
export async function settleUndoable(runtime: Runtime, now: Date): Promise<SettleCount> {
  const at: Runtime = { ...runtime, clock: { now: () => now } };
  let marks = 0;
  let changes = 0;
  for (const id of await ticketsToSettle(runtime.db, now)) {
    const settled = await transaction(at, (tx) => settleTicket(tx, id));
    marks += settled.marks;
    changes += settled.changes;
  }
  return { marks, changes };
}

/** 按给定的「当前时间」扫一遍（任务处理器传运行时时钟的当前时间）；appEnv 定上线切换前算不算已切换（mail-cutover） */
export async function scanTimeLimits(
  runtime: Runtime,
  appEnv: AppEnv,
  now: Date,
  logger: Logger,
): Promise<TimeLimitScan> {
  // 事务的「当前时间」（tx.now，状态变更记录的时刻）就是这次扫描的时间
  const at: Runtime = { ...runtime, clock: { now: () => now } };
  const overdue = await transaction(at, (tx) => markOverdue(tx, now));

  // 系统操作，扫全部店铺
  const due = await runtime.db
    .select({ id: ticket.id })
    .from(ticket)
    .where(
      and(
        storeScopeCondition(SYSTEM_STORE_SCOPE, ticket.storeId),
        inArray(ticket.status, [...ticketAutoCloseStatuses]),
        lte(ticket.statusChangeDueAt, now),
      ),
    );
  let closed = 0;
  let held = 0;
  // 到期超过 1 小时仍被挡住的到期时刻：一轮汇总记一条警告
  const heldLong: Date[] = [];
  for (const { id } of due) {
    const outcome = await transaction(at, (tx) => closeIfIdle(tx, appEnv, id, now));
    if (outcome?.kind === 'closed') closed += 1;
    if (outcome?.kind === 'held') {
      held += 1;
      if (now.getTime() - outcome.dueAt.getTime() >= HELD_WARN_MS) heldLong.push(outcome.dueAt);
    }
  }
  if (heldLong.length > 0) {
    logger.warn(
      {
        count: heldLong.length,
        earliestDueAt: new Date(Math.min(...heldLong.map((d) => d.getTime()))),
      },
      '有工单按时关闭已到期超过 1 小时仍没关：店铺的邮箱还没同步到到期时刻，或有到期前的来信没归并',
    );
  }

  const expiredReplies = await transaction(at, (tx) => expireWaitingReplies(tx, now, logger));

  const { marks: settledMarks, changes: settledChanges } = await settleUndoable(runtime, now);
  const releasedLocks = await transaction(at, (tx) => releaseIdleEditLocks(tx));
  const waitingReminders = await remindAwaitingExternal(runtime, now);
  const outboundOutcomes = await reconcileOutboundOutcomes(runtime, now, logger);
  if (
    overdue +
      closed +
      held +
      expiredReplies +
      settledMarks +
      settledChanges +
      releasedLocks +
      waitingReminders +
      outboundOutcomes >
    0
  ) {
    logger.info(
      {
        overdue,
        closed,
        held,
        expiredReplies,
        settledMarks,
        settledChanges,
        releasedLocks,
        waitingReminders,
        outboundOutcomes,
      },
      '时限扫描：SLA 到期、按时关闭（与等来信看全的）、不再等的回复、留痕迹操作的 settle、编辑锁超时释放、等外部跟进提醒、发信结果对账',
    );
  }
  return {
    overdue,
    closed,
    held,
    expiredReplies,
    settledMarks,
    settledChanges,
    releasedLocks,
    waitingReminders,
    outboundOutcomes,
  };
}

/**
 * 最早什么时候又有时限要到（历史回放，待办 26）：给出最早的「到了这一刻扫描就会改东西」的时刻，没有为 null；可能早于回放的
 * 当前时间（一封邮件改了状态，让早就到点的时限生效，调用方放在这封之后的下一分钟）。回放不逐分钟扫 90 天，而是按它把扫描放在
 * 实时 worker 会扫到的那一分钟，结果与逐分钟扫描相同：
 * - 应回复来信：截止之后（markOverdue 是「截止早于当前时间」，所以是截止 + 1 毫秒）；
 * - 按时关闭：等客户、已解决的到期时刻（进入时刻 + 7 天，「满」即关）；
 * - 等来信的我方回复：开始等 + 24 小时。
 * 给了 after 只看它之后的：扫描过、仍到点却没改动的（单线程回放里不会出现）由调用方据此跳过，免得反复扫同一刻。
 */
export async function nextTimeLimitAt(db: DbExecutor, after: Date | null): Promise<Date | null> {
  const candidates: Date[] = [];
  const [sla] = await db
    .select({ at: min(ticketMessage.slaDueAt) })
    .from(ticketMessage)
    .where(
      and(
        eq(ticketMessage.slaResult, 'pending'),
        after ? gte(ticketMessage.slaDueAt, after) : isNotNull(ticketMessage.slaDueAt),
      ),
    );
  if (sla?.at) candidates.push(new Date(sla.at.getTime() + 1));
  const [idle] = await db
    .select({ at: min(ticket.statusChangeDueAt) })
    .from(ticket)
    .where(
      and(
        storeScopeCondition(SYSTEM_STORE_SCOPE, ticket.storeId),
        inArray(ticket.status, [...ticketAutoCloseStatuses]),
        after ? gt(ticket.statusChangeDueAt, after) : isNotNull(ticket.statusChangeDueAt),
      ),
    );
  if (idle?.at) candidates.push(idle.at);
  const waitMs = toMilliseconds({ hours: REPLY_WAIT_HOURS });
  const [waiting] = await db
    .select({ at: min(pendingReply.waitingSince) })
    .from(pendingReply)
    .where(after ? gt(pendingReply.waitingSince, new Date(after.getTime() - waitMs)) : undefined);
  if (waiting?.at) candidates.push(new Date(waiting.at.getTime() + waitMs));
  return candidates.length === 0
    ? null
    : new Date(Math.min(...candidates.map((at) => at.getTime())));
}
