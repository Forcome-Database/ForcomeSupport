import {
  aftersalesDetailSchema,
  apiErrorSchema,
  cancelInputSchema,
  EXPORT_ROWS_HEADER,
  exchangeRatesOnSchema,
  ledgerItemSchema,
  ledgerOptionsSchema,
  XLSX_CONTENT_TYPE,
  ledgerQuerySchema,
  ledgerSchema,
  rateChangeInputSchema,
  reassignInputSchema,
  registrationInputSchema,
  registrationMessages,
  registrationOptionsSchema,
  registrationUpdateSchema,
  sourceTicketSchema,
  stripFinanceFields,
  versionInputSchema,
} from '@forcome/contracts';
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import { storeAccessTarget, storeNamesById } from '../channel';
import { exchangeRatesOn, xlsxDownloadHeaders, type AppEnv, type Runtime } from '../core';
import { listParts } from '../factory';
import {
  memberNamesById,
  requireCapability,
  requireSession,
  type Access,
  type AccessVariables,
} from '../org';
import { updateRegistration } from './edit';
import {
  completionOf,
  defaultFeeDateRangeAt,
  findOwnedAftersales,
  ledgerItemOf,
  ledgerOptions,
  listLedger,
  toDetail,
  type AftersalesRow,
} from './ledger';
import { exportLedger } from './export';
import { changeFeeRates } from './rates';
import { reassignAftersales } from './reassign';
import { createRegistration, findSourceTicket, registrationOptions } from './registration';
import { cancelAftersales, completeAftersales, undoComplete } from './status';

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { 'application/json': { schema } },
});
const body = <T extends z.ZodType>(schema: T) => ({
  body: { content: { 'application/json': { schema } }, required: true },
});

const unauthenticated = json(apiErrorSchema, '未登录或会话已失效');
const forbidden = json(apiErrorSchema, '没有这项权限，或数据不在店铺范围内（E-24，记审计）');
const cannotRegister = json(
  apiErrorSchema,
  '没有「手工新建售后单」的能力（PRD 10.1：客服主管与售后负责人），或选了范围外的店铺、工单（E-24，记审计）',
);
const cannotUseDrawer = json(
  apiErrorSchema,
  '没有编辑登记、补登或改派负责人的能力（PRD 10.1），或数据不在店铺范围内（E-24，记审计）',
);
const notFound = json(apiErrorSchema, '没有这张售后单');
const conflict = json(apiErrorSchema, '数据已被他人修改（G7）');
const numberParam = { params: z.object({ number: z.string().min(1).max(40) }) };

const ledgerRoute = createRoute({
  method: 'get',
  path: '/api/aftersales/ledger',
  summary:
    'P13 登记台账与当月登记完整率（店铺范围内；坐席只读、不含财务字段；完整率只随店铺范围与店铺筛选变化）',
  request: { query: ledgerQuerySchema },
  responses: {
    200: json(ledgerSchema, '台账（按售后单号先后）与当月登记完整率'),
    400: json(apiErrorSchema, '查询条件格式不对'),
    401: unauthenticated,
    403: forbidden,
  },
});

const exportRoute = createRoute({
  method: 'get',
  path: '/api/aftersales/ledger/export',
  summary:
    '导出 Excel（S11、K5）：按当前筛选与字段权限同步生成后直接下载，不留存文件（坐席不含七个金额列）；记审计',
  request: { query: ledgerQuerySchema },
  responses: {
    200: {
      description: `Excel 文件（文件名在 Content-Disposition 的 filename*，行数在 ${EXPORT_ROWS_HEADER}）`,
      content: { [XLSX_CONTENT_TYPE]: { schema: z.string().openapi({ format: 'binary' }) } },
    },
    400: json(apiErrorSchema, '查询条件格式不对'),
    401: unauthenticated,
    403: forbidden,
  },
});

const ledgerOptionsRoute = createRoute({
  method: 'get',
  path: '/api/aftersales/ledger/options',
  summary: 'P13 筛选行的选项：负责人（查看者店铺范围内在职的售后负责人）',
  responses: {
    200: json(ledgerOptionsSchema, '选项'),
    401: unauthenticated,
    403: forbidden,
  },
});

const detailRoute = createRoute({
  method: 'get',
  path: '/api/aftersales/{number}',
  summary: '一张售后单的完整登记（编辑登记抽屉 S14；坐席只读、不含财务字段）',
  request: numberParam,
  responses: {
    200: json(aftersalesDetailSchema, '登记'),
    401: unauthenticated,
    403: forbidden,
    404: notFound,
  },
});

const registerRoute = createRoute({
  method: 'post',
  path: '/api/aftersales/registrations',
  summary:
    '造数：新建一张手工登记的售后单（状态「进行中」、创建路径「手工登记」，记审计）。台账上没有新建登记的入口（D-36），本接口只在非生产环境挂载（与开发登录同一个开关），给 Playwright 与演示造数',
  request: body(registrationInputSchema),
  responses: {
    201: json(ledgerItemSchema, '已登记'),
    400: json(
      apiErrorSchema,
      '字段填错（S14）：fields 列出每个字段的错误——必填项、比例、额外赔偿、理由、生产厂、负责人、来源工单等',
    ),
    401: unauthenticated,
    403: cannotRegister,
  },
});

const updateRoute = createRoute({
  method: 'patch',
  path: '/api/aftersales/{number}',
  summary:
    '编辑登记与补登（进行中：登记人或负责人改全部字段；已完成：售后负责人补登空着的字段），可同时修改汇率（售后负责人）；记审计',
  request: { ...numberParam, ...body(registrationUpdateSchema) },
  responses: {
    200: json(aftersalesDetailSchema, '已保存'),
    400: json(
      apiErrorSchema,
      '填错：fields 列出每个字段的错误（必填项、比例、额外赔偿、理由、生产厂、负责人、来源工单等）；补登改了已填的字段；汇率的错误在 rates.<费用项>',
    ),
    401: unauthenticated,
    403: json(
      apiErrorSchema,
      '没有权限（不是登记人或负责人、补登与改汇率不是售后负责人、已取消只读），或不在店铺范围内（E-24，记审计）',
    ),
    404: notFound,
    409: conflict,
  },
});

const completeRoute = createRoute({
  method: 'post',
  path: '/api/aftersales/{number}/complete',
  summary: '设为已完成（S15 ①：登记人或负责人，不要求字段齐全，记完成时间，5 秒内可撤销；记审计）',
  request: { ...numberParam, ...body(versionInputSchema) },
  responses: {
    200: json(ledgerItemSchema, '已完成（missing 为缺失的适用字段，「缺 N 项」）'),
    400: json(apiErrorSchema, '不是进行中的单（fields.status）'),
    401: unauthenticated,
    403: forbidden,
    404: notFound,
    409: conflict,
  },
});

const undoCompleteRoute = createRoute({
  method: 'post',
  path: '/api/aftersales/{number}/undo-complete',
  summary: '撤销设为已完成（S15 ①「撤销」：刚设为已完成的时限内，回到进行中；记审计）',
  request: { ...numberParam, ...body(versionInputSchema) },
  responses: {
    200: json(ledgerItemSchema, '已回到进行中'),
    400: json(apiErrorSchema, '已超过撤销时限，或这张单不是已完成（fields.status）'),
    401: unauthenticated,
    403: forbidden,
    404: notFound,
    409: conflict,
  },
});

const cancelRoute = createRoute({
  method: 'post',
  path: '/api/aftersales/{number}/cancel',
  summary:
    '取消售后单（S15 ②、AC-AS-16：客服主管或售后负责人，原因必填，确认保留的已产生费用；不能恢复；记审计）',
  request: { ...numberParam, ...body(cancelInputSchema) },
  responses: {
    200: json(ledgerItemSchema, '已取消'),
    400: json(
      apiErrorSchema,
      '原因没填或太长（fields.reason）、保留了没登记的费用（fields.keptFees）、不是进行中的单（fields.status）',
    ),
    401: unauthenticated,
    403: forbidden,
    404: notFound,
    409: conflict,
  },
});

const reassignRoute = createRoute({
  method: 'post',
  path: '/api/aftersales/{number}/reassign',
  summary:
    '改派负责人（S15 补充小样，待办 23：客服主管或售后负责人，改给有该店铺范围的在职售后负责人；进行中、已完成可改派；不改状态，清掉待分配；记审计）',
  request: { ...numberParam, ...body(reassignInputSchema) },
  responses: {
    200: json(ledgerItemSchema, '已改派'),
    400: json(
      apiErrorSchema,
      '已取消的单（fields.status），或接手人没选、不能接、就是现负责人、没有可接手的人（fields.ownerId）',
    ),
    401: unauthenticated,
    403: forbidden,
    404: notFound,
    409: conflict,
  },
});

const optionsRoute = createRoute({
  method: 'get',
  path: '/api/aftersales/registration-options',
  summary:
    '编辑登记抽屉与改派弹窗的选项：可选负责人（只露出查看者店铺范围内的部分）、责任类型的默认比例、生产厂、配件与所属生产厂',
  responses: {
    200: json(registrationOptionsSchema, '选项'),
    401: unauthenticated,
    403: cannotUseDrawer,
  },
});

const sourceTicketRoute = createRoute({
  method: 'get',
  path: '/api/aftersales/source-tickets/{number}',
  summary: '按工单号取来源工单（编辑登记与补登带入站点、订单号、客户）',
  request: { params: z.object({ number: z.string().min(1).max(40) }) },
  responses: {
    200: json(sourceTicketSchema, '来源工单'),
    401: unauthenticated,
    403: cannotUseDrawer,
    404: json(apiErrorSchema, '没有这张工单'),
  },
});

const exchangeRatesRoute = createRoute({
  method: 'get',
  path: '/api/aftersales/exchange-rates',
  summary:
    '某个费用发生日可用的汇率（编辑登记抽屉即时折算；每个币种取当天，缺失时取此前最近一个有汇率的日期，E-20）',
  request: { query: z.object({ date: z.iso.date() }) },
  responses: {
    200: json(
      exchangeRatesOnSchema,
      '各币种的汇率（1 USD = rate 原币，带实际日期与来源；一个都没有为 null）',
    ),
    400: json(apiErrorSchema, '日期格式不对'),
    401: unauthenticated,
    403: cannotUseDrawer,
  },
});

const rateChangeRoute = createRoute({
  method: 'put',
  path: '/api/aftersales/{number}/rates',
  summary:
    '修改汇率（只有售后负责人，PRD 10.1；冻结美元值按新汇率重算，汇率日期为费用发生日、来源「手工修改」，记审计）',
  request: { ...numberParam, ...body(rateChangeInputSchema) },
  responses: {
    200: json(ledgerItemSchema, '已修改'),
    400: json(
      apiErrorSchema,
      '填错（fields 的键为 rates.<费用项>：汇率格式、美元金额、没登记的费用、这张单没有费用发生日；rates：已取消的单、没有要改的）',
    ),
    401: unauthenticated,
    403: json(apiErrorSchema, '不是售后负责人，或这张单不在店铺范围内（E-24，记审计）'),
    404: notFound,
    409: conflict,
  },
});

/**
 * aftersales 的接口：P13 登记台账、编辑登记与补登、设为已完成、取消、改派与汇率。
 * devRegistrations 为真时另挂造数用的新建登记（POST /api/aftersales/registrations）：台账上没有新建登记的入口（D-36），
 * 这个接口只在非生产环境、与开发登录同一个开关挂载（ADR 0010 修订：第 1 片落地），把关用「手工新建售后单」（aftersales.process）
 */
export function createAftersalesRoutes(deps: {
  runtime: Runtime;
  appEnv: AppEnv;
  devRegistrations: boolean;
}) {
  const { runtime, appEnv } = deps;
  const routes = new OpenAPIHono<{ Variables: AccessVariables }>();
  routes.use('/api/aftersales/*', requireSession(runtime, appEnv));
  routes.use('/api/aftersales/*', requireCapability('aftersales.view'));
  if (deps.devRegistrations) {
    routes.use('/api/aftersales/registrations', requireCapability('aftersales.process'));
  }
  // 编辑登记抽屉的来源工单、选项与即时折算：编辑进行中的单、补登与改汇率的人都要用（来源工单补登时带入空着的字段）
  // 改派负责人的弹窗也取可选负责人（10.1「改派售后单负责人」：客服主管、售后负责人）
  routes.use(
    '/api/aftersales/source-tickets/*',
    requireCapability('aftersales.edit_open', 'aftersales.backfill'),
  );
  routes.use(
    '/api/aftersales/registration-options',
    requireCapability('aftersales.edit_open', 'aftersales.backfill', 'aftersales.reassign_owner'),
  );
  routes.use(
    '/api/aftersales/exchange-rates',
    requireCapability('aftersales.edit_open', 'aftersales.backfill'),
  );
  // 修改汇率与补登同一项能力（10.1「登记台账补登（已完成的单）、修改汇率」，只有售后负责人）
  routes.use('/api/aftersales/:number/rates', requireCapability('aftersales.backfill'));
  // 设为已完成与撤销：10.1「编辑历史导入的进行中单、设为已完成」（○ 自己登记的 / 登记或负责的，归属由 aftersalesActions 再判断）
  routes.use('/api/aftersales/:number/complete', requireCapability('aftersales.edit_open'));
  routes.use('/api/aftersales/:number/undo-complete', requireCapability('aftersales.edit_open'));
  routes.use('/api/aftersales/:number/cancel', requireCapability('aftersales.cancel'));
  routes.use('/api/aftersales/:number/reassign', requireCapability('aftersales.reassign_owner'));

  /** 一行台账（财务字段按查看者的权限过滤） */
  async function itemOf(access: Access, row: AftersalesRow) {
    const item = await ledgerItemOf(runtime.db, access.stores, row);
    return stripFinanceFields(ledgerItemSchema, item, access.financeVisible);
  }

  /** 店铺筛选：范围外的店铺记越权审计并 403（E-24） */
  async function requireStoreFilter(access: Access, store: string | undefined) {
    if (!store) return;
    await access.requireStores(storeAccessTarget(runtime.db, store));
  }

  /** 一张单的完整登记（财务字段按查看者的权限过滤） */
  async function detailOf(access: Access, row: AftersalesRow) {
    const [stores, members, parts] = await Promise.all([
      storeNamesById(runtime.db, [row.storeId]),
      memberNamesById(
        runtime.db,
        [row.registeredById, row.ownerId].filter((id): id is string => id !== null),
      ),
      listParts(runtime.db),
    ]);
    const partNames = new Map(parts.map((part) => [part.sku, part.name]));
    const detail = toDetail(row, stores.get(row.storeId) ?? '', members, partNames);
    return stripFinanceFields(aftersalesDetailSchema, detail, access.financeVisible);
  }

  routes.openapi(ledgerRoute, async (c) => {
    const access = c.get('access');
    const query = c.req.valid('query');
    await requireStoreFilter(access, query.store);
    const now = runtime.clock.now();
    const [{ items, totals, range }, completion] = await Promise.all([
      listLedger(runtime.db, access.stores, query, now),
      completionOf(runtime.db, access.stores, query.store, now),
    ]);
    return c.json(
      stripFinanceFields(
        ledgerSchema,
        { items, totals, range, defaultRange: defaultFeeDateRangeAt(now), completion },
        access.financeVisible,
      ),
      200,
    );
  });

  routes.openapi(exportRoute, async (c) => {
    const access = c.get('access');
    const query = c.req.valid('query');
    await requireStoreFilter(access, query.store);
    const file = await exportLedger(runtime, access, query);
    return c.body(
      file.body,
      200,
      xlsxDownloadHeaders({ fileName: file.fileName, rows: file.count }, 'ledger.xlsx'),
    );
  });

  routes.openapi(ledgerOptionsRoute, async (c) =>
    c.json(await ledgerOptions(runtime.db, c.get('access').stores), 200),
  );

  if (deps.devRegistrations) {
    routes.openapi(registerRoute, async (c) => {
      const access = c.get('access');
      const row = await createRegistration(runtime, access, c.req.valid('json'));
      return c.json(await itemOf(access, row), 201);
    });
  }

  routes.openapi(optionsRoute, async (c) =>
    c.json(await registrationOptions(runtime.db, c.get('access').stores), 200),
  );

  routes.openapi(sourceTicketRoute, async (c) => {
    const found = await findSourceTicket(runtime, c.get('access'), c.req.valid('param').number);
    if (!found) {
      return c.json(
        { error: 'not_found', message: registrationMessages.sourceTicketNotFound },
        404,
      );
    }
    const names = await storeNamesById(runtime.db, [found.storeId]);
    return c.json(
      {
        number: found.number,
        store: { id: found.storeId, name: names.get(found.storeId) ?? '' },
        site: found.site,
        orderNumber: found.orderNumber,
        customerName: found.customerName,
      },
      200,
    );
  });

  routes.openapi(exchangeRatesRoute, async (c) =>
    c.json(await exchangeRatesOn(runtime.db, c.req.valid('query').date), 200),
  );

  routes.openapi(rateChangeRoute, async (c) => {
    const access = c.get('access');
    const row = await changeFeeRates(
      runtime,
      access,
      c.req.valid('param').number,
      c.req.valid('json'),
    );
    if (!row) return c.json({ error: 'not_found', message: '没有这张售后单' }, 404);
    return c.json(await itemOf(access, row), 200);
  });

  routes.openapi(detailRoute, async (c) => {
    const access = c.get('access');
    const { number } = c.req.valid('param');
    const row = await findOwnedAftersales(runtime.db, access, number);
    if (!row) return c.json({ error: 'not_found', message: '没有这张售后单' }, 404);
    return c.json(await detailOf(access, row), 200);
  });

  routes.openapi(updateRoute, async (c) => {
    const access = c.get('access');
    const row = await updateRegistration(
      runtime,
      access,
      c.req.valid('param').number,
      c.req.valid('json'),
    );
    if (!row) return c.json({ error: 'not_found', message: '没有这张售后单' }, 404);
    return c.json(await detailOf(access, row), 200);
  });

  for (const [route, action] of [
    [completeRoute, completeAftersales],
    [undoCompleteRoute, undoComplete],
  ] as const) {
    routes.openapi(route, async (c) => {
      const access = c.get('access');
      const row = await action(runtime, access, c.req.valid('param').number, c.req.valid('json'));
      if (!row) return c.json({ error: 'not_found', message: '没有这张售后单' }, 404);
      return c.json(await itemOf(access, row), 200);
    });
  }

  routes.openapi(reassignRoute, async (c) => {
    const access = c.get('access');
    const row = await reassignAftersales(
      runtime,
      access,
      c.req.valid('param').number,
      c.req.valid('json'),
    );
    if (!row) return c.json({ error: 'not_found', message: '没有这张售后单' }, 404);
    return c.json(await itemOf(access, row), 200);
  });

  routes.openapi(cancelRoute, async (c) => {
    const access = c.get('access');
    const row = await cancelAftersales(
      runtime,
      access,
      c.req.valid('param').number,
      c.req.valid('json'),
    );
    if (!row) return c.json({ error: 'not_found', message: '没有这张售后单' }, 404);
    return c.json(await itemOf(access, row), 200);
  });

  return routes;
}
