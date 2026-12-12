import {
  apiErrorSchema,
  channelContentSaveSchema,
  channelContentSettingsSchema,
  editLockStateSchema,
  REPLY_TRANSLATE_FAILED,
  outboundResendRequestSchema,
  replyCheckRequestSchema,
  replyCheckResultSchema,
  replyMessages,
  replySendRequestSchema,
  replySendResultSchema,
  replyTranslateFailureSchema,
  replyTranslateRequestSchema,
  replyTranslationSchema,
  riskSignalSettingsSchema,
  riskSignalSettingsUpdateSchema,
  ticketDraftsSchema,
} from '@forcome/contracts';
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import type { Context } from 'hono';
import { randomBytes } from 'node:crypto';
import {
  listStoreChoices,
  OutboundStateError,
  ReplyContentError,
  ReplyTargetError,
  storeNamesById,
} from '../channel';
import {
  assertSameMember,
  FieldValidationError,
  transaction,
  type AppEnv,
  type Logger,
  type Runtime,
} from '../core';
import type { IntegrationClients } from '../integration';
import { linkWhitelistEntries, saveLinkWhitelist } from '../knowledge';
import { requireCapability, requireSession, type Access, type AccessVariables } from '../org';
import { EditLockRefusedError, findReplyTicket } from '../ticket';
import { CheckTokenSigner } from './check-token';
import { ticketDrafts } from './draft-store';
import { checkReply } from './reply-check';
import { ReplySendRefusedError, resendUnknownReply, sendCheckedReply } from './reply-send';
import { addInstructionRoutes } from './instruction-routes';
import { addKnowledgeAiRoutes } from './knowledge-routes';
import type { PublishGate } from './publish-gate';
import { ReplyTranslateFailedError, translateReply } from './reply-translate';
import {
  RiskSignalConfigConflictError,
  riskSignalSettings,
  saveRiskSignalConfig,
} from './risk-config';

/*
 * ai 的接口（合并期待办 10）：P01–P03 与 P05 回复框的「检查」与「发送」（规格 3.8 ai.checkReply、ai.sendReply）。路径放在
 * /api/ai/tickets/* 下（不放 /api/inbox/tickets/*：那组前缀由 ticket 挂了会话与能力的中间件，子应用的中间件会作用到同前缀的路由上，
 * 重复把关）。有「处理工单」能力的成员（坐席、客服主管、售后负责人）可调，工单按店铺范围取（范围外 403 并记越权审计，E-24）。
 * 检查凭证的签名密钥在这里（api 进程启动时）随机生成、只在内存，见 check-token.ts。
 * 合并期待办 12 另加：回复框「用中文写」的译文与回译（同一组前缀与能力）；P19「渠道内容能力」页签（K16）的链接白名单读写——白名单
 * 的表在 knowledge，审计要店铺名、适用店铺要核对存在（店铺在 channel），P19 的其余页签也随 ai，所以接口放这里，挂会话与「处理规则」能力。
 * 合并期待办 21 另加：工单最新一封来信的 AI 草稿（流水线草稿与风险工单的参考草稿），同一组前缀与能力；草稿区的界面在第 22 张。
 */

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { 'application/json': { schema } },
});

const numberParam = { params: z.object({ number: z.string().min(1) }) };
const unauthenticated = json(apiErrorSchema, '未登录或会话已失效');
const notFound = json(apiErrorSchema, '没有这张工单');
const lockRefused = json(
  apiErrorSchema.extend({ editLock: editLockStateSchema.shape.editLock }),
  '别人正持编辑锁（message「陈晨正在处理这张工单」，带当前的锁）',
);

const checkRoute = createRoute({
  method: 'post',
  path: '/api/ai/tickets/{number}/reply-check',
  summary:
    '检查手写回复（R-CK，AC-AI-20、AC-AI-21）：先加锁或续期编辑锁；规则项由代码判，模型项经网关 check 用途（界面一档、15 秒，超时按模型不可用）；返回逐项结果与检查凭证（10 分钟）',
  request: {
    ...numberParam,
    body: { content: { 'application/json': { schema: replyCheckRequestSchema } } },
  },
  responses: {
    200: json(replyCheckResultSchema, '逐项结果与检查凭证'),
    400: json(apiErrorSchema, '工单已关闭或已合并，不能回复；或请求参数不对'),
    401: unauthenticated,
    403: json(apiErrorSchema, '没有处理工单的能力，或工单不在店铺范围内（E-24，记审计）'),
    404: notFound,
    409: lockRefused,
  },
});

const sendRoute = createRoute({
  method: 'post',
  path: '/api/ai/tickets/{number}/replies',
  summary:
    '发送手写回复（S-15、N-S4）：request_id 幂等；核对检查凭证（正文哈希、工单、渠道、店铺、成员、规则版本、10 分钟），规则项不通过或要勾的项没勾全拒绝；持编辑锁发出，发出后释放；没有撤销窗口',
  request: {
    ...numberParam,
    body: { content: { 'application/json': { schema: replySendRequestSchema } } },
  },
  responses: {
    200: json(replySendResultSchema, '已提交：发信记录、发信邮箱、是否进了待发队列'),
    400: json(
      apiErrorSchema,
      '请重新检查（凭证与正文、工单、成员等对不上或过期）；规则项不通过；要勾的项没勾全；没有可回复的来信；工单已关闭',
    ),
    401: unauthenticated,
    403: json(
      apiErrorSchema,
      '请求里点下时的成员与会话不一致（member_mismatch）；没有处理工单的能力，或工单不在店铺范围内（E-24，记审计）',
    ),
    404: notFound,
    409: lockRefused,
  },
});

const translateRoute = createRoute({
  method: 'post',
  path: '/api/ai/tickets/{number}/reply-translation',
  summary:
    '用中文写回复（R-LG-03、AC-AI-09）：先加锁或续期编辑锁；中文稿译成回复语言，再把译文直译回中文（各一次 translate 调用，界面一档、30 秒）；没生成出来 503',
  request: {
    ...numberParam,
    body: { content: { 'application/json': { schema: replyTranslateRequestSchema } } },
  },
  responses: {
    200: json(replyTranslationSchema, '译文、回译与生成时刻'),
    400: json(apiErrorSchema, '工单已关闭或已合并，不能回复；或请求参数不对'),
    401: unauthenticated,
    403: json(apiErrorSchema, '没有处理工单的能力，或工单不在店铺范围内（E-24，记审计）'),
    404: notFound,
    409: lockRefused,
    503: json(replyTranslateFailureSchema, 'AI 暂时没有生成出来（超时、主备都不可用、调用出错）'),
  },
});

const draftsRoute = createRoute({
  method: 'get',
  path: '/api/ai/tickets/{number}/drafts',
  summary:
    'AI 草稿（R-DF、R-RS；第 21 张）：工单要回复的那封来信的流水线草稿与风险工单参考草稿，各取最新一批；每版的正文、依据、动作行、回复检查、置信度、发送方式判定与中文回译（回译后台生成，没好为 null）',
  request: numberParam,
  responses: {
    200: json(ticketDraftsSchema, '流水线草稿与参考草稿（没有为 null）'),
    401: unauthenticated,
    403: json(apiErrorSchema, '没有处理工单的能力，或工单不在店铺范围内（E-24，记审计）'),
    404: notFound,
  },
});

const settingsForbidden = json(apiErrorSchema, '没有「处理规则」设置的能力（客服主管）');

const channelContentRoute = createRoute({
  method: 'get',
  path: '/api/settings/channel-content',
  summary: 'P19「渠道内容能力」页签（K16）：链接白名单（按加入先后），每个域名带适用店铺',
  responses: {
    200: json(channelContentSettingsSchema, '链接白名单'),
    401: unauthenticated,
    403: settingsForbidden,
  },
});

const saveChannelContentRoute = createRoute({
  method: 'put',
  path: '/api/settings/channel-content',
  summary:
    'K16 底部统一保存：加了哪些域名、删了哪些（按增删改，同时改不同域名互不覆盖）；只填域名、不重复，错误按 add.<序号>；记审计「修改链接白名单」',
  request: {
    body: { content: { 'application/json': { schema: channelContentSaveSchema } } },
  },
  responses: {
    200: json(channelContentSettingsSchema, '保存后的链接白名单'),
    400: json(
      apiErrorSchema.extend({ fields: z.record(z.string(), z.string()).optional() }),
      '填错：请只填域名；已在白名单里；适用店铺里有不存在的店铺',
    ),
    401: unauthenticated,
    403: settingsForbidden,
  },
});

const riskSignalsForbidden = json(
  apiErrorSchema,
  '没有处理规则的能力（PRD 10.1「处理规则」：客服主管）',
);

const riskSignalsRoute = createRoute({
  method: 'get',
  path: '/api/settings/rules/risk-signals',
  summary:
    'P19「风险信号」页签（K15，合并期待办 16）：7 个信号按原型顺序（优先级、锁定、开关、命中后预先起草、只读的关键词清单）、高价值阈值、可关的两类的关闭影响（近 30 天只因它转人工的封数）与改阈值影响要用的金额',
  responses: {
    200: json(riskSignalSettingsSchema, 'K15 的当前值与影响'),
    401: unauthenticated,
    403: riskSignalsForbidden,
  },
});

const saveRiskSignalsRoute = createRoute({
  method: 'put',
  path: '/api/settings/rules/risk-signals',
  summary:
    '保存 K15（底部保存条）：重复联系与高价值的开关、高价值阈值（$1–$100000）、四类的命中后预先起草；带 version，别人先保存过 409；改了才记审计「修改风险信号」，保存后对之后的来信生效',
  request: {
    body: { content: { 'application/json': { schema: riskSignalSettingsUpdateSchema } } },
  },
  responses: {
    200: json(riskSignalSettingsSchema, '保存后的 K15'),
    400: json(apiErrorSchema, '请求参数不对（阈值超出范围等）'),
    401: unauthenticated,
    403: riskSignalsForbidden,
    409: json(apiErrorSchema, '风险信号的设置刚被别人改过，没有保存（G7）'),
  },
});

const resendRoute = createRoute({
  method: 'post',
  path: '/api/ai/tickets/{number}/outbounds/{outboundId}/resend',
  summary:
    '「重新发送」结果不明的回复（E-35、AC-TK-35，I5 ④，待办 11）：客户端二次确认（客户可能收到两封）后带 confirmedResend: true，没有 400；照原样换新的 Message-ID 与幂等键（request_id）再发一次，按坐席手动发送处理；原来那封留在结果不明、记下重发成哪一封。request_id 幂等；持编辑锁做，做完释放',
  request: {
    params: z.object({ number: z.string().min(1), outboundId: z.uuid() }),
    body: { content: { 'application/json': { schema: outboundResendRequestSchema } } },
  },
  responses: {
    200: json(replySendResultSchema, '已提交：新的发信记录、发信邮箱、是否进了待发队列'),
    400: json(apiErrorSchema, '没有二次确认（confirmedResend）；工单已关闭；或请求参数不对'),
    401: unauthenticated,
    403: json(
      apiErrorSchema,
      '请求里点下时的成员与会话不一致（member_mismatch）；没有处理工单的能力，或工单不在店铺范围内（E-24，记审计）',
    ),
    404: notFound,
    409: json(
      apiErrorSchema.extend({ editLock: editLockStateSchema.shape.editLock.optional() }),
      '别人正持编辑锁（edit_locked，带当前的锁）；或这封已不是结果不明（outbound_changed：已确认已发出、已重新发送）',
    ),
  },
});

export function createAiRoutes(deps: {
  runtime: Runtime;
  appEnv: AppEnv;
  clients: IntegrationClients;
  logger: Logger;
  /** 处理说明的发布门（合并期待办 43；回归由第 44 张接上） */
  publishGate: PublishGate;
}) {
  const { runtime, appEnv, clients, logger, publishGate } = deps;
  const signer = new CheckTokenSigner(randomBytes(32));
  const routes = new OpenAPIHono<{ Variables: AccessVariables }>();
  routes.use('/api/ai/tickets/*', requireSession(runtime, appEnv));
  // 点下时的成员先于能力与店铺范围核对（换上来的成员不拿他的能力与范围去判，core/client-request.ts）
  for (const path of [
    '/api/ai/tickets/:number/replies',
    '/api/ai/tickets/:number/outbounds/:outboundId/resend',
    '/api/ai/tickets/:number/faq-candidates',
  ]) {
    routes.use(path, async (c, next) => {
      const { actor } = c.get('access');
      if (actor.kind === 'member') {
        assertSameMember(await c.req.json().catch(() => null), actor.memberId);
      }
      await next();
    });
  }
  routes.use('/api/ai/tickets/*', requireCapability('ticket.handle'));
  for (const path of ['/api/settings/channel-content', '/api/settings/rules/risk-signals']) {
    routes.use(
      path,
      requireSession(runtime, appEnv),
      requireCapability('settings.processing_rules'),
    );
  }

  function findOwnedTicket(access: Access, number: string) {
    return access.findOwned(
      (scope) => findReplyTicket(runtime.db, scope, number),
      (row) => ({
        storeIds: [row.storeId],
        objectType: 'ticket',
        objectId: row.id,
        objectLabel: row.number,
      }),
    );
  }

  /** 编辑锁被拒：工单已关闭 400，别人持着 409（与 ticket 的锁接口同一种响应） */
  function lockRefusal(c: Context<{ Variables: AccessVariables }>, error: EditLockRefusedError) {
    if (error.reason === 'closed') {
      return c.json({ error: 'ticket_closed', message: error.message }, 400);
    }
    return c.json({ error: 'edit_locked', message: error.message, editLock: error.lock }, 409);
  }

  function memberOf(access: Access) {
    if (access.actor.kind !== 'member') throw new Error('手写回复要由成员操作');
    return access.actor;
  }

  routes.openapi(draftsRoute, async (c) => {
    const found = await findOwnedTicket(c.get('access'), c.req.valid('param').number);
    if (!found) return c.json({ error: 'not_found', message: '没有这张工单' }, 404);
    return c.json(await ticketDrafts(runtime.db, found.letter?.channelMessageId ?? null), 200);
  });

  routes.openapi(checkRoute, async (c) => {
    const access = c.get('access');
    const actor = memberOf(access);
    const found = await findOwnedTicket(access, c.req.valid('param').number);
    if (!found) return c.json({ error: 'not_found', message: '没有这张工单' }, 404);
    try {
      const result = await checkReply(
        { runtime, clients, logger, signer },
        found,
        actor.memberId,
        c.req.valid('json'),
        c.req.raw.signal,
      );
      return c.json(result, 200);
    } catch (error) {
      if (error instanceof EditLockRefusedError) return lockRefusal(c, error);
      throw error;
    }
  });

  routes.openapi(sendRoute, async (c) => {
    const access = c.get('access');
    const actor = memberOf(access);
    const found = await findOwnedTicket(access, c.req.valid('param').number);
    if (!found) return c.json({ error: 'not_found', message: '没有这张工单' }, 404);
    try {
      const result = await sendCheckedReply(
        { runtime, logger, signer },
        actor,
        found,
        c.req.valid('json'),
      );
      return c.json(result, 200);
    } catch (error) {
      if (error instanceof EditLockRefusedError) return lockRefusal(c, error);
      if (error instanceof ReplySendRefusedError) {
        return c.json({ error: error.code, message: error.message }, 400);
      }
      // 检查与发送之间图片被移出了素材库（凭证核对过内容，只剩这一种）：照凭证对不上处理
      if (error instanceof ReplyContentError) {
        return c.json({ error: 'recheck', message: replyMessages.recheck }, 400);
      }
      throw error;
    }
  });

  routes.openapi(translateRoute, async (c) => {
    const access = c.get('access');
    const actor = memberOf(access);
    const found = await findOwnedTicket(access, c.req.valid('param').number);
    if (!found) return c.json({ error: 'not_found', message: '没有这张工单' }, 404);
    try {
      const result = await translateReply(
        { runtime, clients, logger },
        found,
        actor.memberId,
        c.req.valid('json'),
        c.req.raw.signal,
      );
      return c.json(result, 200);
    } catch (error) {
      if (error instanceof EditLockRefusedError) return lockRefusal(c, error);
      if (error instanceof ReplyTranslateFailedError) {
        return c.json(
          { error: 'translation_unavailable' as const, message: REPLY_TRANSLATE_FAILED },
          503,
        );
      }
      throw error;
    }
  });

  routes.openapi(riskSignalsRoute, async (c) =>
    c.json(await riskSignalSettings(runtime.db, runtime.clock.now()), 200),
  );

  routes.openapi(saveRiskSignalsRoute, async (c) => {
    const { actor } = c.get('access');
    try {
      await transaction(runtime, (tx) => saveRiskSignalConfig(tx, actor, c.req.valid('json')));
    } catch (error) {
      if (!(error instanceof RiskSignalConfigConflictError)) throw error;
      return c.json({ error: 'optimistic_lock', message: error.message }, 409);
    }
    return c.json(await riskSignalSettings(runtime.db, runtime.clock.now()), 200);
  });

  routes.openapi(resendRoute, async (c) => {
    const access = c.get('access');
    const actor = memberOf(access);
    const { number, outboundId } = c.req.valid('param');
    const found = await findOwnedTicket(access, number);
    if (!found) return c.json({ error: 'not_found', message: '没有这张工单' }, 404);
    const body = c.req.valid('json');
    try {
      const result = await resendUnknownReply(runtime, actor, found, {
        requestId: body.requestId,
        memberId: body.memberId,
        outboundId,
      });
      return c.json(result, 200);
    } catch (error) {
      if (error instanceof EditLockRefusedError) return lockRefusal(c, error);
      if (error instanceof OutboundStateError || error instanceof ReplyTargetError) {
        return c.json({ error: 'outbound_changed', message: error.message }, 409);
      }
      throw error;
    }
  });

  // 标记为 FAQ 候选与知识缺口的 ✦ 起草（待办 20）
  addKnowledgeAiRoutes(routes, { runtime, appEnv, clients, logger, findOwnedTicket });

  // P19「处理说明」页签（K21，待办 43）
  addInstructionRoutes(routes, { runtime, appEnv, publishGate });

  routes.openapi(channelContentRoute, async (c) =>
    c.json({ whitelist: await linkWhitelistEntries(runtime.db) }, 200),
  );

  routes.openapi(saveChannelContentRoute, async (c) => {
    const changes = c.req.valid('json');
    const storeIds = [...new Set(changes.add.flatMap((entry) => entry.storeIds))];
    // 适用店铺里的店铺要都在（表单不会出现，只有直接调接口才会）
    const known = new Set((await listStoreChoices(runtime.db)).map((choice) => choice.id));
    const unknown = changes.add.findIndex((entry) => entry.storeIds.some((id) => !known.has(id)));
    if (unknown >= 0) {
      throw new FieldValidationError({ [`add.${unknown}`]: '适用店铺里有不存在的店铺' });
    }
    const whitelist = await transaction(runtime, async (tx) => {
      const current = await linkWhitelistEntries(tx.db);
      const names = await storeNamesById(tx.db, [
        ...new Set([...storeIds, ...current.flatMap((entry) => entry.storeIds)]),
      ]);
      return saveLinkWhitelist(tx, c.get('access').actor, changes, names);
    });
    return c.json({ whitelist }, 200);
  });

  return routes;
}
