import { businessDate } from '@forcome/calendar';
import {
  badgeSectionsFor,
  navBadgeCountsSchema,
  searchQuerySchema,
  searchResultSchema,
  topbarStoreQuerySchema,
  type AftersalesSearchHit,
  type CustomerSearchHit,
  type NavSection,
  type OrderSearchHit,
  type Role,
  type SearchGroup,
  type SearchGroupHits,
  type SearchResult,
  type TicketSearchHit,
} from '@forcome/contracts';
import { createRoute, OpenAPIHono } from '@hono/zod-openapi';
import {
  narrowStoreScope,
  type AppEnv,
  type DbExecutor,
  type Runtime,
  type StoreScope,
} from '../core';
import { requireSession, type Access, type AccessVariables } from './access';
import type { StoreNamesById } from './audit-log';

/*
 * 顶栏右侧（PRD 4.1，待办 05）：导航角标的数与全局搜索。两者都按顶栏店铺范围收窄（参数 store；范围外的店铺记越权审计并 403，E-24）。
 * 计数与搜索的实现在各业务模块，由 app.ts 注入（org 不依赖它们）：
 * - 角标：各入口挂计数函数（收件箱第 5 片、审批与售后那几片），一个入口可挂几个，数相加；没挂的为 0（第一期没有角标，
 *   不接临时计数，协调者 2026-12-05）。只返回当前成员导航上有角标的入口（contracts 的 badgeSectionsFor）。
 * - 全局搜索：工单三组（ticket 的 searchTickets，要「查看工单」）与售后单号组（aftersales 的 searchAftersales，要「查看售后」）；
 *   没有命中的组不返回。
 */

/** 算角标的人：成员、角色与（已按顶栏收窄的）店铺范围 */
export interface NavBadgeViewer {
  readonly memberId: string;
  readonly roles: readonly Role[];
  readonly stores: StoreScope;
}

/** 某个入口的一项计数（如审批的「待我审批」）；只计「需要当前用户处理」的 */
export type NavBadgeCounter = (db: DbExecutor, viewer: NavBadgeViewer) => Promise<number>;

/** 各入口挂上的计数函数（几项相加） */
export type NavBadgeCounters = Partial<Record<NavSection, readonly NavBadgeCounter[]>>;

/** 工单三组的搜索（ticket 的 searchTickets） */
export type TicketSearch = (
  db: DbExecutor,
  scope: StoreScope,
  term: string,
) => Promise<{
  readonly tickets: SearchGroupHits<TicketSearchHit>;
  readonly orders: SearchGroupHits<OrderSearchHit>;
  readonly customers: SearchGroupHits<CustomerSearchHit>;
}>;

/** 售后单号组的搜索（aftersales 的 searchAftersales） */
export type AftersalesSearch = (
  db: DbExecutor,
  scope: StoreScope,
  term: string,
) => Promise<SearchGroupHits<AftersalesSearchHit>>;

/**
 * 按顶栏店铺范围收窄：没选（全部店铺）为成员的店铺范围；选了范围外的店铺记越权审计并 403（E-24，对象名写店铺名）
 */
async function topbarScope(
  runtime: Runtime,
  access: Access,
  storeNamesById: StoreNamesById,
  store: string | undefined,
): Promise<StoreScope> {
  if (!store) return access.stores;
  await access.requireStores({
    storeIds: [store],
    objectType: 'store',
    objectId: store,
    objectLabel: async () => (await storeNamesById(runtime.db, [store])).get(store) ?? null,
  });
  return narrowStoreScope(access.stores, store);
}

const badgesRoute = createRoute({
  method: 'get',
  path: '/api/nav/badges',
  summary: '导航角标（按顶栏店铺范围）',
  request: { query: topbarStoreQuerySchema },
  responses: {
    200: {
      description: '当前成员导航上有角标的入口各自的数（为 0 的前端不显示）',
      content: { 'application/json': { schema: navBadgeCountsSchema } },
    },
  },
});

const searchRoute = createRoute({
  method: 'get',
  path: '/api/search',
  summary: '顶栏全局搜索（按顶栏店铺范围）',
  request: { query: searchQuerySchema },
  responses: {
    200: {
      description: '有命中的组（工单号、订单号、客户、售后单号），每组最多 5 条',
      content: { 'application/json': { schema: searchResultSchema } },
    },
  },
});

/** 有命中的组才进结果 */
function nonEmpty<K extends SearchGroup['kind'], H>(
  kind: K,
  group: SearchGroupHits<H>,
): { kind: K; total: number; since: string | null; hits: H[] }[] {
  return group.total > 0
    ? [{ kind, total: group.total, since: group.since, hits: [...group.hits] }]
    : [];
}

/** 顶栏的接口：导航角标与全局搜索（登录即可用；搜索的组按能力出现） */
export function createTopbarRoutes(deps: {
  runtime: Runtime;
  appEnv: AppEnv;
  storeNamesById: StoreNamesById;
  badgeCounters: NavBadgeCounters;
  searchTickets: TicketSearch;
  searchAftersales: AftersalesSearch;
}) {
  const { runtime, appEnv } = deps;
  const routes = new OpenAPIHono<{ Variables: AccessVariables }>();
  routes.use('/api/nav/badges', requireSession(runtime, appEnv));
  routes.use('/api/search', requireSession(runtime, appEnv));

  routes.openapi(badgesRoute, async (c) => {
    const access = c.get('access');
    const { store } = c.req.valid('query');
    const viewer: NavBadgeViewer = {
      memberId: access.member.id,
      roles: access.member.roles,
      stores: await topbarScope(runtime, access, deps.storeNamesById, store),
    };
    const badges = await Promise.all(
      badgeSectionsFor(access.member.roles).map(async (section) => {
        const counters = deps.badgeCounters[section] ?? [];
        const counts = await Promise.all(counters.map((counter) => counter(runtime.db, viewer)));
        return { section, count: counts.reduce((sum, n) => sum + n, 0) };
      }),
    );
    return c.json({ badges }, 200);
  });

  routes.openapi(searchRoute, async (c) => {
    const access = c.get('access');
    const { q, store } = c.req.valid('query');
    const scope = await topbarScope(runtime, access, deps.storeNamesById, store);
    const [ticketGroups, aftersalesGroup] = await Promise.all([
      access.can('ticket.view') ? deps.searchTickets(runtime.db, scope, q) : null,
      access.can('aftersales.view') ? deps.searchAftersales(runtime.db, scope, q) : null,
    ]);
    const body: SearchResult = {
      q,
      today: businessDate(runtime.clock.now()),
      groups: [
        ...(ticketGroups
          ? [
              ...nonEmpty('tickets', ticketGroups.tickets),
              ...nonEmpty('orders', ticketGroups.orders),
              ...nonEmpty('customers', ticketGroups.customers),
            ]
          : []),
        ...(aftersalesGroup ? nonEmpty('aftersales', aftersalesGroup) : []),
      ],
    };
    return c.json(body, 200);
  });

  return routes;
}
