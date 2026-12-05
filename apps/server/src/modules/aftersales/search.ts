import {
  SEARCH_GROUP_LIMIT,
  type AftersalesSearchHit,
  type SearchGroupHits,
} from '@forcome/contracts';
import { and, count, desc, ilike } from 'drizzle-orm';
import { containsPattern, storeScopeCondition, type DbExecutor, type StoreScope } from '../core';
import { aftersales } from './schema';

/**
 * 顶栏全局搜索的售后单号组（PRD 4.1、G10 ⑦，待办 05）：店铺范围内（顶栏店铺范围已由调用方收窄）售后单号包含搜索词的单，
 * 每条写售后单号、客户名与状态，按售后单号倒序（新的在前）。点某条与「查看全部」的落点在前端（临时落 P13，由待办 29 改）
 */
export async function searchAftersales(
  db: DbExecutor,
  scope: StoreScope,
  term: string,
): Promise<SearchGroupHits<AftersalesSearchHit>> {
  const where = and(
    storeScopeCondition(scope, aftersales.storeId),
    ilike(aftersales.number, containsPattern(term)),
  );
  const [totals] = await db.select({ total: count() }).from(aftersales).where(where);
  const total = totals?.total ?? 0;
  if (total === 0) return { total: 0, since: null, hits: [] };
  const hits = await db
    .select({
      number: aftersales.number,
      customer: aftersales.customerName,
      status: aftersales.status,
    })
    .from(aftersales)
    .where(where)
    .orderBy(desc(aftersales.number))
    .limit(SEARCH_GROUP_LIMIT);
  return { total, since: null, hits };
}
