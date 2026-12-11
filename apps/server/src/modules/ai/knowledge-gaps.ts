import { businessDateTime, startOfBusinessDate } from '@forcome/calendar';
import {
  gapReasonOfHandoff,
  intents,
  KNOWLEDGE_GAP_DRAFTS_PER_WEEK,
  knowledgeLayerLabels,
  type HandoffReason,
  type KnowledgeDraft,
  type ReplyLanguage,
  type Site,
} from '@forcome/contracts';
import { z } from 'zod';
import { listScopeStores } from '../channel';
import {
  defineObjectJob,
  definePeriodicJob,
  transaction,
  type JobContext,
  type Runtime,
} from '../core';
import { ModelGateway, type IntegrationClients, type ModelDeps } from '../integration';
import {
  beginClusterDraft,
  clusteringOf,
  clusterMaterial,
  cosineSimilarity,
  embedDraft,
  embedTexts,
  failClusterDraft,
  finishClusterDraft,
  gapsToCluster,
  markWeekNotified,
  newClusters,
  openClusters,
  recordGap,
  saveClustering,
  searchKnowledge,
  similarEntry,
  type ClusterAssignment,
  type ClusterMaterial,
  type OpenCluster,
  type OpenGap,
} from '../knowledge';
import { notifyByRule } from '../org';
import { conversationForAi, ticketForKnowledge } from '../ticket';
import { INTENT_CHOICES, mergeIntoExisting } from './knowledge-merge';
import { attemptFields, promptFrom, retryLater, throwIfAborted } from './model-jobs';
import {
  knowledgeClusterPromptV1,
  knowledgeClusterSchemaV1,
  knowledgeDraftPromptV1,
  knowledgeDraftSchemaV1,
} from './prompts/knowledge';

/*
 * 知识缺口（R-KB-04、K13；规格 3.7、1.4；合并期待办 20）在 ai 的部分——knowledge 不写提示词，取数与写结果经 knowledge 的接口：
 * - 记录：转人工只计三种（无法识别意图、检查不通过且置信度极低、坐席选「AI 知识不足」，contracts gapReasonOfHandoff），由
 *   ticket.status_changed 的订阅记（recordHandoffGap）；风险信号、意图规则为转人工、AI 未处理、上线前来信都不计（AC-AI-39）。
 *   其余来源（置信度低于 60%、拒绝与抽检的知识错误、改事实）由第 21、22、50 张调 knowledge 的 recordGap。
 * - ai.knowledge_weekly（每周一 09:30，按周幂等、回看 4 周补做）：
 *   ① 聚类：上周一 00:00 前还没聚进簇的缺口，按站点 × 语言分开，先按嵌入（余弦 ≥ GAP_CANDIDATE_SIMILARITY）聚出候选组，再分批
 *      （每批最多 GAP_CLUSTER_BATCH 组）交 knowledge 用途的 cluster 组命名、合并相近的组、并进已有的簇——不把整周缺口一股脑交给
 *      模型。模型漏掉或重复的候选组按自己一类处理，名字取来信片段开头。嵌入或模型不可用就整期失败，等 pg-boss 重试或下一次运行续做
 *      （一个事务写入，没写的下次重来）；
 *   ② 自动起草：这周新出现的簇按簇内来信数从多到少取前 10（每周最多 10 条），一簇一次 knowledge 调用；没起草出来的按 E-03 排
 *      ai.knowledge_draft 再试，用尽记「没生成出来」；
 *   ③ 周汇总：通知知识库负责人「上周新增知识缺口 N 个」（这周没有新增的不发），一周只发一次。
 * - ai.knowledge_draft（按簇）：E-03 的重试，与 K13「✦ AI 起草条目」「重新起草」（知识库负责人点，接口在 knowledge-routes.ts）。
 *   起草的材料：簇里的来信片段、这几张工单我方最后的回复、按站点与语言检索到的已有条目；每条草稿都带来源（依据写「N 条缺口来信与
 *   「条目」」），政策、金额、时限没有来源的不写，由审核人补。草稿与已有条目相近（0.88，同店铺范围、同语言）的合并成「建议修改」。
 *   进待审核、按层分给审核人，审核前不参与检索。
 */

/** 嵌入相似度达到它的缺口先聚成一个候选组（起点值，回放校准，ADR 0012） */
export const GAP_CANDIDATE_SIMILARITY = 0.8;
/** 一次交给模型命名、合并的候选组最多这么多 */
export const GAP_CLUSTER_BATCH = 30;
/** 每个候选组、已有的簇交给模型的来信片段最多这么多条 */
const EXCERPTS_PER_GROUP = 5;
/** 已有的簇最多给模型看这么多（最近建的） */
const EXISTING_CLUSTERS_MAX = 40;
/** 模型漏掉的候选组自己一类，名字取来信片段开头这么多字 */
const FALLBACK_NAME_MAX = 20;
/** 起草时给模型看的：来信片段最多这么多条（最近的）、我方回复最多这么多张工单、每封回复最多这么多字 */
const DRAFT_QUESTIONS_MAX = 20;
const DRAFT_REPLIES_MAX = 5;
const DRAFT_REPLY_MAX_CHARS = 2000;
/** 起草时给模型看的已有条目最多这么多 */
const DRAFT_ENTRIES_MAX = 8;

const LANGUAGE_NAMES: Record<ReplyLanguage, string> = { en: '英语', es: '西班牙语' };

/** 每周一 09:30（PRD 11.4、R-KB-04）；聚类与起草加起来可能有十几次模型调用，给 2 小时 */
export const knowledgeWeeklyJob = definePeriodicJob('ai.knowledge_weekly', {
  cron: '30 9 * * 1',
  expireInSeconds: 7200,
  businessDate: { unit: 'week', offset: 0, lookback: 4 },
});

/** 起草一簇（E-03 的重试，与知识库负责人点的起草、重新起草） */
export const knowledgeDraftJob = defineObjectJob(
  'ai.knowledge_draft',
  z.object({
    clusterId: z.uuid(),
    /** 这一簇第几次起草（beginClusterDraft 给的）：期间又起草了一次的，旧的那次不再写结果 */
    round: z.int().min(1),
    /** 每周一系统自动起草的 */
    automatic: z.boolean(),
    ...attemptFields,
  }),
  (payload) => payload.clusterId,
);
export type KnowledgeDraftPayload = z.infer<typeof knowledgeDraftJob.payload>;

export interface KnowledgeJobDeps {
  readonly clients: IntegrationClients;
}

// ---------------------------------------------------------------- 记录

/** 转人工计入知识缺口（见文件头）：只计三种，同一次状态变更只记一次；返回记了没有 */
export async function recordHandoffGap(
  runtime: Runtime,
  event: {
    readonly ticketId: string;
    readonly statusChangeId: string;
    readonly handoffReason: HandoffReason | null;
  },
): Promise<boolean> {
  const reason = gapReasonOfHandoff(event.handoffReason);
  if (!reason) return false;
  const ticket = await ticketForKnowledge(runtime.db, event.ticketId);
  if (!ticket?.letter) return false;
  const letter = ticket.letter;
  return transaction(runtime, (tx) =>
    recordGap(tx, {
      reason,
      sourceRef: event.statusChangeId,
      ticketId: ticket.id,
      ticketNumber: ticket.number,
      storeId: ticket.storeId,
      site: ticket.site,
      language: ticket.language,
      letter: letter.body.trim() || letter.subject,
      occurredAt: tx.now,
    }),
  );
}

// ---------------------------------------------------------------- 聚类

/**
 * 按嵌入先聚出候选组：逐条并进与组的方向（向量和）最相近、且相似度不低于阈值的那一组，没有就自己一组。几十到几百条，两两比够快，
 * 不另引聚类库（层次聚类、DBSCAN 要事先定簇数或邻域，这里只要一个阈值）
 */
export function groupBySimilarity<T>(
  items: readonly { readonly item: T; readonly vector: readonly number[] }[],
  threshold: number,
): T[][] {
  const groups: { items: T[]; sum: number[] }[] = [];
  for (const { item, vector } of items) {
    let best: (typeof groups)[number] | null = null;
    let bestSimilarity = threshold;
    for (const group of groups) {
      const similarity = cosineSimilarity(group.sum, vector);
      if (similarity >= bestSimilarity) {
        best = group;
        bestSimilarity = similarity;
      }
    }
    if (best) {
      best.items.push(item);
      vector.forEach((value, i) => (best.sum[i]! += value));
    } else {
      groups.push({ items: [item], sum: [...vector] });
    }
  }
  return groups.map((group) => group.items);
}

/** 一组的名字（模型没给时）：来信片段开头 */
function fallbackName(excerpt: string): string {
  const plain = excerpt.replace(/\s+/g, ' ').trim();
  return plain.length > FALLBACK_NAME_MAX ? `${plain.slice(0, FALLBACK_NAME_MAX - 1)}…` : plain;
}

/** 聚类的一类：并进已有的簇（clusterId），或新起一类 */
interface NamedGroup {
  name: string;
  readonly clusterId: string | null;
  readonly excerpts: string[];
  readonly gapIds: string[];
}

/** 一个站点、一种语言的缺口：嵌入聚出候选组，再分批交模型命名、合并 */
async function clusterGroup(
  deps: ModelDeps,
  scope: { readonly site: Site; readonly language: ReplyLanguage },
  gaps: readonly OpenGap[],
  existing: readonly OpenCluster[],
  signal: AbortSignal,
): Promise<NamedGroup[]> {
  const embedded = await embedTexts(
    deps,
    gaps.map((gap) => gap.excerpt),
    { signal },
  );
  if (!embedded) throw new Error('嵌入不可用：知识缺口这周先不聚类，等重试或下一次运行');
  const candidates = groupBySimilarity(
    gaps.map((gap, i) => ({ item: gap, vector: embedded.vectors[i]! })),
    GAP_CANDIDATE_SIMILARITY,
  );
  const named: NamedGroup[] = existing.slice(-EXISTING_CLUSTERS_MAX).map((cluster) => ({
    name: cluster.name,
    clusterId: cluster.id,
    excerpts: cluster.excerpts.slice(-EXCERPTS_PER_GROUP),
    gapIds: [],
  }));
  const gateway = new ModelGateway(deps);
  for (let start = 0; start < candidates.length; start += GAP_CLUSTER_BATCH) {
    const batch = candidates.slice(start, start + GAP_CLUSTER_BATCH);
    const known = [...named];
    const outcome = await gateway.callModel('knowledge', {
      signal,
      prompt: (versions) =>
        promptFrom(
          [knowledgeClusterPromptV1],
          [knowledgeClusterSchemaV1],
          'knowledge',
          versions,
          (tool) => ({
            site: scope.site,
            language: LANGUAGE_NAMES[scope.language],
            tool,
            candidates: JSON.stringify(
              batch.map((group, i) => ({
                no: i + 1,
                excerpts: group.slice(0, EXCERPTS_PER_GROUP).map((gap) => gap.excerpt),
              })),
            ),
            existing: JSON.stringify(
              known.map((group, i) => ({
                no: i + 1,
                name: group.name,
                excerpts: group.excerpts.slice(0, EXCERPTS_PER_GROUP),
              })),
            ),
          }),
        ),
    });
    throwIfAborted(outcome);
    if (!outcome.ok) {
      throw new Error(`知识缺口聚类时模型没有返回（${outcome.reason}）：等重试或下一次运行`);
    }
    const placed = new Set<number>();
    for (const group of outcome.output.groups) {
      const members = [...new Set(group.candidates)]
        .filter((no) => no >= 1 && no <= batch.length && !placed.has(no))
        .map((no) => (placed.add(no), batch[no - 1]!));
      if (members.length === 0) continue;
      const target = group.existing !== null ? known[group.existing - 1] : undefined;
      const gapsOf = members.flat();
      if (target) {
        target.gapIds.push(...gapsOf.map((gap) => gap.id));
        target.excerpts.push(...gapsOf.map((gap) => gap.excerpt));
        continue;
      }
      named.push({
        name: group.name.trim() || fallbackName(gapsOf[0]!.excerpt),
        clusterId: null,
        excerpts: gapsOf.map((gap) => gap.excerpt),
        gapIds: gapsOf.map((gap) => gap.id),
      });
    }
    batch.forEach((group, i) => {
      if (placed.has(i + 1)) return;
      named.push({
        name: fallbackName(group[0]!.excerpt),
        clusterId: null,
        excerpts: group.map((gap) => gap.excerpt),
        gapIds: group.map((gap) => gap.id),
      });
    });
  }
  return named.filter((group) => group.gapIds.length > 0);
}

/** 聚一周的缺口（见文件头 ①）；停手时什么都不写，返回 false */
async function clusterWeek(deps: ModelDeps, week: string, signal: AbortSignal): Promise<boolean> {
  const { db } = deps.runtime;
  const gaps = await gapsToCluster(db, startOfBusinessDate(week));
  const existing = await openClusters(db);
  const scopes = new Map<string, { site: Site; language: ReplyLanguage; gaps: OpenGap[] }>();
  for (const gap of gaps) {
    const key = `${gap.site}:${gap.language}`;
    const scope = scopes.get(key) ?? { site: gap.site, language: gap.language, gaps: [] };
    scope.gaps.push(gap);
    scopes.set(key, scope);
  }
  const assignments: ClusterAssignment[] = [];
  for (const scope of scopes.values()) {
    if (signal.aborted) return false;
    const groups = await clusterGroup(
      deps,
      scope,
      scope.gaps,
      existing.filter((c) => c.site === scope.site && c.language === scope.language),
      signal,
    );
    for (const group of groups) {
      assignments.push({
        gapIds: group.gapIds,
        site: scope.site,
        language: scope.language,
        name: group.name,
        clusterId: group.clusterId,
      });
    }
  }
  if (signal.aborted) return false;
  await transaction(deps.runtime, (tx) => saveClustering(tx, week, assignments));
  return true;
}

// ---------------------------------------------------------------- 起草

/** 起草一簇要给模型看的：来信片段、这几张工单我方最后的回复、检索到的已有条目 */
async function draftMaterial(deps: ModelDeps, material: ClusterMaterial, signal: AbortSignal) {
  const { db } = deps.runtime;
  const stores = (await listScopeStores(db)).filter((store) =>
    material.gaps.some((gap) => gap.storeId === store.id),
  );
  const recent = material.gaps.slice(-DRAFT_QUESTIONS_MAX);
  const tickets = [...new Map(recent.map((gap) => [gap.ticketId, gap])).values()].slice(
    -DRAFT_REPLIES_MAX,
  );
  const replies: { ticket: string; reply: string }[] = [];
  for (const gap of tickets) {
    const conversation = await conversationForAi(db, gap.ticketId);
    const reply = conversation?.messages.filter((m) => m.direction === 'outbound').at(-1);
    if (reply) {
      replies.push({ ticket: gap.ticketNumber, reply: reply.body.slice(0, DRAFT_REPLY_MAX_CHARS) });
    }
  }
  const first = stores[0];
  const search = first
    ? await searchKnowledge(
        deps,
        {
          storeId: first.id,
          language: material.language,
          channel: first.platform === 'amazon' ? 'amazon' : 'email',
          intents,
          asOf: deps.runtime.clock.now(),
          query: recent.map((gap) => gap.excerpt).join('\n'),
        },
        { signal },
      )
    : null;
  return {
    stores,
    questions: recent.map((gap) => gap.excerpt),
    replies,
    entries: (search?.entries ?? []).slice(0, DRAFT_ENTRIES_MAX),
  };
}

/** 依据（R-AI-01、K13「依据 2 条缺口来信与「FBM 补发标准」」） */
function basisOf(gaps: number, used: readonly { readonly title: string }[]): string {
  const entries = used.map((hit) => `「${hit.title}」`).join('');
  return `${gaps} 条缺口来信${entries ? `与${entries}` : ''}`;
}

/** 起草一簇（见文件头）：没起草出来的按 E-03 再排一次，用尽记「没生成出来」 */
export async function draftCluster(
  deps: KnowledgeJobDeps,
  payload: KnowledgeDraftPayload,
  { runtime, logger, signal }: Pick<JobContext, 'runtime' | 'logger' | 'signal'>,
): Promise<'drafted' | 'retrying' | 'failed' | 'gone'> {
  const modelDeps = { runtime, clients: deps.clients, logger };
  const material = await clusterMaterial(runtime.db, payload.clusterId, payload.round);
  if (!material) return 'gone';
  const { stores, questions, replies, entries } = await draftMaterial(modelDeps, material, signal);
  const gateway = new ModelGateway(modelDeps);
  const outcome = await gateway.callModel('knowledge', {
    attempt: payload.attempt,
    signal,
    prompt: (versions) =>
      promptFrom(
        [knowledgeDraftPromptV1],
        [knowledgeDraftSchemaV1],
        'knowledge',
        versions,
        (tool) => ({
          intents: INTENT_CHOICES,
          stores: stores.map((store) => store.name).join('、'),
          site: material.site,
          language: LANGUAGE_NAMES[material.language],
          tool,
          cluster_name: material.name,
          questions: JSON.stringify(questions),
          replies: JSON.stringify(replies),
          entries: JSON.stringify(
            entries.map((hit, i) => ({
              no: i + 1,
              layer: knowledgeLayerLabels[hit.layer],
              title: hit.title,
              body: hit.body,
            })),
          ),
        }),
      ),
  });
  throwIfAborted(outcome);
  if (!outcome.ok) {
    const next = await transaction(runtime, async (tx) => {
      const at = await retryLater(tx, payload, outcome, ({ startAfter, ...next }) =>
        tx.enqueue(knowledgeDraftJob, { ...payload, ...next }, { startAfter }),
      );
      if (!at) await failClusterDraft(tx, payload.clusterId, payload.round);
      return at;
    });
    logger.warn(
      { clusterId: payload.clusterId, attempt: payload.attempt, reason: outcome.reason, next },
      next ? '知识缺口没有起草出来，按 E-03 再排一次' : '知识缺口起草重试用尽，记「没生成出来」',
    );
    return next ? 'retrying' : 'failed';
  }
  const output = outcome.output;
  const used = [...new Set(output.usedEntries)].flatMap((no) => entries[no - 1] ?? []);
  const draft: KnowledgeDraft = {
    layer: output.layer,
    title: output.title.trim(),
    body: output.body.trim(),
    storeIds: [...new Set(material.gaps.map((gap) => gap.storeId))],
    languages: [material.language],
    channels: [],
    intents: [...new Set(output.intents)],
    ownerId: null,
    validUntil: null,
  };
  const embedding = await embedDraft(modelDeps, draft, { signal });
  const similar = embedding ? await similarEntry(runtime.db, embedding, draft, ['active']) : null;
  const submitted = similar
    ? await mergeIntoExisting(gateway, logger, similar, draft, { signal })
    : draft;
  const written = await transaction(runtime, (tx) =>
    finishClusterDraft(tx, payload.clusterId, payload.round, {
      draft: submitted,
      ai: {
        title: submitted.title,
        body: submitted.body,
        at: tx.now.toISOString(),
        basis: basisOf(material.gaps.length, used),
        automatic: payload.automatic,
      },
      embedding: similar ? null : embedding,
      existing: similar ? { id: similar.id, version: similar.version } : null,
    }),
  );
  logger.info(
    { clusterId: payload.clusterId, round: payload.round, merged: similar?.id ?? null, written },
    written ? '知识缺口起草好了，进待审核' : '知识缺口起草好时这一簇已关闭或又起草了一次，这次不写',
  );
  return written ? 'drafted' : 'gone';
}

// ---------------------------------------------------------------- 每周一

/** 周汇总（11.4「知识缺口周汇总」，19-13） */
export const GAP_WEEKLY_NOTICE = {
  title: (gaps: number) => `上周新增知识缺口 ${gaps} 个`,
  body: (clusters: number, drafted: number) => `聚成 ${clusters} 类 · 已 ✦ 自动起草 ${drafted} 条`,
  object: (week: string) => ({ type: 'knowledge_gap' as const, id: week, label: 'P16 · 知识缺口' }),
} as const;

/** 做一周（见文件头 ①–③）：各步按自己幂等续跑，停手时返回 */
export async function runKnowledgeWeek(
  deps: KnowledgeJobDeps,
  week: string,
  context: Pick<JobContext, 'runtime' | 'logger' | 'signal'>,
): Promise<void> {
  const { runtime, logger, signal } = context;
  const modelDeps = { runtime, clients: deps.clients, logger };
  if (!(await clusteringOf(runtime.db, week))) {
    if (!(await clusterWeek(modelDeps, week, signal))) return;
  }
  const fresh = await newClusters(runtime.db, week);
  for (const cluster of fresh.slice(0, KNOWLEDGE_GAP_DRAFTS_PER_WEEK)) {
    if (signal.aborted) return;
    const round =
      cluster.draftRound === 0
        ? await transaction(runtime, (tx) => beginClusterDraft(tx, cluster.id))
        : cluster.drafting
          ? cluster.draftRound
          : null;
    if (round === null) continue;
    await draftCluster(
      deps,
      { clusterId: cluster.id, round, automatic: true, attempt: 1, firstFailureAt: null },
      context,
    );
  }
  if (signal.aborted) return;
  await transaction(runtime, async (tx) => {
    const row = await clusteringOf(tx.db, week);
    if (!row || !(await markWeekNotified(tx, week)) || row.gaps === 0) return;
    const copy = GAP_WEEKLY_NOTICE;
    await notifyByRule(
      tx,
      'knowledge_gap_weekly',
      {},
      {
        title: copy.title(row.gaps),
        body: copy.body(row.clusters, row.drafted),
        object: copy.object(week),
      },
    );
  });
  logger.info({ week, at: businessDateTime(runtime.clock.now()) }, '知识缺口周任务做完了');
}

/** 知识库负责人点「✦ AI 起草条目」「重新起草」：开始起草、排任务；这一簇已关闭或正在起草返回 false */
export async function requestClusterDraft(runtime: Runtime, clusterId: string): Promise<boolean> {
  return transaction(runtime, async (tx) => {
    const round = await beginClusterDraft(tx, clusterId);
    if (round === null) return false;
    await tx.enqueue(knowledgeDraftJob, {
      clusterId,
      round,
      automatic: false,
      attempt: 1,
      firstFailureAt: null,
    });
    return true;
  });
}
