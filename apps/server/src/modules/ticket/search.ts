import { businessDate } from '@forcome/calendar';
import {
  SEARCH_GROUP_LIMIT,
  type CustomerSearchHit,
  type OrderSearchHit,
  type SearchGroupHits,
  type TicketSearchField,
  type TicketSearchHit,
} from '@forcome/contracts';
import { and, count, desc, eq, ilike, isNotNull, or, sql, type SQL } from 'drizzle-orm';
import { containsPattern, storeScopeCondition, type DbExecutor, type StoreScope } from '../core';
import { customer, customerIdentity, ticket } from './schema';

/*
 * 顶栏全局搜索的工单三组（PRD 4.1、G10 ⑦，待办 05）与 P04 按搜索过滤的条件：只在店铺范围内（顶栏店铺范围已由调用方收窄）。
 * 工单号组每条一张工单；订单号组每条一个订单（同一订单号只出一条）；客户组每条一个客户（协调者 2026-12-05）。
 * 「查看全部」进 P04 按该组的字段包含过滤（ticketSearchCondition，不跨字段），最近来信带「自定义：since 至今天」，一张不漏。
 */

/** P04 与全局搜索共用的条件：工单的某个字段包含搜索词（不分大小写，% _ \ 按字面）；不给字段时三个字段任一包含 */
export function ticketSearchCondition(field: TicketSearchField | undefined, term: string): SQL {
  const pattern = containsPattern(term);
  const byField: Record<TicketSearchField, () => SQL | undefined> = {
    number: () => ilike(ticket.number, pattern),
    order: () => and(isNotNull(ticket.orderNumber), ilike(ticket.orderNumber, pattern)),
    // 客户名或任一渠道身份地址
    customer: () =>
      sql`(EXISTS (SELECT 1 FROM ${customer} WHERE ${customer.id} = ${ticket.customerId} AND ${customer.name} ILIKE ${pattern})
        OR EXISTS (SELECT 1 FROM ${customerIdentity} WHERE ${customerIdentity.customerId} = ${ticket.customerId}
          AND ${customerIdentity.address} ILIKE ${pattern}))`,
  };
  const condition = field
    ? byField[field]()
    : or(byField.number(), byField.order(), byField.customer());
  if (!condition) throw new Error('搜索条件为空');
  return condition;
}

/** 范围内、某字段包含搜索词的工单 */
function matching(scope: StoreScope, field: TicketSearchField, term: string): SQL | undefined {
  return and(storeScopeCondition(scope, ticket.storeId), ticketSearchCondition(field, term));
}

/** 北京时间的日期；没有为 null */
function dayOf(at: Date | null): string | null {
  return at === null ? null : businessDate(at);
}

/** 最早的「最近来信」（聚合用） */
const earliestInbound = sql<Date | null>`min(${ticket.lastInboundAt})`.mapWith(
  ticket.lastInboundAt,
);

/** 工单号组：每条一张工单，按最近来信倒序 */
async function ticketGroup(
  db: DbExecutor,
  scope: StoreScope,
  term: string,
): Promise<SearchGroupHits<TicketSearchHit>> {
  const where = matching(scope, 'number', term);
  const [totals] = await db
    .select({ total: count(), since: earliestInbound })
    .from(ticket)
    .where(where);
  const total = totals?.total ?? 0;
  if (total === 0) return { total: 0, since: null, hits: [] };
  const hits = await db
    .select({ number: ticket.number, customer: customer.name, status: ticket.status })
    .from(ticket)
    .innerJoin(customer, eq(customer.id, ticket.customerId))
    .where(where)
    .orderBy(desc(ticket.lastInboundAt), desc(ticket.number))
    .limit(SEARCH_GROUP_LIMIT);
  return { total, since: dayOf(totals?.since ?? null), hits };
}

/** 订单号组：每条一个订单（同一订单号只出一条），写最近一张工单的客户与范围内的工单数，按最近来信倒序 */
async function orderGroup(
  db: DbExecutor,
  scope: StoreScope,
  term: string,
): Promise<SearchGroupHits<OrderSearchHit>> {
  const where = matching(scope, 'order', term);
  const [totals] = await db
    .select({
      total: sql<number>`count(DISTINCT ${ticket.orderNumber})::int`,
      since: earliestInbound,
    })
    .from(ticket)
    .where(where);
  const total = totals?.total ?? 0;
  if (total === 0) return { total: 0, since: null, hits: [] };
  const latest = sql<Date>`max(${ticket.lastInboundAt})`;
  const orders = await db
    .select({
      orderNumber: sql<string>`${ticket.orderNumber}`,
      tickets: count(),
      since: earliestInbound,
      // 最近一张工单的客户名
      customer: sql<string>`(array_agg(${customer.name} ORDER BY ${ticket.lastInboundAt} DESC, ${ticket.number} DESC))[1]`,
    })
    .from(ticket)
    .innerJoin(customer, eq(customer.id, ticket.customerId))
    .where(where)
    .groupBy(ticket.orderNumber)
    .orderBy(desc(latest), desc(ticket.orderNumber))
    .limit(SEARCH_GROUP_LIMIT);
  return {
    total,
    since: dayOf(totals?.since ?? null),
    hits: orders.map((row) => ({
      orderNumber: row.orderNumber,
      customer: row.customer,
      tickets: row.tickets,
      since: dayOf(row.since) ?? '',
    })),
  };
}

/** 客户组：每条一个客户（范围内有工单的），写渠道身份地址与范围内的工单数，按最近来信倒序 */
async function customerGroup(
  db: DbExecutor,
  scope: StoreScope,
  term: string,
): Promise<SearchGroupHits<CustomerSearchHit>> {
  const where = matching(scope, 'customer', term);
  const [totals] = await db
    .select({
      total: sql<number>`count(DISTINCT ${ticket.customerId})::int`,
      since: earliestInbound,
    })
    .from(ticket)
    .where(where);
  const total = totals?.total ?? 0;
  if (total === 0) return { total: 0, since: null, hits: [] };
  const latest = sql<Date>`max(${ticket.lastInboundAt})`;
  const customers = await db
    .select({
      customerId: ticket.customerId,
      name: customer.name,
      // 第一期一个身份即一个客户；有几个时取地址最小的一个
      address: sql<string>`(SELECT min(${customerIdentity.address}) FROM ${customerIdentity} WHERE ${customerIdentity.customerId} = ${ticket.customerId})`,
      tickets: count(),
      since: earliestInbound,
    })
    .from(ticket)
    .innerJoin(customer, eq(customer.id, ticket.customerId))
    .where(where)
    .groupBy(ticket.customerId, customer.name)
    .orderBy(desc(latest), customer.name)
    .limit(SEARCH_GROUP_LIMIT);
  return {
    total,
    since: dayOf(totals?.since ?? null),
    hits: customers.map((row) => ({
      customerId: row.customerId,
      name: row.name,
      address: row.address ?? '',
      tickets: row.tickets,
      since: dayOf(row.since) ?? '',
    })),
  };
}

/** 全局搜索的工单三组 */
export interface TicketSearchGroups {
  readonly tickets: SearchGroupHits<TicketSearchHit>;
  readonly orders: SearchGroupHits<OrderSearchHit>;
  readonly customers: SearchGroupHits<CustomerSearchHit>;
}

/** 全局搜索的工单三组（店铺范围内；调用方已按顶栏店铺范围收窄） */
export async function searchTickets(
  db: DbExecutor,
  scope: StoreScope,
  term: string,
): Promise<TicketSearchGroups> {
  const [tickets, orders, customers] = await Promise.all([
    ticketGroup(db, scope, term),
    orderGroup(db, scope, term),
    customerGroup(db, scope, term),
  ]);
  return { tickets, orders, customers };
}

/** P04 按客户精确过滤时芯片要写的客户名与渠道身份地址（只认范围内有工单的客户，不越权透露别的店铺的客户） */
export async function customerOfTickets(
  db: DbExecutor,
  scope: StoreScope,
  customerId: string,
): Promise<{ name: string; address: string } | null> {
  const [row] = await db
    .select({
      name: customer.name,
      address: sql<
        string | null
      >`(SELECT min(${customerIdentity.address}) FROM ${customerIdentity} WHERE ${customerIdentity.customerId} = ${customer.id})`,
    })
    .from(ticket)
    .innerJoin(customer, eq(customer.id, ticket.customerId))
    .where(and(eq(ticket.customerId, customerId), storeScopeCondition(scope, ticket.storeId)))
    .limit(1);
  return row ? { name: row.name, address: row.address ?? '' } : null;
}
