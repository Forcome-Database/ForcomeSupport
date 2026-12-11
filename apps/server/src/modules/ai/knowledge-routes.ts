import {
  apiErrorSchema,
  faqCandidateInputSchema,
  faqCandidateResultSchema,
  faqDraftFailureSchema,
  faqDraftSchema,
  faqMessages,
  knowledgeAccessOf,
} from '@forcome/contracts';
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import { AccessDeniedError, type AppEnv, type Logger, type Runtime } from '../core';
import type { IntegrationClients } from '../integration';
import { requireCapability, requireSession, type Access, type AccessVariables } from '../org';
import type { ReplyTicket } from '../ticket';
import {
  draftFaqForTicket,
  FaqDraftFailedError,
  FaqNotResolvedError,
  submitFaqCandidate,
} from './knowledge-faq';
import { requestClusterDraft } from './knowledge-gaps';

/*
 * 知识库要调模型的接口（合并期待办 20；PRD R-KB-03、R-KB-04，K13、K29 ④ ⑤）：
 * - P05 已解决（已关闭）工单「更多 → 标记为 FAQ 候选」：✦ 起草问答、提交（在 /api/ai/tickets/* 下，沿用回复框那组的会话、「处理工单」
 *   能力与店铺范围，见 routes.ts）；
 * - K13「✦ AI 起草条目」「重新起草」：知识库负责人（knowledgeAccessOf 的 gaps）点，排 ai.knowledge_draft。
 * 知识条目本身的接口在 knowledge（/api/knowledge/*）。
 */

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { 'application/json': { schema } },
});
const numberParam = { params: z.object({ number: z.string().min(1) }) };
const unauthenticated = json(apiErrorSchema, '未登录或会话已失效');
const notFound = json(apiErrorSchema, '没有这张工单');
const forbidden = json(apiErrorSchema, '没有处理工单的能力，或工单不在店铺范围内（E-24，记审计）');

const faqDraftRoute = createRoute({
  method: 'post',
  path: '/api/ai/tickets/{number}/faq-draft',
  summary:
    '标记为 FAQ 候选的 ✦ 问答起草（K29 ⑤）：已解决、已关闭的工单；knowledge 用途界面一档（30 秒）；问答里查出客户个人信息让模型重写一次；没生成出来 503',
  request: numberParam,
  responses: {
    200: json(faqDraftSchema, '问题、答案、适用意图、生成时刻与依据'),
    400: json(apiErrorSchema, '工单不是已解决、已关闭'),
    401: unauthenticated,
    403: forbidden,
    404: notFound,
    503: json(faqDraftFailureSchema, 'AI 暂时没有生成出来'),
  },
});

const faqSubmitRoute = createRoute({
  method: 'post',
  path: '/api/ai/tickets/{number}/faq-candidates',
  summary:
    '提交 FAQ 候选（R-KB-03）：request_id 幂等；问题、答案必填，不能带客户个人信息（字段下写原因）；与已有条目相近的合并为建议修改，否则进待审核（来源 FAQ 候选，按层分派），记审计「提交知识审核」',
  request: {
    ...numberParam,
    body: { content: { 'application/json': { schema: faqCandidateInputSchema } } },
  },
  responses: {
    200: json(faqCandidateResultSchema, '待审核的那一条；合并成建议修改的带原条目的标题'),
    400: json(
      apiErrorSchema.extend({ fields: z.record(z.string(), z.string()).optional() }),
      '填错（fields 按字段写中文）；工单不是已解决、已关闭',
    ),
    401: unauthenticated,
    403: json(
      apiErrorSchema,
      '点下时的成员与会话不一致（member_mismatch）；没有能力或不在店铺范围内',
    ),
    404: notFound,
  },
});

const gapDraftRoute = createRoute({
  method: 'post',
  path: '/api/ai/knowledge/gaps/{id}/draft',
  summary:
    'K13「✦ AI 起草条目」「重新起草」（R-KB-04）：开始起草这一簇、排 ai.knowledge_draft；起草好的新草稿替换待审核里的旧草稿',
  request: { params: z.object({ id: z.uuid() }) },
  responses: {
    200: json(z.object({ drafting: z.literal(true) }), '已开始起草'),
    401: unauthenticated,
    403: json(apiErrorSchema, '没有处理知识缺口的权限（知识库负责人）'),
    409: json(apiErrorSchema, '这一簇正在起草，或已经关闭'),
  },
});

export interface KnowledgeAiRouteDeps {
  readonly runtime: Runtime;
  readonly appEnv: AppEnv;
  readonly clients: IntegrationClients;
  readonly logger: Logger;
  /** 店铺范围内按工单号取工单（越权记审计），routes.ts 给 */
  readonly findOwnedTicket: (access: Access, number: string) => Promise<ReplyTicket | null>;
}

/** 挂到 ai 的路由上（routes.ts 调；/api/ai/tickets/* 的会话与能力由那边的中间件管） */
export function addKnowledgeAiRoutes(
  routes: OpenAPIHono<{ Variables: AccessVariables }>,
  deps: KnowledgeAiRouteDeps,
): void {
  const { runtime, appEnv, clients, logger, findOwnedTicket } = deps;
  routes.use(
    '/api/ai/knowledge/*',
    requireSession(runtime, appEnv),
    requireCapability('knowledge.maintain'),
  );

  function memberOf(access: Access) {
    if (access.actor.kind !== 'member') throw new AccessDeniedError();
    return access.actor;
  }

  routes.openapi(faqDraftRoute, async (c) => {
    const found = await findOwnedTicket(c.get('access'), c.req.valid('param').number);
    if (!found) return c.json({ error: 'not_found', message: '没有这张工单' }, 404);
    try {
      const draft = await draftFaqForTicket(
        { runtime, clients, logger },
        found.id,
        c.req.raw.signal,
      );
      return c.json(draft, 200);
    } catch (error) {
      if (error instanceof FaqNotResolvedError) {
        return c.json({ error: 'not_resolved', message: faqMessages.notResolved }, 400);
      }
      if (error instanceof FaqDraftFailedError) {
        return c.json(
          { error: 'draft_unavailable' as const, message: faqMessages.draftFailed },
          503,
        );
      }
      throw error;
    }
  });

  routes.openapi(faqSubmitRoute, async (c) => {
    const access = c.get('access');
    const actor = memberOf(access);
    const body = c.req.valid('json');
    const found = await findOwnedTicket(access, c.req.valid('param').number);
    if (!found) return c.json({ error: 'not_found', message: '没有这张工单' }, 404);
    try {
      const result = await submitFaqCandidate(
        { runtime, clients, logger },
        actor,
        found.id,
        body,
        c.req.raw.signal,
      );
      return c.json(result, 200);
    } catch (error) {
      if (error instanceof FaqNotResolvedError) {
        return c.json({ error: 'not_resolved', message: faqMessages.notResolved }, 400);
      }
      throw error;
    }
  });

  routes.openapi(gapDraftRoute, async (c) => {
    const access = c.get('access');
    if (!knowledgeAccessOf(access.member.roles).gaps) {
      throw new AccessDeniedError('没有处理知识缺口的权限');
    }
    const started = await requestClusterDraft(runtime, c.req.valid('param').id);
    if (!started) {
      return c.json({ error: 'conflict', message: '这一簇正在起草，或已经关闭' }, 409);
    }
    return c.json({ drafting: true as const }, 200);
  });
}
