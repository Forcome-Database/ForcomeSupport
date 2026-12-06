import {
  apiErrorSchema,
  isChatModelUse,
  isIntentBoundModelUse,
  MIN_OUTPUT_TOKENS_WITH_THINKING,
  MODEL_CATALOG,
  modelBreakerCardSchema,
  modelFailureWords,
  modelKindOf,
  modelPausePreviewSchema,
  modelSettingsSaveSchema,
  modelSettingsSchema,
  modelUseLabels,
  modelUses,
  noFallbackModelUses,
  type ChatModelUse,
  type ModelBreakerCard,
  type ModelPausePreview as ModelPausePreviewBody,
  type ModelSettings,
  type ModelUse,
  type ModelUseEdit,
  type ModelUseRow,
  type ModelVersionOption,
} from '@forcome/contracts';
import { createRoute, OpenAPIHono } from '@hono/zod-openapi';
import { and, eq, gte, lte, sql } from 'drizzle-orm';
import {
  recordAudit,
  transaction,
  type Actor,
  type DbExecutor,
  type Runtime,
  type Tx,
} from '../core';
import { breakerKey, breakerOpenCounts, breakerStates, type BreakerRow } from './model-breaker';
import { fallbackConfigured, type ModelUseConfig } from './model-gateway';
import { modelCall, modelObserved, modelUse } from './schema';

/*
 * P25「模型」与 P26 模型熔断卡的服务与接口（合并期第 6 片，规格 3.2 HTTP、4.6；PRD P25、P26，原型 SettingsModels、SettingsHealth、
 * K28）。会话与权限（settings.admin_system，只有管理员）由组装根在挂这组路由之前加上（integration 不依赖 org，app.ts）。
 * 提示词与模式的可选版本由 ai 经端口 ModelPromptCatalog 给（提示词归 ai，ADR 0005 第四批）；「会被暂停的意图与格」由第 47、51 张经
 * 端口 ModelPausePreview 接上；「排队等 AI 的来信」由第 18 张经端口 AiBacklog 接上（本张都先给空）。
 */

/** ai 登记的提示词与输出模式版本（K28 下拉；保存时校验版本存在） */
export interface ModelPromptCatalog {
  versions(use: ChatModelUse): {
    readonly prompts: readonly { readonly version: string; readonly addedAt: string }[];
    readonly schemas: readonly { readonly version: string; readonly label: string }[];
  };
}

/** 「暂停对象」：这些改动会暂停哪些已放开的意图与已升档的格（第 47、51 张接上；本张为空，保存不弹二次确认） */
export interface ModelPausePreview {
  preview(
    db: DbExecutor,
    changes: readonly ModelUseEdit[],
  ): Promise<ModelPausePreviewBody['items']>;
}

/** P26「排队等 AI 的来信 N 封 · 最早 hh:mm」（第 18 张由 ai.pipeline_run 算） */
export interface AiBacklog {
  backlog(db: DbExecutor): Promise<{ readonly count: number; readonly earliest: Date } | null>;
}

export const emptyPromptCatalog: ModelPromptCatalog = {
  versions: () => ({ prompts: [], schemas: [] }),
};
export const noPausePreview: ModelPausePreview = { preview: () => Promise.resolve([]) };
export const noAiBacklog: AiBacklog = { backlog: () => Promise.resolve(null) };

/** 保存时的错误：字段不对（400）、行被别人改过（409） */
export class ModelSettingsError extends Error {
  override name = 'ModelSettingsError';
  readonly status: 400 | 409;
  constructor(status: 400 | 409, message: string) {
    super(message);
    this.status = status;
  }
}

const MONTH_DAY = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  month: '2-digit',
  day: '2-digit',
});
function monthDay(at: Date | string): string {
  const parts = MONTH_DAY.formatToParts(new Date(at));
  const pick = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${pick('month')}-${pick('day')}`;
}

/** 熔断打开的原因（P25 横幅「5 分钟内超时 6 次」）：只有一种失败写它的叫法，几种混着写「失败 n 次」 */
export function breakerReasonWords(reason: BreakerRow['openReason']): string {
  if (!reason) return '';
  const kinds = Object.entries(reason.byOutcome).filter(([, n]) => n > 0);
  if (kinds.length === 1) {
    const [kind, n] = kinds[0] as [string, number];
    const word = modelFailureWords[kind as keyof typeof modelFailureWords] ?? '失败';
    return `5 分钟内${word} ${n} 次`;
  }
  return `5 分钟内失败 ${reason.failures} 次`;
}

function editOf(row: ModelUseConfig): Omit<ModelUseEdit, 'use' | 'version'> {
  return {
    primaryModel: row.primaryModel,
    fallbackModel: row.fallbackModel,
    thinking: row.thinking,
    maxOutputTokens: row.maxOutputTokens,
    timeoutSeconds: row.timeoutSeconds,
    promptVersion: row.promptVersion,
    schemaVersion: row.schemaVersion,
  };
}

function versionOptions(
  catalog: ModelPromptCatalog,
  use: ModelUse,
  row: ModelUseConfig,
): { prompts: ModelVersionOption[]; schemas: ModelVersionOption[] } {
  if (!isChatModelUse(use)) return { prompts: [], schemas: [] };
  const versions = catalog.versions(use);
  return {
    prompts: [...versions.prompts].reverse().map((p) => ({
      version: p.version,
      label:
        p.version === row.promptVersion && row.promptVersionSetAt
          ? `${p.version} · ${monthDay(row.promptVersionSetAt)} ${row.promptVersionSetByName ?? ''}`.trim()
          : `${p.version} · ${monthDay(p.addedAt)}`,
    })),
    schemas: [...versions.schemas]
      .reverse()
      .map((s) => ({ version: s.version, label: `${use}-schema ${s.version} · ${s.label}` })),
  };
}

/** P25 的数据：11 行、可选的模型与版本 */
export async function modelSettings(
  db: DbExecutor,
  now: Date,
  catalog: ModelPromptCatalog,
): Promise<ModelSettings> {
  const rows = await db.select().from(modelUse);
  const byUse = new Map(rows.map((r) => [r.use, r]));
  const keys = rows.flatMap((r) => [
    { use: r.use, model: r.primaryModel },
    ...(r.fallbackModel ? [{ use: r.use, model: r.fallbackModel }] : []),
  ]);
  const states = await breakerStates(db, keys);
  const observed = await db.select().from(modelObserved);
  const since = new Date(now.getTime() - 24 * 3_600_000);
  const stats = await db
    .select({
      use: modelCall.use,
      calls: sql<number>`count(*)`.mapWith(Number),
      failed: sql<number>`count(*) FILTER (WHERE ${modelCall.outcome} <> 'ok')`.mapWith(Number),
      cost: sql<string>`COALESCE(sum(${modelCall.costUsd}), 0)::text`,
    })
    .from(modelCall)
    .where(and(gte(modelCall.startedAt, since), lte(modelCall.startedAt, now)))
    .groupBy(modelCall.use);

  const drift = (use: ModelUse, model: string | null) => {
    if (!model) return null;
    const seen = observed.find((o) => o.use === use && o.requestedModel === model);
    return seen && seen.actualModel !== model
      ? { actualModel: seen.actualModel, firstSeenAt: seen.firstSeenAt.toISOString() }
      : null;
  };

  const result: ModelUseRow[] = [];
  const versions: ModelSettings['versions'] = {};
  for (const use of modelUses) {
    const row = byUse.get(use);
    if (!row) continue;
    const primary = states.get(breakerKey(use, row.primaryModel));
    const usableFallback = fallbackConfigured(row);
    const fallbackClosed =
      usableFallback !== null &&
      (states.get(breakerKey(use, usableFallback))?.state ?? 'closed') === 'closed';
    const openedAt = primary && primary.state !== 'closed' ? primary.openedAt : null;
    const open = primary && openedAt ? { ...primary, openedAt } : null;
    const stat = stats.find((s) => s.use === use);
    const intentBound = isIntentBoundModelUse(use) && row.fallbackModel !== null;
    const passed =
      row.fallbackHardRule === 'passed' && row.fallbackHardRuleModel === row.fallbackModel;
    result.push({
      use,
      version: row.version,
      primaryModel: row.primaryModel,
      fallbackModel: row.fallbackModel,
      thinking: row.thinking,
      maxOutputTokens: row.maxOutputTokens,
      timeoutSeconds: row.timeoutSeconds,
      promptVersion: row.promptVersion,
      schemaVersion: row.schemaVersion,
      fallbackHardRule: intentBound
        ? {
            result: passed ? 'passed' : 'failed',
            at: row.fallbackHardRuleAt?.toISOString() ?? null,
          }
        : null,
      drift: { primary: drift(use, row.primaryModel), fallback: drift(use, row.fallbackModel) },
      status: !open
        ? { kind: 'normal' }
        : {
            kind: fallbackClosed ? 'fallback' : 'open',
            since: open.openedAt.toISOString(),
          },
      breaker: open
        ? {
            openedAt: open.openedAt.toISOString(),
            reason: breakerReasonWords(open.openReason),
            probeAt: (open.probeAt ?? open.openedAt).toISOString(),
          }
        : null,
      last24h: {
        calls: stat?.calls ?? 0,
        failureRate: stat && stat.calls > 0 ? stat.failed / stat.calls : 0,
        costUsd: Number(stat?.cost ?? 0).toFixed(2),
      },
    });
    versions[use] = versionOptions(catalog, use, row);
  }
  return modelSettingsSchema.parse({
    now: now.toISOString(),
    rows: result,
    catalog: {
      chat: [...MODEL_CATALOG.chat],
      embed: [...MODEL_CATALOG.embed],
      rerank: [...MODEL_CATALOG.rerank],
    },
    versions,
  });
}

/** 一行改动的校验（K28 抽屉与保存栏；400 的说明写成管理员看得懂的） */
function validateEdit(
  edit: ModelUseEdit,
  catalog: ModelPromptCatalog,
  current: ModelUseConfig,
): void {
  const label = `${modelUseLabels[edit.use]} ${edit.use}`;
  const kind = modelKindOf(edit.use);
  const fail = (message: string) => {
    throw new ModelSettingsError(400, `${label}：${message}`);
  };
  if (!MODEL_CATALOG[kind].includes(edit.primaryModel))
    fail(`主模型 ${edit.primaryModel} 不在可选的模型里`);
  if (kind !== 'chat') {
    if (edit.fallbackModel !== null || edit.thinking !== null || edit.maxOutputTokens !== null) {
      fail('嵌入与重排只配主模型与时限');
    }
    if (edit.promptVersion !== null || edit.schemaVersion !== null)
      fail('嵌入与重排没有提示词与模式版本');
    return;
  }
  if (edit.fallbackModel !== null) {
    if ((noFallbackModelUses as readonly ModelUse[]).includes(edit.use)) fail('评测不设备用');
    if (!MODEL_CATALOG.chat.includes(edit.fallbackModel))
      fail(`备用模型 ${edit.fallbackModel} 不在可选的模型里`);
    if (edit.fallbackModel === edit.primaryModel) fail('备用模型不能与主模型相同');
  }
  if (edit.thinking === null || edit.maxOutputTokens === null)
    fail('对话类用途要有思考开关与输出上限');
  const floor = MIN_OUTPUT_TOKENS_WITH_THINKING[edit.use];
  if (edit.thinking === 'on' && floor && (edit.maxOutputTokens ?? 0) < floor) {
    fail(`开思考时输出上限不低于 ${floor.toLocaleString('en-US')}`);
  }
  const versions = catalog.versions(edit.use as ChatModelUse);
  if (edit.promptVersion !== current.promptVersion) {
    if (!edit.promptVersion || !versions.prompts.some((p) => p.version === edit.promptVersion)) {
      fail(`没有提示词版本 ${edit.promptVersion ?? '（空）'}`);
    }
  }
  if (edit.schemaVersion !== current.schemaVersion) {
    if (!edit.schemaVersion || !versions.schemas.some((s) => s.version === edit.schemaVersion)) {
      fail(`没有模式版本 ${edit.schemaVersion ?? '（空）'}`);
    }
  }
}

/** 保存栏的保存：逐行校验、按行版本做乐观并发（任一行被别人改过整批不存），改了的每行记一条审计 */
export async function saveModelSettings(
  tx: Tx,
  actor: Actor,
  changes: readonly ModelUseEdit[],
  catalog: ModelPromptCatalog,
): Promise<number> {
  let saved = 0;
  for (const edit of changes) {
    const [current] = await tx.db
      .select()
      .from(modelUse)
      .where(eq(modelUse.use, edit.use))
      .for('update');
    if (!current) throw new ModelSettingsError(400, `没有用途 ${edit.use}`);
    if (current.version !== edit.version) {
      throw new ModelSettingsError(
        409,
        `${modelUseLabels[edit.use]} ${edit.use} 的配置刚被别人改过，整批都没有保存，请刷新后重改`,
      );
    }
    validateEdit(edit, catalog, current);
    const before = editOf(current);
    const after = {
      primaryModel: edit.primaryModel,
      fallbackModel: edit.fallbackModel,
      thinking: edit.thinking,
      maxOutputTokens: edit.maxOutputTokens,
      timeoutSeconds: edit.timeoutSeconds,
      promptVersion: edit.promptVersion,
      schemaVersion: edit.schemaVersion,
    };
    if (JSON.stringify(before) === JSON.stringify(after)) continue;
    const promptChanged = before.promptVersion !== after.promptVersion;
    const member = actor.kind === 'member' ? actor : null;
    await tx.db
      .update(modelUse)
      .set({
        ...after,
        ...(promptChanged
          ? {
              promptVersionSetAt: tx.now,
              promptVersionSetBy: member?.memberId ?? null,
              promptVersionSetByName: member?.name ?? null,
            }
          : {}),
        version: current.version + 1,
        updatedAt: tx.now,
        updatedBy: member?.memberId ?? null,
      })
      .where(and(eq(modelUse.id, current.id), eq(modelUse.version, current.version)));
    await recordAudit(tx, actor, {
      action: 'setting.update_model',
      objectType: 'setting',
      objectId: current.id,
      objectLabel: `模型 · ${modelUseLabels[edit.use]} ${edit.use}`,
      before,
      after,
    });
    saved += 1;
  }
  return saved;
}

/** P26 模型熔断卡：每个用途的主模型熔断状态、备用能不能用、近 24 小时切换的次数、排队等 AI 的来信 */
export async function modelBreakerCard(
  db: DbExecutor,
  now: Date,
  backlog: AiBacklog,
): Promise<ModelBreakerCard> {
  const rows = await db.select().from(modelUse);
  const keys = rows.flatMap((r) => {
    const fallback = fallbackConfigured(r);
    return [
      { use: r.use, model: r.primaryModel },
      ...(fallback ? [{ use: r.use, model: fallback }] : []),
    ];
  });
  const states = await breakerStates(db, keys);
  const switches = await breakerOpenCounts(db, modelUses, now);
  const waiting = await backlog.backlog(db);
  const result = modelUses.flatMap((use) => {
    const row = rows.find((r) => r.use === use);
    if (!row) return [];
    const primary = states.get(breakerKey(use, row.primaryModel));
    const fallback = fallbackConfigured(row);
    const fallbackUsable =
      fallback !== null && (states.get(breakerKey(use, fallback))?.state ?? 'closed') === 'closed';
    const open = primary && primary.state !== 'closed';
    return [
      {
        use,
        primaryModel: row.primaryModel,
        fallbackModel: row.fallbackModel,
        state: primary?.state ?? 'closed',
        openedAt: open ? (primary.openedAt?.toISOString() ?? null) : null,
        probeAt: open ? (primary.probeAt?.toISOString() ?? null) : null,
        fallbackUsable,
        switches24h: switches.get(breakerKey(use, row.primaryModel)) ?? 0,
      },
    ];
  });
  return modelBreakerCardSchema.parse({
    now: now.toISOString(),
    rows: result,
    backlog: waiting ? { count: waiting.count, earliest: waiting.earliest.toISOString() } : null,
  });
}

// ---------------------------------------------------------------- 接口

const json = <T>(schema: T, description: string) => ({
  description,
  content: { 'application/json': { schema } },
});

const getModelsRoute = createRoute({
  method: 'get',
  path: '/api/settings/models',
  tags: ['设置'],
  summary: 'P25 模型：11 个用途的主备模型、思考、时限、版本、状态与近 24 小时；只有管理员',
  responses: { 200: json(modelSettingsSchema, '各用途的配置与状态') },
});

const putModelsRoute = createRoute({
  method: 'put',
  path: '/api/settings/models',
  tags: ['设置'],
  summary: 'P25 保存栏：保存改了的用途（每个用途一条审计）；只有管理员',
  request: { body: { content: { 'application/json': { schema: modelSettingsSaveSchema } } } },
  responses: {
    200: json(modelSettingsSchema, '保存后的配置'),
    400: json(apiErrorSchema, '字段不对（模型不在可选范围、版本不存在、开思考时输出上限太低等）'),
    409: json(apiErrorSchema, '有用途的配置刚被别人改过（G7），整批都没有保存'),
  },
});

const pausePreviewRoute = createRoute({
  method: 'post',
  path: '/api/settings/models/pause-preview',
  tags: ['设置'],
  summary: 'K28 二次确认：这些改动会暂停哪些已放开的意图与已升档的格（为空时保存不弹确认）',
  request: { body: { content: { 'application/json': { schema: modelSettingsSaveSchema } } } },
  responses: { 200: json(modelPausePreviewSchema, '会被暂停的对象') },
});

const breakersRoute = createRoute({
  method: 'get',
  path: '/api/system/model-breakers',
  tags: ['系统状态'],
  summary: 'P26 模型熔断卡：各用途的主模型熔断、近 24 小时切换与排队等 AI 的来信；只有管理员',
  responses: { 200: json(modelBreakerCardSchema, '模型熔断') },
});

interface ModelRouteDeps {
  readonly runtime: Runtime;
  readonly catalog?: ModelPromptCatalog;
  readonly pausePreview?: ModelPausePreview;
}

/** /api/settings/models（会话与权限由组装根加上；actor 取 org 的会话中间件放进的 access） */
export function createModelSettingsRoutes(deps: ModelRouteDeps) {
  const catalog = deps.catalog ?? emptyPromptCatalog;
  const pausePreview = deps.pausePreview ?? noPausePreview;
  const routes = new OpenAPIHono<{ Variables: { access: { actor: Actor } } }>();
  routes.openapi(getModelsRoute, async (c) =>
    c.json(await modelSettings(deps.runtime.db, deps.runtime.clock.now(), catalog), 200),
  );
  routes.openapi(putModelsRoute, async (c) => {
    const { changes } = c.req.valid('json');
    try {
      await transaction(deps.runtime, (tx) =>
        saveModelSettings(tx, c.get('access').actor, changes, catalog),
      );
    } catch (error) {
      if (error instanceof ModelSettingsError) {
        return c.json(
          { error: error.status === 409 ? 'conflict' : 'invalid_request', message: error.message },
          error.status,
        );
      }
      throw error;
    }
    return c.json(await modelSettings(deps.runtime.db, deps.runtime.clock.now(), catalog), 200);
  });
  routes.openapi(pausePreviewRoute, async (c) => {
    const { changes } = c.req.valid('json');
    const relevant = changes.filter((edit) => isIntentBoundModelUse(edit.use));
    const items =
      relevant.length === 0 ? [] : await pausePreview.preview(deps.runtime.db, relevant);
    return c.json({ items }, 200);
  });
  return routes;
}

/** /api/system/model-breakers（随 createSystemRoutes 挂在 /api/system/* 下） */
export function createModelBreakerRoutes(deps: { runtime: Runtime; backlog?: AiBacklog }) {
  const routes = new OpenAPIHono();
  routes.openapi(breakersRoute, async (c) =>
    c.json(
      await modelBreakerCard(
        deps.runtime.db,
        deps.runtime.clock.now(),
        deps.backlog ?? noAiBacklog,
      ),
      200,
    ),
  );
  return routes;
}
