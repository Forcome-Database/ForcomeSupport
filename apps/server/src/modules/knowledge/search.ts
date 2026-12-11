import { businessDate } from '@forcome/calendar';
import type { Intent, KnowledgeChannel, KnowledgeLayer, ReplyLanguage } from '@forcome/contracts';
import {
  and,
  arrayContains,
  arrayOverlaps,
  asc,
  cosineDistance,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  notInArray,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import type { DbExecutor } from '../core';
import { ModelGateway, type ModelDeps, type VectorCallOptions } from '../integration';
import { embeddingModel, embedTexts } from './embedding';
import { entry } from './schema';

/*
 * 知识检索（规格 3.7 search，R-KB-01、R-KB-02，ADR 0012、0014；待办 20，第 21 张起草直接用）：
 * 1. 先用 SQL 按「店铺 × 语言 × 渠道 × 意图 × 有效期」过滤。只有 active 的参与：待审核、退回、已过期、已停用一律不参与；有效期按
 *    asOf 那天（北京时间）在查询里判，不等每天的扫描把它置成 expired；
 * 2. 过滤后的标题与正文合计放得下（KNOWLEDGE_CONTEXT_MAX_CHARS）就全给；
 * 3. 放不下：用 embed 按余弦距离召回前 KNOWLEDGE_RECALL 条（过滤后只有几百条，精确扫描，不建向量索引），再 rerank 取前
 *    KNOWLEDGE_TOP_K 条。还没算出嵌入的条目一起进重排的候选，不会因为嵌入没补上就永远查不到；
 * 4. embed 或 rerank 任一不可用：只用过滤结果，按层与更新时间取到放得下为止，degraded 写明是哪一个，由调用方写进调用记录
 *    （manifest），不让起草失败。
 * query 是来信的文字（客户写的，不可信）：只交给 embed 与 rerank 算相似度，不进提示词。
 */

/**
 * 「放得下」的字数：过滤后的条目（标题加正文）合计不超过它就全给。依据：放不下时给的是重排的 8 条，按一条排查树约 1,500 字算合计
 * 约 12,000 字（英文约 3,000、中文约 9,000 个 token）——全给时的成本不超过走检索那条路。知识库小的时候（上线头几个月）多半全给
 */
export const KNOWLEDGE_CONTEXT_MAX_CHARS = 12_000;
/** 嵌入召回的条数（ADR 0012 第四批修订的起点值，门槛校准时调） */
export const KNOWLEDGE_RECALL = 50;
/** 重排后取的条数（同上） */
export const KNOWLEDGE_TOP_K = 8;

export interface KnowledgeSearchInput {
  readonly storeId: string;
  readonly language: ReplyLanguage;
  readonly channel: KnowledgeChannel;
  /** 来信的意图（主意图与次意图）：条目没限定意图的一律算；空为意图不明，只给没限定意图的 */
  readonly intents: readonly Intent[];
  /** 按哪个时刻判有效期 */
  readonly asOf: Date;
  /** 来信的文字（主题与正文） */
  readonly query: string;
}

/** 检索到的一条条目：起草的上下文写 K<id>@<version>（规格 4.2） */
export interface KnowledgeHit {
  readonly id: string;
  readonly version: number;
  readonly layer: KnowledgeLayer;
  readonly title: string;
  readonly body: string;
}

export interface KnowledgeSearchResult {
  /** all：过滤后全给；ranked：召回加重排；filtered：embed 或 rerank 不可用，只用过滤结果 */
  readonly mode: 'all' | 'ranked' | 'filtered';
  /** 哪一步不可用；没有为 null */
  readonly degraded: 'embed' | 'rerank' | null;
  /** 过滤后一共几条 */
  readonly matched: number;
  readonly entries: readonly KnowledgeHit[];
}

/** 写进调用记录的检索清单（model_call_record 的 manifest.knowledge） */
export function knowledgeManifest(result: KnowledgeSearchResult) {
  return {
    mode: result.mode,
    degraded: result.degraded,
    matched: result.matched,
    entries: result.entries.map((hit) => `K${hit.id}@${hit.version}`),
  };
}

/** 参与检索的条目（见文件头 1）：第 asOf 天在有效期内、适用范围盖得住 */
export function searchable(
  scope: Pick<KnowledgeSearchInput, 'storeId' | 'language' | 'channel' | 'asOf'> & {
    /** 不给为不按意图过滤 */
    readonly intents?: readonly Intent[];
  },
): SQL {
  const conditions = [
    eq(entry.status, 'active'),
    or(isNull(entry.validUntil), gte(entry.validUntil, businessDate(scope.asOf))),
    or(sql`cardinality(${entry.storeIds}) = 0`, arrayContains(entry.storeIds, [scope.storeId])),
    arrayContains(entry.languages, [scope.language]),
    or(sql`cardinality(${entry.channels}) = 0`, arrayContains(entry.channels, [scope.channel])),
  ];
  if (scope.intents) {
    const open = sql`cardinality(${entry.intents}) = 0`;
    conditions.push(
      scope.intents.length === 0
        ? open
        : or(open, arrayOverlaps(entry.intents, [...scope.intents])),
    );
  }
  return and(...conditions)!;
}

/** 过滤结果的先后：政策与事实在前（放不下要截断时先留它们），同一层最近改的在前 */
const LAYER_ORDER: Readonly<Record<KnowledgeLayer, number>> = {
  policy: 0,
  product_facts: 1,
  troubleshooting: 2,
  faq: 3,
  template: 4,
};

const hitColumns = {
  id: entry.id,
  version: entry.version,
  layer: entry.layer,
  title: entry.title,
  body: entry.body,
};

const sizeOf = (hit: KnowledgeHit) => hit.title.length + hit.body.length;

/** 从前往后取，合计不超过上限（至少一条） */
function fitting(hits: readonly KnowledgeHit[]): KnowledgeHit[] {
  const taken: KnowledgeHit[] = [];
  let size = 0;
  for (const hit of hits) {
    if (taken.length > 0 && size + sizeOf(hit) > KNOWLEDGE_CONTEXT_MAX_CHARS) break;
    taken.push(hit);
    size += sizeOf(hit);
  }
  return taken;
}

/** 过滤：返回命中的条目（按层、更新时间） */
async function filterEntries(db: DbExecutor, input: KnowledgeSearchInput): Promise<KnowledgeHit[]> {
  const rows = await db
    .select(hitColumns)
    .from(entry)
    .where(searchable(input))
    .orderBy(desc(entry.updatedAt), asc(entry.id));
  return rows.sort((a, b) => LAYER_ORDER[a.layer] - LAYER_ORDER[b.layer]);
}

/** 检索（见文件头） */
export async function searchKnowledge(
  deps: ModelDeps,
  input: KnowledgeSearchInput,
  options: VectorCallOptions = {},
): Promise<KnowledgeSearchResult> {
  const { db } = deps.runtime;
  const matched = await filterEntries(db, input);
  const total = matched.reduce((sum, hit) => sum + sizeOf(hit), 0);
  if (total <= KNOWLEDGE_CONTEXT_MAX_CHARS) {
    return { mode: 'all', degraded: null, matched: matched.length, entries: matched };
  }
  const degraded = (which: 'embed' | 'rerank'): KnowledgeSearchResult => ({
    mode: 'filtered',
    degraded: which,
    matched: matched.length,
    entries: fitting(matched),
  });
  const embedded = await embedTexts(deps, [input.query], options);
  if (!embedded) return degraded('embed');
  // 只和同一个模型算的嵌入比；没有嵌入的（还没补上、或换了模型）补在召回的后面一起重排
  const model = await embeddingModel(deps);
  const ids = matched.map((hit) => hit.id);
  const nearest = await db
    .select({ id: entry.id })
    .from(entry)
    .where(and(inArray(entry.id, ids), eq(entry.embeddingModel, model), isNotNull(entry.embedding)))
    .orderBy(cosineDistance(entry.embedding, [...embedded.vectors[0]!]), asc(entry.id))
    .limit(KNOWLEDGE_RECALL);
  const missing = await db
    .select({ id: entry.id })
    .from(entry)
    .where(
      and(
        inArray(entry.id, ids),
        or(isNull(entry.embeddingModel), notInArray(entry.embeddingModel, [model])),
      ),
    )
    .limit(KNOWLEDGE_RECALL);
  const byId = new Map(matched.map((hit) => [hit.id, hit]));
  const candidates = [...nearest, ...missing].flatMap(({ id }) => byId.get(id) ?? []);
  const ranked = await new ModelGateway(deps).rerank(
    input.query,
    candidates.map((hit) => `${hit.title}\n\n${hit.body}`),
    { ...options, topN: KNOWLEDGE_TOP_K },
  );
  if (!ranked.ok) return degraded('rerank');
  const entries = ranked.value.results
    .flatMap(({ index }) => candidates[index] ?? [])
    .slice(0, KNOWLEDGE_TOP_K);
  return { mode: 'ranked', degraded: null, matched: matched.length, entries };
}
