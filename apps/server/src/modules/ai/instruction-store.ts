import {
  GLOBAL_INSTRUCTION_SCOPE,
  instructionAuditLabel,
  instructionExamplesError,
  instructionMessages,
  intents,
  NO_INSTRUCTION_OVERRIDES,
  overriddenSectionCount,
  platformLabels,
  storeOverridableSections,
  type InstructionAuditSnapshot,
  type InstructionDetail,
  type InstructionDraftSave,
  type InstructionExample,
  type InstructionIntentList,
  type InstructionOverrides,
  type InstructionPublish,
  type InstructionRollback,
  type InstructionScope,
  type InstructionSections,
  type InstructionVersionMeta,
  type InstructionVersions,
  type InstructionVersionSource,
  type Intent,
  type Platform,
  type PublishGateVerdict,
} from '@forcome/contracts';
import { and, desc, eq, gt, isNull, lte, max, ne, or, sql, type SQL } from 'drizzle-orm';
import { findOrderStore } from '../channel';
import {
  lockConfigRow,
  recordAudit,
  SYSTEM_STORE_SCOPE,
  type Actor,
  type DbExecutor,
  type Tx,
} from '../core';
import { SEND_CONFIG_OFF } from './draft-decide';
import { intentFlowPublishedEvent } from './events';
import { draftIntentLayer, INTENT_FLOWS, structuredRows } from './intent-flow';
import { intentLayer } from './intent-guide';
import {
  byIntent,
  initialInstructions,
  resolveInstructions,
  type IntentInstructions,
  type ScopedOverride,
} from './instructions';
import { intentFlowVersion } from './schema';

/*
 * 处理说明的读写（P19「处理说明」K21；规格 3.8 ai.intent_flow_version、4.4；合并期待办 43，ADR 0014 修订「第 32 片落地」）：
 * - 取值：分诊与起草取这次计算开始时（loadInstructionsAt；流水线是运行记录的计算开始时刻，坐席触发的起草是请求时刻）各范围
 *   生效的版本——生效区间 [发布时刻, 被取代的时刻)；全局那时还没发布过的意图用代码初稿。不按来信到达时刻截断（规格 4.0：计算段
 *   用当时生效的配置版本，按来信时刻截断的只有事实），补跑与重起草的来信用主管此后发布的修正。分诊只用全局（「适用与不适用」与正反例），起草按店铺三层取（instructions.ts 的 resolveInstructions）。用了哪些
 *   版本写进调用记录的清单（manifest.instructions）。
 * - 存草稿：每个「意图 × 范围」至多一个草稿；还没有时由发布版本（全局没有就是代码初稿）建一个，号为该范围已用的最大号 + 1。
 *   带 draftVersion 乐观并发，别人先存过 409。写入只收全局与店铺：平台范围拒绝；店铺不能写「适用与不适用」与正反例。
 * - 发布：发布门（publish-gate.ts）判 passed 才能发；草稿行改为 published、原发布行改为 superseded，同一事务记审计、发
 *   ai.intent_flow_published。回滚：选一版已发布过的，用它的内容新插一行 published（号接着往上，草稿让号），原发布行 superseded；
 *   同样过发布门、记审计、发事件。已发布与已取代的行由触发器拒绝修改（版本只增不改）。
 * 处理说明的行是配置行，加锁用 lockConfigRow（不在工单 → 售后单 → 审批单 → 草稿的链上）。
 */

type VersionRow = typeof intentFlowVersion.$inferSelect;

/** 写入被拒（400）：平台范围、店铺写只能全局的部分、正反例不对等 */
export class InstructionRejectedError extends Error {
  override readonly name = 'InstructionRejectedError';

  constructor(message: string) {
    super(message);
  }
}

/** 别人先改过（409）：草稿的 version 对不上、发布版本已换 */
export class InstructionConflictError extends Error {
  override readonly name = 'InstructionConflictError';

  constructor() {
    super(instructionMessages.stale);
  }
}

/** 发布门没过（409）：带门的判定 */
export class InstructionGateError extends Error {
  override readonly name = 'InstructionGateError';
  readonly verdict: PublishGateVerdict;

  constructor(verdict: PublishGateVerdict) {
    super(verdict.reason ?? instructionMessages.gateUnavailable);
    this.verdict = verdict;
  }
}

/** 店铺不存在（404） */
export class InstructionStoreNotFoundError extends Error {
  override readonly name = 'InstructionStoreNotFoundError';

  constructor() {
    super('没有这个店铺');
  }
}

const isGlobalScope = (scope: InstructionScope) =>
  scope.platform === null && scope.storeId === null;

function scopeWhere(intent: Intent, scope: InstructionScope): SQL {
  return and(
    eq(intentFlowVersion.intent, intent),
    scope.platform === null
      ? isNull(intentFlowVersion.platform)
      : eq(intentFlowVersion.platform, scope.platform),
    scope.storeId === null
      ? isNull(intentFlowVersion.storeId)
      : eq(intentFlowVersion.storeId, scope.storeId),
  )!;
}

function metaOf(row: VersionRow): InstructionVersionMeta {
  return {
    id: row.id,
    versionNo: row.versionNo,
    status: row.status,
    source: row.source,
    rolledBackFromNo: row.rolledBackFromNo,
    createdAt: row.createdAt.toISOString(),
    createdBy: row.createdByName,
    updatedAt: row.updatedAt.toISOString(),
    updatedBy: row.updatedByName,
    publishedAt: row.publishedAt?.toISOString() ?? null,
    publishedBy: row.publishedByName,
    regressionRunId: row.regressionRunId,
    version: row.version,
  };
}

/** 全局行的内容；没有（还没发布过）为代码初稿 */
function globalContentOf(intent: Intent, row: VersionRow | undefined): IntentInstructions {
  return row?.sections
    ? { sections: row.sections, examples: row.examples }
    : initialInstructions(intent);
}

// ---------------------------------------------------------------- 分诊与起草取值

/** 调用记录清单里的处理说明（manifest.instructions）：取值时刻、用了哪些发布版本、哪些意图用的是代码初稿 */
export interface InstructionsManifest {
  readonly at: string;
  readonly versions: readonly {
    readonly intent: Intent;
    /** global、platform:amazon、store:<店铺 id> */
    readonly scope: string;
    readonly versionId: string;
    readonly versionNo: number;
  }[];
  readonly initial: readonly Intent[];
}

/** 一封来信用的处理说明：分诊与起草的意图层，与各自的清单 */
export interface LetterInstructions {
  readonly triageLayer: string;
  readonly draftLayer: string;
  readonly triageManifest: InstructionsManifest;
  readonly draftManifest: InstructionsManifest;
}

const scopeKeyOf = (row: VersionRow) =>
  row.storeId ? `store:${row.storeId}` : row.platform ? `platform:${row.platform}` : 'global';

/**
 * 时刻 at（这次计算开始的时刻）该店铺生效的处理说明：全局、该店铺所在平台、该店铺三层里，发布时刻不晚于 at、到 at 时还没被
 * 取代的版本；清单的 at 记这个时刻
 */
export async function loadInstructionsAt(
  db: DbExecutor,
  store: { readonly id: string; readonly name: string; readonly platform: Platform },
  at: Date,
): Promise<LetterInstructions> {
  const rows = await db
    .select()
    .from(intentFlowVersion)
    .where(
      and(
        ne(intentFlowVersion.status, 'draft'),
        lte(intentFlowVersion.publishedAt, at),
        or(isNull(intentFlowVersion.supersededAt), gt(intentFlowVersion.supersededAt, at)),
        or(
          and(isNull(intentFlowVersion.platform), isNull(intentFlowVersion.storeId)),
          eq(intentFlowVersion.platform, store.platform),
          eq(intentFlowVersion.storeId, store.id),
        ),
      ),
    )
    .orderBy(intentFlowVersion.intent, intentFlowVersion.versionNo);
  const globalRows = new Map(
    rows.filter((r) => r.platform === null && r.storeId === null).map((r) => [r.intent, r]),
  );
  const overrideRows = rows.filter((r) => r.platform !== null || r.storeId !== null);
  const globals = byIntent((intent) => globalContentOf(intent, globalRows.get(intent)));
  const overridesOf = (intent: Intent): ScopedOverride[] =>
    overrideRows
      .filter((r) => r.intent === intent && r.overrides)
      .map((r) => ({
        scope: { platform: r.platform, storeIds: r.storeId ? [r.storeId] : [] },
        updatedAt: r.publishedAt!,
        label: r.storeId ? store.name : platformLabels[r.platform!],
        overrides: r.overrides!,
      }));
  const resolved = byIntent((intent) =>
    resolveInstructions(globals[intent], overridesOf(intent), store),
  );
  const entry = (row: VersionRow) => ({
    intent: row.intent,
    scope: scopeKeyOf(row),
    versionId: row.id,
    versionNo: row.versionNo,
  });
  const initial = intents.filter((intent) => !globalRows.has(intent));
  const triageManifest = {
    at: at.toISOString(),
    versions: [...globalRows.values()].map(entry),
    initial,
  };
  return {
    triageLayer: intentLayer(globals),
    draftLayer: draftIntentLayer(resolved),
    triageManifest,
    draftManifest: {
      ...triageManifest,
      versions: [...triageManifest.versions, ...overrideRows.map(entry)],
    },
  };
}

// ---------------------------------------------------------------- P19 的读

async function scopeRows(db: DbExecutor, intent: Intent, scope: InstructionScope) {
  return db
    .select()
    .from(intentFlowVersion)
    .where(scopeWhere(intent, scope))
    .orderBy(desc(intentFlowVersion.versionNo));
}

/** 左栏：12 个意图，各自全局的发布版本号与草稿号 */
export async function instructionIntentList(db: DbExecutor): Promise<InstructionIntentList> {
  const rows = await db
    .select({
      intent: intentFlowVersion.intent,
      status: intentFlowVersion.status,
      versionNo: intentFlowVersion.versionNo,
    })
    .from(intentFlowVersion)
    .where(
      and(
        isNull(intentFlowVersion.platform),
        isNull(intentFlowVersion.storeId),
        ne(intentFlowVersion.status, 'superseded'),
      ),
    );
  const no = (intent: Intent, status: 'draft' | 'published') =>
    rows.find((r) => r.intent === intent && r.status === status)?.versionNo ?? null;
  return {
    items: intents.map((intent) => ({
      intent,
      publishedNo: no(intent, 'published'),
      draftNo: no(intent, 'draft'),
    })),
  };
}

async function storeOf(db: DbExecutor, storeId: string) {
  const store = await findOrderStore(db, SYSTEM_STORE_SCOPE, storeId);
  if (!store) throw new InstructionStoreNotFoundError();
  return store;
}

/** 结构化部分（只读 · 代码执行）：代码给的四行，默认发送方式与置信度阈值取发送配置（第 47 张建表前一律「关」） */
function structuredOf(intent: Intent) {
  return [
    ...structuredRows(intent),
    {
      label: '默认发送方式',
      value: INTENT_FLOWS[intent].autoSendLocked
        ? '待审草稿（锁定，不能放开自动发送）'
        : '待审草稿',
    },
    { label: '置信度阈值', value: `${SEND_CONFIG_OFF.threshold}%` },
  ];
}

/** 一个意图在所选范围（全局或某店铺）的处理说明 */
export async function instructionDetail(
  db: DbExecutor,
  intent: Intent,
  storeId: string | null,
): Promise<InstructionDetail> {
  const store = storeId ? await storeOf(db, storeId) : null;
  const scope: InstructionScope = { platform: null, storeId };
  const rows = await scopeRows(db, intent, scope);
  const published = rows.find((r) => r.status === 'published');
  const draft = rows.find((r) => r.status === 'draft');
  const globalRow = store
    ? (await scopeRows(db, intent, GLOBAL_INSTRUCTION_SCOPE)).find((r) => r.status === 'published')
    : (draft ?? published);
  const content = globalContentOf(intent, globalRow);
  return {
    intent,
    storeId,
    storeName: store?.name ?? null,
    published: published ? metaOf(published) : null,
    draft: draft ? metaOf(draft) : null,
    sections: content.sections,
    examples: [...content.examples],
    overrides: store
      ? (draft?.overrides ?? published?.overrides ?? NO_INSTRUCTION_OVERRIDES)
      : null,
    initial: !store && !globalRow,
    structured: structuredOf(intent),
  };
}

/** 历史版本与对比：本范围的全部版本，新的在前 */
export async function instructionVersions(
  db: DbExecutor,
  intent: Intent,
  storeId: string | null,
): Promise<InstructionVersions> {
  if (storeId) await storeOf(db, storeId);
  const rows = await scopeRows(db, intent, { platform: null, storeId });
  return {
    intent,
    storeId,
    items: rows.map((row) => ({
      ...metaOf(row),
      sections: row.sections,
      overrides: row.overrides,
      examples: row.examples,
    })),
  };
}

/** 本范围的草稿（发布前查发布门用）；没有为 null */
export async function instructionDraftOf(
  db: DbExecutor,
  intent: Intent,
  scope: InstructionScope,
): Promise<InstructionVersionMeta | null> {
  const row = (await scopeRows(db, intent, scope)).find((r) => r.status === 'draft');
  return row ? metaOf(row) : null;
}

/** 本范围某一版（回滚前查发布门用）；不是本范围已发布过的为 null */
export async function publishedVersionOf(
  db: DbExecutor,
  intent: Intent,
  scope: InstructionScope,
  versionId: string,
): Promise<InstructionVersionMeta | null> {
  const [row] = await db
    .select()
    .from(intentFlowVersion)
    .where(
      and(
        scopeWhere(intent, scope),
        eq(intentFlowVersion.id, versionId),
        ne(intentFlowVersion.status, 'draft'),
      ),
    );
  return row ? metaOf(row) : null;
}

/** P18「覆盖项」的「处理说明 N」：各店铺在用的覆盖共覆盖了几段（各意图相加） */
export async function instructionOverrideCounts(db: DbExecutor): Promise<Map<string, number>> {
  const rows = await db
    .select({ storeId: intentFlowVersion.storeId, overrides: intentFlowVersion.overrides })
    .from(intentFlowVersion)
    .where(
      and(eq(intentFlowVersion.status, 'published'), sql`${intentFlowVersion.storeId} IS NOT NULL`),
    );
  const counts = new Map<string, number>();
  for (const row of rows) {
    if (!row.storeId || !row.overrides) continue;
    counts.set(row.storeId, (counts.get(row.storeId) ?? 0) + overriddenSectionCount(row.overrides));
  }
  return counts;
}

// ---------------------------------------------------------------- 写

/** 写入只收全局与店铺（协调者 2026-12-11 定）；店铺要存在 */
async function writableScope(db: DbExecutor, scope: InstructionScope): Promise<string | null> {
  if (scope.platform !== null)
    throw new InstructionRejectedError(instructionMessages.platformScope);
  return scope.storeId ? (await storeOf(db, scope.storeId)).name : null;
}

function actorFields(actor: Actor) {
  return actor.kind === 'member'
    ? { id: actor.memberId, name: actor.name }
    : { id: null, name: '系统' };
}

/** 一次存草稿的改动：全局为五段与正反例，店铺为四段覆盖（null = 删掉这一段的覆盖） */
export interface InstructionPatch {
  readonly sections?: Partial<InstructionSections>;
  readonly overrides?: Partial<InstructionOverrides>;
  readonly examples?: readonly InstructionExample[];
}

function checkPatch(
  intent: Intent,
  scope: InstructionScope,
  patch: InstructionPatch,
): InstructionPatch {
  if (isGlobalScope(scope)) {
    if (patch.overrides) throw new InstructionRejectedError(instructionMessages.storeOnlyOverrides);
    if (patch.examples) {
      const problem = instructionExamplesError(intent, patch.examples);
      if (problem) throw new InstructionRejectedError(problem);
    }
    return patch;
  }
  if (patch.sections || patch.examples) {
    throw new InstructionRejectedError(instructionMessages.globalOnly);
  }
  const overrides: Partial<Record<keyof InstructionOverrides, string | null>> = {};
  for (const [section, text] of Object.entries(patch.overrides ?? {})) {
    if (!(storeOverridableSections as readonly string[]).includes(section)) {
      throw new InstructionRejectedError(instructionMessages.globalOnly);
    }
    if (text !== null && text !== undefined && text.trim() === '') {
      throw new InstructionRejectedError(instructionMessages.emptyOverride);
    }
    overrides[section as keyof InstructionOverrides] = text?.trim() ?? null;
  }
  return { overrides };
}

/**
 * 改本范围的草稿（没有就由发布版本建一个）：expectedVersion 为 undefined 时不核对（采纳修改建议另有核对），null 时要求还没有草稿，
 * 数字时要求草稿的 version 对得上
 */
export async function writeDraft(
  tx: Tx,
  actor: Actor,
  intent: Intent,
  scope: InstructionScope,
  patch: InstructionPatch,
  options: {
    readonly expectedVersion?: number | null;
    readonly source?: InstructionVersionSource;
  } = {},
): Promise<VersionRow> {
  await writableScope(tx.db, scope);
  const checked = checkPatch(intent, scope, patch);
  const [draft] = await lockConfigRow(
    tx,
    intentFlowVersion,
    and(scopeWhere(intent, scope), eq(intentFlowVersion.status, 'draft'))!,
    'update',
  );
  const expected = options.expectedVersion;
  if (expected !== undefined && (expected === null ? draft : draft?.version !== expected)) {
    throw new InstructionConflictError();
  }
  const by = actorFields(actor);
  if (draft) {
    const [row] = await tx.db
      .update(intentFlowVersion)
      .set({
        ...(draft.sections ? { sections: { ...draft.sections, ...checked.sections } } : {}),
        ...(draft.overrides ? { overrides: { ...draft.overrides, ...checked.overrides } } : {}),
        ...(checked.examples ? { examples: [...checked.examples] } : {}),
        updatedAt: tx.now,
        updatedById: by.id,
        updatedByName: by.name,
        version: sql`${intentFlowVersion.version} + 1`,
      })
      .where(eq(intentFlowVersion.id, draft.id))
      .returning();
    return row!;
  }
  const rows = await scopeRows(tx.db, intent, scope);
  const published = rows.find((r) => r.status === 'published');
  const base = globalContentOf(intent, published);
  const [row] = await tx.db
    .insert(intentFlowVersion)
    .values({
      intent,
      platform: null,
      storeId: scope.storeId,
      versionNo: (rows[0]?.versionNo ?? 0) + 1,
      status: 'draft',
      source: options.source ?? 'edit',
      sections: isGlobalScope(scope) ? { ...base.sections, ...checked.sections } : null,
      overrides: isGlobalScope(scope)
        ? null
        : { ...(published?.overrides ?? NO_INSTRUCTION_OVERRIDES), ...checked.overrides },
      examples: isGlobalScope(scope) ? [...(checked.examples ?? base.examples)] : [],
      createdAt: tx.now,
      createdById: by.id,
      createdByName: by.name,
      updatedAt: tx.now,
      updatedById: by.id,
      updatedByName: by.name,
    })
    .onConflictDoNothing()
    .returning();
  // 别人同时建了草稿（部分唯一索引）
  if (!row) throw new InstructionConflictError();
  return row;
}

/** PUT …/draft：存草稿（见 writeDraft） */
export async function saveInstructionDraft(
  tx: Tx,
  actor: Actor,
  intent: Intent,
  input: InstructionDraftSave,
): Promise<InstructionVersionMeta> {
  const row = await writeDraft(
    tx,
    actor,
    intent,
    input.scope,
    { sections: input.sections, overrides: input.overrides, examples: input.examples },
    { expectedVersion: input.draftVersion },
  );
  return metaOf(row);
}

function snapshotOf(
  intent: Intent,
  scope: InstructionScope,
  row: VersionRow | undefined,
): InstructionAuditSnapshot {
  // 第一次发布：前值是代码初稿（全局）或没有覆盖（店铺）
  const initial = isGlobalScope(scope) ? initialInstructions(intent) : null;
  return {
    intent,
    storeId: scope.storeId,
    versionNo: row?.versionNo ?? null,
    sections: row ? row.sections : (initial?.sections ?? null),
    overrides: row ? row.overrides : initial ? null : NO_INSTRUCTION_OVERRIDES,
    examples: row ? row.examples : [...(initial?.examples ?? [])],
    rolledBackFromNo: row?.rolledBackFromNo ?? null,
    regressionRunId: row?.regressionRunId ?? null,
  };
}

/** 把本范围在用的那一版改为被取代（发布与回滚的第一步）；返回它 */
async function supersedePublished(tx: Tx, intent: Intent, scope: InstructionScope) {
  const [current] = await lockConfigRow(
    tx,
    intentFlowVersion,
    and(scopeWhere(intent, scope), eq(intentFlowVersion.status, 'published'))!,
    'update',
  );
  return current;
}

async function markSuperseded(tx: Tx, row: VersionRow): Promise<void> {
  await tx.db
    .update(intentFlowVersion)
    .set({
      status: 'superseded',
      supersededAt: tx.now,
      version: sql`${intentFlowVersion.version} + 1`,
    })
    .where(eq(intentFlowVersion.id, row.id));
}

async function afterPublish(
  tx: Tx,
  actor: Actor,
  input: {
    readonly intent: Intent;
    readonly scope: InstructionScope;
    readonly storeName: string | null;
    readonly previous: VersionRow | undefined;
    readonly published: VersionRow;
  },
): Promise<void> {
  const { intent, scope, previous, published } = input;
  const rollback = published.source === 'rollback';
  await recordAudit(tx, actor, {
    action: rollback ? 'setting.instruction_rollback' : 'setting.instruction_publish',
    objectType: 'setting',
    objectId: published.id,
    objectLabel: instructionAuditLabel(intent, input.storeName),
    ...(scope.storeId ? { storeId: scope.storeId } : {}),
    before: snapshotOf(intent, scope, previous),
    after: snapshotOf(intent, scope, published),
  });
  await tx.publish(intentFlowPublishedEvent, {
    intent,
    platform: scope.platform,
    storeId: scope.storeId,
    versionId: published.id,
    versionNo: published.versionNo,
    previousVersionId: previous?.id ?? null,
    rolledBackFromId: published.rolledBackFromId,
    publishedById: actor.kind === 'member' ? actor.memberId : null,
  });
}

/** POST …/publish：发布草稿（发布门的判定由调用方先取好；草稿的 version 对不上 409） */
export async function publishInstructionDraft(
  tx: Tx,
  actor: Actor,
  intent: Intent,
  input: InstructionPublish,
  verdict: PublishGateVerdict,
): Promise<InstructionVersionMeta> {
  const storeName = await writableScope(tx.db, input.scope);
  const [draft] = await lockConfigRow(
    tx,
    intentFlowVersion,
    and(
      scopeWhere(intent, input.scope),
      eq(intentFlowVersion.id, input.draftId),
      eq(intentFlowVersion.status, 'draft'),
    )!,
    'update',
  );
  if (!draft || draft.version !== input.draftVersion) throw new InstructionConflictError();
  if (verdict.outcome !== 'passed') throw new InstructionGateError(verdict);
  if (draft.sections && draft.sections.applicability.trim() === '') {
    throw new InstructionRejectedError(instructionMessages.applicabilityRequired);
  }
  const previous = await supersedePublished(tx, intent, input.scope);
  if (previous) await markSuperseded(tx, previous);
  const by = actorFields(actor);
  const [published] = await tx.db
    .update(intentFlowVersion)
    .set({
      status: 'published',
      publishedAt: tx.now,
      publishedById: by.id,
      publishedByName: by.name,
      regressionRunId: verdict.runId,
      version: sql`${intentFlowVersion.version} + 1`,
    })
    .where(eq(intentFlowVersion.id, draft.id))
    .returning();
  await afterPublish(tx, actor, {
    intent,
    scope: input.scope,
    storeName,
    previous,
    published: published!,
  });
  return metaOf(published!);
}

/**
 * POST …/rollback：用选中那一版的内容发布一个新版本（号接着往上；本范围有草稿时草稿让号到下一个），原发布行改为被取代。
 * publishedId 是点回滚时看到的发布版本，已换了 409
 */
export async function rollbackInstructions(
  tx: Tx,
  actor: Actor,
  intent: Intent,
  input: InstructionRollback,
  verdict: PublishGateVerdict,
): Promise<InstructionVersionMeta> {
  const storeName = await writableScope(tx.db, input.scope);
  const current = await supersedePublished(tx, intent, input.scope);
  if (!current || current.id !== input.publishedId) throw new InstructionConflictError();
  const [target] = await tx.db
    .select()
    .from(intentFlowVersion)
    .where(
      and(
        scopeWhere(intent, input.scope),
        eq(intentFlowVersion.id, input.toVersionId),
        ne(intentFlowVersion.status, 'draft'),
      ),
    );
  if (!target) throw new InstructionRejectedError(instructionMessages.noRollbackTarget);
  if (target.id === current.id)
    throw new InstructionRejectedError(instructionMessages.sameAsPublished);
  if (verdict.outcome !== 'passed') throw new InstructionGateError(verdict);
  const [draft] = await lockConfigRow(
    tx,
    intentFlowVersion,
    and(scopeWhere(intent, input.scope), eq(intentFlowVersion.status, 'draft'))!,
    'update',
  );
  const [{ top } = { top: 0 }] = await tx.db
    .select({ top: max(intentFlowVersion.versionNo) })
    .from(intentFlowVersion)
    .where(scopeWhere(intent, input.scope));
  const highest = top ?? 0;
  // 草稿总是本范围最大的号：回滚出的版本接过这个号，草稿让到下一个
  const versionNo = draft ? draft.versionNo : highest + 1;
  if (draft) {
    await tx.db
      .update(intentFlowVersion)
      .set({ versionNo: highest + 1, version: sql`${intentFlowVersion.version} + 1` })
      .where(eq(intentFlowVersion.id, draft.id));
  }
  await markSuperseded(tx, current);
  const by = actorFields(actor);
  const [published] = await tx.db
    .insert(intentFlowVersion)
    .values({
      intent,
      platform: null,
      storeId: input.scope.storeId,
      versionNo,
      status: 'published',
      source: 'rollback',
      sections: target.sections,
      overrides: target.overrides,
      examples: target.examples,
      rolledBackFromId: target.id,
      rolledBackFromNo: target.versionNo,
      createdAt: tx.now,
      createdById: by.id,
      createdByName: by.name,
      updatedAt: tx.now,
      updatedById: by.id,
      updatedByName: by.name,
      publishedAt: tx.now,
      publishedById: by.id,
      publishedByName: by.name,
      regressionRunId: verdict.runId,
    })
    .returning();
  await afterPublish(tx, actor, {
    intent,
    scope: input.scope,
    storeName,
    previous: current,
    published: published!,
  });
  return metaOf(published!);
}
