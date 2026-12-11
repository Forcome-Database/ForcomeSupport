import {
  KNOWLEDGE_RETURN_REASON_REQUIRED,
  knowledgeBodyEdited,
  type KnowledgeAccess,
  type KnowledgeEntryInput,
  type KnowledgeReview,
  type KnowledgeSaveResult,
  type TicketStatus,
} from '@forcome/contracts';
import { and, asc, eq, inArray } from 'drizzle-orm';
import {
  AccessDeniedError,
  announceChange,
  FieldValidationError,
  OptimisticLockError,
  recordAudit,
  updateWithVersion,
  type Actor,
  type DbExecutor,
  type Tx,
} from '../core';
import { memberNamesById } from '../org';
import {
  activateEntry,
  assertValidDraft,
  changeEntry,
  entryLabel,
  findEntry,
  knowledgeSnapshot,
  normalizeDraft,
  notExpired,
  type DraftReferences,
} from './entries';
import { entry, gap, gapCluster, review } from './schema';

/*
 * 「待审核」的列表与审核（R-KB-01 按层分派、R-KB-03，K12；待办 20）：
 * - 列表只有分给自己的、还没审的（knowledgeAccessOf 的 review），先来的在前；
 * - 通过、改后通过：写上抽屉里此刻的内容，新条目生效（第 1 版），改已有条目的写进原条目、版本加 1；审核人只能通过到自己审核的层
 *   （不能把沉淀问答改成政策规则自己放行）。改已有条目时要带抽屉里看到的现有版本，期间有人改过 409；
 * - 退回：原因必填；新条目置 returned，不再显示；缺口起草被退回的，那一簇回到「还没有草稿」，可以再起草或关联已有条目；
 * - 缺口起草通过后，那一簇关联上它、关闭；
 * - 审计：通过、改后通过（前值是待审的原稿）、退回（带原因）。
 */

type ReviewRow = typeof review.$inferSelect;

/** 工单此刻的状态（查看者店铺范围内的；由接口从 ticket 取，knowledge 不依赖它） */
export type TicketStatusesByNumber = (
  numbers: readonly string[],
) => Promise<ReadonlyMap<string, TicketStatus>>;

/** 分给这位成员的、还没审的条数 */
export async function pendingReviewCount(db: DbExecutor, access: KnowledgeAccess): Promise<number> {
  if (access.review.length === 0) return 0;
  return db.$count(
    review,
    and(eq(review.status, 'pending'), inArray(review.layer, [...access.review])),
  );
}

/** 「待审核」页签的列表（见文件头） */
export async function listReviews(
  db: DbExecutor,
  access: KnowledgeAccess,
  ticketStatuses: TicketStatusesByNumber,
): Promise<KnowledgeReview[]> {
  if (access.review.length === 0) return [];
  const rows = await db
    .select()
    .from(review)
    .where(and(eq(review.status, 'pending'), inArray(review.layer, [...access.review])))
    .orderBy(asc(review.submittedAt), asc(review.id));
  if (rows.length === 0) return [];
  const existingIds = rows.filter((r) => r.baseVersion !== null).map((r) => r.entryId);
  const clusterIds = rows.flatMap((r) => r.clusterId ?? []);
  const [existing, clusters, gaps, statuses] = await Promise.all([
    existingIds.length === 0 ? [] : db.select().from(entry).where(inArray(entry.id, existingIds)),
    clusterIds.length === 0
      ? []
      : db
          .select({ id: gapCluster.id, name: gapCluster.name })
          .from(gapCluster)
          .where(inArray(gapCluster.id, clusterIds)),
    clusterIds.length === 0
      ? []
      : db
          .select({ clusterId: gap.clusterId, ticketNumber: gap.ticketNumber })
          .from(gap)
          .where(inArray(gap.clusterId, clusterIds))
          .orderBy(asc(gap.occurredAt)),
    ticketStatuses([...new Set(rows.flatMap((r) => r.ticketNumber ?? []))]),
  ]);
  const owners = await memberNamesById(
    db,
    existing.flatMap((row) => row.ownerId ?? []),
  );
  const entryById = new Map(existing.map((row) => [row.id, row]));
  const clusterById = new Map(clusters.map((row) => [row.id, row]));
  return rows.map((row): KnowledgeReview => {
    const current = row.baseVersion === null ? undefined : entryById.get(row.entryId);
    return {
      id: row.id,
      version: row.version,
      source: row.source,
      systemProposed: row.systemProposed,
      draft: row.draft,
      ticket: row.ticketNumber
        ? { number: row.ticketNumber, status: statuses.get(row.ticketNumber) ?? null }
        : null,
      reference: referenceOf(row, current?.version, clusterById.get(row.clusterId ?? '')?.name),
      submitter: row.submitterName ?? (row.systemProposed ? '系统' : null),
      submittedAt: row.submittedAt.toISOString(),
      ai: row.ai ? { at: row.ai.at, basis: row.ai.basis } : null,
      existing: current
        ? {
            id: current.id,
            title: current.title,
            body: current.body,
            version: current.version,
            ownerName: current.ownerId ? (owners.get(current.ownerId) ?? null) : null,
          }
        : null,
      gapTickets: row.clusterId
        ? [...new Set(gaps.filter((g) => g.clusterId === row.clusterId).map((g) => g.ticketNumber))]
        : [],
    };
  });
}

/** 列表里来源的写法（K12）：工单号、缺口「…」、回放 · …、v3 → v4、新建 */
function referenceOf(
  row: ReviewRow,
  currentVersion: number | undefined,
  clusterName: string | undefined,
): string {
  if (row.ticketNumber) return row.ticketNumber;
  if (clusterName) return `缺口「${clusterName}」`;
  if (row.sourceNote) return row.sourceNote;
  if (currentVersion !== undefined) return `v${currentVersion} → v${currentVersion + 1}`;
  return '新建';
}

async function pendingReview(
  tx: Tx,
  access: KnowledgeAccess,
  id: string,
  version: number,
): Promise<ReviewRow | null> {
  const [row] = await tx.db.select().from(review).where(eq(review.id, id)).limit(1);
  if (!row) return null;
  if (!access.review.includes(row.layer)) {
    throw new AccessDeniedError('这条不分给你审核');
  }
  // 已经审过、撤下或被替换的：与版本对不上同一种提示（G7）
  if (row.status !== 'pending' || row.version !== version) {
    throw new OptimisticLockError('knowledge.review', id);
  }
  return row;
}

/** 通过或改后通过（见文件头）；没有这条为 null */
export async function approveReview(
  tx: Tx,
  actor: Extract<Actor, { kind: 'member' }>,
  access: KnowledgeAccess,
  id: string,
  input: KnowledgeEntryInput & {
    readonly version: number;
    readonly existingVersion: number | null;
  },
  refs: DraftReferences,
): Promise<KnowledgeSaveResult | null> {
  const row = await pendingReview(tx, access, id, input.version);
  if (!row) return null;
  const draft = normalizeDraft(input);
  if (!access.review.includes(draft.layer)) {
    throw new FieldValidationError({ layer: '只能归入由你审核的层' });
  }
  assertValidDraft(draft, refs, tx.now, { keepOwnerId: row.draft.ownerId });
  const edited = knowledgeBodyEdited(row.draft.body, draft.body);
  await updateWithVersion(
    tx,
    review,
    { id, version: row.version },
    {
      status: edited ? 'approved_edited' : 'approved',
      reviewerId: actor.memberId,
      reviewerName: actor.name,
      reviewedAt: tx.now,
    },
  );
  let entryId: string;
  if (row.baseVersion === null) {
    const activated = await activateEntry(tx, row.entryId, {
      content: draft,
      changedByName: actor.name,
    });
    entryId = activated.id;
  } else {
    const current = await findEntry(tx.db, row.entryId);
    if (!current || current.version !== input.existingVersion) {
      throw new OptimisticLockError('knowledge.entry', row.entryId);
    }
    const status =
      current.status === 'archived'
        ? 'archived'
        : notExpired(draft.validUntil, tx.now)
          ? 'active'
          : 'expired';
    const changed = await changeEntry(
      tx,
      { id: current.id, version: current.version },
      { content: draft, status, changedByName: actor.name },
    );
    entryId = changed.id;
  }
  if (row.clusterId) {
    await tx.db
      .update(gapCluster)
      .set({
        status: 'linked',
        linkedEntryIds: [entryId],
        resolvedAt: tx.now,
        resolvedByName: actor.name,
        updatedAt: tx.now,
      })
      .where(and(eq(gapCluster.id, row.clusterId), eq(gapCluster.status, 'open')));
  }
  await announceChange(tx, { topic: 'knowledge' });
  await recordAudit(tx, actor, {
    action: edited ? 'setting.knowledge_approve_edited' : 'setting.knowledge_approve',
    objectType: 'setting',
    objectId: entryId,
    objectLabel: entryLabel(draft.title),
    before: await knowledgeSnapshot(tx.db, row.draft, 'pending_review'),
    after: await knowledgeSnapshot(tx.db, draft, 'active'),
  });
  return { id: entryId, outcome: 'saved' };
}

/** 退回（原因必填）；没有这条为 null */
export async function returnReview(
  tx: Tx,
  actor: Extract<Actor, { kind: 'member' }>,
  access: KnowledgeAccess,
  id: string,
  input: { readonly version: number; readonly reason: string },
): Promise<KnowledgeSaveResult | null> {
  const row = await pendingReview(tx, access, id, input.version);
  if (!row) return null;
  const reason = input.reason.trim();
  if (!reason) throw new FieldValidationError({ reason: KNOWLEDGE_RETURN_REASON_REQUIRED });
  await updateWithVersion(
    tx,
    review,
    { id, version: row.version },
    {
      status: 'returned',
      reviewerId: actor.memberId,
      reviewerName: actor.name,
      reviewedAt: tx.now,
      reason,
    },
  );
  if (row.baseVersion === null) {
    await tx.db
      .update(entry)
      .set({ status: 'returned', updatedAt: tx.now })
      .where(eq(entry.id, row.entryId));
  }
  await announceChange(tx, { topic: 'knowledge' });
  await recordAudit(tx, actor, {
    action: 'setting.knowledge_return',
    objectType: 'setting',
    objectId: row.entryId,
    objectLabel: entryLabel(row.draft.title),
    before: await knowledgeSnapshot(tx.db, row.draft, 'pending_review'),
    after: await knowledgeSnapshot(tx.db, row.draft, 'returned', reason),
  });
  return { id: row.entryId, outcome: 'saved' };
}
