import { businessDateTime } from '@forcome/calendar';
import type {
  DraftFact,
  DraftNeed,
  MissingBasis,
  MissingBasisReason,
  Platform,
} from '@forcome/contracts';
import type { OrderFacts, TrackingFact } from '../order';
import type { ActionPreconditionFacts } from './intent-flow';
import { logisticsOverride } from './triage-decide';
import type { DateValue, TextValues } from './draft-values';

/*
 * 事实段（规格 4.3：事实编号 F1、F2… 由代码生成，带来源、对象 id 与时间戳；合并期待办 21）：订单事实（order.getOrderFacts，asOf =
 * 来信到达时刻）逐项写成一条事实——订单、每次履约、每笔退款、取消、改地址、每个取到轨迹的运单、平台承诺送达。
 * - 每条事实同时带代码取的可比对的值（订单号、运单号、金额、日期；日期按工单站点时区的当地日期），依据核对用（draft-basis.ts）；
 * - 地址里的电话不给模型（所有渠道都不写电话号码）；地址、商品名这类平台与客户能控制的文字随整个事实段进不可信段（untrusted_json）；
 * - 取不到的不编成事实，记成标黄的依据项（I30 ②、E-14、E-33）：没有关联订单、订单截不出、轨迹暂不可用或查询中；
 * - 补查（③f）取到的另起编号接着排，标「补查」（R-AI-02）。
 */

/** 事实段里的一条（契约 DraftFact）加上可比对的值 */
export interface FactEntry extends DraftFact {
  readonly values: TextValues;
}

/** 一个时刻在站点时区的当地日期 */
function localDate(at: string | Date, timeZone: string): DateValue {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(at));
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((p) => p.type === type)!.value);
  return { year: part('year'), month: part('month'), day: part('day') };
}

const dateText = (d: DateValue) =>
  `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`;

/** 界面统一北京时间：芯片里的「10:12」「09-05」 */
const clock = (at: string) => businessDateTime(new Date(at)).slice(11, 16);
const monthDay = (at: string) => businessDateTime(new Date(at)).slice(5, 10);

const values = (partial: Partial<TextValues>): TextValues => ({
  orderNumbers: partial.orderNumbers ?? [],
  trackingNumbers: partial.trackingNumbers ?? [],
  amounts: partial.amounts ?? [],
  dates: partial.dates ?? [],
});

function addressText(address: OrderFacts['order']['shipAddress']): string {
  if (!address) return '';
  return [
    address.address1,
    address.address2,
    address.city,
    address.province,
    address.zip,
    address.country,
  ]
    .filter((part): part is string => Boolean(part && part.trim()))
    .join(', ');
}

function trackingFact(
  tracking: Extract<TrackingFact, { state: 'available' }>,
  timeZone: string,
  asOf: Date,
): { text: string; chip: string; at: string | null; dates: DateValue[] } {
  const carrier = tracking.carrier ?? '承运商';
  const last = tracking.events.at(-1) ?? null;
  const dates: DateValue[] = [];
  const parts = [`物流 ${tracking.number}（${carrier}）`];
  if (last) {
    const d = localDate(last.at, timeZone);
    dates.push(d);
    parts.push(
      `最后一条轨迹 ${dateText(d)}${last.location ? ` ${last.location}` : ''}「${last.description}」`,
    );
  } else parts.push('还没有轨迹事件');
  let chip: string;
  if (tracking.deliveredAt) {
    const d = localDate(tracking.deliveredAt, timeZone);
    dates.push(d);
    parts.push(`已签收 ${dateText(d)}`);
    chip = `物流 · ${carrier} ${monthDay(tracking.deliveredAt)} 签收`;
  } else if (last) {
    const days = Math.floor((asOf.getTime() - new Date(last.at).getTime()) / 86_400_000);
    chip =
      days >= 2
        ? `物流 · ${carrier} ${monthDay(last.at)} 起无扫描`
        : `物流 · ${carrier} ${monthDay(last.at)} 有扫描`;
  } else chip = `物流 · ${carrier} 暂无轨迹`;
  const estimate = tracking.carrierEstimate;
  if (estimate && (estimate.from || estimate.to)) {
    const range = [estimate.from, estimate.to].filter((x): x is string => Boolean(x));
    const ds = range.map((x) => localDate(x, timeZone));
    dates.push(...ds);
    parts.push(`承运商预计送达 ${ds.map(dateText).join(' 至 ')}`);
  }
  return { text: parts.join('；'), chip, at: last?.at ?? tracking.queriedAt, dates };
}

export interface BuiltFacts {
  readonly facts: readonly FactEntry[];
  /** 前置条件判断要的（intent-flow.ts） */
  readonly preconditions: ActionPreconditionFacts;
  /** 物流这一项取到没有：取到、取不到（原因），或订单上还没有运单（没有要查的，按取到算） */
  readonly tracking:
    { readonly obtained: true } | { readonly obtained: false; readonly reason: MissingBasisReason };
}

/**
 * 订单事实写成事实段（见文件头）；from 为起始编号（补查的接着排）。facts 为 null 时只给前置条件（没有订单）
 */
export function buildFacts(
  facts: OrderFacts,
  options: {
    readonly timeZone: string;
    readonly from?: number;
    readonly supplementary?: boolean;
    readonly reportsNotReceived?: boolean;
  },
): BuiltFacts {
  const { timeZone } = options;
  const supplementary = options.supplementary ?? false;
  const asOf = new Date(facts.asOf);
  const entries: FactEntry[] = [];
  const next = () => `F${(options.from ?? 1) + entries.length}`;
  const push = (entry: Omit<FactEntry, 'id' | 'supplementary'>) =>
    entries.push({ id: next(), supplementary, ...entry });
  const { order } = facts;

  const placed = localDate(order.placedAt, timeZone);
  const total = order.total ? Number(order.total.amount) : null;
  const items = order.lineItems.map((item) => `${item.title} ×${item.quantity}`).join('、');
  // 订单上的运单（亚马逊自发货没有履约记录，运单号只在订单上；轨迹取不到时模型也要知道单号，好写「先查件」）
  const orderTracking = order.tracking.flatMap((t) => (t.number ? [t] : []));
  push({
    source: 'order',
    objectId: order.number,
    at: facts.mirroredAt,
    chip: `订单 ${order.number} · 平台镜像 ${clock(facts.mirroredAt)}`,
    text: [
      `订单 ${order.number}：${dateText(placed)} 下单`,
      `状态 ${order.status}`,
      order.financialStatus ? `付款状态 ${order.financialStatus}` : null,
      order.total ? `金额 ${order.total.amount} ${order.total.currency}` : '金额未知',
      items ? `商品 ${items}` : null,
      order.fulfillmentChannel ? `履约方式 ${order.fulfillmentChannel}` : null,
      orderTracking.length > 0
        ? `运单 ${orderTracking.map((t) => `${t.number}${t.company ? `（${t.company}）` : ''}`).join('、')}`
        : null,
      order.shipAddress ? `收货地址 ${addressText(order.shipAddress)}` : null,
    ]
      .filter(Boolean)
      .join('；'),
    values: values({
      orderNumbers: [...new Set([order.number, order.platformOrderId])],
      trackingNumbers: orderTracking.map((t) => t.number!),
      amounts: total === null ? [] : [total],
      dates: [placed],
    }),
  });

  for (const fulfillment of facts.fulfillments) {
    const d = localDate(fulfillment.at, timeZone);
    const numbers = fulfillment.tracking.flatMap((t) => (t.number ? [t.number] : []));
    const carriers = fulfillment.tracking.map(
      (t) => `${t.number ?? ''}${t.company ? `（${t.company}）` : ''}`,
    );
    push({
      source: 'fulfillment',
      objectId: fulfillment.id,
      at: fulfillment.at,
      chip: `履约 · ${monthDay(fulfillment.at)} 发货`,
      text: `履约：${dateText(d)} 发货${carriers.length > 0 ? `，单号 ${carriers.join('、')}` : ''}${fulfillment.status ? `，履约状态 ${fulfillment.status.to}` : ''}`,
      values: values({ trackingNumbers: numbers, dates: [d] }),
    });
  }

  for (const refund of facts.refunds) {
    const d = localDate(refund.at, timeZone);
    push({
      source: 'refund',
      objectId: refund.id,
      at: refund.at,
      chip: `退款 · ${monthDay(refund.at)}`,
      text: `退款：${dateText(d)}${refund.amount ? `，金额 ${refund.amount.amount} ${refund.amount.currency}` : ''}${refund.financialStatus?.to ? `，付款状态改为 ${refund.financialStatus.to}` : ''}`,
      values: values({ amounts: refund.amount ? [Number(refund.amount.amount)] : [], dates: [d] }),
    });
  }

  if (facts.cancellation) {
    const d = localDate(facts.cancellation.at, timeZone);
    push({
      source: 'cancellation',
      objectId: facts.cancellation.id,
      at: facts.cancellation.at,
      chip: `取消 · ${monthDay(facts.cancellation.at)}`,
      text: `订单已于 ${dateText(d)} 取消`,
      values: values({ dates: [d] }),
    });
  }

  for (const change of facts.addressChanges) {
    const d = localDate(change.at, timeZone);
    push({
      source: 'address_change',
      objectId: change.id,
      at: change.at,
      chip: `改地址 · ${monthDay(change.at)}`,
      text: `${dateText(d)} 收货地址改为 ${addressText(change.to)}`,
      values: values({ dates: [d] }),
    });
  }

  const available = facts.tracking.filter(
    (t): t is Extract<TrackingFact, { state: 'available' }> => t.state === 'available',
  );
  for (const tracking of available) {
    const built = trackingFact(tracking, timeZone, asOf);
    push({
      source: 'tracking',
      objectId: tracking.number,
      at: built.at,
      chip: built.chip,
      text: built.text,
      values: values({ trackingNumbers: [tracking.number], dates: built.dates }),
    });
  }

  const promised = facts.expectedDelivery.platform;
  if (promised) {
    const d = localDate(promised.by, timeZone);
    push({
      source: 'expected_delivery',
      objectId: order.number,
      at: promised.by,
      chip: `平台承诺送达 · ${monthDay(promised.by)} 前`,
      text: `平台承诺送达：${dateText(d)} 前`,
      values: values({ dates: [d] }),
    });
  }

  const trackingNumbers = [
    ...new Set([
      ...order.tracking.flatMap((t) => (t.number ? [t.number] : [])),
      ...facts.tracking.map((t) => t.number),
    ]),
  ];
  const override = logisticsOverride(facts, options.reportsNotReceived ?? false);
  const delivered = available.length > 0 && available.every((t) => t.deliveredAt !== null);
  const tracking: BuiltFacts['tracking'] =
    facts.tracking.length === 0 || available.length > 0
      ? { obtained: true }
      : {
          obtained: false,
          reason: facts.tracking.some((t) => t.state === 'querying')
            ? 'tracking_querying'
            : 'tracking_unavailable',
        };
  return {
    facts: entries,
    tracking,
    preconditions: {
      platform: platformOf(facts),
      orderKnown: true,
      orderTotal: total,
      trackingNumbers,
      shipped: facts.fulfillments.length > 0 || trackingNumbers.length > 0,
      delivered,
      stalledOrLate: override === 'unknown' ? null : override !== null,
    },
  };
}

function platformOf(facts: OrderFacts): Platform {
  return facts.order.platform;
}

/** 没有订单时的前置条件（E-14：依赖订单的动作一律不成立） */
export function noOrderPreconditions(platform: Platform): ActionPreconditionFacts {
  return {
    platform,
    orderKnown: false,
    orderTotal: null,
    trackingNumbers: [],
    shipped: false,
    delivered: false,
    stalledOrLate: null,
  };
}

/**
 * 依据齐全度的分子分母与标黄项（R-SD-05、I30 ②）：需要的信息逐项看取没取到；没取到的记原因
 */
export function basisCompleteness(
  needs: readonly DraftNeed[],
  obtained: {
    readonly order:
      { readonly ok: true } | { readonly ok: false; readonly reason: MissingBasisReason };
    readonly tracking: BuiltFacts['tracking'] | null;
    readonly knowledge: number;
  },
): { readonly ratio: number; readonly missing: MissingBasis[] } {
  if (needs.length === 0) return { ratio: 1, missing: [] };
  const missing: MissingBasis[] = [];
  for (const need of needs) {
    if (need === 'order' && !obtained.order.ok)
      missing.push({ need, reason: obtained.order.reason });
    if (need === 'tracking') {
      // 没有订单就没有运单：原因同订单那一项（依据行只标「未关联订单」，E-14）
      if (!obtained.order.ok) missing.push({ need, reason: obtained.order.reason });
      else if (obtained.tracking && !obtained.tracking.obtained) {
        missing.push({ need, reason: obtained.tracking.reason });
      }
    }
    if (need === 'knowledge' && obtained.knowledge === 0) {
      missing.push({ need, reason: 'no_knowledge' });
    }
  }
  return { ratio: (needs.length - missing.length) / needs.length, missing };
}
