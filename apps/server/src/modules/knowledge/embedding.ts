import { createHash } from 'node:crypto';
import { intentLabels, type Intent } from '@forcome/contracts';
import { eq, inArray } from 'drizzle-orm';
import { transaction, type Tx } from '../core';
import { loadModelUse, ModelGateway, type ModelDeps, type VectorCallOptions } from '../integration';
import { EMBEDDING_DIMENSIONS, entry } from './schema';

/*
 * 条目的嵌入（规格 3.7、ADR 0014；待办 20）：
 * - 算的是标题加正文，限定了适用意图的再加意图的名称（「退货与退款」这类词客户不会写进条目正文，加上更容易被同类来信召回）；
 * - 记下用的模型与那段文字的哈希：换了模型、改了内容的按它判断要不要重算；
 * - 嵌入失败不挡保存：条目照常写入，由 knowledge.embed_entries 补（保存时排一次，另每 5 分钟扫描一遍）。没有嵌入的条目照样能被
 *   检索到（search.ts：补进重排的候选），只是不参与相近比较。
 */

/** 算嵌入的那段文字 */
export function embeddingText(content: {
  readonly title: string;
  readonly body: string;
  readonly intents: readonly Intent[];
}): string {
  const parts = [content.title.trim(), content.body.trim()];
  if (content.intents.length > 0) {
    parts.push(`适用意图：${content.intents.map((intent) => intentLabels[intent]).join('、')}`);
  }
  return parts.join('\n\n');
}

export function embeddingHashOf(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** 一次请求最多这么多段文字 */
const EMBED_BATCH = 32;

/** 算一批文字的嵌入；嵌入不可用或维数不对为 null（调用记录照写） */
export async function embedTexts(
  deps: ModelDeps,
  texts: readonly string[],
  options: VectorCallOptions = {},
): Promise<{ readonly model: string; readonly vectors: readonly number[][] } | null> {
  const gateway = new ModelGateway(deps);
  const vectors: number[][] = [];
  let model = '';
  for (let start = 0; start < texts.length; start += EMBED_BATCH) {
    const batch = texts.slice(start, start + EMBED_BATCH);
    const outcome = await gateway.embed(batch, options);
    if (!outcome.ok) {
      deps.logger.warn({ reason: outcome.reason }, '嵌入没有算出来');
      return null;
    }
    const { embeddings } = outcome.value;
    if (
      embeddings.length !== batch.length ||
      embeddings.some((v) => v.length !== EMBEDDING_DIMENSIONS)
    ) {
      deps.logger.error(
        {
          model: outcome.model,
          count: embeddings.length,
          dimensions: embeddings[0]?.length ?? 0,
          expected: EMBEDDING_DIMENSIONS,
        },
        '嵌入的条数或维数不对，没有采用',
      );
      return null;
    }
    vectors.push(...embeddings);
    model = outcome.model;
  }
  return { model, vectors };
}

/** 两个向量的余弦相似度 */
export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i]! * b[i]!;
    normA += a[i]! * a[i]!;
    normB += b[i]! * b[i]!;
  }
  return normA === 0 || normB === 0 ? 0 : dot / Math.sqrt(normA * normB);
}

/** 要有嵌入的条目状态：有效的供检索，待审核的供相近比较；其余用到时再算 */
const EMBEDDED_STATUSES = ['active', 'pending_review'] as const;

/** 在用的嵌入模型 */
export async function embeddingModel(deps: Pick<ModelDeps, 'runtime'>): Promise<string> {
  return (await loadModelUse(deps.runtime.db, 'embed')).primaryModel;
}

/** 补算缺的、过时的嵌入（换了模型或改了内容），返回补了几条；嵌入不可用为 null，等下一轮 */
export async function refreshEmbeddings(
  deps: ModelDeps,
  signal?: AbortSignal,
): Promise<number | null> {
  const model = await embeddingModel(deps);
  const rows = await deps.runtime.db
    .select({
      id: entry.id,
      title: entry.title,
      body: entry.body,
      intents: entry.intents,
      embeddingModel: entry.embeddingModel,
      embeddingHash: entry.embeddingHash,
    })
    .from(entry)
    .where(inArray(entry.status, [...EMBEDDED_STATUSES]));
  const stale = rows
    .map((row) => {
      const text = embeddingText(row);
      return { id: row.id, text, hash: embeddingHashOf(text), row };
    })
    .filter(({ row, hash }) => row.embeddingModel !== model || row.embeddingHash !== hash);
  let done = 0;
  for (let start = 0; start < stale.length; start += EMBED_BATCH) {
    if (signal?.aborted) break;
    const batch = stale.slice(start, start + EMBED_BATCH);
    const embedded = await embedTexts(
      deps,
      batch.map((item) => item.text),
      signal ? { signal } : {},
    );
    if (!embedded) return null;
    await transaction(deps.runtime, async (tx) => {
      for (const [i, item] of batch.entries()) {
        await saveEmbedding(tx, item.id, {
          model: embedded.model,
          hash: item.hash,
          vector: embedded.vectors[i]!,
        });
      }
    });
    done += batch.length;
  }
  return done;
}

/** 一条算好的嵌入 */
export interface EntryEmbedding {
  readonly model: string;
  readonly hash: string;
  readonly vector: readonly number[];
}

/** 写一条嵌入（不算一版改动，不加 version）。期间条目又改了也没关系：哈希对不上，下一轮会重算 */
export async function saveEmbedding(tx: Tx, id: string, value: EntryEmbedding): Promise<void> {
  await tx.db
    .update(entry)
    .set({
      embedding: [...value.vector],
      embeddingModel: value.model,
      embeddingHash: value.hash,
    })
    .where(eq(entry.id, id));
}
