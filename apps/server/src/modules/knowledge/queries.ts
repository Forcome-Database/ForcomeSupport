import { addDays, businessDate } from '@forcome/calendar';
import {
  intents as allIntents,
  KNOWLEDGE_EXPIRING_DAYS,
  KNOWLEDGE_PAGE_SIZE,
  knowledgeLayers,
  knowledgeStateOf,
  SYSTEM_ACTOR_NAME,
  type Intent,
  type KnowledgeAccess,
  type KnowledgeCitation,
  type KnowledgeEntries,
  type KnowledgeEntriesQuery,
  type KnowledgeEntry,
  type KnowledgeEntryRow,
  type KnowledgeLayer,
  type KnowledgeOverview,
  type KnowledgeState,
  type KnowledgeStoreOption,
  type Role,
} from '@forcome/contracts';
import {
  and,
  arrayOverlaps,
  asc,
  count,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lte,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { containsPattern, type DbExecutor } from '../core';
import { memberNamesById } from '../org';
import { citationCounts, citedTickets, RECENT_CITATIONS } from './citations';
import { findEntry } from './entries';
import { linkedByGap, openGapCount } from './gaps';
import { pendingReviewCount } from './reviews';
import { entry, entryVersion, review } from './schema';

/*
 * P16 的查询：条目表（分类、有效期、搜索与五个筛选，分页）、一条条目的预览与全文、总览（计数、横幅、摘要卡的数、筛选与抽屉的选项）。
 * 待审核与退回的不进条目表。条目不属于某个店铺的数据，不按店铺范围过滤；「引用它的最近工单」按查看者的店铺范围挑。
 */

/** 条目表里有的状态 */
const LISTED_STATUSES = ['active', 'expired', 'archived'] as const;
const listed = inArray(entry.status, [...LISTED_STATUSES]);

/** 列表要的列：不带嵌入（每行一千多个数） */
const rowColumns = {
  id: entry.id,
  layer: entry.layer,
  title: entry.title,
  storeIds: entry.storeIds,
  languages: entry.languages,
  channels: entry.channels,
  intents: entry.intents,
  ownerId: entry.ownerId,
  validUntil: entry.validUntil,
  status: entry.status,
  version: entry.version,
};

/** 界面上的状态写成条件（与 contracts knowledgeStateOf 同一口径） */
function stateCondition(state: KnowledgeState, today: string): SQL {
  const soon = addDays(today, KNOWLEDGE_EXPIRING_DAYS);
  switch (state) {
    case 'archived':
      return eq(entry.status, 'archived');
    case 'expired':
      return and(
        inArray(entry.status, ['active', 'expired']),
        or(eq(entry.status, 'expired'), sql`${entry.validUntil} < ${today}`),
      )!;
    case 'expiring':
      return and(
        eq(entry.status, 'active'),
        gte(entry.validUntil, today),
        lte(entry.validUntil, soon),
      )!;
    case 'active':
      return and(
        eq(entry.status, 'active'),
        or(isNull(entry.validUntil), sql`${entry.validUntil} > ${soon}`),
      )!;
  }
}

function conditionsOf(query: Omit<KnowledgeEntriesQuery, 'page'>, today: string): SQL {
  const conditions: (SQL | undefined)[] = [listed];
  if (query.layer) conditions.push(eq(entry.layer, query.layer));
  if (query.q) {
    const pattern = containsPattern(query.q);
    conditions.push(or(ilike(entry.title, pattern), ilike(entry.body, pattern)));
  }
  // 没限定店铺、渠道、意图的条目在每个店铺、渠道、意图下都算（K29 ①）
  if (query.stores?.length) {
    conditions.push(
      or(sql`cardinality(${entry.storeIds}) = 0`, arrayOverlaps(entry.storeIds, query.stores)),
    );
  }
  if (query.languages?.length) conditions.push(arrayOverlaps(entry.languages, query.languages));
  if (query.channels?.length) {
    conditions.push(
      or(sql`cardinality(${entry.channels}) = 0`, arrayOverlaps(entry.channels, query.channels)),
    );
  }
  if (query.intents?.length) {
    conditions.push(
      or(sql`cardinality(${entry.intents}) = 0`, arrayOverlaps(entry.intents, query.intents)),
    );
  }
  if (query.states?.length) {
    conditions.push(or(...query.states.map((state) => stateCondition(state, today))));
  }
  return and(...conditions)!;
}

type ListedRow = Pick<typeof entry.$inferSelect, keyof typeof rowColumns>;

function toRow(
  row: ListedRow,
  owners: ReadonlyMap<string, string>,
  hits: ReadonlyMap<string, number>,
  today: string,
): KnowledgeEntryRow {
  return {
    id: row.id,
    layer: row.layer,
    title: row.title,
    storeIds: row.storeIds,
    languages: row.languages,
    channels: row.channels,
    intents: row.intents,
    owner: row.ownerId ? { id: row.ownerId, name: owners.get(row.ownerId) ?? '' } : null,
    validUntil: row.validUntil,
    hits: hits.get(row.id) ?? 0,
    state: knowledgeStateOf(row, today),
    version: row.version,
  };
}

/** 条目表：最近改的在前 */
export async function listEntries(
  db: DbExecutor,
  query: KnowledgeEntriesQuery,
  now: Date,
): Promise<KnowledgeEntries> {
  const today = businessDate(now);
  const where = conditionsOf(query, today);
  const total = await db.$count(entry, where);
  const rows = await db
    .select(rowColumns)
    .from(entry)
    .where(where)
    .orderBy(desc(entry.updatedAt), asc(entry.id))
    .limit(KNOWLEDGE_PAGE_SIZE)
    .offset((query.page - 1) * KNOWLEDGE_PAGE_SIZE);
  const [owners, hits] = await Promise.all([
    memberNamesById(
      db,
      rows.flatMap((row) => row.ownerId ?? []),
    ),
    citationCounts(
      db,
      rows.map((row) => row.id),
      now,
    ),
  ]);
  return {
    entries: rows.map((row) => toRow(row, owners, hits, today)),
    total,
    page: query.page,
    pageSize: KNOWLEDGE_PAGE_SIZE,
  };
}

/** 引用它的工单：按查看者的店铺范围取客户名与状态（接口从 ticket 取，knowledge 不依赖它），先后照传入的 */
export type CitedTicketsInScope = (
  numbers: readonly string[],
) => Promise<readonly KnowledgeCitation[]>;

/** 一条条目（预览、全文与编辑）；没有、待审核或退回的为 null */
export async function knowledgeEntryDetail(
  db: DbExecutor,
  id: string,
  now: Date,
  citedTicketsInScope: CitedTicketsInScope,
): Promise<KnowledgeEntry | null> {
  const row = await findEntry(db, id);
  if (!row || row.status === 'pending_review' || row.status === 'returned') return null;
  const [owners, hits, numbers, pending, byGap, versions] = await Promise.all([
    memberNamesById(db, row.ownerId ? [row.ownerId] : []),
    citationCounts(db, [id], now),
    citedTickets(db, id),
    db.$count(
      review,
      and(eq(review.entryId, id), eq(review.status, 'pending'), isNotNull(review.baseVersion)),
    ),
    linkedByGap(db, id),
    db
      .select({ name: entryVersion.changedByName })
      .from(entryVersion)
      .where(and(eq(entryVersion.entryId, id), eq(entryVersion.version, row.version))),
  ]);
  const citations = await citedTicketsInScope(numbers);
  return {
    ...toRow(row, owners, hits, businessDate(now)),
    body: row.body,
    updatedAt: row.updatedAt.toISOString(),
    updatedBy: versions[0]?.name ?? SYSTEM_ACTOR_NAME,
    citations: citations.slice(0, RECENT_CITATIONS),
    pendingReview: pending > 0,
    linkedByGap: byGap,
  };
}

/** P16 的总览 */
export async function knowledgeOverview(
  db: DbExecutor,
  access: KnowledgeAccess,
  now: Date,
  options: {
    readonly stores: readonly KnowledgeStoreOption[];
    readonly owners: readonly {
      readonly id: string;
      readonly name: string;
      readonly roles: readonly Role[];
    }[];
  },
): Promise<KnowledgeOverview> {
  const today = businessDate(now);
  const [layerRows, expiredCount, expiring, openIntents, intentRows, reviews, gaps] =
    await Promise.all([
      db.select({ layer: entry.layer, n: count() }).from(entry).where(listed).groupBy(entry.layer),
      db.$count(entry, stateCondition('expired', today)),
      db
        .select({
          id: entry.id,
          title: entry.title,
          layer: entry.layer,
          validUntil: entry.validUntil,
          ownerId: entry.ownerId,
          version: entry.version,
        })
        .from(entry)
        .where(stateCondition('expiring', today))
        .orderBy(asc(entry.validUntil), asc(entry.title)),
      db.$count(entry, and(listed, sql`cardinality(${entry.intents}) = 0`)),
      db.execute<{ intent: string; n: number }>(sql`
        SELECT intent, count(*)::int AS n FROM ${entry}, unnest(${entry.intents}) AS intent
         WHERE ${listed} GROUP BY intent`),
      pendingReviewCount(db, access),
      access.tabs.includes('gaps') ? openGapCount(db) : 0,
    ]);
  const owners = await memberNamesById(
    db,
    expiring.flatMap((row) => row.ownerId ?? []),
  );
  const layers = Object.fromEntries(
    knowledgeLayers.map((layer) => [layer, layerRows.find((row) => row.layer === layer)?.n ?? 0]),
  ) as Record<KnowledgeLayer, number>;
  const intents = Object.fromEntries(
    allIntents.map((intent) => [
      intent,
      openIntents + (intentRows.rows.find((row) => row.intent === intent)?.n ?? 0),
    ]),
  ) as Record<Intent, number>;
  return {
    today,
    counts: {
      total: knowledgeLayers.reduce((sum, layer) => sum + layers[layer], 0),
      layers,
      expiring: expiring.length,
      expired: expiredCount,
      intents,
    },
    expiring: expiring.map((row) => ({
      id: row.id,
      title: row.title,
      layer: row.layer,
      validUntil: row.validUntil!,
      ownerName: row.ownerId ? (owners.get(row.ownerId) ?? null) : null,
      version: row.version,
    })),
    reviews,
    gaps,
    stores: [...options.stores],
    owners: options.owners.map(({ id, name, roles }) => ({ id, name, roles: [...roles] })),
  };
}
