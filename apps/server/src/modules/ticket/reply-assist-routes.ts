import {
  apiErrorSchema,
  assetPickerSchema,
  replyLinkRulesSchema,
  templateInputSchema,
  templateListSchema,
  templateSchema,
  templateUpdateSchema,
  ticketNumberSchema,
  ticketTemplatesSchema,
  type ConfigScope,
} from '@forcome/contracts';
import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import { and, desc, eq, isNotNull } from 'drizzle-orm';
import { listStoreChoices, replyStoreOf } from '../channel';
import {
  FieldValidationError,
  transaction,
  type AppEnv,
  type DbExecutor,
  type Runtime,
} from '../core';
import { assetPicker, whitelistDomainsFor } from '../knowledge';
import { requireCapability, requireSession, type Access, type AccessVariables } from '../org';
import { conversationForAi } from './ai-records';
import { findTicketByNumber, type TicketRow } from './queries';
import { ticketMessage } from './schema';
import { createTemplate, listTemplates, templatesForTicket, updateTemplate } from './templates';

/*
 * 回复辅助的接口（合并期待办 12）：
 * - 收件箱（处理工单的能力，店铺范围内的工单）：K14「插入图片」的素材、插入链接的白名单域名（I13 即时校验）、按工单取模板（R-ST-04）；
 * - K24 模板设置页（「售后规则、标签库、模板、SLA」能力，客服主管）：列表、新建、编辑。
 */

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { 'application/json': { schema } },
});
const numberParam = { params: z.object({ number: ticketNumberSchema }) };
const unauthenticated = json(apiErrorSchema, '未登录或会话已失效');
const ticketForbidden = json(
  apiErrorSchema,
  '没有处理工单的能力，或工单不在店铺范围内（E-24，记审计）',
);
const ticketNotFound = json(apiErrorSchema, '没有这张工单');

const assetsRoute = createRoute({
  method: 'get',
  path: '/api/inbox/tickets/{number}/assets',
  summary:
    'K14「插入图片」：范围盖得住工单店铺的素材库图片，按本工单推荐的排前（来信匹配排查主题、意图），带推荐依据',
  request: numberParam,
  responses: {
    200: json(assetPickerSchema, '素材卡、推荐的素材与依据'),
    401: unauthenticated,
    403: ticketForbidden,
    404: ticketNotFound,
  },
});

const linkRulesRoute = createRoute({
  method: 'get',
  path: '/api/inbox/tickets/{number}/link-rules',
  summary: '插入链接（I13）：对工单店铺生效的白名单域名；亚马逊工单不支持链接，为空',
  request: numberParam,
  responses: {
    200: json(replyLinkRulesSchema, '白名单域名'),
    401: unauthenticated,
    403: ticketForbidden,
    404: ticketNotFound,
  },
});

const ticketTemplatesRoute = createRoute({
  method: 'get',
  path: '/api/inbox/tickets/{number}/templates',
  summary:
    '按工单取模板（R-ST-04）：每种用途 × 语言在盖得住工单店铺的模板里按 店铺 > 平台 > 全局 取一个，变量已代入',
  request: numberParam,
  responses: {
    200: json(ticketTemplatesSchema, '模板'),
    401: unauthenticated,
    403: ticketForbidden,
    404: ticketNotFound,
  },
});

const settingsForbidden = json(apiErrorSchema, '没有「模板」设置的能力（客服主管）');
const invalidTemplate = json(
  apiErrorSchema.extend({ fields: z.record(z.string(), z.string()).optional() }),
  '填错：名称、正文必填；进展回复不得含承诺、金额与具体时刻（R-SL-05）；渠道含亚马逊时只允许纯文字',
);

const listTemplatesRoute = createRoute({
  method: 'get',
  path: '/api/settings/templates',
  summary: 'K24 模板：全部模板（按建立先后）',
  responses: {
    200: json(templateListSchema, '模板列表'),
    401: unauthenticated,
    403: settingsForbidden,
  },
});

const createTemplateRoute = createRoute({
  method: 'post',
  path: '/api/settings/templates',
  summary: 'K24 新建模板（抽屉「保存」，保存时检查，记审计）',
  request: { body: { content: { 'application/json': { schema: templateInputSchema } } } },
  responses: {
    201: json(templateSchema, '新建的模板'),
    400: invalidTemplate,
    401: unauthenticated,
    403: settingsForbidden,
  },
});

const updateTemplateRoute = createRoute({
  method: 'put',
  path: '/api/settings/templates/{id}',
  summary: 'K24 编辑模板（带打开抽屉时的版本号，冲突 409；保存时检查，记审计）',
  request: {
    params: z.object({ id: z.uuid() }),
    body: { content: { 'application/json': { schema: templateUpdateSchema } } },
  },
  responses: {
    200: json(templateSchema, '保存后的模板'),
    400: invalidTemplate,
    401: unauthenticated,
    403: settingsForbidden,
    404: json(apiErrorSchema, '没有这个模板'),
    409: json(apiErrorSchema, '模板已被他人修改（G7）'),
  },
});

/** 来信里推荐素材用的文字：工单主题与客户来信的正文 */
async function hintText(db: DbExecutor, row: TicketRow): Promise<string> {
  const conversation = await conversationForAi(db, row.id);
  const letters = (conversation?.messages ?? [])
    .filter((message) => message.direction === 'inbound')
    .map((message) => `${message.subject}\n${message.body}`);
  return [row.subject, ...letters].join('\n');
}

/** 工单上的意图：最近一封有意图的客户来信的（第 18 张写入之前为 null） */
async function ticketIntent(db: DbExecutor, ticketId: string): Promise<string | null> {
  const [row] = await db
    .select({ intent: ticketMessage.intent })
    .from(ticketMessage)
    .where(and(eq(ticketMessage.ticketId, ticketId), isNotNull(ticketMessage.intent)))
    .orderBy(desc(ticketMessage.receivedAt))
    .limit(1);
  return row?.intent ?? null;
}

/** 适用店铺里的店铺要都在（店铺在 channel；表单不会出现，只有直接调接口才会） */
async function assertStoresExist(db: DbExecutor, scope: ConfigScope): Promise<void> {
  if (scope.storeIds.length === 0) return;
  const known = new Set((await listStoreChoices(db)).map((choice) => choice.id));
  if (scope.storeIds.some((id) => !known.has(id))) {
    throw new FieldValidationError({ 'scope.storeIds': '适用店铺里有不存在的店铺' });
  }
}

/**
 * 挂到 ticket 的路由上（createTicketRoutes 末尾调）：收件箱的三条在 /api/inbox/tickets/* 下，沿用那组前缀已挂的会话与「处理工单」能力
 * （同前缀另挂一遍会重复把关）；模板设置页另挂会话与「模板」能力
 */
export function addReplyAssistRoutes(
  routes: OpenAPIHono<{ Variables: AccessVariables }>,
  deps: { runtime: Runtime; appEnv: AppEnv },
) {
  const { runtime, appEnv } = deps;
  const session = requireSession(runtime, appEnv);
  routes.use('/api/settings/templates', session, requireCapability('settings.supervisor'));
  routes.use('/api/settings/templates/*', session, requireCapability('settings.supervisor'));

  /** 店铺范围内按工单号取工单与它的店铺（范围外的记越权审计并 403），没有为 null */
  async function ownedTicket(access: Access, number: string) {
    const row = await access.findOwned(
      (scope) => findTicketByNumber(runtime.db, scope, number),
      (found) => ({
        storeIds: [found.storeId],
        objectType: 'ticket',
        objectId: found.id,
        objectLabel: found.number,
      }),
    );
    if (!row) return null;
    const store = await replyStoreOf(runtime.db, row.storeId);
    return store ? { row, store } : null;
  }

  routes.openapi(assetsRoute, async (c) => {
    const found = await ownedTicket(c.get('access'), c.req.valid('param').number);
    if (!found) return c.json({ error: 'not_found', message: '没有这张工单' }, 404);
    const picker = await assetPicker(runtime.db, found.store, {
      text: await hintText(runtime.db, found.row),
      intent: await ticketIntent(runtime.db, found.row.id),
      // 意图的中文名随第 18 张的意图代码接上
      intentLabel: null,
    });
    return c.json(picker, 200);
  });

  routes.openapi(linkRulesRoute, async (c) => {
    const found = await ownedTicket(c.get('access'), c.req.valid('param').number);
    if (!found) return c.json({ error: 'not_found', message: '没有这张工单' }, 404);
    const domains =
      found.row.channel === 'amazon' ? [] : await whitelistDomainsFor(runtime.db, found.store.id);
    return c.json({ domains }, 200);
  });

  routes.openapi(ticketTemplatesRoute, async (c) => {
    const found = await ownedTicket(c.get('access'), c.req.valid('param').number);
    if (!found) return c.json({ error: 'not_found', message: '没有这张工单' }, 404);
    const templates = await templatesForTicket(runtime.db, found.store, {
      customerName: found.row.customerName,
      orderNumber: found.row.orderNumber,
      storeName: found.store.name,
    });
    return c.json({ templates }, 200);
  });

  routes.openapi(listTemplatesRoute, async (c) =>
    c.json({ templates: await listTemplates(runtime.db) }, 200),
  );

  routes.openapi(createTemplateRoute, async (c) => {
    const input = c.req.valid('json');
    await assertStoresExist(runtime.db, input.scope);
    const created = await transaction(runtime, (tx) =>
      createTemplate(tx, c.get('access').actor, input),
    );
    return c.json(created, 201);
  });

  routes.openapi(updateTemplateRoute, async (c) => {
    const input = c.req.valid('json');
    await assertStoresExist(runtime.db, input.scope);
    const updated = await transaction(runtime, (tx) =>
      updateTemplate(tx, c.get('access').actor, c.req.valid('param').id, input),
    );
    if (!updated) return c.json({ error: 'not_found', message: '没有这个模板' }, 404);
    return c.json(updated, 200);
  });
}
