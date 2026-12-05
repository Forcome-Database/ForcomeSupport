import {
  ticketSearchFieldOfGroup,
  type SearchGroup,
  type TicketListQuery,
} from '@forcome/contracts';
import { keepPreviousData, queryOptions } from '@tanstack/react-query';
import { api } from './api';
import { pages, ticketDetailPath } from './pages';

/*
 * 顶栏全局搜索（PRD 4.1、4.4、GlobalStates G10 ⑦，待办 05）：查询、命中字样的切分，以及点某条与「查看全部」去哪里。
 * 落点（协调者 2026-12-05）：
 * - 工单号 → P05；工单号、订单号、客户三组的「查看全部」→ P04 带「搜索：〈词〉」芯片（只比该组的字段）；
 * - 订单号、客户的某条 → P04 按订单号 / 客户精确过滤（临时落点，由待办 57 改为进 P06）；
 * - 售后单号的某条 → P13 打开该单的编辑登记抽屉，售后组「查看全部」→ P13（临时落点，由待办 29 改为售后单详情与 P07 带芯片）。
 * 进 P04 的都带「最近来信：自定义 since 至今天」（since 是这一组或这一条涉及的工单里最早的最近来信日），列表一张不漏。
 */

/** 全局搜索的查询（按搜索词与顶栏店铺范围；改词时先留着上一次的结果） */
export function searchQuery(q: string, store: string | undefined) {
  return queryOptions({
    queryKey: ['search', q, store ?? null],
    queryFn: () => api.search(q, store),
    placeholderData: keepPreviousData,
    staleTime: 10_000,
  });
}

/** 跳转的去处：路由路径与地址栏条件 */
export interface SearchTarget {
  readonly to: string;
  readonly params?: Readonly<Record<string, string>>;
  readonly search: Readonly<Record<string, string>>;
}

/** 「最近来信：自定义 since 至今天」 */
function inboundSince(since: string | null, today: string) {
  return { inbound: 'custom', from: since ?? today, to: today } as const;
}

/** P04 的地址栏条件（与 contracts 的 TicketListQuery 同名） */
function ticketsTarget(
  search: Readonly<Record<string, string>> & Partial<Record<keyof TicketListQuery, string>>,
): SearchTarget {
  return { to: pages.tickets.path, search };
}

/** 点某组里的一条 */
export function hitTarget<G extends SearchGroup>(
  group: G,
  hit: G['hits'][number],
  today: string,
): SearchTarget {
  switch (group.kind) {
    case 'tickets': {
      const { number } = hit as Extract<SearchGroup, { kind: 'tickets' }>['hits'][number];
      return { to: ticketDetailPath, params: { number }, search: {} };
    }
    case 'orders': {
      // 由待办 57 改：P06 做好后点订单号进 P06
      const order = hit as Extract<SearchGroup, { kind: 'orders' }>['hits'][number];
      return ticketsTarget({ order: order.orderNumber, ...inboundSince(order.since, today) });
    }
    case 'customers': {
      // 由待办 57 改：P06 做好后点客户进 P06
      const customer = hit as Extract<SearchGroup, { kind: 'customers' }>['hits'][number];
      return ticketsTarget({
        customer: customer.customerId,
        ...inboundSince(customer.since, today),
      });
    }
    case 'aftersales': {
      // 由待办 29 改：售后单详情做好后点售后单号进详情
      const { number } = hit as Extract<SearchGroup, { kind: 'aftersales' }>['hits'][number];
      return { to: pages.aftersalesLedger.path, search: { open: number } };
    }
  }
}

/** 某组的「查看全部」 */
export function viewAllTarget(group: SearchGroup, q: string, today: string): SearchTarget {
  if (group.kind === 'aftersales') {
    // 由待办 29 改：P07 做好后进 P07 带「搜索：〈词〉」芯片
    return { to: pages.aftersalesLedger.path, search: {} };
  }
  return ticketsTarget({
    q,
    in: ticketSearchFieldOfGroup[group.kind],
    ...inboundSince(group.since, today),
  });
}

/** 一段文字按搜索词切开（不分大小写），命中的部分用强调浅底标出 */
export function highlightParts(text: string, q: string): { text: string; hit: boolean }[] {
  const term = q.trim();
  if (!term) return [{ text, hit: false }];
  const lower = text.toLowerCase();
  const needle = term.toLowerCase();
  const parts: { text: string; hit: boolean }[] = [];
  let from = 0;
  for (let at = lower.indexOf(needle); at !== -1; at = lower.indexOf(needle, from)) {
    if (at > from) parts.push({ text: text.slice(from, at), hit: false });
    parts.push({ text: text.slice(at, at + needle.length), hit: true });
    from = at + needle.length;
  }
  if (from < text.length) parts.push({ text: text.slice(from), hit: false });
  return parts;
}
