import type { KnowledgeDraft, KnowledgeLayer, KnowledgeReviewSource } from '@forcome/contracts';
import { and, eq, inArray } from 'drizzle-orm';
import { announceChange, type DbExecutor, type Tx } from '../core';
import { saveEmbedding, type EntryEmbedding } from './embedding';
import { embedEntriesJob } from './job-definitions';
import type { ReviewAiDraft } from './review-ai';
import { entry, entryVersion, review } from './schema';

/*
 * 进「待审核」的唯一入口（R-KB-03，规格 3.7 createCandidate；待办 20）：FAQ 候选、✦ 缺口起草、✦ 种子起草、人工修改的政策规则，
 * 与相近合并成的「建议修改」都经它。进来的一律是待审：新条目存成 pending_review（不参与检索），改已有条目的只记一版草稿、条目不动。
 * 除人工新建与编辑的其余四层（entries.ts）、重新启用，与部署子命令 import-knowledge 以外，知识只有在这里排队、由审核人点通过
 * （reviews.ts 的 approveReview）才会生效——客户写的文字没有别的路进检索。
 */

export interface ReviewSubmission {
  readonly draft: KnowledgeDraft;
  readonly source: KnowledgeReviewSource;
  /** 分派依据的层；不给为 draft.layer */
  readonly layer?: KnowledgeLayer;
  /** 系统提议的 FAQ 候选 */
  readonly systemProposed?: boolean;
  /** 改的是哪一条已有条目（提交那一刻的版本）；不给为新条目 */
  readonly existing?: { readonly id: string; readonly version: number };
  readonly ai?: ReviewAiDraft | null;
  readonly ticket?: { readonly id: string; readonly number: string } | null;
  readonly clusterId?: string | null;
  readonly sourceNote?: string | null;
  /** 幂等键：同一来源重来返回原来那条 */
  readonly sourceRef?: string | null;
  readonly submitter?: { readonly id: string; readonly name: string } | null;
  /** 入队前已经算好的嵌入（相近比较时算的），省一次 */
  readonly embedding?: EntryEmbedding | null;
}

export interface SubmittedReview {
  readonly reviewId: string;
  readonly entryId: string;
  /** 这次新建的（同一来源重来为 false） */
  readonly created: boolean;
}

export async function submitReview(tx: Tx, input: ReviewSubmission): Promise<SubmittedReview> {
  if (input.sourceRef) {
    const [found] = await tx.db
      .select({ id: review.id, entryId: review.entryId })
      .from(review)
      .where(eq(review.sourceRef, input.sourceRef))
      .limit(1);
    if (found) return { reviewId: found.id, entryId: found.entryId, created: false };
  }
  let entryId: string;
  if (input.existing) {
    entryId = input.existing.id;
    // 同一条目又一版人工修改：还没审的旧的那版不再需要审
    if (input.source === 'manual') {
      await tx.db
        .update(review)
        .set({ status: 'superseded', reviewedAt: tx.now, reason: '又改了一版' })
        .where(
          and(
            eq(review.entryId, entryId),
            eq(review.source, 'manual'),
            eq(review.status, 'pending'),
          ),
        );
    }
  } else {
    const [row] = await tx.db
      .insert(entry)
      .values({
        ...input.draft,
        status: 'pending_review',
        source: input.source,
        createdAt: tx.now,
        updatedAt: tx.now,
      })
      .returning({ id: entry.id, version: entry.version });
    entryId = row!.id;
    await tx.db.insert(entryVersion).values({
      entryId,
      version: row!.version,
      content: input.draft,
      status: 'pending_review',
      changedAt: tx.now,
      changedByName: input.submitter?.name ?? '系统',
    });
    if (input.embedding) await saveEmbedding(tx, entryId, input.embedding);
    await tx.enqueue(embedEntriesJob, {});
  }
  const [created] = await tx.db
    .insert(review)
    .values({
      entryId,
      baseVersion: input.existing?.version ?? null,
      source: input.source,
      systemProposed: input.systemProposed ?? false,
      layer: input.layer ?? input.draft.layer,
      draft: input.draft,
      ai: input.ai ?? null,
      ticketId: input.ticket?.id ?? null,
      ticketNumber: input.ticket?.number ?? null,
      clusterId: input.clusterId ?? null,
      sourceNote: input.sourceNote ?? null,
      sourceRef: input.sourceRef ?? null,
      submitterId: input.submitter?.id ?? null,
      submitterName: input.submitter?.name ?? null,
      submittedAt: tx.now,
      status: 'pending',
    })
    .returning({ id: review.id });
  await announceChange(tx, { topic: 'knowledge' });
  return { reviewId: created!.id, entryId, created: true };
}

/** 不用再审的：撤下（客户又来信）或被新草稿替换（重新起草）。已经审过的不动；返回撤了几条 */
export async function closePendingReviews(
  tx: Tx,
  where:
    | { readonly sourceRef: string }
    | { readonly clusterId: string }
    /** 系统按这张工单提议的 FAQ 候选 */
    | { readonly proposedFrom: string },
  closing: { readonly status: 'withdrawn' | 'superseded'; readonly reason: string },
): Promise<number> {
  const rows = await tx.db
    .update(review)
    .set({ status: closing.status, reason: closing.reason, reviewedAt: tx.now })
    .where(
      and(
        eq(review.status, 'pending'),
        'sourceRef' in where
          ? eq(review.sourceRef, where.sourceRef)
          : 'clusterId' in where
            ? eq(review.clusterId, where.clusterId)
            : and(eq(review.ticketId, where.proposedFrom), review.systemProposed),
      ),
    )
    .returning({ entryId: review.entryId, baseVersion: review.baseVersion });
  // 还没生效过的新条目一起收起来：置 returned（不是 archived——已停用的能重新启用，没审过的不能走那条路生效）
  const fresh = rows.filter((row) => row.baseVersion === null).map((row) => row.entryId);
  if (fresh.length > 0) {
    await tx.db
      .update(entry)
      .set({ status: 'returned', updatedAt: tx.now })
      .where(and(inArray(entry.id, fresh), eq(entry.status, 'pending_review')));
  }
  if (rows.length > 0) await announceChange(tx, { topic: 'knowledge' });
  return rows.length;
}

/** 这张工单有没有还没审的候选（系统提议：已经有一条在等审的不再提议） */
export async function hasPendingReviewOf(db: DbExecutor, ticketId: string): Promise<boolean> {
  return (
    (await db.$count(review, and(eq(review.ticketId, ticketId), eq(review.status, 'pending')))) > 0
  );
}
