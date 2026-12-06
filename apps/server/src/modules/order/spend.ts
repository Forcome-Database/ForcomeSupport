import { businessDate } from '@forcome/calendar';
import { usdOf } from '@forcome/contracts';
import Big from 'big.js';
import { and, eq, inArray, or, type SQL } from 'drizzle-orm';
import { exchangeRateOn, type DbExecutor } from '../core';
import { platformOrder } from './schema';

/*
 * 订单金额与客户累计消费（规格 4.1 ②「订单金额与客户累计消费（订单镜像读时汇总，3.6 客户档案）」；合并期待办 16，高价值信号用）：
 * - 只读镜像，不去平台补拉（计算 ① 不碰适配器）；美元按下单那天（北京时间）的汇率折（core 的 exchangeRateOn，同 R-FL-06 取不晚于
 *   那天的最近一天），USD 原样。
 * - 本单：工单关联的那一笔（店铺 + 订单号：亚马逊为平台订单号，Shopify 为订单名），取消了也照订单金额算。
 * - 累计：客户名下各工单关联的订单，加上客户渠道身份（邮箱）在镜像里的订单（Shopify 有客户邮箱，亚马逊没有），去重、不含已取消的。
 * - 金额还没有的订单（亚马逊待付款）不计；有订单折不成美元（缺汇率）时累计记为读不到（unavailable），本单折不成时本单为空。
 * P06 客户档案的累计消费页面随第 42 张，同一口径。
 */

export interface OrderSpendQuery {
  /** 本单：工单关联的订单；没关联为空 */
  readonly order: { readonly storeId: string; readonly orderNumber: string } | null;
  /** 客户名下各工单关联的订单 */
  readonly orders: readonly { readonly storeId: string; readonly orderNumber: string }[];
  /** 客户的渠道身份（邮箱，小写） */
  readonly emails: readonly string[];
}

export interface OrderSpend {
  /** 本单金额（美元，两位小数）；没关联、镜像里没有、金额还没有或折不成美元为空 */
  readonly orderUsd: string | null;
  /** 累计消费（美元，两位小数）；没有订单为 0.00，读不到为空 */
  readonly lifetimeUsd: string | null;
  /** 有订单折不成美元（缺汇率） */
  readonly unavailable: boolean;
}

type Row = Pick<
  typeof platformOrder.$inferSelect,
  | 'id'
  | 'storeId'
  | 'platformOrderId'
  | 'name'
  | 'totalAmount'
  | 'totalCurrency'
  | 'cancelledAt'
  | 'placedAt'
>;

const numberCondition = (ref: { readonly storeId: string; readonly orderNumber: string }) =>
  and(
    eq(platformOrder.storeId, ref.storeId),
    or(eq(platformOrder.platformOrderId, ref.orderNumber), eq(platformOrder.name, ref.orderNumber)),
  );

/** 一笔订单的美元金额：金额还没有为 null，缺汇率为 undefined */
async function usdOfOrder(db: DbExecutor, row: Row): Promise<string | null | undefined> {
  if (row.totalAmount === null || row.totalCurrency === null) return null;
  const currency = row.totalCurrency;
  if (currency === 'USD') return new Big(row.totalAmount).toFixed(2);
  const rate = await exchangeRateOn(db, currency, businessDate(row.placedAt));
  return rate ? usdOf(row.totalAmount, rate.rate) : undefined;
}

export async function customerSpend(db: DbExecutor, query: OrderSpendQuery): Promise<OrderSpend> {
  const refs = [...query.orders, ...(query.order ? [query.order] : [])];
  const conditions: SQL[] = refs.map((ref) => numberCondition(ref)!);
  if (query.emails.length > 0) {
    conditions.push(inArray(platformOrder.customerEmail, [...query.emails]));
  }
  if (conditions.length === 0) return { orderUsd: null, lifetimeUsd: '0.00', unavailable: false };
  const rows: Row[] = await db
    .select({
      id: platformOrder.id,
      storeId: platformOrder.storeId,
      platformOrderId: platformOrder.platformOrderId,
      name: platformOrder.name,
      totalAmount: platformOrder.totalAmount,
      totalCurrency: platformOrder.totalCurrency,
      cancelledAt: platformOrder.cancelledAt,
      placedAt: platformOrder.placedAt,
    })
    .from(platformOrder)
    .where(or(...conditions));

  const isOrder = (row: Row) =>
    query.order !== null &&
    row.storeId === query.order.storeId &&
    (row.platformOrderId === query.order.orderNumber || row.name === query.order.orderNumber);

  let orderUsd: string | null = null;
  let lifetime = new Big(0);
  let unavailable = false;
  for (const row of rows) {
    const usd = await usdOfOrder(db, row);
    if (isOrder(row) && usd) orderUsd = usd;
    if (row.cancelledAt !== null || usd === null) continue;
    if (usd === undefined) {
      unavailable = true;
      continue;
    }
    lifetime = lifetime.plus(usd);
  }
  return {
    orderUsd,
    lifetimeUsd: unavailable ? null : lifetime.toFixed(2),
    unavailable,
  };
}
