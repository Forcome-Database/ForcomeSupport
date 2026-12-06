import { businessDate, startOfBusinessDate } from '@forcome/calendar';
import type { Currency, FulfillmentChannel, Platform } from '@forcome/contracts';
import { and, asc, eq } from 'drizzle-orm';
import { SYSTEM_STORE_SCOPE, type DbExecutor, type Runtime, type StoreScope } from '../core';
import { connectionStatus, TRACK17_CONNECTION, type IntegrationClients } from '../integration';
import type { OrderStore } from './incremental-sync';
import { findMirroredOrder, findOrder } from './lookup';
import { orderNumberOf, type MirroredOrder, type OrderRef } from './mirror';
import {
  platformOrderEvent,
  type MirroredAddress,
  type MirroredLineItem,
  type MirroredTracking,
  type OrderEventTimeSource,
} from './schema';
import {
  trackingEventsUntil,
  trackingFetched,
  trackingNumbersOf,
  trackingRows,
  type TrackingRow,
} from './tracking';

/*
 * 按时刻截断的订单事实（规格 3.4 getOrderFacts，第 17 张；E-33）：订单、履约、退款与轨迹在 asOf 时刻的样子。生产流水线传来信到达时刻
 * （视同当时），评测回放同样传来信时刻（票 11「事实按来信时刻截断」）。第 18 张（分诊 ③c 取数）与第 21 张（起草依据）只经它取订单事实。
 * - 订单状态：镜像里的当前值，把 asOf 之后的历史（platform_order_event）从后往前撤回前值；履约、退款、取消、改地址只列 asOf 及之前的。
 *   按版本时间记的变化（timeSource = version）不晚于那一版的平台更新时间，截到它之前时当作还没发生。
 * - 截不出的返回 unrecoverable（不返回空、也不返回当前值）：镜像里没有这笔订单（not_mirrored）；asOf 早于下单（not_placed）；
 *   asOf 早于镜像开始留历史的时刻（history_missing：第一次写进镜像那一版之前的变化镜像没见过）。
 * - 轨迹（每个单号一条）：没注册（下单超过 60 天、或还没有来信关联过这笔订单）为 not_tracked；待注册或注册了还没取回（17TRACK 还是 NotFound、没有事件）为 querying
 *   （「轨迹查询中」，不当成没有轨迹，协调者 Q1）；17TRACK 连接异常、没配置或拒了这个单号为 unavailable（「轨迹暂不可用」，E-33：
 *   连接异常且 asOf 之后没再查成过时才算——之后查成过的，asOf 时的轨迹已经完整）；其余为 available，事件截到 asOf。
 * - 预计送达两个都给、标明来源（协调者 Q2）：平台承诺送达（亚马逊 deliverBy；Shopify 没有）与承运商预计送达（17TRACK）。
 *   订单卡显示哪个：平台承诺优先，没有再取承运商预计送达（logistics.ts）。
 * 每条记录带 id 与时刻，供起草时给事实编号。
 */

/** 截不出的原因 */
export const unrecoverableReasons = ['not_mirrored', 'not_placed', 'history_missing'] as const;
export type UnrecoverableReason = (typeof unrecoverableReasons)[number];

/** 一次履约（asOf 及之前） */
export interface FulfillmentFact {
  readonly id: string;
  readonly at: string;
  readonly timeSource: OrderEventTimeSource;
  /** 这次发出的单号（按版本时间记的为这一版新增的单号） */
  readonly tracking: readonly MirroredTracking[];
  /** 履约状态的前后值（这一次改了的话） */
  readonly status: { readonly from: string; readonly to: string } | null;
}

/** 一笔退款（asOf 及之前） */
export interface RefundFact {
  readonly id: string;
  readonly at: string;
  readonly timeSource: OrderEventTimeSource;
  /** 金额（Shopify 的退款记录有；按付款状态推出的没有，为 null） */
  readonly amount: { readonly amount: string; readonly currency: string } | null;
  /** 付款状态的前后值（这一次改了的话） */
  readonly financialStatus: { readonly from: string | null; readonly to: string | null } | null;
}

export interface CancellationFact {
  readonly id: string;
  readonly at: string;
  readonly timeSource: OrderEventTimeSource;
}

export interface AddressChangeFact {
  readonly id: string;
  readonly at: string;
  readonly timeSource: OrderEventTimeSource;
  readonly from: MirroredAddress | null;
  readonly to: MirroredAddress | null;
}

/** 一条轨迹事件 */
export interface TrackingEventFact {
  readonly id: string;
  readonly at: string;
  readonly description: string;
  readonly location: string | null;
  readonly stage: string | null;
}

/** 一个单号在 asOf 时的轨迹 */
export type TrackingFact = {
  readonly number: string;
  readonly carrier: string | null;
} & (
  | { readonly state: 'not_tracked' }
  | { readonly state: 'querying' }
  | {
      readonly state: 'unavailable';
      readonly reason: 'connection_abnormal' | 'not_configured' | 'rejected';
      /** 最近一次取回轨迹的时刻（没取回过为 null） */
      readonly lastQueriedAt: string | null;
    }
  | {
      readonly state: 'available';
      /** 最近一次取回轨迹的时刻（事实芯片「17TRACK · 09-10 15:58 查询」） */
      readonly queriedAt: string;
      /** asOf 时最后一条事件的阶段（17TRACK 的事件阶段；还没有事件为 null） */
      readonly stage: string | null;
      /** asOf 时已签收的签收时刻 */
      readonly deliveredAt: string | null;
      /** asOf 及之前的事件（从旧到新） */
      readonly events: readonly TrackingEventFact[];
      /** 承运商预计送达（17TRACK，当前所知） */
      readonly carrierEstimate: { readonly from: string | null; readonly to: string | null } | null;
    }
);

/** 订单在 asOf 时的样子 */
export interface OrderFactsOrder {
  readonly storeId: string;
  readonly platform: Platform;
  readonly platformOrderId: string;
  /** 订单在工单上的写法（亚马逊为订单号，Shopify 为订单名） */
  readonly number: string;
  readonly placedAt: string;
  readonly status: string;
  readonly financialStatus: string | null;
  readonly cancelledAt: string | null;
  readonly lineItems: readonly MirroredLineItem[];
  readonly total: { readonly amount: string; readonly currency: Currency } | null;
  readonly customerEmail: string | null;
  readonly shipCountry: string | null;
  readonly shipAddress: MirroredAddress | null;
  readonly tracking: readonly MirroredTracking[];
  readonly fulfillmentChannel: FulfillmentChannel | null;
}

export interface OrderFacts {
  readonly asOf: string;
  /** 镜像最近一次写入（事实芯片「平台镜像 10:12」） */
  readonly mirroredAt: string;
  readonly order: OrderFactsOrder;
  readonly fulfillments: readonly FulfillmentFact[];
  readonly refunds: readonly RefundFact[];
  readonly cancellation: CancellationFact | null;
  readonly addressChanges: readonly AddressChangeFact[];
  /** 预计送达：两个都给、标明来源（协调者 Q2） */
  readonly expectedDelivery: {
    /** 平台承诺送达（亚马逊 deliverBy 的最晚时刻；Shopify 没有） */
    readonly platform: { readonly by: string } | null;
    /** 承运商预计送达（17TRACK；按订单上第一个有预计的单号） */
    readonly carrier: {
      readonly number: string;
      readonly from: string | null;
      readonly to: string | null;
    } | null;
  };
  readonly tracking: readonly TrackingFact[];
}

export type OrderFactsResult =
  | { readonly status: 'ok'; readonly facts: OrderFacts }
  | {
      readonly status: 'unrecoverable';
      readonly reason: UnrecoverableReason;
      /** 给人看的原因（调用记录与依据行） */
      readonly detail: string;
    };

/** 取事实要的：库、此刻（17TRACK 的连接状态按此刻判）与外部客户端（17TRACK 配没配置） */
export interface OrderFactsDeps {
  readonly db: DbExecutor;
  readonly clients: IntegrationClients;
  readonly now: Date;
}

/** 要取哪笔订单：店铺（id 与平台）与订单名或平台订单号 */
export interface OrderFactsRef {
  readonly store: Pick<OrderStore, 'id' | 'platform'>;
  readonly ref: OrderRef;
  /** 店铺范围（系统流程用 SYSTEM_STORE_SCOPE，默认） */
  readonly scope?: StoreScope;
}

type EventRow = typeof platformOrderEvent.$inferSelect;

interface State {
  status: string;
  financialStatus: string | null;
  cancelledAt: string | null;
  shipAddress: MirroredAddress | null;
  shipCountry: string | null;
  tracking: MirroredTracking[];
}

/** 把一条历史撤回（前值写回） */
function undo(state: State, event: EventRow): void {
  const c = event.detail.changes;
  if (c.status) state.status = c.status.from;
  if (c.financialStatus) state.financialStatus = c.financialStatus.from;
  if (c.cancelledAt) state.cancelledAt = c.cancelledAt.from;
  if (c.shipAddress) state.shipAddress = c.shipAddress.from;
  if (c.shipCountry) state.shipCountry = c.shipCountry.from;
  if (c.tracking) state.tracking = [...c.tracking.from];
}

const iso = (at: Date) => at.toISOString();

const CANCELLED_STATUSES = new Set(['CANCELLED', 'CANCELED']);

/** 按版本时间记的履约：这一版新增的单号 */
function addedTracking(event: EventRow): MirroredTracking[] {
  if (event.detail.tracking) return [...event.detail.tracking];
  const change = event.detail.changes.tracking;
  if (!change) return [];
  const before = new Set(change.from.map((t) => t.number));
  return change.to.filter((t) => !before.has(t.number));
}

async function trackingFacts(
  deps: OrderFactsDeps,
  order: { readonly tracking: readonly MirroredTracking[] },
  asOf: Date,
): Promise<{ facts: TrackingFact[]; rows: Map<string, TrackingRow> }> {
  const numbers = trackingNumbersOf(order);
  const rows = await trackingRows(deps.db, numbers);
  if (numbers.length === 0) return { facts: [], rows };
  const configured = deps.clients.configured('track17');
  const abnormal =
    configured && (await connectionStatus(deps.db, TRACK17_CONNECTION, deps.now)) === 'abnormal';
  const registeredIds = [...rows.values()]
    .filter((row) => row.registration === 'registered' && row.lastQueriedAt)
    .map((row) => row.id);
  const events = await trackingEventsUntil(deps.db, registeredIds, asOf);
  const facts = numbers.map((number): TrackingFact => {
    const carrier = order.tracking.find((t) => t.number?.trim() === number)?.company ?? null;
    const row = rows.get(number);
    const base = { number, carrier: row?.carrier ?? carrier };
    const lastQueriedAt = row?.lastQueriedAt ?? null;
    if (!configured) {
      return {
        ...base,
        state: 'unavailable',
        reason: 'not_configured',
        lastQueriedAt: lastQueriedAt && iso(lastQueriedAt),
      };
    }
    if (!row) return { ...base, state: 'not_tracked' };
    if (row.registration === 'rejected') {
      return { ...base, state: 'unavailable', reason: 'rejected', lastQueriedAt: null };
    }
    // E-33：17TRACK 连接异常，且 asOf 之后没再查成过（asOf 时的轨迹可能不完整）
    if (abnormal && (!lastQueriedAt || lastQueriedAt < asOf)) {
      return {
        ...base,
        state: 'unavailable',
        reason: 'connection_abnormal',
        lastQueriedAt: lastQueriedAt && iso(lastQueriedAt),
      };
    }
    if (!trackingFetched(row) || !lastQueriedAt) return { ...base, state: 'querying' };
    const mine = events.filter((event) => event.trackingId === row.id);
    const last = mine.at(-1) ?? null;
    const deliveredAt = row.deliveredAt && row.deliveredAt <= asOf ? iso(row.deliveredAt) : null;
    return {
      ...base,
      state: 'available',
      queriedAt: iso(lastQueriedAt),
      stage: deliveredAt ? 'Delivered' : (last?.stage ?? null),
      deliveredAt,
      events: mine.map((event) => ({
        id: event.id,
        at: iso(event.at),
        description: event.description,
        location: event.location,
        stage: event.stage,
      })),
      carrierEstimate:
        row.estimatedDeliveryFrom || row.estimatedDeliveryTo
          ? {
              from: row.estimatedDeliveryFrom && iso(row.estimatedDeliveryFrom),
              to: row.estimatedDeliveryTo && iso(row.estimatedDeliveryTo),
            }
          : null,
    };
  });
  return { facts, rows };
}

/** 订单在 asOf 时的事实；截不出的返回 unrecoverable（见文件头） */
export async function getOrderFacts(
  deps: OrderFactsDeps,
  target: OrderFactsRef,
  options: { readonly asOf: Date },
): Promise<OrderFactsResult> {
  const asOf = options.asOf;
  const order = await findMirroredOrder(
    deps.db,
    target.scope ?? SYSTEM_STORE_SCOPE,
    target.store,
    target.ref,
  );
  if (!order) {
    return { status: 'unrecoverable', reason: 'not_mirrored', detail: '订单镜像里没有这笔订单' };
  }
  return factsOf(deps, order, asOf);
}

/** 已取到镜像的订单在 asOf 时的事实 */
export async function factsOf(
  deps: OrderFactsDeps,
  order: MirroredOrder,
  asOf: Date,
): Promise<OrderFactsResult> {
  if (asOf < order.placedAt) {
    return {
      status: 'unrecoverable',
      reason: 'not_placed',
      detail: `${iso(asOf)} 时订单还没下（下单 ${iso(order.placedAt)}）`,
    };
  }
  if (asOf < order.historySince) {
    return {
      status: 'unrecoverable',
      reason: 'history_missing',
      detail: `订单历史从 ${iso(order.historySince)} 起才完整，截不到 ${iso(asOf)}`,
    };
  }
  const events = await deps.db
    .select()
    .from(platformOrderEvent)
    .where(
      and(
        eq(platformOrderEvent.storeId, order.storeId),
        eq(platformOrderEvent.platformOrderId, order.platformOrderId),
      ),
    )
    .orderBy(
      asc(platformOrderEvent.occurredAt),
      asc(platformOrderEvent.recordedAt),
      asc(platformOrderEvent.id),
    );
  const state: State = {
    status: order.status,
    financialStatus: order.financialStatus,
    cancelledAt: order.cancelledAt && iso(order.cancelledAt),
    shipAddress: order.shipAddress,
    shipCountry: order.shipCountry,
    tracking: [...order.tracking],
  };
  for (const event of [...events].reverse()) {
    if (event.occurredAt > asOf) undo(state, event);
  }
  const past = events.filter((event) => event.occurredAt <= asOf);
  const base = (event: EventRow) => ({
    id: event.id,
    at: iso(event.occurredAt),
    timeSource: event.timeSource,
  });

  // asOf 时已取消（Shopify 有 cancelledAt，亚马逊为状态 CANCELLED）才列取消
  const cancelledAsOf =
    state.cancelledAt !== null || CANCELLED_STATUSES.has(state.status.toUpperCase());
  const lastCancellation = past.filter((event) => event.kind === 'cancellation').at(-1);

  const { facts: tracking, rows } = await trackingFacts(deps, state, asOf);
  const estimated = trackingNumbersOf(state)
    .map((number) => rows.get(number))
    .find((row) => row && (row.estimatedDeliveryFrom || row.estimatedDeliveryTo));
  return {
    status: 'ok',
    facts: {
      asOf: iso(asOf),
      mirroredAt: iso(order.syncedAt),
      order: {
        storeId: order.storeId,
        platform: order.platform,
        platformOrderId: order.platformOrderId,
        number: orderNumberOf(order),
        placedAt: iso(order.placedAt),
        status: state.status,
        financialStatus: state.financialStatus,
        cancelledAt: state.cancelledAt,
        lineItems: order.lineItems,
        total: order.total,
        customerEmail: order.customerEmail,
        shipCountry: state.shipCountry,
        shipAddress: state.shipAddress,
        tracking: state.tracking,
        fulfillmentChannel: order.fulfillmentChannel,
      },
      fulfillments: past
        .filter((event) => event.kind === 'fulfillment')
        .map((event) => ({
          ...base(event),
          tracking: addedTracking(event),
          status: event.detail.changes.status ?? null,
        })),
      refunds: past
        .filter((event) => event.kind === 'refund')
        .map((event) => ({
          ...base(event),
          amount: event.detail.amount ?? null,
          financialStatus: event.detail.changes.financialStatus ?? null,
        })),
      cancellation: cancelledAsOf && lastCancellation ? base(lastCancellation) : null,
      addressChanges: past
        .filter((event) => event.kind === 'address_change')
        .map((event) => ({
          ...base(event),
          from: event.detail.changes.shipAddress?.from ?? null,
          to: event.detail.changes.shipAddress?.to ?? null,
        })),
      expectedDelivery: {
        platform: order.promisedDeliveryBy ? { by: iso(order.promisedDeliveryBy) } : null,
        carrier: estimated
          ? {
              number: estimated.number,
              from: estimated.estimatedDeliveryFrom && iso(estimated.estimatedDeliveryFrom),
              to: estimated.estimatedDeliveryTo && iso(estimated.estimatedDeliveryTo),
            }
          : null,
      },
      tracking,
    },
  };
}

/**
 * 写动作前把订单名解析成平台订单号（规格 3.4 resolvePlatformOrderId）：先查镜像，镜像没有按订单名去平台补拉（findOrder）；
 * 平台上也没有为 null。系统操作的店铺范围
 */
export async function resolvePlatformOrderId(
  runtime: Runtime,
  clients: IntegrationClients,
  store: OrderStore,
  orderName: string,
): Promise<string | null> {
  const order = await findOrder(runtime, clients, SYSTEM_STORE_SCOPE, store, { name: orderName });
  return order?.platformOrderId ?? null;
}

/** 业务日期（北京时间）相差几天：a 晚于 b 为正 */
export function businessDaysBetween(a: Date, b: Date): number {
  return Math.round(
    (startOfBusinessDate(businessDate(a)).getTime() -
      startOfBusinessDate(businessDate(b)).getTime()) /
      86_400_000,
  );
}
