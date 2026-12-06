import {
  apiErrorSchema,
  archivedMailListSchema,
  assignStoreInputSchema,
  assignStoreMessages,
  assignStoreResultSchema,
  channelAlertsSchema,
  channelSettingsSchema,
  connectionTestKindSchema,
  connectionTestMessages,
  connectionTestResultSchema,
  mailboxTestFailureSchema,
  mailboxTestInputSchema,
  mailboxTestResultSchema,
  restoreArchivedInputSchema,
  restoreArchivedMessages,
  restoreArchivedResultSchema,
  storeInputSchema,
  storeOptionsSchema,
  storeSchema,
  storeUpdateSchema,
  unassignedMailListSchema,
  type StoreOverride,
} from '@forcome/contracts';
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import {
  assertSameMember,
  runClientRequest,
  type AppEnv,
  type DbExecutor,
  type Logger,
  type Runtime,
} from '../core';
import {
  dingtalkClient,
  savedMailboxAuthCodes,
  testJijiaConnection,
  testTrack17Connection,
  type IntegrationClients,
} from '../integration';
import { testAmazonConnection, testShopifyConnection } from '../order';
import {
  checkDingtalkDirectory,
  dingtalkConnection,
  requireCapability,
  requireSession,
  type AccessVariables,
} from '../org';
import {
  channelAlerts,
  channelCards,
  loadConnections,
  JIJIA_TARGET,
  loadJijiaConnection,
  loadTrack17Connection,
  shopifyWriteSummary,
  TRACK17_TARGET,
} from './connections';
import { listArchivedMail, restoreArchived, restoreArchivedOutcomeSchema } from './archived-mail';
import { testGmailConnection } from './gmail-sync';
import { testImapConnection, testMailboxRow } from './imap-sync';
import {
  createStore,
  listAllStores,
  listOrderStores,
  listStoreOptions,
  toStore,
  updateStore,
  type StoreRecord,
} from './stores';
import {
  assignStore,
  assignStoreOutcomeSchema,
  findPlacementStore,
  listUnassignedMail,
} from './unassigned';

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { 'application/json': { schema } },
});

const unauthenticated = json(apiErrorSchema, '未登录或会话已失效');
const forbidden = json(apiErrorSchema, '不是管理员（PRD 10.1：渠道与店铺只归管理员）');
const invalid = json(
  apiErrorSchema,
  '字段填错（K8）：fields 列出每个字段的错误——店铺名重复、平台标识为空、邮箱格式不对或已登记在其他店铺等',
);

const settingsRoute = createRoute({
  method: 'get',
  path: '/api/channel/settings',
  summary: 'P18 渠道与店铺：渠道卡、店铺表，以及是否显示「数据来源」',
  responses: {
    200: json(channelSettingsSchema, '渠道卡与全部店铺'),
    401: unauthenticated,
    403: forbidden,
  },
});

const createStoreRoute = createRoute({
  method: 'post',
  path: '/api/channel/stores',
  summary: '新增店铺（K8，记审计，发出「店铺已变更」）',
  request: {
    body: { content: { 'application/json': { schema: storeInputSchema } }, required: true },
  },
  responses: {
    201: json(storeSchema, '已新增'),
    400: invalid,
    401: unauthenticated,
    403: forbidden,
  },
});

const updateStoreRoute = createRoute({
  method: 'put',
  path: '/api/channel/stores/{id}',
  summary: '编辑店铺（K8，带打开时的版本号；记审计，发出「店铺已变更」）',
  request: {
    params: z.object({ id: z.uuid() }),
    body: { content: { 'application/json': { schema: storeUpdateSchema } }, required: true },
  },
  responses: {
    200: json(storeSchema, '已保存'),
    400: invalid,
    401: unauthenticated,
    403: forbidden,
    404: json(apiErrorSchema, '没有这个店铺'),
    409: json(apiErrorSchema, '别人先保存了（乐观锁冲突，G7）'),
  },
});

const storeOptionsRoute = createRoute({
  method: 'get',
  path: '/api/channel/store-options',
  summary: '当前成员店铺范围内的店铺（店铺筛选、指定店铺用）',
  responses: {
    200: json(storeOptionsSchema, '店铺范围内的店铺，按建立先后'),
    401: unauthenticated,
  },
});

const alertsRoute = createRoute({
  method: 'get',
  path: '/api/channel/alerts',
  summary: '全站横幅（G4）：连接异常的渠道（钉钉除外，6.9）；所有登录成员都要看到，恢复后列表为空',
  responses: {
    200: json(channelAlertsSchema, '连接异常的渠道；没有时为空列表'),
    401: unauthenticated,
  },
});

const mailboxTestRoute = createRoute({
  method: 'post',
  path: '/api/channel/mailbox-tests',
  summary:
    '店铺抽屉里按行测试 163 企业邮箱的连接（K8，D-28）：用这一行当前填的地址、IMAP 与 SMTP 的服务器与端口、授权码，先登录 IMAP 看收件箱与' +
    '「已发送」能否访问，再登录 SMTP（不发信），两种协议各报一行；没带授权码时用该店铺里这个地址已保存的。不保存、不记同步记录、' +
    '不改连接状态；同一个地址同时只跑一个',
  request: {
    body: { content: { 'application/json': { schema: mailboxTestInputSchema } }, required: true },
  },
  responses: {
    200: json(
      mailboxTestResultSchema,
      '两种协议都通过：IMAP 收件箱与「已发送」均可访问，SMTP 登录正常',
    ),
    400: json(
      apiErrorSchema,
      '填错：fields 的键为 address、imapHost、imapPort、smtpHost、smtpPort、authCode（没带授权码、也没有可沿用的已保存授权码）',
    ),
    401: unauthenticated,
    403: forbidden,
    502: json(
      mailboxTestFailureSchema,
      '有一种协议没通过：imap、smtp 两行各带 ok、reason（auth_failed / login_denied_ip / unreachable / timeout / no_sent_folder）与行内结果 message（原型 K8）',
    ),
  },
});

const connectionTestRoute = createRoute({
  method: 'post',
  path: '/api/channel/connection-tests/{kind}',
  summary:
    '测试连接（K20）：Gmail 逐个进线邮箱试访问、163 企业邮箱逐个登录看收件箱与「已发送」、Shopify 逐个店铺读店铺信息（并重查 write_orders）、亚马逊逐个店铺读卖家参与的站点并探一次订单通知队列，测完立即排一次同步；钉钉取根部门；积加 ERP（易仓经积加）调一次配货单列表。不改连接状态',
  request: { params: z.object({ kind: connectionTestKindSchema }) },
  responses: {
    200: json(connectionTestResultSchema, '全部可访问'),
    401: unauthenticated,
    403: forbidden,
    502: json(
      apiErrorSchema,
      '有访问不了的：message 写哪些（失败浮层「测试连接失败：<message>」）',
    ),
  },
});

const notSupervisor = json(
  apiErrorSchema,
  '没有「为未归属店铺的来信指定店铺」能力（PRD 10.1：只有客服主管），或指定的店铺不在店铺范围内（E-24，记审计）',
);

const unassignedListRoute = createRoute({
  method: 'get',
  path: '/api/channel/unassigned-mail',
  summary:
    'P04 未归属店铺来信队列（I17）：收件地址没登记在任何店铺的来信；只给客服主管，不受店铺数据范围限制（来信还没有店铺）',
  responses: {
    200: json(unassignedMailListSchema, '队列（按到达时间倒序）与服务端当前时刻'),
    401: unauthenticated,
    403: notSupervisor,
  },
});

const assignStoreRoute = createRoute({
  method: 'post',
  path: '/api/channel/unassigned-mail/{id}/store',
  summary:
    '指定店铺（I17，5 秒撤销窗口结束后才调用；离开页面时 keepalive 立即发出、下次打开补交）：按所归店铺重新识别并交 ticket 关联订单、归并成工单（R-ST-02），SLA 按原到达时间；记审计。按 (操作, request_id) 幂等：同一个 request_id 再来返回第一次的结果；请求里点下时的成员与会话不一致时 403 member_mismatch',
  request: {
    params: z.object({ id: z.uuid() }),
    body: { content: { 'application/json': { schema: assignStoreInputSchema } }, required: true },
  },
  responses: {
    200: json(assignStoreResultSchema, '已归入店铺'),
    400: json(apiErrorSchema, '没有这个店铺'),
    401: unauthenticated,
    403: json(
      apiErrorSchema,
      '不是客服主管、店铺不在范围内，或请求里点下时的成员与会话的成员不一致（member_mismatch：另一个标签页换了人登录）',
    ),
    409: json(
      apiErrorSchema,
      '来信已不在队列里（别人先指定了、已自动归位，或没有这封来信）：message 写已归入的店铺「已归入 forcome.mx」',
    ),
  },
});

/** 各店铺的覆盖项（P18「覆盖项」列，待办 12）：模板在 ticket、白名单在 knowledge，由组装根汇总注入；店铺 id → 各项的数 */
export type StoreOverridesSource = (
  db: DbExecutor,
) => Promise<ReadonlyMap<string, readonly StoreOverride[]>>;

const archivedListRoute = createRoute({
  method: 'get',
  path: '/api/inbox/archived',
  summary:
    'P04「已归档来信」（I33 ②、AC-TK-21）：规则直接归档、不建工单的来信（平台通知、营销与垃圾、对不上的退信、找不到原工单的客户自动回复），还在 30 天内、没恢复过的；按到达时间倒序，成员的店铺范围内。过了 30 天的不再列出，原文照旧保留（规格 1.6 规-16）',
  responses: {
    200: json(archivedMailListSchema, '已归档来信（按到达时间倒序）'),
    401: unauthenticated,
    403: json(apiErrorSchema, '没有「查看与恢复已归档来信」的权限'),
  },
});

const restoreArchivedRoute = createRoute({
  method: 'post',
  path: '/api/inbox/archived/{id}/restore',
  summary:
    '恢复成工单（I33 ②、AC-TK-32；5 秒撤销窗口结束后才调用，离开页面时 keepalive 立即发出、下次打开补交）：来源改按客户、记审计（归档规则误判），交回归并——新建、追加或重开都进分诊中、按五步重新处理；没有店铺的进未归属店铺队列。按 (操作, request_id) 幂等：同一个 request_id 再来返回第一次的结果；请求里点下时的成员与会话不一致时 403 member_mismatch',
  request: {
    params: z.object({ id: z.uuid() }),
    body: {
      content: { 'application/json': { schema: restoreArchivedInputSchema } },
      required: true,
    },
  },
  responses: {
    200: json(restoreArchivedResultSchema, '已交回归并（归并是异步的，返回时还没有工单号）'),
    401: unauthenticated,
    403: json(
      apiErrorSchema,
      '没有「查看与恢复已归档来信」的权限，或请求里点下时的成员与会话的成员不一致（member_mismatch）',
    ),
    409: json(
      apiErrorSchema,
      '来信已不在「已归档来信」里（已恢复、过了 30 天、不在店铺范围内或没有这封来信）',
    ),
  },
});

/**
 * channel 的接口：P18 渠道与店铺（管理员）与店铺选项、全站横幅（所有登录成员）、未归属店铺来信队列（客服主管）、
 * 已归档来信（客服主管与坐席，规格 3.5 的 /api/inbox/archived）
 */
export function createChannelRoutes(deps: {
  runtime: Runtime;
  appEnv: AppEnv;
  clients: IntegrationClients;
  logger: Logger;
  storeOverrides?: StoreOverridesSource;
}) {
  const { runtime, appEnv, clients, logger } = deps;
  const storeOverrides: StoreOverridesSource =
    deps.storeOverrides ?? (() => Promise.resolve(new Map()));
  const routes = new OpenAPIHono<{ Variables: AccessVariables }>();
  const session = requireSession(runtime, appEnv);
  const admin = requireCapability('settings.channels_team');
  routes.use('/api/channel/*', session);
  // 撤销窗口结束后的提交（规格 1.3 不留痕迹一类，合并期待办 04）：先核对点下时的成员与会话（403 member_mismatch），再查能力与店铺范围
  routes.use('/api/channel/unassigned-mail/*', async (c, next) => {
    const { actor } = c.get('access');
    if (c.req.method === 'POST' && c.req.path.endsWith('/store') && actor.kind === 'member') {
      assertSameMember(await c.req.json().catch(() => null), actor.memberId);
    }
    await next();
  });
  routes.use('/api/channel/unassigned-mail', requireCapability('ticket.assign_store'));
  routes.use('/api/channel/unassigned-mail/*', requireCapability('ticket.assign_store'));
  // 已归档来信（I33）：恢复同样是撤销窗口结束后的提交，先核对点下时的成员与会话
  routes.use('/api/inbox/archived', session, requireCapability('ticket.archived_mail'));
  routes.use('/api/inbox/archived/*', session, async (c, next) => {
    const { actor } = c.get('access');
    if (c.req.method === 'POST' && c.req.path.endsWith('/restore') && actor.kind === 'member') {
      assertSameMember(await c.req.json().catch(() => null), actor.memberId);
    }
    await next();
  });
  routes.use('/api/inbox/archived/*', requireCapability('ticket.archived_mail'));
  for (const path of [
    '/api/channel/settings',
    '/api/channel/stores',
    '/api/channel/stores/*',
    '/api/channel/connection-tests/*',
    '/api/channel/mailbox-tests',
  ]) {
    routes.use(path, admin);
  }

  routes.openapi(settingsRoute, async (c) => {
    const now = runtime.clock.now();
    const stores = await listAllStores(runtime.db);
    const connections = await loadConnections(runtime.db, now);
    // 钉钉卡按通讯录的同步记录（org，待办 05）
    const dingtalk = await dingtalkConnection(runtime.db, now);
    const saved = await savedMailboxAuthCodes(runtime.db);
    // 积加卡按 jijia_poll、17TRACK 卡按 tracking_poll 的连接记录；Shopify 卡的写权限行按各店铺的 write_orders（缓存 10 分钟）
    const jijia = await loadJijiaConnection(runtime.db, clients, now);
    const track17 = await loadTrack17Connection(runtime.db, clients, now);
    const shopifyWriteAccess = await shopifyWriteSummary(clients, stores, now);
    return c.json(
      {
        channels: channelCards(
          stores,
          connections,
          { mode: clients.globalMode('dingtalk'), ...dingtalk },
          { jijia, track17, shopifyWriteAccess },
        ),
        stores: await (async () => {
          const overrides = await storeOverrides(runtime.db);
          return stores.map((record) =>
            toStore(record, connections, saved, overrides.get(record.id) ?? []),
          );
        })(),
        dataSourceEditable: appEnv !== 'production',
      },
      200,
    );
  });

  /** 保存后的店铺写成接口输出：连接状态与「授权码已保存」按这一刻的库 */
  const storeOutput = async (record: StoreRecord) =>
    toStore(
      record,
      await loadConnections(runtime.db, runtime.clock.now()),
      await savedMailboxAuthCodes(
        runtime.db,
        record.mailboxes.map((mailbox) => mailbox.address),
      ),
      (await storeOverrides(runtime.db)).get(record.id) ?? [],
    );

  routes.openapi(createStoreRoute, async (c) => {
    const created = await createStore(
      { runtime, appEnv, actor: c.get('access').actor, vault: clients.credentialVault },
      c.req.valid('json'),
    );
    return c.json(await storeOutput(created), 201);
  });

  routes.openapi(updateStoreRoute, async (c) => {
    const updated = await updateStore(
      { runtime, appEnv, actor: c.get('access').actor, vault: clients.credentialVault },
      c.req.valid('param').id,
      c.req.valid('json'),
    );
    if (!updated) return c.json({ error: 'not_found', message: '没有这个店铺' }, 404);
    return c.json(await storeOutput(updated), 200);
  });

  routes.openapi(mailboxTestRoute, async (c) => {
    const { ok, ...result } = await testMailboxRow(
      runtime,
      clients,
      appEnv,
      c.req.valid('json'),
      logger,
    );
    return ok
      ? c.json(result, 200)
      : c.json({ error: 'connection_test_failed' as const, ...result }, 502);
  });

  routes.openapi(storeOptionsRoute, async (c) =>
    c.json({ stores: await listStoreOptions(runtime.db, c.get('access').stores) }, 200),
  );

  routes.openapi(unassignedListRoute, async (c) =>
    c.json(
      {
        mails: await listUnassignedMail(runtime.db),
        now: runtime.clock.now().toISOString(),
      },
      200,
    ),
  );

  routes.openapi(assignStoreRoute, async (c) => {
    const { id } = c.req.valid('param');
    const { storeId, requestId, memberId } = c.req.valid('json');
    const access = c.get('access');
    if (access.actor.kind !== 'member') throw new Error('指定店铺要由成员操作');
    const target = await findPlacementStore(runtime.db, storeId);
    if (!target) {
      return c.json({ error: 'invalid_request', message: assignStoreMessages.unknownStore }, 400);
    }
    // 下拉只列授权店铺；越过界面指定范围外的店铺：记「越权访问被拒」并 403（E-24）
    await access.requireStores({ storeIds: [storeId], objectType: 'message', objectId: id });
    // 不留痕迹的撤销窗口（规格 1.3）：同一个 request_id 再来（keepalive 发出后下次打开补交、失败浮层的重试）返回第一次的结果
    const { result: outcome } = await runClientRequest(
      runtime,
      {
        operation: 'channel.assign_store',
        requestId,
        memberId,
        sessionMemberId: access.actor.memberId,
      },
      assignStoreOutcomeSchema,
      (tx) => assignStore(tx, { actor: access.actor, messageId: id, target }, logger),
    );
    if (outcome.kind === 'not_in_queue') {
      const message = outcome.storeName
        ? assignStoreMessages.placedIn(outcome.storeName)
        : assignStoreMessages.notInQueue;
      return c.json({ error: 'not_in_queue', message }, 409);
    }
    return c.json({ id, store: { id: outcome.store.id, name: outcome.store.name } }, 200);
  });

  routes.openapi(archivedListRoute, async (c) =>
    c.json(
      {
        mails: await listArchivedMail(runtime.db, c.get('access').stores, runtime.clock.now()),
      },
      200,
    ),
  );

  routes.openapi(restoreArchivedRoute, async (c) => {
    const { id } = c.req.valid('param');
    const { requestId, memberId } = c.req.valid('json');
    const access = c.get('access');
    if (access.actor.kind !== 'member') throw new Error('恢复成工单要由成员操作');
    // 不留痕迹的撤销窗口（规格 1.3）：同一个 request_id 再来返回第一次的结果
    const { result: outcome } = await runClientRequest(
      runtime,
      {
        operation: 'channel.restore_archived',
        requestId,
        memberId,
        sessionMemberId: access.actor.memberId,
      },
      restoreArchivedOutcomeSchema,
      (tx) =>
        restoreArchived(tx, { actor: access.actor, scope: access.stores, messageId: id }, logger),
    );
    if (outcome.kind === 'not_archived') {
      return c.json({ error: 'not_archived', message: restoreArchivedMessages.notArchived }, 409);
    }
    return c.json({ id: outcome.id }, 200);
  });

  routes.openapi(alertsRoute, async (c) => {
    // 横幅是系统状态（哪个渠道断了），对所有登录成员一样，不按成员的店铺范围过滤（ADR 0010 修订登记的例外）
    const now = runtime.clock.now();
    const stores = await listOrderStores(runtime.db);
    const connections = await loadConnections(runtime.db, now);
    const jijia = await loadJijiaConnection(runtime.db, clients, now);
    const track17 = await loadTrack17Connection(runtime.db, clients, now);
    return c.json({ alerts: channelAlerts(stores, connections, { jijia, track17 }) }, 200);
  });

  routes.openapi(connectionTestRoute, async (c) => {
    const { kind } = c.req.valid('param');
    if (kind === 'dingtalk') {
      const ok = await checkDingtalkDirectory(clients.global(dingtalkClient), logger);
      return ok
        ? c.json({ kind, targets: ['通讯录'] }, 200)
        : c.json(
            {
              error: 'connection_test_failed',
              message: connectionTestMessages.dingtalkUnreachable,
            },
            502,
          );
    }
    if (kind === 'jijia') {
      const ok = await testJijiaConnection(clients, runtime.clock.now(), logger);
      return ok
        ? c.json({ kind, targets: [JIJIA_TARGET] }, 200)
        : c.json(
            {
              error: 'connection_test_failed',
              message: connectionTestMessages.unreachable([JIJIA_TARGET]),
            },
            502,
          );
    }
    // 17TRACK（待办 17）：查一次额度，成功浮层带本月额度
    if (kind === 'track17') {
      const quota = await testTrack17Connection(clients, logger);
      return quota
        ? c.json(
            { kind, targets: [TRACK17_TARGET], quota: { used: quota.used, total: quota.total } },
            200,
          )
        : c.json(
            {
              error: 'connection_test_failed',
              message: connectionTestMessages.unreachable([TRACK17_TARGET]),
            },
            502,
          );
    }
    const tests = {
      gmail: () => testGmailConnection(runtime, clients, logger),
      qiye163: () => testImapConnection(runtime, clients, logger),
      shopify: () => testShopifyConnection(runtime, clients, listOrderStores, logger),
      amazon: () => testAmazonConnection(runtime, clients, listOrderStores, logger),
    } as const;
    const result = await tests[kind]();
    if (result.unreachable.length > 0) {
      return c.json(
        {
          error: 'connection_test_failed',
          message: connectionTestMessages.unreachable(result.unreachable),
        },
        502,
      );
    }
    if (kind === 'shopify') {
      // 测试连接强制重查各店铺的 write_orders（规格 6.2）：没授权的店铺随结果给出（成功浮层「连接正常 · <店铺> 未授权 write_orders」）
      const write = await shopifyWriteSummary(
        clients,
        await listOrderStores(runtime.db),
        runtime.clock.now(),
        { refresh: true },
      );
      return c.json(
        { kind, targets: result.reachable, writeUnauthorized: write?.unauthorized ?? [] },
        200,
      );
    }
    return c.json({ kind, targets: result.reachable }, 200);
  });

  return routes;
}
