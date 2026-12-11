import { businessDate } from '@forcome/calendar';
import {
  knowledgeDraftErrors,
  knowledgeFieldMessages,
  type AuditSnapshot,
  type KnowledgeAccess,
  type KnowledgeDraft,
  type KnowledgeEntryInput,
  type KnowledgeEntryUpdate,
  type KnowledgeSaveResult,
} from '@forcome/contracts';
import { eq } from 'drizzle-orm';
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
import { knowledgeEntryPublishedEvent } from './events';
import { embedEntriesJob } from './job-definitions';
import { submitReview, type ReviewSubmission, type SubmittedReview } from './review-queue';
import { entry, entryVersion } from './schema';

/*
 * 知识条目的新建、编辑、续期、停用与重新启用（PRD P16、R-KB-01～03，K29 ②；规格 3.7；待办 20）：
 * - 谁能改哪一层按 knowledgeAccessOf（10.1），接口与这里都挡；
 * - 政策规则的新建与编辑以来源「人工修改」进待审核：新建的先存成 pending_review，改已有的条目不动、旧版继续生效（R-KB-03）；改到
 *   或改出政策规则这一层的都算。续期改的是有效期：能审核政策规则的人（客服主管）点的直接生效，别人（知识库负责人）点的同样进
 *   待审核。其余层保存即生效；
 * - 每次改动版本加 1、存一版（entry_version）、记审计，生效的发 knowledge.entry_published，并排补算嵌入；
 * - 停用与重新启用立即生效：停用后不参与检索；重新启用时已过有效期的按已过期算。
 */

export type EntryRow = typeof entry.$inferSelect;

/** 条目的内容（抽屉里的全部字段） */
export function contentOf(row: EntryRow): KnowledgeDraft {
  return {
    layer: row.layer,
    title: row.title,
    body: row.body,
    storeIds: [...row.storeIds],
    languages: [...row.languages],
    channels: [...row.channels],
    intents: [...row.intents],
    ownerId: row.ownerId,
    validUntil: row.validUntil,
  };
}

/** 规范化：首尾空白、换行、多选去重 */
export function normalizeDraft(draft: KnowledgeDraft): KnowledgeDraft {
  return {
    layer: draft.layer,
    title: draft.title.replace(/\s+/g, ' ').trim(),
    body: draft.body.replace(/\r\n?/g, '\n').trim(),
    storeIds: [...new Set(draft.storeIds)],
    languages: [...new Set(draft.languages)],
    channels: [...new Set(draft.channels)],
    intents: [...new Set(draft.intents)],
    ownerId: draft.ownerId,
    validUntil: draft.validUntil,
  };
}

/** 两份内容是不是一样（多选不分先后） */
export function sameContent(a: KnowledgeDraft, b: KnowledgeDraft): boolean {
  const key = (draft: KnowledgeDraft) => {
    const d = normalizeDraft(draft);
    return JSON.stringify([
      d.layer,
      d.title,
      d.body,
      [...d.storeIds].sort(),
      [...d.languages].sort(),
      [...d.channels].sort(),
      [...d.intents].sort(),
      d.ownerId,
      d.validUntil,
    ]);
  };
  return key(a) === key(b);
}

/** 审计的前后值 */
export async function knowledgeSnapshot(
  db: DbExecutor,
  content: KnowledgeDraft,
  status: EntryRow['status'],
  reason: string | null = null,
): Promise<AuditSnapshot<'setting.knowledge_create'>> {
  const { ownerId, ...rest } = content;
  const owner = ownerId ? ((await memberNamesById(db, [ownerId])).get(ownerId) ?? null) : null;
  return { ...rest, owner, status, reason };
}

/** 审计的对象名 */
export const entryLabel = (title: string) => `知识库 · ${title}`;

/** 操作人写进版本记录的名字 */
export const actorNameOf = (actor: Actor) => (actor.kind === 'member' ? actor.name : '系统');

/** 引用到的店铺、负责人是否存在：由接口给（店铺在 channel，knowledge 不依赖它） */
export interface DraftReferences {
  readonly storeIds: ReadonlySet<string>;
  readonly ownerIds: ReadonlySet<string>;
}

/** 内容的校验：填错抛 FieldValidationError */
export function assertValidDraft(
  draft: KnowledgeDraft,
  refs: DraftReferences,
  now: Date,
  options: { readonly keepOwnerId?: string | null } = {},
): void {
  const errors = knowledgeDraftErrors(draft, { today: businessDate(now) });
  if (
    draft.ownerId !== null &&
    draft.ownerId !== (options.keepOwnerId ?? null) &&
    !refs.ownerIds.has(draft.ownerId)
  ) {
    errors.ownerId = knowledgeFieldMessages.owner;
  }
  if (draft.storeIds.some((id) => !refs.storeIds.has(id))) errors.storeIds = '有不存在的店铺';
  if (Object.keys(errors).length > 0) throw new FieldValidationError(errors);
}

export async function findEntry(db: DbExecutor, id: string): Promise<EntryRow | null> {
  const [row] = await db.select().from(entry).where(eq(entry.id, id)).limit(1);
  return row ?? null;
}

async function saveVersion(tx: Tx, row: EntryRow, changedByName: string): Promise<void> {
  await tx.db.insert(entryVersion).values({
    entryId: row.id,
    version: row.version,
    content: contentOf(row),
    status: row.status,
    changedAt: tx.now,
    changedByName,
  });
}

/** 生效的一版：推送、发事件、补算嵌入 */
async function announceEntry(tx: Tx, row: EntryRow): Promise<void> {
  await announceChange(tx, { topic: 'knowledge' });
  await tx.enqueue(embedEntriesJob, {});
  if (row.status === 'active') {
    await tx.publish(knowledgeEntryPublishedEvent, { entryId: row.id, version: row.version });
  }
}

/** 建一条条目（第 1 版） */
export async function insertEntry(
  tx: Tx,
  input: {
    readonly content: KnowledgeDraft;
    readonly status: 'active' | 'pending_review';
    readonly source: EntryRow['source'];
    readonly changedByName: string;
  },
): Promise<EntryRow> {
  const [row] = await tx.db
    .insert(entry)
    .values({
      ...input.content,
      status: input.status,
      source: input.source,
      createdAt: tx.now,
      updatedAt: tx.now,
    })
    .returning();
  await saveVersion(tx, row!, input.changedByName);
  await announceEntry(tx, row!);
  return row!;
}

/** 改一条条目：版本加 1、存一版；版本对不上抛 OptimisticLockError */
export async function changeEntry(
  tx: Tx,
  target: { readonly id: string; readonly version: number },
  change: {
    readonly content: KnowledgeDraft;
    readonly status: EntryRow['status'];
    readonly changedByName: string;
  },
): Promise<EntryRow> {
  const row = await updateWithVersion(tx, entry, target, {
    ...change.content,
    status: change.status,
    updatedAt: tx.now,
  });
  await saveVersion(tx, row, change.changedByName);
  await announceEntry(tx, row);
  return row;
}

/** 待审核的新条目通过（还是第 1 版：之前没有生效过，不加版本）：写上通过时的内容并生效 */
export async function activateEntry(
  tx: Tx,
  id: string,
  change: { readonly content: KnowledgeDraft; readonly changedByName: string },
): Promise<EntryRow> {
  const [row] = await tx.db
    .update(entry)
    .set({ ...change.content, status: 'active', updatedAt: tx.now })
    .where(eq(entry.id, id))
    .returning();
  if (!row) throw new Error(`知识条目不见了：${id}`);
  await tx.db
    .insert(entryVersion)
    .values({
      entryId: row.id,
      version: row.version,
      content: contentOf(row),
      status: row.status,
      changedAt: tx.now,
      changedByName: change.changedByName,
    })
    .onConflictDoUpdate({
      target: [entryVersion.entryId, entryVersion.version],
      set: {
        content: contentOf(row),
        status: row.status,
        changedAt: tx.now,
        changedByName: change.changedByName,
      },
    });
  await announceEntry(tx, row);
  return row;
}

/** 到期日在 now 那天还有没有效 */
export function notExpired(validUntil: string | null, now: Date): boolean {
  return validUntil === null || validUntil >= businessDate(now);
}

/** 新建条目（K29 ②）：政策规则进待审核，其余直接生效 */
export async function createEntry(
  tx: Tx,
  actor: Extract<Actor, { kind: 'member' }>,
  access: KnowledgeAccess,
  input: KnowledgeEntryInput,
  refs: DraftReferences,
): Promise<KnowledgeSaveResult> {
  if (!access.create.includes(input.layer)) {
    throw new AccessDeniedError('没有新建这一层知识条目的权限');
  }
  const draft = normalizeDraft(input);
  assertValidDraft(draft, refs, tx.now);
  if (draft.layer === 'policy') {
    const { entryId } = await submitReview(tx, {
      draft,
      source: 'manual',
      submitter: { id: actor.memberId, name: actor.name },
    });
    await recordAudit(tx, actor, {
      action: 'setting.knowledge_submit',
      objectType: 'setting',
      objectId: entryId,
      objectLabel: entryLabel(draft.title),
      after: await knowledgeSnapshot(tx.db, draft, 'pending_review'),
    });
    return { id: entryId, outcome: 'submitted' };
  }
  const row = await insertEntry(tx, {
    content: draft,
    status: 'active',
    source: 'manual',
    changedByName: actor.name,
  });
  await recordAudit(tx, actor, {
    action: 'setting.knowledge_create',
    objectType: 'setting',
    objectId: row.id,
    objectLabel: entryLabel(row.title),
    after: await knowledgeSnapshot(tx.db, draft, 'active'),
  });
  return { id: row.id, outcome: 'saved' };
}

/** 生效过的条目（能编辑、续期、停用的）：待审核与退回的不是 */
async function liveEntry(tx: Tx, id: string): Promise<EntryRow | null> {
  const row = await findEntry(tx.db, id);
  return row && row.status !== 'pending_review' && row.status !== 'returned' ? row : null;
}

function assertEditable(access: KnowledgeAccess, row: EntryRow): void {
  if (!access.edit.includes(row.layer)) {
    throw new AccessDeniedError('没有编辑这一层知识条目的权限');
  }
}

/** 一版修改进待审核（旧版继续生效） */
async function submitChange(
  tx: Tx,
  actor: Extract<Actor, { kind: 'member' }>,
  row: EntryRow,
  draft: KnowledgeDraft,
): Promise<KnowledgeSaveResult> {
  await submitReview(tx, {
    draft,
    source: 'manual',
    existing: { id: row.id, version: row.version },
    // 改出政策规则这一层的也由客服主管审核
    layer: 'policy',
    submitter: { id: actor.memberId, name: actor.name },
  });
  await announceChange(tx, { topic: 'knowledge' });
  await recordAudit(tx, actor, {
    action: 'setting.knowledge_submit',
    objectType: 'setting',
    objectId: row.id,
    objectLabel: entryLabel(row.title),
    before: await knowledgeSnapshot(tx.db, contentOf(row), row.status),
    after: await knowledgeSnapshot(tx.db, draft, 'pending_review'),
  });
  return { id: row.id, outcome: 'submitted' };
}

/** 编辑条目：没有这条为 null；版本对不上 409 */
export async function updateEntry(
  tx: Tx,
  actor: Extract<Actor, { kind: 'member' }>,
  access: KnowledgeAccess,
  id: string,
  input: KnowledgeEntryUpdate,
  refs: DraftReferences,
): Promise<KnowledgeSaveResult | null> {
  const row = await liveEntry(tx, id);
  if (!row) return null;
  assertEditable(access, row);
  if (!access.edit.includes(input.layer)) {
    throw new AccessDeniedError('没有编辑这一层知识条目的权限');
  }
  if (row.version !== input.version) throw new OptimisticLockError('knowledge.entry', id);
  const draft = normalizeDraft(input);
  assertValidDraft(draft, refs, tx.now, { keepOwnerId: row.ownerId });
  const before = contentOf(row);
  if (sameContent(before, draft)) return { id, outcome: 'saved' };
  if (row.layer === 'policy' || draft.layer === 'policy') {
    return submitChange(tx, actor, row, draft);
  }
  const updated = await changeEntry(
    tx,
    { id, version: row.version },
    {
      content: draft,
      status: row.status === 'archived' ? 'archived' : 'active',
      changedByName: actor.name,
    },
  );
  await recordAudit(tx, actor, {
    action: 'setting.knowledge_update',
    objectType: 'setting',
    objectId: id,
    objectLabel: entryLabel(updated.title),
    before: await knowledgeSnapshot(tx.db, before, row.status),
    after: await knowledgeSnapshot(tx.db, draft, updated.status),
  });
  return { id, outcome: 'saved' };
}

/** 续期（即将过期横幅与有效期筛选里）：新的到期日不能早于今天；已过期的随之恢复有效 */
export async function renewEntry(
  tx: Tx,
  actor: Extract<Actor, { kind: 'member' }>,
  access: KnowledgeAccess,
  id: string,
  input: { readonly version: number; readonly validUntil: string },
): Promise<KnowledgeSaveResult | null> {
  const row = await liveEntry(tx, id);
  if (!row) return null;
  assertEditable(access, row);
  if (row.version !== input.version) throw new OptimisticLockError('knowledge.entry', id);
  if (input.validUntil < businessDate(tx.now)) {
    throw new FieldValidationError({ validUntil: knowledgeFieldMessages.validUntilPast });
  }
  const before = contentOf(row);
  const draft = { ...before, validUntil: input.validUntil };
  if (row.layer === 'policy' && !access.review.includes('policy')) {
    return submitChange(tx, actor, row, draft);
  }
  const updated = await changeEntry(
    tx,
    { id, version: row.version },
    {
      content: draft,
      status: row.status === 'archived' ? 'archived' : 'active',
      changedByName: actor.name,
    },
  );
  await recordAudit(tx, actor, {
    action: 'setting.knowledge_renew',
    objectType: 'setting',
    objectId: id,
    objectLabel: entryLabel(row.title),
    before: await knowledgeSnapshot(tx.db, before, row.status),
    after: await knowledgeSnapshot(tx.db, draft, updated.status),
  });
  return { id, outcome: 'saved' };
}

/** 停用、重新启用（停用后不参与检索，可重新启用） */
export async function toggleEntry(
  tx: Tx,
  actor: Extract<Actor, { kind: 'member' }>,
  access: KnowledgeAccess,
  id: string,
  input: { readonly version: number; readonly to: 'archived' | 'active' },
): Promise<KnowledgeSaveResult | null> {
  const row = await liveEntry(tx, id);
  if (!row) return null;
  assertEditable(access, row);
  if (row.version !== input.version) throw new OptimisticLockError('knowledge.entry', id);
  const status =
    input.to === 'archived'
      ? 'archived'
      : notExpired(row.validUntil, tx.now)
        ? 'active'
        : 'expired';
  if (status === row.status) return { id, outcome: 'saved' };
  const content = contentOf(row);
  await changeEntry(
    tx,
    { id, version: row.version },
    { content, status, changedByName: actor.name },
  );
  await recordAudit(tx, actor, {
    action: input.to === 'archived' ? 'setting.knowledge_archive' : 'setting.knowledge_restore',
    objectType: 'setting',
    objectId: id,
    objectLabel: entryLabel(row.title),
    before: await knowledgeSnapshot(tx.db, content, row.status),
    after: await knowledgeSnapshot(tx.db, content, status),
  });
  return { id, outcome: 'saved' };
}

/**
 * 成员提交进待审核（P05「标记为 FAQ 候选」，合并期待办 20）：经 submitReview 入队，记审计「提交知识审核」（对象是待审的条目；改已有条目
 * 的建议修改记那一条）
 */
export async function submitByMember(
  tx: Tx,
  actor: Extract<Actor, { kind: 'member' }>,
  submission: Omit<ReviewSubmission, 'submitter'>,
): Promise<SubmittedReview> {
  const submitted = await submitReview(tx, {
    ...submission,
    submitter: { id: actor.memberId, name: actor.name },
  });
  if (submitted.created) {
    await recordAudit(tx, actor, {
      action: 'setting.knowledge_submit',
      objectType: 'setting',
      objectId: submitted.entryId,
      objectLabel: entryLabel(submission.draft.title),
      after: await knowledgeSnapshot(tx.db, submission.draft, 'pending_review'),
    });
  }
  return submitted;
}
