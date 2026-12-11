import { businessDate } from '@forcome/calendar';
import type { KnowledgeDraft } from '@forcome/contracts';
import {
  and,
  arrayContains,
  arrayOverlaps,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import type { DbExecutor } from '../core';
import type { ModelDeps, VectorCallOptions } from '../integration';
import { contentOf, type EntryRow } from './entries';
import { embeddingHashOf, embeddingText, embedTexts, type EntryEmbedding } from './embedding';
import { entry } from './schema';

/*
 * 相近比较（R-KB-02、规格 3.7；待办 20）：✦ 起草的候选进待审核之前，用嵌入和已有条目比余弦相似度，达到阈值的最近一条就不新建，
 * 合并成对它的「建议修改」。只在同店铺范围、同语言内比：适用店铺一模一样（都是全部店铺，或同样的几家）、语言有重合；不同店铺的政策
 * 写得再像也不是同一条。嵌入不可用时不比、按新候选进待审核，由审核人看。
 */

/** 相似度达到它就合并（起点值，规格 3.7；回放校准，ADR 0012） */
export const KNOWLEDGE_MERGE_SIMILARITY = 0.88;

export interface SimilarEntry {
  readonly id: string;
  readonly version: number;
  readonly status: EntryRow['status'];
  readonly similarity: number;
  readonly content: KnowledgeDraft;
}

/** 先算好的嵌入（事务外）：比较与入库共用；嵌入不可用为 null */
export async function embedDraft(
  deps: ModelDeps,
  draft: Pick<KnowledgeDraft, 'title' | 'body' | 'intents'>,
  options: VectorCallOptions = {},
): Promise<EntryEmbedding | null> {
  const text = embeddingText(draft);
  const embedded = await embedTexts(deps, [text], options);
  if (!embedded) return null;
  return { model: embedded.model, hash: embeddingHashOf(text), vector: embedded.vectors[0]! };
}

async function nearest(
  db: DbExecutor,
  embedding: EntryEmbedding,
  where: SQL | undefined,
): Promise<SimilarEntry | null> {
  const distance = sql<number>`${entry.embedding} <=> ${JSON.stringify([...embedding.vector])}::vector`;
  const [row] = await db
    .select({ entry, distance })
    .from(entry)
    .where(and(eq(entry.embeddingModel, embedding.model), isNotNull(entry.embedding), where))
    .orderBy(distance)
    .limit(1);
  if (!row) return null;
  return {
    id: row.entry.id,
    version: row.entry.version,
    status: row.entry.status,
    similarity: 1 - Number(row.distance),
    content: contentOf(row.entry),
  };
}

/** 同店铺范围、同语言里最相近的一条（statuses 里的）；达不到阈值为 null */
export async function similarEntry(
  db: DbExecutor,
  embedding: EntryEmbedding,
  scope: Pick<KnowledgeDraft, 'storeIds' | 'languages'>,
  statuses: readonly EntryRow['status'][],
): Promise<SimilarEntry | null> {
  const stores = [...new Set(scope.storeIds)];
  const found = await nearest(
    db,
    embedding,
    and(
      inArray(entry.status, [...statuses]),
      sql`cardinality(${entry.storeIds}) = ${stores.length}`,
      stores.length === 0 ? undefined : arrayContains(entry.storeIds, stores),
      arrayOverlaps(entry.languages, [...scope.languages]),
    ),
  );
  return found && found.similarity >= KNOWLEDGE_MERGE_SIMILARITY ? found : null;
}

/** 这个店铺、这种语言现在查得到的条目里有没有说这件事的（系统提议用：知识库里有命中就不提议）；没有为 null */
export async function coveringEntry(
  db: DbExecutor,
  embedding: EntryEmbedding,
  scope: { readonly storeId: string; readonly language: 'en' | 'es'; readonly now: Date },
): Promise<SimilarEntry | null> {
  const found = await nearest(
    db,
    embedding,
    and(
      eq(entry.status, 'active'),
      or(isNull(entry.validUntil), gte(entry.validUntil, businessDate(scope.now))),
      or(sql`cardinality(${entry.storeIds}) = 0`, arrayContains(entry.storeIds, [scope.storeId])),
      arrayContains(entry.languages, [scope.language]),
    ),
  );
  return found && found.similarity >= KNOWLEDGE_MERGE_SIMILARITY ? found : null;
}

/**
 * 待审核里最相近的一条候选（系统提议 FAQ 先和它们比，免得同一个问题一周冒出好几条，协调者 2026-12-11）：不看店铺范围，语言有重合
 * 就比；达不到阈值为 null
 */
export async function similarPending(
  db: DbExecutor,
  embedding: EntryEmbedding,
  languages: readonly ('en' | 'es')[],
): Promise<SimilarEntry | null> {
  const found = await nearest(
    db,
    embedding,
    and(eq(entry.status, 'pending_review'), arrayOverlaps(entry.languages, [...languages])),
  );
  return found && found.similarity >= KNOWLEDGE_MERGE_SIMILARITY ? found : null;
}
