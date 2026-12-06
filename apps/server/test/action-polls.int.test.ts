import {
  auditLogSchema,
  channelAlertsSchema,
  channelSettingsSchema,
  connectionTestResultSchema,
  notificationListSchema,
} from '@forcome/contracts';
import { getDemoFixture } from '@forcome/fixtures';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createJobHandlers, eventRegistry } from '../src/jobs';
import { findActionStore } from '../src/modules/channel';
import { loadJijiaConnection } from '../src/modules/channel/connections';
import { createEventRegistry, handleJob, subscribe } from '../src/modules/core';
import {
  actionSettledEvent,
  adapterActions,
  amazonFeedsClient,
  amazonOrdersClient,
  approvalItemKey,
  cancelAmazon,
  connectionHealthOf,
  createActionRunner,
  createOutbound,
  feedsPollJob,
  fsRef,
  IntegrationClients,
  JIJIA_CONNECTION,
  jijiaClient,
  jijiaPollJob,
  pollJijia,
  refundAmazon,
  type ActionDefinition,
  type ActionRunner,
  type FakeAmazonOrders,
  type FakeFeeds,
  type FakeJijia,
} from '../src/modules/integration';
import { actionAttempt } from '../src/modules/integration/schema';
import type { ApiClient } from './api-client';
import { startTestHarness, type TestHarness } from './harness';

/*
 * 异步回执的轮询与积加的连接状态（待办 23；规格 3.2 任务、1.8「意图记录 · pending（异步回执）」「外部连接 · 连接异常（积加）」，
 * 6.2「连接状态」第五轮，PRD 6.9、E-01、K7、G4）：
 * - integration.jijia_poll（每 5 分钟）：等回执的补单按 FS-ref 查配货单，有结论的补写终态并同一事务发 integration.action_settled；
 *   没有待查回执时也按更新日期调一次配货单列表增量（只要 1 条），作这一轮的周期调用记进连接状态；连续 3 次失败为连接异常——
 *   P18 积加卡、G4 横幅、管理员与客服主管收到「积加连接异常」、审计「积加 ERP · 连接异常」；
 * - integration.feeds_poll（每 5 分钟）：等回执的亚马逊退款、取消按 feedId 查处理报告；Feeds 的调用失败不计入连接状态；
 * - 1.8「外部连接 · 连接异常（积加）」的掐掉测试：恢复的那一轮被掐掉（处理者抛错直到重试用尽），兜底是下一轮周期调用本身。
 * 超上限仍无回执转结果不明、补写了而审批项没回写的兜底在 approval.time_limits（第 26 张），这里不测。
 * action_settled 还没有正式订阅方（approval 第 26 张、aftersales 第 34 张），测试挂一个示范订阅记下收到的事件。
 * 同一个库上的用例按顺序进行，时钟前后相接。
 */

const fixture = getDemoFixture();
const storeNamed = (name: string) => fixture.stores.find((s) => s.name === name)!;
const DIRECT = storeNamed('Forcome Direct');

/** 原型 A6 的订单（Forcome Direct · MX） */
const ORDER = '302-8811234-9901122';

const settledProbe = subscribe(actionSettledEvent, 'testsettled');
const settled: { attemptId: string; action: string; status: string }[] = [];

let t: TestHarness;
let runner: ActionRunner;
let jijia: FakeJijia;
let feeds: FakeFeeds;
let amazon: FakeAmazonOrders;
let admin: ApiClient;
let supervisor: ApiClient;
let agent: ApiClient;
let itemSeq = 0;

/** 示例数据里已有的通知：只看测试里新产生的 */
const seenNotices = new Set<string>();

beforeAll(async () => {
  t = await startTestHarness({
    events: createEventRegistry([...eventRegistry.subscriptions, settledProbe]),
    jobHandlers: (deps) => [
      ...createJobHandlers(deps),
      handleJob(settledProbe, (payload) => {
        settled.push({
          attemptId: payload.attemptId,
          action: payload.action,
          status: payload.status,
        });
        return Promise.resolve();
      }),
    ],
  });
  await t.loadFixtures();
  runner = createActionRunner({
    runtime: t.runtime,
    clients: t.clients,
    stores: findActionStore,
    actions: adapterActions,
  });
  jijia = t.clients.fake(jijiaClient);
  feeds = t.clients.fake(amazonFeedsClient);
  amazon = t.clients.fake(amazonOrdersClient);
  admin = await t.loginAs('管理员');
  supervisor = await t.loginAs('客服主管');
  agent = await t.loginAs({ member: 'liting' });
  for (const client of [admin, supervisor, agent]) {
    for (const item of await noticeItems(client)) seenNotices.add(item.id);
  }
});

afterAll(async () => {
  await t.close();
});

beforeEach(() => {
  settled.length = 0;
  amazon.put(DIRECT.id, {
    orderId: ORDER,
    updatedAt: t.clock.now(),
    status: 'UNSHIPPED',
    fulfilledBy: 'MERCHANT',
  });
});

async function noticeItems(client: ApiClient) {
  const res = await client.get('/api/notifications');
  expect(res.status).toBe(200);
  return notificationListSchema.parse(await res.json()).items;
}

/** 某人新收到的渠道连接异常与恢复通知（新的在前） */
async function channelNotices(client: ApiClient) {
  return (await noticeItems(client))
    .filter((n) => n.type === 'channel_disconnected' || n.type === 'channel_recovered')
    .filter((n) => !seenNotices.has(n.id))
    .map((n) => ({ type: n.type, title: n.title, body: n.body, object: n.object }));
}

async function jijiaCard() {
  const data = channelSettingsSchema.parse(await (await admin.get('/api/channel/settings')).json());
  return data.channels.find((c) => c.kind === 'jijia')!;
}

async function alerts(client: ApiClient = agent) {
  const res = await client.get('/api/channel/alerts');
  expect(res.status).toBe(200);
  return channelAlertsSchema.parse(await res.json()).alerts;
}

/** 下一轮 5 分钟的积加轮询 */
async function pollJijiaRound(options: { allowFailures?: boolean } = {}) {
  t.clock.advance({ minutes: 5 });
  await t.enqueue(jijiaPollJob, {});
  return t.runJobs(options);
}

/** 下一轮 5 分钟的 Feeds 轮询 */
async function pollFeedsRound() {
  t.clock.advance({ minutes: 5 });
  await t.enqueue(feedsPollJob, {});
  return t.runJobs();
}

/** 以审批项的名义执行一个写动作（Forcome Direct） */
async function submit<I, C>(action: ActionDefinition<I, C>, input: I) {
  itemSeq += 1;
  const itemId = `00000000-0000-4000-8000-${String(itemSeq).padStart(12, '0')}`;
  const key = approvalItemKey(itemId, 0);
  const result = await runner.runAction(action, input, {
    idempotencyKey: key,
    storeId: DIRECT.id,
    actorId: null,
    subject: { type: 'approval_item', id: itemId },
  });
  return { key, result };
}

async function attemptStatus(id: string) {
  const [row] = await t.runtime.db
    .select({ status: actionAttempt.status })
    .from(actionAttempt)
    .where(eq(actionAttempt.id, id));
  return row?.status;
}

const outboundInput = {
  orderId: ORDER,
  remark: '补发 1 台',
  receiver: {
    name: 'Mateo Rivas',
    phone: null,
    email: null,
    country: 'MX',
    province: 'Jalisco',
    city: 'Guadalajara',
    postalCode: '44100',
    address1: 'Av. Juárez 123',
    address2: null,
  },
  lines: [{ sku: 'V2-VAC-BLK', quantity: 1 }],
};

const refundInput = {
  orderId: ORDER,
  marketplaceId: 'A1AM78C64UM0Y8',
  currency: 'MXN',
  reason: 'CustomerReturn' as const,
  items: [{ orderItemId: '12345678901234', amount: '889.00' }],
};

describe('积加补单的回执（integration.jijia_poll；1.8「意图记录 · pending」的正常推进）', () => {
  it('没有待查回执：仍按更新日期调一次配货单列表增量（只要 1 条），记一次成功，P18 积加卡为已连接', async () => {
    // 还没轮询过：积加卡未连接（Fake 算配置了）
    expect(await jijiaCard()).toMatchObject({ status: 'not_connected', lastSyncAt: null });
    const before = jijia.faults.calls.length;
    await pollJijiaRound();
    expect(jijia.faults.calls.slice(before)).toEqual(['foOrder.page']);
    expect(await jijiaCard()).toMatchObject({
      status: 'connected',
      simulated: true,
      lastSyncAt: t.clock.now().toISOString(),
      issues: [],
    });
    expect(await alerts()).toEqual([]);
  });

  it('补单提交即 pending；积加推送成功后下一轮补写为成功，同一事务发 action_settled', async () => {
    const { key, result } = await submit(createOutbound, outboundInput);
    expect(result).toMatchObject({ outcome: 'pending', receipt: { reference: fsRef(key) } });

    // 还没出结果：留在 pending，不发事件；这一轮按参考号查配货单，不另调增量
    jijia.settle(fsRef(key), 'pushed');
    const before = jijia.faults.calls.length;
    await pollJijiaRound();
    expect(jijia.faults.calls.slice(before)).toEqual(['foOrder.page']);
    expect(await attemptStatus(result.attemptId)).toBe('succeeded');
    expect(settled).toEqual([
      { attemptId: result.attemptId, action: createOutbound.name, status: 'succeeded' },
    ]);

    // 再一轮：已有结果的不再查、不重复发事件
    await pollJijiaRound();
    expect(settled).toHaveLength(1);
  });

  it('积加还没推单：留在 pending、不发事件；缺货时补写为不可重试的失败，事件带 failed_permanent', async () => {
    const { key, result } = await submit(createOutbound, outboundInput);
    // 提交后不到 10 分钟（Fake 自动推送之前）：还没有结论
    await pollJijiaRound();
    expect(await attemptStatus(result.attemptId)).toBe('pending');
    expect(settled).toEqual([]);

    jijia.settle(fsRef(key), 'out_of_stock');
    await pollJijiaRound();
    expect(await attemptStatus(result.attemptId)).toBe('failed_permanent');
    expect(settled).toEqual([
      { attemptId: result.attemptId, action: createOutbound.name, status: 'failed_permanent' },
    ]);
  });
});

describe('SP-API Feeds 的处理报告（integration.feeds_poll；1.8「意图记录 · pending」的正常推进）', () => {
  it('退款提交即 pending；报告出来前留在 pending；全部成功后补写为成功并发 action_settled', async () => {
    const { result } = await submit(refundAmazon, refundInput);
    expect(result.outcome).toBe('pending');
    const feedId = (result.receipt as { feedId: string }).feedId;

    // 处理中（Fake 5 分钟后才出报告）：不动
    await t.enqueue(feedsPollJob, {});
    await t.runJobs();
    expect(await attemptStatus(result.attemptId)).toBe('pending');
    expect(settled).toEqual([]);

    feeds.settleFeed(feedId, 'done');
    await pollFeedsRound();
    expect(await attemptStatus(result.attemptId)).toBe('succeeded');
    expect(settled).toEqual([
      { attemptId: result.attemptId, action: refundAmazon.name, status: 'succeeded' },
    ]);
  });

  it('部分成功：补写为结果不明，事件带 unknown（第 26 张据此转「核对后确认」）', async () => {
    const { result } = await submit(refundAmazon, refundInput);
    feeds.settleFeed((result.receipt as { feedId: string }).feedId, 'partial');
    await pollFeedsRound();
    expect(await attemptStatus(result.attemptId)).toBe('unknown');
    expect(settled).toEqual([
      { attemptId: result.attemptId, action: refundAmazon.name, status: 'unknown' },
    ]);
  });

  it('取消的报告是 FATAL，而订单其实已取消：按成功', async () => {
    const { result } = await submit(cancelAmazon, {
      orderId: ORDER,
      marketplaceId: 'A1AM78C64UM0Y8',
      reason: 'BuyerCanceled',
    });
    expect(result.outcome).toBe('pending');
    feeds.settleFeed((result.receipt as { feedId: string }).feedId, 'fatal');
    amazon.put(DIRECT.id, {
      orderId: ORDER,
      updatedAt: t.clock.now(),
      status: 'CANCELLED',
      fulfilledBy: 'MERCHANT',
    });
    await pollFeedsRound();
    expect(await attemptStatus(result.attemptId)).toBe('succeeded');
    expect(settled.map((s) => s.status)).toEqual(['succeeded']);
  });

  it('Feeds 调用失败：留到下一轮，不计入连接状态（写动作自身的失败，E-01 v2.55）', async () => {
    const { result } = await submit(refundAmazon, refundInput);
    feeds.settleFeed((result.receipt as { feedId: string }).feedId, 'done');
    feeds.faults.failNext({ kind: 'error', status: 503 }, { operation: 'getFeed' });
    await pollFeedsRound();
    expect(await attemptStatus(result.attemptId)).toBe('pending');
    expect(await alerts()).toEqual([]);
    await pollFeedsRound();
    expect(await attemptStatus(result.attemptId)).toBe('succeeded');
  });
});

describe('积加的连接状态（6.9、K7、G4、K20；1.8「外部连接 · 连接异常（积加）」）', () => {
  let failingFrom: string;

  it('连续 3 次调用失败为连接异常：积加卡、全站横幅、管理员与客服主管收到通知、审计「积加 ERP · 连接异常」', async () => {
    const lastSuccess = (await jijiaCard()).lastSyncAt;
    jijia.faults.disconnect();
    await pollJijiaRound({ allowFailures: true });
    failingFrom = t.clock.now().toISOString();
    await pollJijiaRound({ allowFailures: true });
    // 第 2 次失败：最近一次成功已超过 10 分钟，为同步延迟，不出横幅、不通知
    expect(await jijiaCard()).toMatchObject({ status: 'delayed' });
    expect(await alerts()).toEqual([]);
    expect(await channelNotices(admin)).toEqual([]);

    await pollJijiaRound({ allowFailures: true });
    expect(await jijiaCard()).toMatchObject({
      status: 'error',
      lastSyncAt: lastSuccess,
      issues: [
        {
          target: '积加 ERP',
          status: 'error',
          lastSuccessAt: lastSuccess,
          failingSince: failingFrom,
          failures: 3,
        },
      ],
    });
    // 横幅对所有登录成员一样（G4 的积加横幅）
    for (const client of [agent, admin]) {
      expect(await alerts(client)).toEqual([
        { kind: 'jijia', targets: ['积加 ERP'], since: failingFrom },
      ]);
    }
    const disconnected = {
      type: 'channel_disconnected',
      title: '积加连接异常',
      body: '连续 3 次调用失败，已批准的动作排队',
      object: { type: 'channel', id: 'jijia', label: 'P18 · 积加 ERP' },
    };
    expect(await channelNotices(admin)).toEqual([disconnected]);
    expect(await channelNotices(supervisor)).toEqual([disconnected]);
    expect(await channelNotices(agent)).toEqual([]);
    const [audit] = await t.auditRecords({ action: 'channel.disconnected' });
    expect(audit).toMatchObject({
      actorType: 'system',
      objectType: 'channel',
      objectId: 'jijia',
      objectLabel: '积加 ERP',
    });

    // 第 4 次失败：不再重复通知
    await pollJijiaRound({ allowFailures: true });
    expect(await channelNotices(admin)).toHaveLength(1);
    expect((await jijiaCard()).issues[0]?.failures).toBe(4);
  });

  it('测试连接（K20）：断开时 502「积加 ERP 无法访问」；不改连接状态；只有管理员', async () => {
    const failed = await admin.post('/api/channel/connection-tests/jijia');
    expect(failed.status).toBe(502);
    expect(await failed.json()).toEqual({
      error: 'connection_test_failed',
      message: '积加 ERP 无法访问',
    });
    expect((await jijiaCard()).issues[0]?.failures).toBe(4);
    expect((await agent.post('/api/channel/connection-tests/jijia')).status).toBe(403);
  });

  it('掐掉恢复的那一轮（处理者抛错直到重试用尽）：仍为连接异常；兜底是下一轮周期调用——推回正常、横幅消失、收到「积加已恢复」', async () => {
    jijia.faults.reconnect();
    t.clock.advance({ minutes: 5 });
    await t.enqueue(jijiaPollJob, {});
    expect((await t.exhaustJobs(jijiaPollJob)).jobs).toBe(1);
    expect(await jijiaCard()).toMatchObject({ status: 'error' });
    expect(await alerts()).toHaveLength(1);

    await pollJijiaRound();
    expect(await jijiaCard()).toMatchObject({
      status: 'connected',
      lastSyncAt: t.clock.now().toISOString(),
      issues: [],
    });
    expect(await alerts()).toEqual([]);
    const recovered = {
      type: 'channel_recovered',
      title: '积加已恢复',
      body: '已重新连接',
      object: { type: 'channel', id: 'jijia', label: 'P18 · 积加 ERP' },
    };
    expect((await channelNotices(admin))[0]).toEqual(recovered);
    expect((await channelNotices(supervisor))[0]).toEqual(recovered);
    const p27 = auditLogSchema.parse(
      await (await admin.get('/api/audit?period=today&type=channel')).json(),
    );
    expect(p27.entries.map((row) => [row.objectLabel, row.actionLabel])).toEqual(
      expect.arrayContaining([
        ['积加 ERP', '连接异常'],
        ['积加 ERP', '恢复连接'],
      ]),
    );
  });

  it('测试连接（K20）：可访问时 200，targets 为「积加 ERP」', async () => {
    t.clock.advance({ seconds: 2 });
    const res = await admin.post('/api/channel/connection-tests/jijia');
    expect(res.status).toBe(200);
    expect(connectionTestResultSchema.parse(await res.json())).toEqual({
      kind: 'jijia',
      targets: ['积加 ERP'],
    });
  });

  it('积加没有配置（生产缺 JIJIA_*）：不调用、不记连接状态，P18 为未连接、不出横幅', async () => {
    const unconfigured = new IntegrationClients({
      appEnv: 'test',
      clock: t.clock,
      clientModes: { jijia: 'real' },
    });
    const health = await connectionHealthOf(t.runtime.db, JIJIA_CONNECTION);
    const result = await pollJijia(t.runtime, unconfigured, t.runtime.logger);
    expect(result.poll).toBe('not_configured');
    expect(await connectionHealthOf(t.runtime.db, JIJIA_CONNECTION)).toEqual(health);
    expect(await loadJijiaConnection(t.runtime.db, unconfigured, t.clock.now())).toMatchObject({
      configured: false,
      status: 'not_connected',
    });
  });
});
