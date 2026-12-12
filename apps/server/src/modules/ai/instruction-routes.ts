import { addDays, businessDate } from '@forcome/calendar';
import {
  apiErrorSchema,
  instructionDetailSchema,
  instructionDraftSaveSchema,
  instructionIntentListSchema,
  instructionMessages,
  instructionPublishCheckSchema,
  instructionPublishSchema,
  instructionRollbackSchema,
  instructionSuggestionsResponseSchema,
  instructionVersionsSchema,
  intentSchema,
  publishGateVerdictSchema,
  type InstructionScope,
  type Intent,
} from '@forcome/contracts';
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import type { Context } from 'hono';
import { transaction, type AppEnv, type Runtime } from '../core';
import { requireCapability, requireSession, type AccessVariables } from '../org';
import {
  InstructionConflictError,
  instructionDetail,
  instructionDraftOf,
  InstructionGateError,
  instructionIntentList,
  InstructionRejectedError,
  InstructionStoreNotFoundError,
  instructionVersions,
  publishedVersionOf,
  publishInstructionDraft,
  rollbackInstructions,
  saveInstructionDraft,
} from './instruction-store';
import {
  adoptSuggestion,
  ignoreSuggestion,
  instructionSuggestions,
  requestInstructionSuggestions,
  SuggestionDecisionError,
  SuggestionNotFoundError,
} from './instruction-suggestions';
import { publishImpactOf, type PublishGate } from './publish-gate';

/*
 * P19「处理说明」页签的接口（K21；合并期待办 43）：挂会话与「处理规则」能力（客服主管，PRD 10.1）。
 * - 读：左栏 12 个意图；一个意图在所选范围（全部店铺或某店铺，?storeId=）的说明、结构化部分；历史版本；发布前的核对（发布门与影响）；
 *   本周修改建议。
 * - 写：存草稿（PUT，带 draftVersion，409）；发布（先过发布门，没过 409 带判定）；回滚（选一版已发布过的，同样过门）；采纳、忽略建议。
 *   范围只收全局与店铺（平台 400）；店铺写「适用与不适用」或正反例 400。写完回这个意图在该范围的最新说明。
 * 发布门由组装根给（publish-gate.ts；测试经 startTestHarness 换成 Fake 的过与不过）。
 */

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { 'application/json': { schema } },
});

const unauthenticated = json(apiErrorSchema, '未登录或会话已失效');
const forbidden = json(apiErrorSchema, '没有处理规则的能力（PRD 10.1「处理规则」：客服主管）');
const badRequest = json(
  apiErrorSchema,
  '平台范围、店铺写「适用与不适用」或正反例、正反例不对、店铺覆盖为空等',
);
const storeNotFound = json(apiErrorSchema, '没有这个店铺');
const conflict = json(
  apiErrorSchema.extend({ gate: publishGateVerdictSchema.optional() }),
  '别人先改过或刚发布过（G7）；发布门没过（带判定，悬停写还有几条没过）',
);
const intentParam = z.object({ intent: intentSchema });
const storeQuery = z.object({ storeId: z.uuid().optional() });

const listRoute = createRoute({
  method: 'get',
  path: '/api/settings/rules/instructions',
  summary: 'P19「处理说明」左栏：12 个意图，各自全局的发布版本号与草稿号',
  responses: {
    200: json(instructionIntentListSchema, '12 个意图'),
    401: unauthenticated,
    403: forbidden,
  },
});

const detailRoute = createRoute({
  method: 'get',
  path: '/api/settings/rules/instructions/{intent}',
  summary:
    '一个意图在所选范围的处理说明（全部店铺：五段与正反例，草稿 → 发布版本 → 代码初稿；店铺：全局在用的五段作参照，本店铺四段覆盖）与结构化部分',
  request: { params: intentParam, query: storeQuery },
  responses: {
    200: json(instructionDetailSchema, '处理说明'),
    401: unauthenticated,
    403: forbidden,
    404: storeNotFound,
  },
});

const versionsRoute = createRoute({
  method: 'get',
  path: '/api/settings/rules/instructions/{intent}/versions',
  summary: '历史版本与对比：本范围的全部版本（新的在前），带正文',
  request: { params: intentParam, query: storeQuery },
  responses: {
    200: json(instructionVersionsSchema, '版本'),
    401: unauthenticated,
    403: forbidden,
    404: storeNotFound,
  },
});

const publishCheckRoute = createRoute({
  method: 'get',
  path: '/api/settings/rules/instructions/{intent}/publish-check',
  summary:
    '发布前的核对（发布按钮能不能点、发布确认弹窗）：本范围草稿（或回滚的那一版，?versionId=）的发布门判定与发布的影响',
  request: {
    params: intentParam,
    query: storeQuery.extend({ versionId: z.uuid().optional() }),
  },
  responses: {
    200: json(instructionPublishCheckSchema, '发布门与影响'),
    401: unauthenticated,
    403: forbidden,
    404: json(apiErrorSchema, '没有这个店铺；没有草稿或这一版'),
  },
});

const saveDraftRoute = createRoute({
  method: 'put',
  path: '/api/settings/rules/instructions/{intent}/draft',
  summary:
    '存草稿：全局改五段与正反例，店铺改四段覆盖（null 删掉这一段的覆盖）；还没有草稿时由发布版本建一个（draftVersion 为 null），已有时带它的 version',
  request: {
    params: intentParam,
    body: { content: { 'application/json': { schema: instructionDraftSaveSchema } } },
  },
  responses: {
    200: json(instructionDetailSchema, '存后的处理说明'),
    400: badRequest,
    401: unauthenticated,
    403: forbidden,
    404: storeNotFound,
    409: conflict,
  },
});

const publishRoute = createRoute({
  method: 'post',
  path: '/api/settings/rules/instructions/{intent}/publish',
  summary:
    '发布草稿：先过发布门（回归样例跑 1 次，四项代码判定全过；judge 不拦），草稿成为发布版本、原版本被取代，记审计「发布处理说明」，发 ai.intent_flow_published',
  request: {
    params: intentParam,
    body: { content: { 'application/json': { schema: instructionPublishSchema } } },
  },
  responses: {
    200: json(instructionDetailSchema, '发布后的处理说明'),
    400: badRequest,
    401: unauthenticated,
    403: forbidden,
    404: storeNotFound,
    409: conflict,
  },
});

const rollbackRoute = createRoute({
  method: 'post',
  path: '/api/settings/rules/instructions/{intent}/rollback',
  summary:
    '回滚：用选中那一版（本范围已发布过的）的内容发布一个新版本，号接着往上、旧版本不改；同样过发布门，记审计「回滚处理说明」，发 ai.intent_flow_published',
  request: {
    params: intentParam,
    body: { content: { 'application/json': { schema: instructionRollbackSchema } } },
  },
  responses: {
    200: json(instructionDetailSchema, '回滚后的处理说明'),
    400: badRequest,
    401: unauthenticated,
    403: forbidden,
    404: storeNotFound,
    409: conflict,
  },
});

const suggestionsRoute = createRoute({
  method: 'get',
  path: '/api/settings/rules/instructions/{intent}/suggestions',
  summary: '✦ 本周修改建议（R-KB-05）：这个意图最近一批生成出来的建议与各自的处置；没有为 null',
  request: { params: intentParam },
  responses: {
    200: json(instructionSuggestionsResponseSchema, '本周修改建议'),
    401: unauthenticated,
    403: forbidden,
  },
});

const suggestionParam = z.object({ id: z.uuid() });

const adoptRoute = createRoute({
  method: 'post',
  path: '/api/settings/rules/instruction-suggestions/{id}/adopt',
  summary:
    '采纳一条修改建议：这一段写进该意图的全局草稿（照常过发布门才能发布），记审计；这一段在建议生成后已被改过 409',
  request: { params: suggestionParam },
  responses: {
    200: json(instructionSuggestionsResponseSchema, '处置后的建议'),
    401: unauthenticated,
    403: forbidden,
    404: json(apiErrorSchema, '没有这条建议'),
    409: json(apiErrorSchema, '已处置过；这一段已被改过'),
  },
});

const ignoreRoute = createRoute({
  method: 'post',
  path: '/api/settings/rules/instruction-suggestions/{id}/ignore',
  summary: '忽略一条修改建议：只记处置与审计',
  request: { params: suggestionParam },
  responses: {
    200: json(instructionSuggestionsResponseSchema, '处置后的建议'),
    401: unauthenticated,
    403: forbidden,
    404: json(apiErrorSchema, '没有这条建议'),
    409: json(apiErrorSchema, '已处置过'),
  },
});

type InstructionContext = Context<{ Variables: AccessVariables }>;

/** 写接口的报错（见文件头）；不是这几种的照常抛 */
function refusal(c: InstructionContext, error: unknown) {
  if (error instanceof InstructionRejectedError) {
    return c.json({ error: 'invalid_instruction', message: error.message }, 400);
  }
  if (error instanceof InstructionStoreNotFoundError) {
    return c.json({ error: 'not_found', message: error.message }, 404);
  }
  if (error instanceof InstructionGateError) {
    return c.json({ error: 'publish_gate', message: error.message, gate: error.verdict }, 409);
  }
  if (error instanceof InstructionConflictError) {
    return c.json({ error: 'optimistic_lock', message: error.message }, 409);
  }
  throw error;
}

export interface InstructionRouteDeps {
  readonly runtime: Runtime;
  readonly appEnv: AppEnv;
  readonly publishGate: PublishGate;
}

export function addInstructionRoutes(
  routes: OpenAPIHono<{ Variables: AccessVariables }>,
  deps: InstructionRouteDeps,
): void {
  const { runtime, appEnv, publishGate } = deps;
  for (const path of [
    '/api/settings/rules/instructions',
    '/api/settings/rules/instructions/*',
    '/api/settings/rules/instruction-suggestions/*',
  ]) {
    routes.use(
      path,
      requireSession(runtime, appEnv),
      requireCapability('settings.processing_rules'),
    );
  }

  const detailOf = (intent: Intent, scope: InstructionScope) =>
    instructionDetail(runtime.db, intent, scope.storeId);

  routes.openapi(listRoute, async (c) => c.json(await instructionIntentList(runtime.db), 200));

  routes.openapi(detailRoute, async (c) => {
    const { intent } = c.req.valid('param');
    try {
      return c.json(
        await instructionDetail(runtime.db, intent, c.req.valid('query').storeId ?? null),
        200,
      );
    } catch (error) {
      if (!(error instanceof InstructionStoreNotFoundError)) throw error;
      return c.json({ error: 'not_found', message: error.message }, 404);
    }
  });

  routes.openapi(versionsRoute, async (c) => {
    const { intent } = c.req.valid('param');
    try {
      return c.json(
        await instructionVersions(runtime.db, intent, c.req.valid('query').storeId ?? null),
        200,
      );
    } catch (error) {
      if (!(error instanceof InstructionStoreNotFoundError)) throw error;
      return c.json({ error: 'not_found', message: error.message }, 404);
    }
  });

  routes.openapi(publishCheckRoute, async (c) => {
    const { intent } = c.req.valid('param');
    const { storeId, versionId } = c.req.valid('query');
    const scope: InstructionScope = { platform: null, storeId: storeId ?? null };
    const target = versionId
      ? await publishedVersionOf(runtime.db, intent, scope, versionId)
      : await instructionDraftOf(runtime.db, intent, scope);
    if (!target) {
      return c.json({ error: 'not_found', message: instructionMessages.noDraft }, 404);
    }
    const gate = await publishGate.check(runtime.db, {
      intent,
      scope,
      versionId: target.id,
      versionNo: target.versionNo,
      rollback: versionId !== undefined,
    });
    return c.json({ gate, impact: await publishImpactOf(runtime.db, { intent, scope }) }, 200);
  });

  routes.openapi(saveDraftRoute, async (c) => {
    const { intent } = c.req.valid('param');
    const input = c.req.valid('json');
    const { actor } = c.get('access');
    try {
      await transaction(runtime, (tx) => saveInstructionDraft(tx, actor, intent, input));
      return c.json(await detailOf(intent, input.scope), 200);
    } catch (error) {
      return refusal(c, error);
    }
  });

  routes.openapi(publishRoute, async (c) => {
    const { intent } = c.req.valid('param');
    const input = c.req.valid('json');
    const { actor } = c.get('access');
    try {
      if (input.scope.platform !== null) {
        throw new InstructionRejectedError(instructionMessages.platformScope);
      }
      const draft = await instructionDraftOf(runtime.db, intent, input.scope);
      if (!draft || draft.id !== input.draftId) throw new InstructionConflictError();
      const verdict = await publishGate.check(runtime.db, {
        intent,
        scope: input.scope,
        versionId: draft.id,
        versionNo: draft.versionNo,
        rollback: false,
      });
      await transaction(runtime, (tx) =>
        publishInstructionDraft(tx, actor, intent, input, verdict),
      );
      return c.json(await detailOf(intent, input.scope), 200);
    } catch (error) {
      return refusal(c, error);
    }
  });

  routes.openapi(rollbackRoute, async (c) => {
    const { intent } = c.req.valid('param');
    const input = c.req.valid('json');
    const { actor } = c.get('access');
    try {
      if (input.scope.platform !== null) {
        throw new InstructionRejectedError(instructionMessages.platformScope);
      }
      const target = await publishedVersionOf(runtime.db, intent, input.scope, input.toVersionId);
      if (!target) throw new InstructionRejectedError(instructionMessages.noRollbackTarget);
      const verdict = await publishGate.check(runtime.db, {
        intent,
        scope: input.scope,
        versionId: target.id,
        versionNo: target.versionNo,
        rollback: true,
      });
      await transaction(runtime, (tx) => rollbackInstructions(tx, actor, intent, input, verdict));
      return c.json(await detailOf(intent, input.scope), 200);
    } catch (error) {
      return refusal(c, error);
    }
  });

  routes.openapi(suggestionsRoute, async (c) => {
    const { intent } = c.req.valid('param');
    return c.json({ suggestions: await instructionSuggestions(runtime.db, intent) }, 200);
  });

  for (const [route, decide] of [
    [adoptRoute, adoptSuggestion],
    [ignoreRoute, ignoreSuggestion],
  ] as const) {
    routes.openapi(route, async (c) => {
      const { id } = c.req.valid('param');
      const { actor } = c.get('access');
      try {
        const intent = await transaction(runtime, (tx) => decide(tx, actor, id));
        return c.json({ suggestions: await instructionSuggestions(runtime.db, intent) }, 200);
      } catch (error) {
        if (error instanceof SuggestionNotFoundError) {
          return c.json({ error: 'not_found', message: error.message }, 404);
        }
        if (error instanceof SuggestionDecisionError) {
          return c.json({ error: 'suggestion_decided', message: error.message }, 409);
        }
        throw error;
      }
    });
  }
}

const devSuggestionsRoute = createRoute({
  method: 'post',
  path: '/api/dev/instruction-suggestions',
  summary:
    '处理说明的修改建议（合并期待办 43，只在非生产环境开启开发登录时存在）：按「到此刻的 7 天」的材料，给有材料的意图各排一次起草（本周这一批已有的跳过），由 worker 照常起草',
  responses: {
    202: json(
      z.object({ week: z.iso.date(), intents: z.array(intentSchema) }),
      '已排入，返回本周与排了的意图',
    ),
  },
});

/** 本周一的营业日 */
function mondayOf(now: Date): string {
  const today = businessDate(now);
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
  return addDays(today, -((weekday + 6) % 7));
}

/** 开发接口（e2e 截图用真实流程造「本周修改建议」）：每周一的任务只看上周，e2e 造不出上周的材料 */
export function createDevInstructionRoutes(deps: { runtime: Runtime; appEnv: AppEnv }) {
  const { runtime, appEnv } = deps;
  if (appEnv === 'production') throw new Error('生产环境不能用开发接口排修改建议');
  const routes = new OpenAPIHono();
  routes.openapi(devSuggestionsRoute, async (c) => {
    const now = runtime.clock.now();
    const week = mondayOf(now);
    const intents = await requestInstructionSuggestions(runtime, week, {
      from: new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000),
      to: now,
    });
    return c.json({ week, intents }, 202);
  });
  return routes;
}
