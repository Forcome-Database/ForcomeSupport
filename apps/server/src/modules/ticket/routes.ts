import {
  apiErrorSchema,
  outOfScopeErrorSchema,
  ticketDetailSchema,
  ticketListQuerySchema,
  ticketListSchema,
  ticketNumberSchema,
} from '@forcome/contracts';
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import type { Context } from 'hono';
import { storeAccessTarget, storeNamesById } from '../channel';
import { AccessDeniedError, type AppEnv, type Runtime } from '../core';
import { requireCapability, requireSession, type Access, type AccessVariables } from '../org';
import { ticketDetail } from './detail';
import { markNoReply, NoReplyRefusedError, undoNoReply } from './no-reply';
import { findTicketByNumber, listTickets } from './queries';

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { 'application/json': { schema } },
});

const unauthenticated = json(apiErrorSchema, '未登录或会话已失效');
const notFound = json(apiErrorSchema, '没有这张工单，或工单里没有这封来信');

const listRoute = createRoute({
  method: 'get',
  path: '/api/tickets',
  summary:
    'P04 工单列表（PRD P04「第一阶段」v2.32）：店铺范围内按筛选（状态、渠道、店铺、站点、来源、最近来信，默认近 30 天）与报表下钻条件筛出的一页工单，带 SLA 剩余；默认按 SLA 剩余排序',
  request: { query: ticketListQuerySchema },
  responses: {
    200: json(ticketListSchema, '一页工单、总条数、这次按的最近来信、下钻的数量与服务端当前时刻'),
    400: json(apiErrorSchema, '查询条件不对'),
    401: unauthenticated,
    403: json(apiErrorSchema, '没有「查看工单」能力，或店铺筛选选了范围外的店铺（E-24，记审计）'),
  },
});

const numberParam = { params: z.object({ number: ticketNumberSchema }) };

const detailRoute = createRoute({
  method: 'get',
  path: '/api/tickets/{number}',
  summary:
    'P05 工单详情（I18）：工单、消息（正文、首次回复、SLA、无需回复）、事件行、状态流转、自动关闭预计与订单卡',
  request: numberParam,
  responses: {
    200: json(ticketDetailSchema, '工单详情'),
    401: unauthenticated,
    403: json(
      outOfScopeErrorSchema.partial({ store: true }),
      '没有「查看工单」能力（PRD 10.1：坐席、客服主管、售后负责人、知识库负责人只读）；或工单不在店铺范围内（E-24，记审计），这时另带工单所属店铺的名字（G7 数据范围横幅），不带工单内容',
    ),
    404: json(apiErrorSchema, '没有这张工单'),
  },
});

const letterParams = {
  params: z.object({ number: ticketNumberSchema, messageId: z.uuid() }),
};

const markRoute = createRoute({
  method: 'post',
  path: '/api/tickets/{number}/messages/{messageId}/no-reply',
  summary:
    '标记无需回复（P05「第一阶段」、AC-P1-01：坐席、客服主管，只对未关闭工单中的未回复来信；不计入 SLA，全部未回复来信都被标记后工单转已解决；记审计）',
  request: letterParams,
  responses: {
    200: json(ticketDetailSchema, '标记后的工单详情'),
    400: json(apiErrorSchema, '工单已关闭，或这封来信已被回复'),
    401: unauthenticated,
    403: json(
      apiErrorSchema,
      '没有「标记无需回复」能力（PRD 10.1：坐席、客服主管），或工单不在店铺范围内（E-24，记审计）',
    ),
    404: notFound,
    409: json(apiErrorSchema, '这封来信已被标记无需回复（message 写是谁标记的）'),
  },
});

const undoRoute = createRoute({
  method: 'post',
  path: '/api/tickets/{number}/messages/{messageId}/undo-no-reply',
  summary:
    '撤销标记无需回复（10 秒内、标记的人：恢复计时，这次标记引起了工单迁移的按迁移表撤回；记审计）',
  request: letterParams,
  responses: {
    200: json(ticketDetailSchema, '撤销后的工单详情'),
    400: json(apiErrorSchema, '已超过撤销时限，或这封来信没有标记'),
    401: unauthenticated,
    403: json(
      apiErrorSchema,
      '没有「标记无需回复」能力，不是标记的人，或工单不在店铺范围内（E-24，记审计）',
    ),
    404: notFound,
    409: json(
      apiErrorSchema,
      '撤销不了（undo_conflict）：标记已 settle，或这次标记引起的迁移之后工单又迁移过（规格 1.3 C-1）',
    ),
  },
});

/** ticket 的接口：P04 工单列表、P05 工单详情（有「查看工单」能力的成员）与标记无需回复（坐席、客服主管） */
export function createTicketRoutes(deps: { runtime: Runtime; appEnv: AppEnv }) {
  const { runtime, appEnv } = deps;
  const routes = new OpenAPIHono<{ Variables: AccessVariables }>();
  routes.use('/api/tickets', requireSession(runtime, appEnv), requireCapability('ticket.view'));
  routes.use('/api/tickets/*', requireSession(runtime, appEnv), requireCapability('ticket.view'));
  for (const path of [
    '/api/tickets/:number/messages/:messageId/no-reply',
    '/api/tickets/:number/messages/:messageId/undo-no-reply',
  ]) {
    routes.use(path, requireCapability('ticket.mark_no_reply'));
  }

  /**
   * 按工单号取工单；范围外的记越权审计并 403（findOwned），没有为 null。onStore 拿到工单的店铺（取出就给，不论在不在范围内）
   */
  function findOwnedTicket(
    access: Access,
    number: string,
    onStore: (storeId: string) => void = () => {},
  ) {
    return access.findOwned(
      (scope) => findTicketByNumber(runtime.db, scope, number),
      (row) => {
        onStore(row.storeId);
        return {
          storeIds: [row.storeId],
          objectType: 'ticket',
          objectId: row.id,
          objectLabel: row.number,
        };
      },
    );
  }

  /**
   * 工单详情。范围外的工单（合并期待办 05，协调者定）照常记越权审计并 403，另带工单所属店铺的名字，界面出 G7 数据范围横幅
   * 「工单属于店铺 ……」；不带工单的任何内容
   */
  async function detailResponse(c: Context<{ Variables: AccessVariables }>, number: string) {
    const access = c.get('access');
    let storeId: string | null = null;
    let found: Awaited<ReturnType<typeof findOwnedTicket>>;
    try {
      found = await findOwnedTicket(access, number, (id) => (storeId = id));
    } catch (error) {
      if (!(error instanceof AccessDeniedError) || storeId === null) throw error;
      const names = await storeNamesById(runtime.db, [storeId]);
      return c.json(
        { error: 'forbidden', message: error.message, store: { name: names.get(storeId) ?? '' } },
        403,
      );
    }
    if (!found) return c.json({ error: 'not_found', message: '没有这张工单' }, 404);
    return c.json(await ticketDetail(runtime.db, access.stores, found, runtime.clock.now()), 200);
  }

  routes.openapi(listRoute, async (c) => {
    const access = c.get('access');
    const query = c.req.valid('query');
    // 店铺筛选：范围外的店铺记越权审计并 403（E-24）
    if (query.store) await access.requireStores(storeAccessTarget(runtime.db, query.store));
    return c.json(await listTickets(runtime.db, access.stores, query, runtime.clock.now()), 200);
  });

  routes.openapi(detailRoute, (c) => detailResponse(c, c.req.valid('param').number));

  const ERROR_CODES = { 400: 'invalid_request', 404: 'not_found', 409: 'conflict' } as const;

  /**
   * 标记或撤销：先按店铺范围取出工单，做完返回最新的详情；被拒的写明原因（只放行该接口声明过的状态码，其余照常抛出）
   */
  async function noReplyAction<S extends NoReplyRefusedError['status']>(
    c: Context<{ Variables: AccessVariables }>,
    params: { number: string; messageId: string },
    action: typeof markNoReply,
    refusals: readonly S[],
  ) {
    const access = c.get('access');
    const found = await findOwnedTicket(access, params.number);
    if (!found) return c.json({ error: 'not_found', message: '没有这张工单' }, 404);
    if (access.actor.kind !== 'member') throw new Error('标记无需回复要由成员操作');
    try {
      await action(runtime, access.actor, found, params.messageId);
    } catch (error) {
      const status = error instanceof NoReplyRefusedError ? error.status : null;
      if (!status || !(refusals as readonly number[]).includes(status)) throw error;
      const refusal = error as NoReplyRefusedError;
      return c.json({ error: ERROR_CODES[status], message: refusal.message }, status as S);
    }
    return detailResponse(c, params.number);
  }

  routes.openapi(markRoute, (c) =>
    noReplyAction(c, c.req.valid('param'), markNoReply, [400, 404, 409] as const),
  );
  routes.openapi(undoRoute, (c) =>
    noReplyAction(c, c.req.valid('param'), undoNoReply, [400, 404] as const),
  );

  return routes;
}
