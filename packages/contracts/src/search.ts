import { z } from 'zod';
import { aftersalesStatusSchema } from './aftersales';
import { ticketStatusSchema } from './ticket';

/*
 * 顶栏全局搜索（PRD 4.1、GlobalStates G10 ⑦，D-31 ③）：按工单号、订单号、客户、售后单号四组显示命中，每组最多 5 条，
 * 组头写组名与命中数；只搜本人数据范围内的店铺（再按顶栏店铺范围收窄），没有命中的组不显示。
 * 工单号、订单号、客户三组查工单（订单号取工单关联的订单，客户取工单的客户名与渠道身份地址；订单号组每条一个订单、
 * 客户组每条一个客户），售后单号查售后单；
 * 组按成员能力出现（工单三组要「查看工单」，售后单号要「查看售后」）。包含匹配、不分大小写，% _ \ 按字面。
 */

/** 每组最多列几条（组头的命中数是全部的条数） */
export const SEARCH_GROUP_LIMIT = 5;
/** 搜索词最长几个字（再长的截掉） */
export const SEARCH_TERM_MAX_LENGTH = 100;

/** 四组，按面板里的顺序（PRD 4.1） */
export const searchGroupKinds = ['tickets', 'orders', 'customers', 'aftersales'] as const;
export type SearchGroupKind = (typeof searchGroupKinds)[number];

/** 组名（组头「组名 · 命中数」） */
export const searchGroupLabels: Record<SearchGroupKind, string> = {
  tickets: '工单号',
  orders: '订单号',
  customers: '客户',
  aftersales: '售后单号',
};

/** GET /api/search 的参数：搜索词（去掉首尾空白后不能为空）与顶栏店铺范围 */
export const searchQuerySchema = z.object({
  q: z.string().trim().min(1).max(SEARCH_TERM_MAX_LENGTH),
  store: z.uuid().optional(),
});
export type SearchQuery = z.infer<typeof searchQuerySchema>;

/** 工单号的一条命中：工单号、客户名、工单状态 */
export const ticketSearchHitSchema = z.object({
  number: z.string(),
  customer: z.string(),
  status: ticketStatusSchema,
});
/**
 * 订单号的一条命中：一个订单（同一订单号在范围内只出一条，协调者 2026-12-05）——订单号、客户名（最近一张工单的客户）、
 * 范围内关联这个订单号的工单数。since 是这些工单里最早的「最近来信」日期：点这条进 P04 按订单号精确过滤，最近来信带
 * 「自定义：since 至今天」，一张不漏（由待办 57 改为进 P06）
 */
export const orderSearchHitSchema = z.object({
  orderNumber: z.string(),
  customer: z.string(),
  tickets: z.int().min(1),
  since: z.iso.date(),
});
/**
 * 客户的一条命中：一个客户（客户名或渠道身份地址对得上，范围内有工单）——客户名、渠道身份地址、范围内的工单数；since 同订单号
 * （点这条进 P04 按客户精确过滤，由待办 57 改为进 P06）
 */
export const customerSearchHitSchema = z.object({
  customerId: z.uuid(),
  name: z.string(),
  address: z.string(),
  tickets: z.int().min(1),
  since: z.iso.date(),
});
/** 售后单号的一条命中：售后单号、客户名（可能没填）、售后单状态 */
export const aftersalesSearchHitSchema = z.object({
  number: z.string(),
  customer: z.string().nullable(),
  status: aftersalesStatusSchema,
});

/**
 * 一组命中：命中的条数（工单号组为工单数，订单号组为订单数，客户组为客户数，售后单号组为售后单数）、前 SEARCH_GROUP_LIMIT 条，
 * 以及这一组命中涉及的全部工单里最早的「最近来信」日期（工单三组；售后单号为 null）——「查看全部」进 P04 时最近来信带
 * 「自定义：since 至今天」，这组每个命中的工单一张不漏（协调者 2026-12-05，同报表下钻「链接另带最近来信」的写法）
 */
function groupOf<K extends SearchGroupKind, H extends z.ZodType>(kind: K, hit: H) {
  return z.object({
    kind: z.literal(kind),
    total: z.int().min(1),
    since: z.iso.date().nullable(),
    hits: z.array(hit),
  });
}

export const searchGroupSchema = z.discriminatedUnion('kind', [
  groupOf('tickets', ticketSearchHitSchema),
  groupOf('orders', orderSearchHitSchema),
  groupOf('customers', customerSearchHitSchema),
  groupOf('aftersales', aftersalesSearchHitSchema),
]);
export type SearchGroup = z.infer<typeof searchGroupSchema>;
export type TicketSearchHit = z.infer<typeof ticketSearchHitSchema>;
export type OrderSearchHit = z.infer<typeof orderSearchHitSchema>;
export type CustomerSearchHit = z.infer<typeof customerSearchHitSchema>;
export type AftersalesSearchHit = z.infer<typeof aftersalesSearchHitSchema>;

/** GET /api/search：有命中的组，按 searchGroupKinds 的顺序（没有命中的组不在里面），与服务端的今天（北京时间，拼区间用） */
export const searchResultSchema = z.object({
  q: z.string(),
  today: z.iso.date(),
  groups: z.array(searchGroupSchema),
});
export type SearchResult = z.infer<typeof searchResultSchema>;

/** 某一组的命中、条数与最早的最近来信日期（模块的搜索函数返回它；条数为 0 的组不进结果） */
export interface SearchGroupHits<H> {
  readonly total: number;
  readonly since: string | null;
  readonly hits: readonly H[];
}

/**
 * P04 按全局搜索过滤的字段（「查看全部」只比该组的字段，不跨字段）：工单号、关联订单号、客户名与渠道身份地址
 */
export const ticketSearchFields = ['number', 'order', 'customer'] as const;
export type TicketSearchField = (typeof ticketSearchFields)[number];
/** 各组「查看全部」在 P04 比的字段 */
export const ticketSearchFieldOfGroup = {
  tickets: 'number',
  orders: 'order',
  customers: 'customer',
} as const satisfies Partial<Record<SearchGroupKind, TicketSearchField>>;
