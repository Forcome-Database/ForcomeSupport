import { and, eq, inArray } from 'drizzle-orm';
import type { Tx } from '../core';
import {
  platformOrder,
  platformOrderEvent,
  type FieldChange,
  type MirroredAddress,
  type MirroredTracking,
  type OrderEventDetail,
  type OrderEventKind,
  type OrderEventTimeSource,
  type OrderStateChanges,
} from './schema';

/*
 * 订单历史（规格 3.4 `order.platform_order_event`，第 17 张）：写镜像时同一事务记下这一版相对镜像里那一版的变化，带平台时间戳，
 * getOrderFacts 按它把订单截到来信时刻（facts.ts）。
 * - 时间：Shopify 的履约与退款按平台记录的 createdAt（新出现的那几条），取消按 cancelledAt——「event」；其余变化（状态、付款状态、
 *   收件地址、单号）只能按这一版的平台更新时间记——「version」，变化发生在它之前、不晚于它（两次同步之间改了几次也只见到最后的样子）。
 * - 字段的前后值挂在哪条：履约状态与单号挂在这一版新出现的最晚一次履约上（没有就记一条按版本时间的履约）；付款状态挂在最晚一笔新退款上，
 *   取消时挂在取消上，都没有时变成已退款记一条按版本时间的退款、其余记 payment；cancelledAt 挂在取消上；收件地址记改地址。
 * - 第一次写进镜像（镜像里还没有这笔）：之前的变化没见过（historySince 从这一版起算），只把平台给了时间的履约、退款、取消记下来列在事实里，
 *   不带前后值（截到它们之前的时刻本来就截不出）。
 */

/** 截断要撤回的订单状态（镜像里的值） */
export interface OrderHistoryState {
  readonly status: string;
  readonly financialStatus: string | null;
  readonly cancelledAt: Date | null;
  readonly shipAddress: MirroredAddress | null;
  readonly shipCountry: string | null;
  readonly tracking: readonly MirroredTracking[];
}

/** 平台给了时间的记录（Shopify 的履约与退款） */
export interface TimedFulfillment {
  readonly id: string;
  readonly createdAt: Date;
  readonly tracking: readonly MirroredTracking[];
}
export interface TimedRefund {
  readonly id: string;
  readonly createdAt: Date;
  readonly amount: string;
  readonly currency: string;
}

/** 写进镜像的一版 */
export interface OrderVersion {
  readonly storeId: string;
  readonly platformOrderId: string;
  readonly platformUpdatedAt: Date;
  readonly state: OrderHistoryState;
  readonly fulfillments: readonly TimedFulfillment[];
  readonly refunds: readonly TimedRefund[];
}

/** 付款状态变成这些算退款（Shopify displayFinancialStatus） */
const REFUNDED_STATUSES = new Set(['REFUNDED', 'PARTIALLY_REFUNDED']);
/** 状态变成这些算取消（亚马逊 fulfillmentStatus） */
const CANCELLED_STATUSES = new Set(['CANCELLED', 'CANCELED']);

/** 写库前镜像里这一笔的样子（锁住这一行，同一笔订单的两次写入排队记历史）；还没有为 null */
export async function lockedOrderState(
  tx: Tx,
  storeId: string,
  platformOrderId: string,
): Promise<OrderHistoryState | null> {
  const [row] = await tx.db
    .select({
      status: platformOrder.status,
      financialStatus: platformOrder.financialStatus,
      cancelledAt: platformOrder.cancelledAt,
      shipAddress: platformOrder.shipAddress,
      shipCountry: platformOrder.shipCountry,
      tracking: platformOrder.tracking,
    })
    .from(platformOrder)
    .where(
      and(eq(platformOrder.storeId, storeId), eq(platformOrder.platformOrderId, platformOrderId)),
    )
    .for('update');
  return row ?? null;
}

/** 按键排序的 JSON（jsonb 读回来的键序与写进去的不同，不能直接比字符串） */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

const same = (a: unknown, b: unknown) => canonical(a) === canonical(b);

function changesBetween(before: OrderHistoryState, after: OrderHistoryState): OrderStateChanges {
  const changes: {
    -readonly [K in keyof OrderStateChanges]: OrderStateChanges[K];
  } = {};
  if (before.status !== after.status) changes.status = { from: before.status, to: after.status };
  if (before.financialStatus !== after.financialStatus)
    changes.financialStatus = { from: before.financialStatus, to: after.financialStatus };
  const cancelledBefore = before.cancelledAt?.toISOString() ?? null;
  const cancelledAfter = after.cancelledAt?.toISOString() ?? null;
  if (cancelledBefore !== cancelledAfter)
    changes.cancelledAt = { from: cancelledBefore, to: cancelledAfter };
  if (!same(before.shipAddress, after.shipAddress))
    changes.shipAddress = { from: before.shipAddress, to: after.shipAddress };
  if (before.shipCountry !== after.shipCountry)
    changes.shipCountry = { from: before.shipCountry, to: after.shipCountry };
  if (!same(before.tracking, after.tracking))
    changes.tracking = { from: [...before.tracking], to: [...after.tracking] };
  return changes;
}

interface PendingEvent {
  kind: OrderEventKind;
  key: string;
  occurredAt: Date;
  timeSource: OrderEventTimeSource;
  changes: Record<string, FieldChange<unknown>>;
  tracking?: readonly MirroredTracking[];
  amount?: OrderEventDetail['amount'];
}

/**
 * 记下这一版的变化（在写镜像的同一事务里，镜像确实改了才调）。before 为写库前镜像里的样子（lockedOrderState），还没有为 null
 */
export async function recordOrderHistory(
  tx: Tx,
  version: OrderVersion,
  before: OrderHistoryState | null,
): Promise<void> {
  const where = and(
    eq(platformOrderEvent.storeId, version.storeId),
    eq(platformOrderEvent.platformOrderId, version.platformOrderId),
  );
  const known = new Set(
    (
      await tx.db
        .select({ kind: platformOrderEvent.kind, key: platformOrderEvent.key })
        .from(platformOrderEvent)
        .where(and(where, inArray(platformOrderEvent.kind, ['fulfillment', 'refund'])))
    ).map((row) => `${row.kind}:${row.key}`),
  );
  const byTime = (a: { createdAt: Date }, b: { createdAt: Date }) =>
    a.createdAt.getTime() - b.createdAt.getTime();
  const events: PendingEvent[] = [
    ...version.fulfillments
      .filter((f) => !known.has(`fulfillment:${f.id}`))
      .sort(byTime)
      .map((f): PendingEvent => ({
        kind: 'fulfillment',
        key: f.id,
        occurredAt: f.createdAt,
        timeSource: 'event',
        changes: {},
        tracking: f.tracking,
      })),
    ...version.refunds
      .filter((r) => !known.has(`refund:${r.id}`))
      .sort(byTime)
      .map((r): PendingEvent => ({
        kind: 'refund',
        key: r.id,
        occurredAt: r.createdAt,
        timeSource: 'event',
        changes: {},
        amount: { amount: r.amount, currency: r.currency },
      })),
  ];
  const after = version.state;
  const changes = before ? changesBetween(before, after) : {};
  const cancelled =
    after.cancelledAt !== null && (before === null || changes.cancelledAt !== undefined)
      ? pushEvent(events, {
          kind: 'cancellation',
          key: `cancelled:${after.cancelledAt.toISOString()}`,
          occurredAt: after.cancelledAt,
          timeSource: 'event',
          changes: {},
        })
      : null;

  if (before) {
    const versionKey = `v:${version.platformUpdatedAt.toISOString()}@${tx.now.toISOString()}`;
    const atVersion = (kind: OrderEventKind) =>
      events.find((e) => e.kind === kind && e.timeSource === 'version') ??
      pushEvent(events, {
        kind,
        key: versionKey,
        occurredAt: version.platformUpdatedAt,
        timeSource: 'version',
        changes: {},
      });
    const latest = (kind: OrderEventKind) =>
      events.filter((e) => e.kind === kind && e.timeSource === 'event').at(-1);
    const toCancelled = changes.status && CANCELLED_STATUSES.has(changes.status.to.toUpperCase());
    // 履约状态：最晚一次新履约；变成取消的挂在取消上（亚马逊没有取消时间，按版本记取消）
    if (changes.status) {
      const target =
        latest('fulfillment') ??
        (toCancelled ? (cancelled ?? atVersion('cancellation')) : atVersion('fulfillment'));
      target.changes.status = changes.status;
    }
    if (changes.tracking)
      (latest('fulfillment') ?? atVersion('fulfillment')).changes.tracking = changes.tracking;
    if (changes.financialStatus) {
      const to = changes.financialStatus.to?.toUpperCase() ?? '';
      const target =
        latest('refund') ??
        cancelled ??
        atVersion(REFUNDED_STATUSES.has(to) ? 'refund' : 'payment');
      target.changes.financialStatus = changes.financialStatus;
    }
    if (changes.cancelledAt)
      (cancelled ?? atVersion('cancellation')).changes.cancelledAt = changes.cancelledAt;
    if (changes.shipAddress) atVersion('address_change').changes.shipAddress = changes.shipAddress;
    if (changes.shipCountry) atVersion('address_change').changes.shipCountry = changes.shipCountry;
  }

  if (events.length === 0) return;
  await tx.db
    .insert(platformOrderEvent)
    .values(
      events.map((e) => ({
        storeId: version.storeId,
        platformOrderId: version.platformOrderId,
        kind: e.kind,
        key: e.key,
        occurredAt: e.occurredAt,
        timeSource: e.timeSource,
        detail: {
          changes: e.changes,
          ...(e.tracking ? { tracking: e.tracking.map((t) => ({ ...t })) } : {}),
          ...(e.amount !== undefined ? { amount: e.amount } : {}),
        },
        platformUpdatedAt: version.platformUpdatedAt,
        recordedAt: tx.now,
      })),
    )
    .onConflictDoNothing();
}

function pushEvent(events: PendingEvent[], event: PendingEvent): PendingEvent {
  events.push(event);
  return event;
}
