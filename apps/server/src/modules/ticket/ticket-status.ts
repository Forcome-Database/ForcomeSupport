import {
  autoClosesAfterIdle,
  SYSTEM_ACTOR_NAME,
  TICKET_AUTO_CLOSE_DAYS,
  type HandoffReason,
  type TicketChannel,
  type TicketEvent,
  type TicketStatus,
  type TicketTrigger,
  type TicketWaitingOn,
} from '@forcome/contracts';
import { and, asc, desc, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import {
  lockForUpdate,
  toMilliseconds,
  updateWithVersion,
  type Actor,
  type DbExecutor,
  type Tx,
} from '../core';
import { ticketsChanged } from './changes';
import {
  findTransition,
  IllegalTransitionError,
  transition,
  type Transition,
  type TransitionContext,
} from './lifecycle';
import { customerTriggerEvent, statusChange, ticket, ticketMessage } from './schema';

/*
 * 工单状态的唯一写入口（ADR 0008「状态迁移只能经迁移表完成」；合并期规格 3.6）：新建与迁移都先问迁移表（lifecycle.ts），
 * 再在同一事务里写工单的状态与一条状态变更记录。别的代码不写 ticket.status：
 * - lint 只允许本文件引用状态变更记录表（eslint-boundaries.js）；
 * - 数据库在提交时检查工单状态等于它最近一条状态变更记录的目标状态（迁移 0007），绕过本文件直接改状态的写入会被拒绝。
 * applyTransition 自己按加锁顺序锁住工单（core 的 lockForUpdate，工单在加锁链的最前面）再迁移，从 ticket/index.ts 导出给上层模块，上层传自己的 tx。
 * 随状态一起维护的列（待办 02，ADR 0008「修订（第 2 片落地）」）：
 * - 7 天自动关闭的到期时刻 status_change_due_at：迁入等客户、已解决时写「进入时刻 + 7 天」，离开时清空；撤销类迁移回到等客户、已解决时
 *   恢复被撤销那次操作之前的到期时刻（之前那次进入的时刻 + 7 天），不重新起算。进入时刻取业务时刻（ADR 0008「待办 17 落地」修订，
 *   与 P05 状态流转同一口径）：由邮件引起的迁移（识别到我方回复）取那封邮件的时间（cause.at），其余取操作时刻（tx.now）——
 *   回复晚同步进来时不把客户的 7 天往后推，示例回放把几天的邮件压在几秒内处理时也与邮件时间一致；
 * - 转人工原因与说明：迁入转人工时写（迁移表定死的原因，或调用方给的）；坐席从等待类状态、已解决提交审批转进来的为空；
 * - AI 未处理：迁移表标上或去掉；
 * - 等外部的在等谁与进入时间：迁入等外部时写（坐席发送时选的）；
 *   以上三项离开该状态时清空，只有能撤销的操作（全部标记无需回复、标记解决、关闭工单）离开时留着，撤销回去原样有效——读这几列的
 *   一律带状态条件（例如恢复补跑取「转人工 且 AI 未处理」）；
 * - 合并到：迁入已合并时写（调用方给的合并目标）。
 */

type TicketRow = typeof ticket.$inferSelect;
type NewTicket = Omit<
  typeof ticket.$inferInsert,
  | 'id'
  | 'status'
  | 'closeReason'
  | 'handoffReason'
  | 'handoffNote'
  | 'statusChangeDueAt'
  | 'mergedIntoId'
  | 'createdAt'
  | 'updatedAt'
  | 'version'
>;

function triggerOf(actor: Actor): TicketTrigger {
  return actor.kind === 'member' ? 'member' : 'system';
}

/**
 * 引起这次迁移的原因与这次操作的选择：
 * - messageId：引起迁移的消息（channel.message 的 id）——新建、追加、重开为触发的来信，识别到回复、回复发出为那封我方回复；
 *   工单量只计由客户来信触发的新建与重开，按它找来信的来源（待办 16 记录，24 统计）；
 * - handoffReason、handoffNote：进转人工、迁移表要调用方给原因的行（生产厂与其他供应商来源、R-SD 判转人工、坐席手动转人工）；
 * - waitingOn：坐席发送时选了「等外部」并写明在等谁（补充说明 5）；
 * - mergedInto：合并目标（迁入已合并必给）；
 * - at：引起迁移的那封邮件的时间（业务时刻）：迁入等客户、已解决时 7 天从它起算，不给取 tx.now。
 */
export interface TransitionCause {
  readonly messageId?: string;
  readonly at?: Date;
  readonly handoffReason?: HandoffReason;
  readonly handoffNote?: string | null;
  readonly waitingOn?: TicketWaitingOn | null;
  readonly mergedInto?: string;
}

export interface TransitionOptions {
  readonly actor: Actor;
  readonly cause?: TransitionCause;
  /** 调用方读到的版本（界面上的操作带它）；工单已被别人改过时抛 OptimisticLockError（409） */
  readonly expectedVersion?: number;
}

/** 撤销类事件撤的是哪个操作：工单最近一次迁移必须就是那次操作，否则迁移表没有这一行（规格 1.3 C-1） */
const UNDO_OF: Partial<Record<TicketEvent, TicketEvent>> = {
  undo_mark_no_reply: 'all_marked_no_reply',
  undo_mark_resolved: 'mark_resolved',
  undo_close: 'close',
};

/** 能撤销的操作：离开时留着转人工原因、AI 未处理与在等谁，撤销回去原样有效 */
const UNDOABLE: ReadonlySet<TicketEvent> = new Set(Object.values(UNDO_OF));

const AUTO_CLOSE_MS = toMilliseconds({ days: TICKET_AUTO_CLOSE_DAYS });

async function recordChange(
  tx: Tx,
  ticketId: string,
  result: Transition,
  event: TicketEvent,
  actor: Actor,
  cause: TransitionCause,
  dueAt: Date | null,
): Promise<void> {
  await tx.db.insert(statusChange).values({
    ticketId,
    fromStatus: result.from,
    toStatus: result.to,
    event,
    trigger: triggerOf(actor),
    actorId: actor.kind === 'member' ? actor.memberId : null,
    actorName: actor.kind === 'member' ? actor.name : SYSTEM_ACTOR_NAME,
    closeReason: result.closeReason,
    channelMessageId: cause.messageId ?? null,
    occurredAt: tx.now,
    dueAt,
  });
  await ticketsChanged(tx);
}

/** 进转人工时的原因：迁移表定死的，或调用方给的；迁移表要调用方给、调用方没给的是调用方的错 */
function handoffReasonOf(result: Transition, cause: TransitionCause): HandoffReason | null {
  if (result.to !== 'handoff') return null;
  if (result.needsHandoffReason && !cause.handoffReason) {
    throw new IllegalTransitionError('工单转人工要给原因（迁移表这一行由调用方给原因）');
  }
  return result.handoffReason ?? cause.handoffReason ?? null;
}

/** 新建工单：状态取迁移表「（无）+ 事件」的目标状态，同时写第一条状态变更记录 */
export async function createTicket(
  tx: Tx,
  values: NewTicket,
  event: TicketEvent,
  { actor, cause = {} }: Omit<TransitionOptions, 'expectedVersion'>,
): Promise<TicketRow> {
  const result = transition(null, event, triggerOf(actor));
  const handoffReason = handoffReasonOf(result, cause);
  const [row] = await tx.db
    .insert(ticket)
    .values({
      ...values,
      status: result.to,
      closeReason: result.closeReason,
      handoffReason,
      handoffNote: handoffReason ? (cause.handoffNote ?? null) : null,
      aiUnprocessed: result.aiUnprocessed ?? false,
      statusChangeDueAt: autoClosesAfterIdle(result.to)
        ? new Date((cause.at ?? tx.now).getTime() + AUTO_CLOSE_MS)
        : null,
      createdAt: tx.now,
      updatedAt: tx.now,
    })
    .returning();
  if (!row) throw new Error('工单创建失败');
  await recordChange(tx, row.id, result, event, actor, cause, null);
  return row;
}

/**
 * 最近两条状态变更（按写入先后，同数据库守卫的「最近」）：撤销类事件据此取被撤销的操作与它之前进入该状态的业务时刻
 * （由邮件引起的取那封邮件的时间，其余取发生时刻，同 P05 状态流转）
 */
async function latestChanges(tx: Tx, ticketId: string) {
  const rows = await tx.db
    .select({
      event: statusChange.event,
      fromStatus: statusChange.fromStatus,
      occurredAt: statusChange.occurredAt,
      messageAt: ticketMessage.receivedAt,
    })
    .from(statusChange)
    .leftJoin(ticketMessage, eq(ticketMessage.channelMessageId, statusChange.channelMessageId))
    .where(eq(statusChange.ticketId, ticketId))
    .orderBy(desc(statusChange.id))
    .limit(2);
  return rows.map((row) => ({ ...row, enteredAt: row.messageAt ?? row.occurredAt }));
}

/** 迁移表的上下文：工单上的反规范化标记，撤销类事件另取被撤销那次操作之前的状态 */
function contextOf(
  row: TicketRow,
  cause: TransitionCause,
  undone: { readonly previous: TicketStatus | null } | null,
): TransitionContext {
  return {
    hasOpenApproval: row.openApprovalId !== null,
    hasOpenAftersales: row.hasOpenAftersales,
    aftersalesReplyStage: row.aftersalesReplyStage,
    waitingOn: cause.waitingOn ?? null,
    aiUnprocessed: row.aiUnprocessed,
    handoffReason: row.handoffReason,
    previous: undone?.previous ?? null,
  };
}

/**
 * 锁住工单、按迁移表求结果；strict 时没有这一行抛 IllegalTransitionError，否则返回 null（「回复已发出」不当普通迁移，M-03）。
 * 状态有变化才写（带乐观锁）并记一条状态变更；没变化（追加、保持）原样返回
 */
async function transitionTicket(
  tx: Tx,
  ticketId: string,
  event: TicketEvent,
  { actor, cause = {}, expectedVersion }: TransitionOptions,
  strict: boolean,
): Promise<TicketRow | null> {
  const [row] = await lockForUpdate(tx, 'ticket', ticket, ticketId);
  if (!row) throw new Error(`工单 ${ticketId} 不在了`);
  const undoOf = UNDO_OF[event];
  let undone: { previous: TicketStatus | null; enteredAt: Date | null } | null = null;
  if (undoOf) {
    const [last, beforeLast] = await latestChanges(tx, row.id);
    undone =
      last?.event === undoOf
        ? { previous: last.fromStatus, enteredAt: beforeLast?.enteredAt ?? null }
        : { previous: null, enteredAt: null };
  }
  const ctx = contextOf(row, cause, undone);
  const trigger = triggerOf(actor);
  const result = strict
    ? transition(row.status, event, trigger, ctx)
    : findTransition(row.status, event, trigger, ctx);
  if (!result) return null;
  if (!result.changed) {
    if (expectedVersion !== undefined && expectedVersion !== row.version) {
      return updateWithVersion(tx, ticket, { id: row.id, version: expectedVersion }, {});
    }
    return row;
  }

  const to = result.to;
  if (to === 'merged' && !cause.mergedInto) {
    throw new IllegalTransitionError('工单合并要给合并目标');
  }
  let statusChangeDueAt: Date | null = null;
  if (autoClosesAfterIdle(to)) {
    // 撤销回到等客户、已解决：沿用被撤销那次操作之前进入该状态的到期时刻；其余按这次的业务时刻起算
    const enteredAt = undone?.enteredAt ?? cause.at ?? tx.now;
    statusChangeDueAt = new Date(enteredAt.getTime() + AUTO_CLOSE_MS);
  }
  // 转人工原因与说明、AI 未处理、在等谁：撤销回去与能撤销的操作离开时留着，其余按目标状态重写
  const keep = undone !== null || UNDOABLE.has(event);
  const handoffReason = handoffReasonOf(result, cause);
  const handoff = keep
    ? { handoffReason: row.handoffReason, handoffNote: row.handoffNote }
    : { handoffReason, handoffNote: handoffReason ? (cause.handoffNote ?? null) : null };
  const aiUnprocessed =
    result.aiUnprocessed ?? (keep || to === 'handoff' ? row.aiUnprocessed : false);
  const waiting = keep
    ? { waitingOn: row.waitingOn, waitingSince: row.waitingSince }
    : to === 'awaiting_external'
      ? { waitingOn: cause.waitingOn ?? null, waitingSince: tx.now }
      : { waitingOn: null, waitingSince: null };

  const updated = await updateWithVersion(
    tx,
    ticket,
    { id: row.id, version: expectedVersion ?? row.version },
    {
      status: to,
      closeReason: result.closeReason,
      ...handoff,
      aiUnprocessed,
      statusChangeDueAt,
      ...waiting,
      mergedIntoId: to === 'merged' ? cause.mergedInto! : null,
      updatedAt: tx.now,
    },
  );
  // 按时关闭记下所用的到期时刻（P05 状态流转这一步的业务时刻）
  const dueAt = event === 'idle_7_days' ? row.statusChangeDueAt : null;
  await recordChange(tx, row.id, result, event, actor, cause, dueAt);
  return updated;
}

/**
 * 对一张工单发生一个事件（合并期规格 3.6 的唯一写入口）：在 tx 里锁住工单，按迁移表求目标状态（没有这一行抛 IllegalTransitionError，
 * 整个事务回滚）；状态有变化才写并记一条状态变更，没变化（例如追加来信）原样返回
 */
export async function applyTransition(
  tx: Tx,
  ticketId: string,
  event: TicketEvent,
  options: TransitionOptions,
): Promise<TicketRow> {
  return (await transitionTicket(tx, ticketId, event, options, true))!;
}

/**
 * 工单这次进分诊中是哪封来信引起的（新建、新来信、重开时记下的那封，channel.message 的 id）：工单不在分诊中、或这次不是来信引起的
 * 为 null。流水线（现在是流水线桩）据此丢掉过时的触发——批量补拉时几封来信的 ticket.inbound_ready 一起排着，只有最近进分诊中的那封
 * 该处理（分诊中又来信是追加，不记迁移，仍由引起这次进分诊中的那封处理）
 */
export async function triageTrigger(db: DbExecutor, ticketId: string): Promise<string | null> {
  const [last] = await db
    .select({ toStatus: statusChange.toStatus, messageId: statusChange.channelMessageId })
    .from(statusChange)
    .where(eq(statusChange.ticketId, ticketId))
    .orderBy(desc(statusChange.id))
    .limit(1);
  return last?.toStatus === 'triage' ? last.messageId : null;
}

/**
 * 迁移表里有这一行才迁移，没有就状态不变、返回 null（规格 3.6「回复已发出不当普通迁移」，M-03：回复发出或识别到时工单可能已因
 * 新来信回到分诊中等状态）；ticket 模块内部用
 */
export async function transitionIfAllowed(
  tx: Tx,
  ticketId: string,
  event: TicketEvent,
  options: TransitionOptions,
): Promise<TicketRow | null> {
  return transitionTicket(tx, ticketId, event, options, false);
}

/**
 * 几张已关闭工单的关闭时刻（R-TK-01「30 天内关闭」的判断，待办 14）：已关闭的工单最近一条状态变更就是迁到已关闭的那一条
 * （数据库守卫保证状态等于最近一条的目标状态；「最近」同守卫按写入先后，即 UUIDv7 主键），取它的发生时刻。
 * 给的工单不是已关闭的抛错（调用方判断错了）。
 */
export async function closedTimes(
  tx: Tx,
  closed: readonly TicketRow[],
): Promise<Map<string, Date>> {
  if (closed.length === 0) return new Map();
  const rows = await tx.db
    .selectDistinctOn([statusChange.ticketId], {
      ticketId: statusChange.ticketId,
      toStatus: statusChange.toStatus,
      occurredAt: statusChange.occurredAt,
    })
    .from(statusChange)
    .where(
      inArray(
        statusChange.ticketId,
        closed.map((row) => row.id),
      ),
    )
    .orderBy(statusChange.ticketId, desc(statusChange.id));
  const times = new Map<string, Date>();
  for (const row of rows) {
    if (row.toStatus !== 'closed') {
      throw new Error(`工单 ${row.ticketId} 最近一次迁移不是关闭，没有关闭时刻`);
    }
    times.set(row.ticketId, row.occurredAt);
  }
  return times;
}

/** 一张工单的状态变更记录（P05 的状态流转与事件行，17），按写入先后（UUIDv7 主键，同数据库守卫的「最近」） */
export async function listStatusChanges(db: DbExecutor, ticketId: string) {
  return db
    .select({
      id: statusChange.id,
      fromStatus: statusChange.fromStatus,
      toStatus: statusChange.toStatus,
      event: statusChange.event,
      trigger: statusChange.trigger,
      actorName: statusChange.actorName,
      closeReason: statusChange.closeReason,
      channelMessageId: statusChange.channelMessageId,
      occurredAt: statusChange.occurredAt,
      dueAt: statusChange.dueAt,
    })
    .from(statusChange)
    .where(eq(statusChange.ticketId, ticketId))
    .orderBy(asc(statusChange.id));
}

/**
 * 客户来信触发的新建与重开（工单量的事件，PRD P17「指标口径」、D-24；P04 按事件下钻，待办 18）：从视图 customer_trigger_event
 * （schema.ts，迁移 0031）数——新建（从「无」迁出的 inbound）与重开（inbound_reopen）、触发来信来源为客户，归期按业务时刻（触发那封来信的
 * 到达时间，ADR 0008「待办 18 落地」修订），渠道看触发那封来信自己的渠道。报表（report，待办 24）的工单量与「每日工单量」的柱从同一个
 * 视图数（AC-P1-14）。按工单汇总成子查询（ticketId、count），由列表查询连接，店铺范围与其余筛选在那边施加
 */
export function customerTriggerEvents(
  db: DbExecutor,
  window: { readonly start: Date; readonly end: Date },
  channels: readonly TicketChannel[] | null,
) {
  return db
    .select({
      ticketId: customerTriggerEvent.ticketId,
      count: sql<number>`count(*)::int`.as('drill_count'),
    })
    .from(customerTriggerEvent)
    .where(
      and(
        gte(customerTriggerEvent.receivedAt, window.start),
        lt(customerTriggerEvent.receivedAt, window.end),
        channels ? inArray(customerTriggerEvent.channel, [...channels]) : undefined,
      ),
    )
    .groupBy(customerTriggerEvent.ticketId)
    .as('drill');
}

/**
 * 清掉全部状态变更记录：只给非生产环境的「重放来信」用（reset.ts 随后删掉全部工单）。状态变更记录只由本文件写，
 * 删除也放在这里。
 */
export async function clearStatusChanges(tx: Tx): Promise<void> {
  await tx.db.delete(statusChange);
}
