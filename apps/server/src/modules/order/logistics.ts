import type { OrderLogistics } from '@forcome/contracts';
import { connectionStatus, TRACK17_CONNECTION } from '../integration';
import type { DbExecutor } from '../core';
import { businessDaysBetween } from './facts';
import type { MirroredOrder } from './mirror';
import { trackingFetched, trackingNumbersOf, trackingRows, type TrackingRow } from './tracking';

/*
 * 订单卡的物流（P01、P03 右栏订单卡，原型 Main「最后扫描」「预计送达」「超预计送达」、TicketEscalated「MX$889.00 · 08-27 签收」，第 17 张）：
 * - 轨迹：订单上的单号里取第一个有运单行的（一般只有一个）；没有单号或都没注册为 null（不显示物流行）。待注册或注册了还没取回为「查询中」；
 *   17TRACK 连接异常为「暂不可用」（E-33，卡上写「轨迹暂不可用」，原型没画，写法见 docs/agents/prototype.md）；其余给最后一条事件与签收时刻；
 * - 预计送达（协调者 Q2）：平台承诺送达优先（亚马逊 deliverBy），没有再取 17TRACK 的承运商预计送达（止，没有取起）；都没有为 null；
 * - 超预计送达：轨迹可用、还没签收，且业务日期（北京时间）已过预计送达那天——超了几天。轨迹不可用或查询中不判。
 */

function rowOf(order: MirroredOrder, rows: Map<string, TrackingRow>): TrackingRow | null {
  for (const number of trackingNumbersOf(order)) {
    const row = rows.get(number);
    if (row) return row;
  }
  return null;
}

/** 一笔订单在订单卡上的物流 */
export async function orderLogistics(
  db: DbExecutor,
  order: MirroredOrder,
  now: Date,
): Promise<OrderLogistics> {
  const row = rowOf(order, await trackingRows(db, trackingNumbersOf(order)));
  const carrierEstimate = row?.estimatedDeliveryTo ?? row?.estimatedDeliveryFrom ?? null;
  const expected = order.promisedDeliveryBy
    ? { at: order.promisedDeliveryBy.toISOString(), source: 'platform' as const }
    : carrierEstimate
      ? { at: carrierEstimate.toISOString(), source: 'carrier' as const }
      : null;
  if (!row || row.registration === 'rejected') {
    return {
      tracking: null,
      lastScan: null,
      deliveredAt: null,
      expectedDelivery: expected,
      overdueDays: null,
    };
  }
  const abnormal = (await connectionStatus(db, TRACK17_CONNECTION, now)) === 'abnormal';
  if (abnormal) {
    return {
      tracking: 'unavailable',
      lastScan: null,
      deliveredAt: null,
      expectedDelivery: expected,
      overdueDays: null,
    };
  }
  if (!trackingFetched(row)) {
    return {
      tracking: 'querying',
      lastScan: null,
      deliveredAt: null,
      expectedDelivery: expected,
      overdueDays: null,
    };
  }
  const overdue =
    !row.deliveredAt && expected ? businessDaysBetween(now, new Date(expected.at)) : 0;
  return {
    tracking: 'available',
    lastScan: row.lastEventAt
      ? { at: row.lastEventAt.toISOString(), location: row.lastEventLocation }
      : null,
    deliveredAt: row.deliveredAt?.toISOString() ?? null,
    expectedDelivery: expected,
    overdueDays: overdue > 0 ? overdue : null,
  };
}
