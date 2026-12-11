import type {
  GapReason,
  KnowledgeDraft,
  KnowledgeGapCluster,
  KnowledgeGaps,
  ReplyLanguage,
  Site,
} from '@forcome/contracts';
import { and, asc, count, desc, eq, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm';
import {
  announceChange,
  FieldValidationError,
  OptimisticLockError,
  updateWithVersion,
  type Actor,
  type DbExecutor,
  type Tx,
} from '../core';
import type { EntryEmbedding } from './embedding';
import { findEntry } from './entries';
import { closePendingReviews, submitReview } from './review-queue';
import type { ReviewAiDraft } from './review-ai';
import { gap, gapCluster, gapWeek, review } from './schema';

/*
 * 知识缺口（R-KB-04、K13；规格 3.7；待办 20）：
 * - 记录（recordGap）：来源接口在这里，各来源在各自的待办里调——转人工三种由 ai 订阅 ticket.status_changed 记（本张接上，
 *   contracts gapReasonOfHandoff 判计不计），置信度低于 60% 第 21 张，拒绝原因与改事实第 22 张，抽检第 50 张；来源被撤销的
 *   withdrawGap 撤回；
 * - 聚类与起草由 ai 的 ai.knowledge_weekly 做（knowledge 不写提示词），这里给它取数与写结果；
 * - 一簇有草稿待审核时点「重新起草」，新草稿替换待审核里的旧草稿；草稿通过、关联已有条目或「无需处理」后这一簇关闭。
 */

/** 来信片段最多这么多字 */
export const GAP_EXCERPT_MAX = 160;

/** 来信片段：第一个问句，没有就取开头（K13 的「问题」写它） */
export function gapExcerpt(text: string): string {
  const plain = text.replace(/\s+/g, ' ').trim();
  const question = /[¿]?[^.!?。！？]*[?？]/u.exec(plain)?.[0]?.trim();
  const picked = question && question.length > 8 ? question : plain;
  return picked.length > GAP_EXCERPT_MAX ? `${picked.slice(0, GAP_EXCERPT_MAX - 1)}…` : picked;
}

export interface GapInput {
  readonly reason: GapReason;
  /** 来源的唯一标识（状态变更记录、草稿、抽检记录的 id）：同一来源只记一次 */
  readonly sourceRef: string;
  readonly ticketId: string;
  readonly ticketNumber: string;
  readonly storeId: string;
  readonly site: Site;
  readonly language: ReplyLanguage;
  /** 来信正文（客户写的）：存它的片段 */
  readonly letter: string;
  readonly occurredAt: Date;
}

/** 记一个知识缺口；同一来源已经记过的不再记（撤回过的恢复），返回是不是新记的 */
export async function recordGap(tx: Tx, input: GapInput): Promise<boolean> {
  const excerpt = gapExcerpt(input.letter);
  if (!excerpt) return false;
  const rows = await tx.db
    .insert(gap)
    .values({
      reason: input.reason,
      sourceRef: input.sourceRef,
      ticketId: input.ticketId,
      ticketNumber: input.ticketNumber,
      storeId: input.storeId,
      site: input.site,
      language: input.language,
      excerpt,
      occurredAt: input.occurredAt,
      createdAt: tx.now,
    })
    .onConflictDoNothing()
    .returning({ id: gap.id });
  if (rows.length === 0) {
    await tx.db
      .update(gap)
      .set({ withdrawnAt: null })
      .where(and(eq(gap.reason, input.reason), eq(gap.sourceRef, input.sourceRef)));
  }
  await announceChange(tx, { topic: 'knowledge' });
  return rows.length > 0;
}

/** 来源的操作被撤销：撤回这个缺口（已经聚进簇的也不再算） */
export async function withdrawGap(
  tx: Tx,
  source: Pick<GapInput, 'reason' | 'sourceRef'>,
): Promise<void> {
  await tx.db
    .update(gap)
    .set({ withdrawnAt: tx.now })
    .where(
      and(
        eq(gap.reason, source.reason),
        eq(gap.sourceRef, source.sourceRef),
        isNull(gap.withdrawnAt),
      ),
    );
  await announceChange(tx, { topic: 'knowledge' });
}

// ---------------------------------------------------------------- 聚类（ai.knowledge_weekly 用）

export interface OpenGap {
  readonly id: string;
  readonly site: Site;
  readonly language: ReplyLanguage;
  readonly excerpt: string;
  readonly ticketNumber: string;
}

/** 还没聚进簇的缺口（before 之前发生的），按发生先后 */
export async function gapsToCluster(db: DbExecutor, before: Date): Promise<OpenGap[]> {
  return db
    .select({
      id: gap.id,
      site: gap.site,
      language: gap.language,
      excerpt: gap.excerpt,
      ticketNumber: gap.ticketNumber,
    })
    .from(gap)
    .where(and(isNull(gap.clusterId), isNull(gap.withdrawnAt), lt(gap.occurredAt, before)))
    .orderBy(asc(gap.occurredAt), asc(gap.id));
}

export interface OpenCluster {
  readonly id: string;
  readonly name: string;
  readonly site: Site;
  readonly language: ReplyLanguage;
  readonly excerpts: readonly string[];
}

/** 开着的簇与它们的来信片段（新缺口与它们相近的并进去，不另起一簇） */
export async function openClusters(db: DbExecutor): Promise<OpenCluster[]> {
  const clusters = await db
    .select({
      id: gapCluster.id,
      name: gapCluster.name,
      site: gapCluster.site,
      language: gapCluster.language,
    })
    .from(gapCluster)
    .where(eq(gapCluster.status, 'open'))
    .orderBy(asc(gapCluster.createdAt), asc(gapCluster.id));
  if (clusters.length === 0) return [];
  const gaps = await db
    .select({ clusterId: gap.clusterId, excerpt: gap.excerpt })
    .from(gap)
    .where(
      and(
        inArray(
          gap.clusterId,
          clusters.map((c) => c.id),
        ),
        isNull(gap.withdrawnAt),
      ),
    )
    .orderBy(asc(gap.occurredAt));
  return clusters.map((cluster) => ({
    ...cluster,
    excerpts: gaps.filter((g) => g.clusterId === cluster.id).map((g) => g.excerpt),
  }));
}

/** 聚类的结果：一组缺口并进已有的簇（clusterId），或新起一簇（name） */
export interface ClusterAssignment {
  readonly gapIds: readonly string[];
  readonly site: Site;
  readonly language: ReplyLanguage;
  readonly name: string;
  readonly clusterId: string | null;
}

/** 写一周的聚类结果（一个事务，重来时已经聚进簇的不再动）；gap_week.clusters 是这周的缺口聚成几类，并进已有簇的也算 */
export async function saveClustering(
  tx: Tx,
  week: string,
  assignments: readonly ClusterAssignment[],
): Promise<void> {
  let gaps = 0;
  const touched = new Set<string>();
  for (const assignment of assignments) {
    let clusterId = assignment.clusterId;
    if (clusterId === null) {
      const [row] = await tx.db
        .insert(gapCluster)
        .values({
          name: assignment.name,
          site: assignment.site,
          language: assignment.language,
          week,
          createdAt: tx.now,
          updatedAt: tx.now,
        })
        .returning({ id: gapCluster.id });
      clusterId = row!.id;
    }
    const assigned = await tx.db
      .update(gap)
      .set({ clusterId })
      .where(and(inArray(gap.id, [...assignment.gapIds]), isNull(gap.clusterId)))
      .returning({ id: gap.id });
    gaps += assigned.length;
    if (assigned.length > 0) touched.add(clusterId);
  }
  await tx.db
    .insert(gapWeek)
    .values({ week, gaps, clusters: touched.size, drafted: 0, clusteredAt: tx.now })
    .onConflictDoNothing();
  await announceChange(tx, { topic: 'knowledge' });
}

/** 这一周聚过没有、结果如何 */
export async function clusteringOf(
  db: DbExecutor,
  week: string,
): Promise<typeof gapWeek.$inferSelect | null> {
  const [row] = await db.select().from(gapWeek).where(eq(gapWeek.week, week)).limit(1);
  return row ?? null;
}

export interface NewCluster {
  readonly id: string;
  /** 已经起草过几次（0 为还没起草过） */
  readonly draftRound: number;
  /** 正在起草（worker 中途停过的，这一次续跑接着做） */
  readonly drafting: boolean;
}

/** 这一周新出现、还开着的簇，按簇内来信数从多到少 */
export async function newClusters(db: DbExecutor, week: string): Promise<NewCluster[]> {
  const rows = await db
    .select({
      id: gapCluster.id,
      draftRound: gapCluster.draftRound,
      draftStatus: gapCluster.draftStatus,
    })
    .from(gapCluster)
    .leftJoin(gap, and(eq(gap.clusterId, gapCluster.id), isNull(gap.withdrawnAt)))
    .where(and(eq(gapCluster.week, week), eq(gapCluster.status, 'open')))
    .groupBy(gapCluster.id)
    .orderBy(desc(count(gap.id)), asc(gapCluster.createdAt), asc(gapCluster.id));
  return rows.map(({ draftStatus, ...row }) => ({ ...row, drafting: draftStatus === 'drafting' }));
}

/** 周汇总发过了（没有新增的不发，也记）：抢到的返回 true，同一周只发一次 */
export async function markWeekNotified(tx: Tx, week: string): Promise<boolean> {
  const rows = await tx.db
    .update(gapWeek)
    .set({ notifiedAt: tx.now })
    .where(and(eq(gapWeek.week, week), isNull(gapWeek.notifiedAt)))
    .returning({ week: gapWeek.week });
  return rows.length > 0;
}

/** 重数这一周自动起草好了几簇：草稿进过待审核的（含已经审过的） */
async function countWeekDrafted(tx: Tx, week: string): Promise<void> {
  const [row] = await tx.db
    .select({ n: sql<number>`count(DISTINCT ${gapCluster.id})::int` })
    .from(gapCluster)
    .innerJoin(review, eq(review.clusterId, gapCluster.id))
    .where(and(eq(gapCluster.week, week), sql`${review.ai} ->> 'automatic' = 'true'`));
  await tx.db
    .update(gapWeek)
    .set({ drafted: row?.n ?? 0 })
    .where(eq(gapWeek.week, week));
}

// ---------------------------------------------------------------- 起草

/** 起草一簇要的全部材料 */
export interface ClusterMaterial {
  readonly id: string;
  readonly round: number;
  readonly name: string;
  readonly site: Site;
  readonly language: ReplyLanguage;
  readonly gaps: readonly {
    readonly ticketId: string;
    readonly ticketNumber: string;
    readonly storeId: string;
    readonly excerpt: string;
  }[];
}

/** 起草中停了这么久还没有结果的（worker 停过、任务丢了）可以再起草：E-03 的重试最长 21 分钟 */
const DRAFT_STALE_AFTER_MS = 30 * 60_000;

/** 开始起草一簇：第几次加 1、写上「起草中」。已经关闭、或正在起草的为 null */
export async function beginClusterDraft(tx: Tx, clusterId: string): Promise<number | null> {
  const [row] = await tx.db
    .update(gapCluster)
    .set({
      draftRound: sql`${gapCluster.draftRound} + 1`,
      draftStatus: 'drafting',
      draftStartedAt: tx.now,
      updatedAt: tx.now,
    })
    .where(
      and(
        eq(gapCluster.id, clusterId),
        eq(gapCluster.status, 'open'),
        or(
          ne(gapCluster.draftStatus, 'drafting'),
          lt(gapCluster.draftStartedAt, new Date(tx.now.getTime() - DRAFT_STALE_AFTER_MS)),
        ),
      ),
    )
    .returning({ round: gapCluster.draftRound });
  if (!row) return null;
  await announceChange(tx, { topic: 'knowledge' });
  return row.round;
}

/** 起草的材料；这一簇已经关闭、或又开始了新一次起草的为 null（旧的那次不再写结果） */
export async function clusterMaterial(
  db: DbExecutor,
  clusterId: string,
  round: number,
): Promise<ClusterMaterial | null> {
  const [cluster] = await db.select().from(gapCluster).where(eq(gapCluster.id, clusterId)).limit(1);
  if (!cluster || cluster.status !== 'open' || cluster.draftRound !== round) return null;
  const gaps = await db
    .select({
      ticketId: gap.ticketId,
      ticketNumber: gap.ticketNumber,
      storeId: gap.storeId,
      excerpt: gap.excerpt,
    })
    .from(gap)
    .where(and(eq(gap.clusterId, clusterId), isNull(gap.withdrawnAt)))
    .orderBy(asc(gap.occurredAt));
  return {
    id: cluster.id,
    round,
    name: cluster.name,
    site: cluster.site,
    language: cluster.language,
    gaps,
  };
}

/** 一簇起草好了：替换待审核里的旧草稿，新草稿进待审核。期间关闭或又起草了一次的不写，返回 false */
export async function finishClusterDraft(
  tx: Tx,
  clusterId: string,
  round: number,
  result: {
    readonly draft: KnowledgeDraft;
    readonly ai: ReviewAiDraft;
    readonly embedding: EntryEmbedding | null;
    /** 与已有条目相近：合并成对它的建议修改（R-KB-02） */
    readonly existing: { readonly id: string; readonly version: number } | null;
  },
): Promise<boolean> {
  const [cluster] = await tx.db
    .update(gapCluster)
    .set({ draftStatus: 'none', updatedAt: tx.now })
    .where(
      and(
        eq(gapCluster.id, clusterId),
        eq(gapCluster.status, 'open'),
        eq(gapCluster.draftRound, round),
        eq(gapCluster.draftStatus, 'drafting'),
      ),
    )
    .returning({ week: gapCluster.week });
  if (!cluster) return false;
  await closePendingReviews(tx, { clusterId }, { status: 'superseded', reason: '重新起草' });
  await submitReview(tx, {
    draft: result.draft,
    source: result.existing ? 'suggestion' : 'gap_draft',
    ...(result.existing ? { existing: result.existing } : {}),
    ai: result.ai,
    clusterId,
    sourceRef: `gap_cluster:${clusterId}:${round}`,
    embedding: result.embedding,
  });
  if (result.ai.automatic) await countWeekDrafted(tx, cluster.week);
  return true;
}

/** 一簇没起草出来（重试用尽） */
export async function failClusterDraft(tx: Tx, clusterId: string, round: number): Promise<void> {
  await tx.db
    .update(gapCluster)
    .set({ draftStatus: 'failed', updatedAt: tx.now })
    .where(
      and(
        eq(gapCluster.id, clusterId),
        eq(gapCluster.draftRound, round),
        eq(gapCluster.draftStatus, 'drafting'),
      ),
    );
  await announceChange(tx, { topic: 'knowledge' });
}

// ---------------------------------------------------------------- 知识缺口页签（K13）

/** 开着的簇里的缺口数（页签上的数） */
export async function openGapCount(db: DbExecutor): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(gap)
    .innerJoin(gapCluster, eq(gap.clusterId, gapCluster.id))
    .where(and(eq(gapCluster.status, 'open'), isNull(gap.withdrawnAt)));
  return row?.n ?? 0;
}

export async function knowledgeGaps(db: DbExecutor): Promise<KnowledgeGaps> {
  const [weeks, waiting, clusters] = await Promise.all([
    db.select().from(gapWeek).orderBy(desc(gapWeek.week)).limit(1),
    db.$count(gap, and(isNull(gap.clusterId), isNull(gap.withdrawnAt))),
    db.select().from(gapCluster).where(eq(gapCluster.status, 'open')),
  ]);
  const ids = clusters.map((cluster) => cluster.id);
  const [gaps, drafts] =
    ids.length === 0
      ? [[], []]
      : await Promise.all([
          db
            .select()
            .from(gap)
            .where(and(inArray(gap.clusterId, ids), isNull(gap.withdrawnAt)))
            .orderBy(desc(gap.occurredAt), asc(gap.id)),
          db
            .select()
            .from(review)
            .where(and(inArray(review.clusterId, ids), eq(review.status, 'pending'))),
        ]);
  const week = weeks[0];
  const fresh = week ? await db.$count(gapCluster, eq(gapCluster.week, week.week)) : 0;
  const listed = clusters
    .map((cluster): KnowledgeGapCluster => {
      const draft = drafts.find((row) => row.clusterId === cluster.id);
      return {
        id: cluster.id,
        version: cluster.version,
        name: cluster.name,
        site: cluster.site,
        language: cluster.language,
        gaps: gaps
          .filter((row) => row.clusterId === cluster.id)
          .map((row) => ({
            id: row.id,
            question: row.excerpt,
            ticketNumber: row.ticketNumber,
            reason: row.reason,
            at: row.occurredAt.toISOString(),
          })),
        // 重新起草的时候旧草稿还在待审核里，先写「起草中」
        draftState:
          cluster.draftStatus === 'drafting' ? 'drafting' : draft ? 'pending' : cluster.draftStatus,
        draft: draft
          ? {
              automatic: draft.ai?.automatic ?? false,
              at: draft.ai?.at ?? draft.submittedAt.toISOString(),
              basis: draft.ai?.basis ?? '',
              layer: draft.draft.layer,
              body: draft.draft.body,
              storeIds: draft.draft.storeIds,
              languages: draft.draft.languages,
            }
          : null,
      };
    })
    .filter((cluster) => cluster.gaps.length > 0)
    // 来信多的在前，一样多的最近来信的在前（K13）
    .sort((a, b) => b.gaps.length - a.gaps.length || b.gaps[0]!.at.localeCompare(a.gaps[0]!.at));
  return {
    week: week
      ? {
          at: week.clusteredAt.toISOString(),
          gaps: week.gaps,
          clusters: week.clusters,
          newClusters: fresh,
          drafted: week.drafted,
        }
      : null,
    waiting,
    clusters: listed,
  };
}

async function openCluster(tx: Tx, id: string) {
  const [row] = await tx.db.select().from(gapCluster).where(eq(gapCluster.id, id)).limit(1);
  return row ?? null;
}

/** 关联已有条目（K29 ④）：这一簇关闭，条目标「被缺口引用」；待审核里的草稿不用再审。没有这一簇为 null */
export async function linkCluster(
  tx: Tx,
  actor: Extract<Actor, { kind: 'member' }>,
  id: string,
  input: { readonly version: number; readonly entryIds: readonly string[] },
): Promise<{ readonly linked: true } | null> {
  const cluster = await openCluster(tx, id);
  if (!cluster) return null;
  if (cluster.status !== 'open' || cluster.version !== input.version) {
    throw new OptimisticLockError('knowledge.gap_cluster', id);
  }
  const entryIds = [...new Set(input.entryIds)];
  for (const entryId of entryIds) {
    const row = await findEntry(tx.db, entryId);
    if (!row || row.status === 'pending_review' || row.status === 'returned') {
      throw new FieldValidationError({ entryIds: '有条目已经不在知识库里了' });
    }
  }
  await updateWithVersion(
    tx,
    gapCluster,
    { id, version: cluster.version },
    {
      status: 'linked',
      linkedEntryIds: entryIds,
      resolvedAt: tx.now,
      resolvedByName: actor.name,
      updatedAt: tx.now,
    },
  );
  await closePendingReviews(
    tx,
    { clusterId: id },
    { status: 'superseded', reason: '缺口已关联已有条目' },
  );
  await announceChange(tx, { topic: 'knowledge' });
  return { linked: true };
}

/** 无需处理（K29 ④：5 秒撤销窗口过后才提交，不留痕迹）：已经关闭的不动，返回 dismissed: false */
export async function dismissCluster(
  tx: Tx,
  actor: Extract<Actor, { kind: 'member' }>,
  id: string,
): Promise<{ readonly dismissed: boolean }> {
  const rows = await tx.db
    .update(gapCluster)
    .set({
      status: 'dismissed',
      resolvedAt: tx.now,
      resolvedByName: actor.name,
      updatedAt: tx.now,
      version: sql`${gapCluster.version} + 1`,
    })
    .where(and(eq(gapCluster.id, id), eq(gapCluster.status, 'open')))
    .returning({ id: gapCluster.id });
  if (rows.length === 0) return { dismissed: false };
  await closePendingReviews(
    tx,
    { clusterId: id },
    { status: 'superseded', reason: '缺口无需处理' },
  );
  await announceChange(tx, { topic: 'knowledge' });
  return { dismissed: true };
}

/** 这些条目里哪些被缺口关联过（预览标「被缺口引用」） */
export async function linkedByGap(db: DbExecutor, entryId: string): Promise<boolean> {
  const n = await db.$count(
    gapCluster,
    and(
      eq(gapCluster.status, 'linked'),
      sql`${gapCluster.linkedEntryIds} @> ARRAY[${entryId}]::uuid[]`,
    ),
  );
  return n > 0;
}
