import { channelAlertsSchema, notificationListSchema } from '@forcome/contracts';
import { getDemoFixture } from '@forcome/fixtures';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sendWorkNotificationsJob, transaction } from '../src/modules/core';
import {
  amazonOrdersClient,
  connectionHealthOf,
  connectionStatus,
  dingtalkClient,
  recordConnectionPoll,
  shopifyClient,
  type ConnectionKey,
  type ConnectionPoll,
  type FakeAmazonOrders,
  type FakeShopify,
} from '../src/modules/integration';
import {
  amazonPollJob,
  amazonSyncJob,
  orderConnectionStatus,
  shopifyPollJob,
  shopifySyncJob,
} from '../src/modules/order';
import type { ApiClient } from './api-client';
import { startTestHarness, type TestHarness } from './harness';

/*
 * 统一的连接状态（待办 08，合并期第 7 片；规格 3.2 connectionStatus / connection_health / connection_changed、1.8「外部连接 ·
 * 连接异常」、6.2「连接状态」，PRD 6.9、E-01、11.4）：
 * - 亚马逊、Shopify 读第一期订单同步的健康（order.orderConnectionStatus）：连续 3 次失败为连接异常、超过 10 分钟没同步成功为延迟、
 *   一次成功清零；通知沿用订单同步在同一事务里直接发（协调者 2026-12-05 答 Q1：不发 connection_changed）；
 * - 积加、17TRACK 记 connection_health：本张还没有生产者（第 17、23 张），用 recordConnectionPoll 当测试生产者验
 *   connection_changed 与 org 按 11.4 选人通知（管理员、客服主管；异常另发钉钉），文案照 K7；
 * - 1.8「外部连接 · 连接异常」的掐掉测试：恢复用的那一轮同步被掐掉（处理者抛错直到重试用尽），兜底是这些周期同步本身——下一轮
 *   同步把连接推回正常、横幅消失、管理员与客服主管收到恢复通知。
 * 同一个库上的用例按顺序进行，时钟前后相接。
 */

const fixture = getDemoFixture();
const storeNamed = (name: string) => fixture.stores.find((s) => s.name === name)!;
const SHOPIFY_COM = storeNamed('forcome.com');
const SHOPIFY_MX = storeNamed('forcome.mx');
const AMAZON_DIRECT = storeNamed('Forcome Direct');
const AMAZON_AUTO = storeNamed('Forcome Auto');

/** 接收连接通知的人：在职的管理员与客服主管（钉钉用户 ID 是示例成员的 key） */
const RECIPIENTS = fixture.members
  .filter((m) => m.role === '管理员' || m.role === '客服主管')
  .map((m) => m.key)
  .sort();

let t: TestHarness;
let shopify: FakeShopify;
let amazon: FakeAmazonOrders;
let admin: ApiClient;
let supervisor: ApiClient;
let agent: ApiClient;

/** 示例数据里已有的通知：只看测试里新产生的 */
const demoNotices = new Set<string>();

async function noticeItems(client: ApiClient) {
  const res = await client.get('/api/notifications');
  expect(res.status).toBe(200);
  return notificationListSchema.parse(await res.json()).items;
}

/** 某人收到的渠道连接异常与恢复通知（新的在前，不含示例数据里的） */
async function channelNotices(client: ApiClient) {
  return (await noticeItems(client))
    .filter((n) => n.type === 'channel_disconnected' || n.type === 'channel_recovered')
    .filter((n) => !demoNotices.has(n.id))
    .map((n) => ({ type: n.type, title: n.title, body: n.body, object: n.object }));
}

/** 看过的通知不再算新的 */
async function forgetNotices() {
  for (const client of [admin, supervisor, agent]) {
    for (const item of await noticeItems(client)) demoNotices.add(item.id);
  }
}

async function alerts(client: ApiClient = agent) {
  const res = await client.get('/api/channel/alerts');
  expect(res.status).toBe(200);
  return channelAlertsSchema.parse(await res.json()).alerts;
}

/** 每分钟的订单同步：亚马逊、Shopify 各排一轮再跑完 */
async function pollOrders(options: { allowFailures?: boolean } = {}) {
  await t.enqueue(shopifyPollJob, {});
  await t.enqueue(amazonPollJob, {});
  return t.runJobs(options);
}

function orderStatus(storeId: string) {
  return orderConnectionStatus(t.runtime.db, storeId, t.clock.now());
}

/** 发出的钉钉工作通知里含这段文字的接收人 */
function dingtalkRecipients(text: string): string[] {
  const sent = t.clients.fake(dingtalkClient).sent.filter((n) => n.text.includes(text));
  return [...new Set(sent.flatMap((n) => n.userIds))].sort();
}

/** 钉钉工作通知按同一接收人 5 分钟合并后发出：推过合并窗口再发 */
async function flushDingtalk() {
  t.clock.advance({ minutes: 6 });
  await t.enqueue(sendWorkNotificationsJob, {});
  await t.runJobs();
}

/** 测试生产者：一轮周期调用（第 17、23 张的 integration.tracking_poll / jijia_poll 在各自的事务里这样记） */
async function poll(key: ConnectionKey, result: ConnectionPoll) {
  const change = await transaction(t.runtime, (tx) => recordConnectionPoll(tx, key, result));
  await t.runJobs();
  return change;
}

const failed: ConnectionPoll = { ok: false, error: new Error('jijia getPickingOrders：调用超时') };

beforeAll(async () => {
  t = await startTestHarness();
  await t.loadFixtures();
  shopify = t.clients.fake(shopifyClient);
  amazon = t.clients.fake(amazonOrdersClient);
  // 钉钉的示例通讯录：工作通知发给成员
  t.clients.fake(dingtalkClient).replay(fixture);
  admin = await t.loginAs('管理员');
  supervisor = await t.loginAs('客服主管');
  agent = await t.loginAs('坐席');
  await forgetNotices();
});

afterAll(async () => {
  await t.close();
});

describe('亚马逊、Shopify：读订单同步的健康（order.orderConnectionStatus）', () => {
  it('没同步过为正常；超过 10 分钟没同步成功为延迟；连续 3 次失败为连接异常；一次成功清零', async () => {
    expect(await orderStatus(SHOPIFY_MX.id)).toBe('ok');
    expect(await orderStatus(AMAZON_DIRECT.id)).toBe('ok');

    await pollOrders();
    for (const store of [SHOPIFY_COM, SHOPIFY_MX, AMAZON_DIRECT, AMAZON_AUTO]) {
      expect(await orderStatus(store.id)).toBe('ok');
    }

    // 延迟：6.9 的阈值 10 分钟
    t.clock.advance({ minutes: 10 });
    expect(await orderStatus(SHOPIFY_MX.id)).toBe('ok');
    t.clock.advance({ minutes: 1 });
    expect(await orderStatus(SHOPIFY_MX.id)).toBe('delayed');
    expect(await orderStatus(AMAZON_DIRECT.id)).toBe('delayed');
    await pollOrders();
    expect(await orderStatus(SHOPIFY_MX.id)).toBe('ok');
    expect(await orderStatus(AMAZON_DIRECT.id)).toBe('ok');

    // 连续 3 次失败：前两次仍正常，第 3 次连接异常（同平台的另一个店铺照常）
    shopify
      .faultsOf(SHOPIFY_MX.id)
      .failNext({ kind: 'error', status: 503 }, { operation: 'orders', times: 3 });
    amazon
      .faultsOf(AMAZON_DIRECT.id)
      .failNext({ kind: 'timeout' }, { operation: 'searchOrders', times: 3 });
    const levels: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      t.clock.advance({ minutes: 1 });
      await pollOrders({ allowFailures: true });
      levels.push(await orderStatus(SHOPIFY_MX.id), await orderStatus(AMAZON_DIRECT.id));
    }
    expect(levels).toEqual(['ok', 'ok', 'ok', 'ok', 'abnormal', 'abnormal']);
    expect(await orderStatus(SHOPIFY_COM.id)).toBe('ok');
    expect(await orderStatus(AMAZON_AUTO.id)).toBe('ok');

    // 一次成功清零
    t.clock.advance({ minutes: 1 });
    await pollOrders();
    expect(await orderStatus(SHOPIFY_MX.id)).toBe('ok');
    expect(await orderStatus(AMAZON_DIRECT.id)).toBe('ok');
    await forgetNotices();
  });

  it('1.8「外部连接 · 连接异常」：恢复用的那一轮同步被掐掉（处理者抛错直到重试用尽）仍为连接异常、横幅不撤；兜底是每分钟的同步本身——下一轮成功即恢复，管理员与客服主管收到恢复通知', async () => {
    t.clock.advance({ minutes: 1 });
    shopify
      .faultsOf(SHOPIFY_MX.id)
      .failNext({ kind: 'error', status: 401 }, { operation: 'orders', times: 3 });
    amazon
      .faultsOf(AMAZON_DIRECT.id)
      .failNext({ kind: 'error', status: 503 }, { operation: 'searchOrders', times: 3 });
    for (let i = 0; i < 3; i += 1) {
      await pollOrders({ allowFailures: true });
      t.clock.advance({ minutes: 1 });
    }
    expect(await orderStatus(SHOPIFY_MX.id)).toBe('abnormal');
    expect(await orderStatus(AMAZON_DIRECT.id)).toBe('abnormal');
    expect((await alerts()).map((a) => [a.kind, a.targets])).toEqual([
      ['amazon', [AMAZON_DIRECT.name]],
      ['shopify', [SHOPIFY_MX.name]],
    ]);
    // 「在人手上」：管理员与客服主管收到连接异常（站内与钉钉），坐席没有
    const disconnected = [
      {
        type: 'channel_disconnected',
        title: 'Shopify 连接异常',
        body: 'forcome.mx 连续 3 次失败，订单暂停同步',
        object: { type: 'channel', id: 'shopify', label: 'P18 · Shopify' },
      },
      {
        type: 'channel_disconnected',
        title: '亚马逊 SP-API 连接异常',
        body: 'Forcome Direct 连续 3 次失败，订单暂停同步',
        object: { type: 'channel', id: 'amazon', label: 'P18 · 亚马逊 SP-API' },
      },
    ];
    for (const client of [admin, supervisor]) {
      expect(await channelNotices(client)).toEqual(expect.arrayContaining(disconnected));
      expect(await channelNotices(client)).toHaveLength(2);
    }
    expect(await channelNotices(agent)).toEqual([]);

    // 掐掉：下一轮排上的同步，处理者抛错直到重试用尽（订单同步不重试，一次就进 failed）
    await t.enqueue(shopifyPollJob, {});
    await t.enqueue(amazonPollJob, {});
    await t.runJobs({ only: [shopifyPollJob.name, amazonPollJob.name] });
    const exhausted = await t.exhaustJobs(shopifySyncJob, amazonSyncJob);
    expect(exhausted.jobs).toBe(4);
    // 没有同步跑过：仍是连接异常，横幅不撤，不发恢复通知；超过 10 分钟也不会从「连接异常」降成「延迟」，健康的店铺这时为延迟（6.9）
    t.clock.advance({ minutes: 11 });
    expect(await orderStatus(SHOPIFY_MX.id)).toBe('abnormal');
    expect(await orderStatus(AMAZON_DIRECT.id)).toBe('abnormal');
    expect(await orderStatus(SHOPIFY_COM.id)).toBe('delayed');
    expect(await orderStatus(AMAZON_AUTO.id)).toBe('delayed');
    expect(await alerts()).toHaveLength(2);
    expect(await channelNotices(admin)).toHaveLength(2);

    // 兜底：每分钟的同步本身。下一轮成功即恢复
    await pollOrders();
    for (const store of [SHOPIFY_COM, SHOPIFY_MX, AMAZON_DIRECT, AMAZON_AUTO]) {
      expect(await orderStatus(store.id)).toBe('ok');
    }
    expect(await alerts()).toEqual([]);
    for (const client of [admin, supervisor]) {
      const notices = await channelNotices(client);
      expect(notices.filter((n) => n.type === 'channel_recovered')).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ title: 'Shopify 已恢复' }),
          expect.objectContaining({ title: '亚马逊 SP-API 已恢复' }),
        ]),
      );
    }
    expect(await channelNotices(agent)).toEqual([]);
    await flushDingtalk();
    expect(dingtalkRecipients('Shopify 连接异常')).toEqual(RECIPIENTS);
    expect(dingtalkRecipients('亚马逊 SP-API 连接异常')).toEqual(RECIPIENTS);
    await forgetNotices();
  });
});

describe('积加、17TRACK：connection_health 与 integration.connection_changed（测试生产者）', () => {
  const JIJIA: ConnectionKey = { platform: 'jijia', storeId: AMAZON_DIRECT.id };
  const JIJIA_OTHER: ConnectionKey = { platform: 'jijia', storeId: SHOPIFY_COM.id };
  const TRACK17: ConnectionKey = { platform: 'track17', storeId: null };

  function status(key: ConnectionKey) {
    return connectionStatus(t.runtime.db, key, t.clock.now());
  }

  it('积加：没记过为正常；连续第 3 次失败发 connection_changed，org 通知管理员与客服主管（站内与钉钉，K7 写法）；之后不重复；一次成功发恢复（只发站内）', async () => {
    expect(await status(JIJIA)).toBe('ok');
    expect(await connectionHealthOf(t.runtime.db, JIJIA)).toBeNull();

    const since = t.clock.now();
    expect(await poll(JIJIA, failed)).toBeNull();
    t.clock.advance({ minutes: 1 });
    expect(await poll(JIJIA, failed)).toBeNull();
    expect(await status(JIJIA)).toBe('ok');
    expect(await channelNotices(admin)).toEqual([]);

    t.clock.advance({ minutes: 1 });
    expect(await poll(JIJIA, failed)).toBe('abnormal');
    expect(await status(JIJIA)).toBe('abnormal');
    // 另一个店铺的积加不受影响
    expect(await status(JIJIA_OTHER)).toBe('ok');
    expect(await connectionHealthOf(t.runtime.db, JIJIA)).toMatchObject({
      consecutiveFailures: 3,
      failingSince: since,
      lastError: 'jijia getPickingOrders：调用超时',
    });
    const disconnected = {
      type: 'channel_disconnected',
      title: '积加连接异常',
      body: '连续 3 次调用失败，已批准的动作排队',
      object: { type: 'channel', id: 'jijia', label: 'P18 · 积加 ERP' },
    };
    expect(await channelNotices(admin)).toEqual([disconnected]);
    expect(await channelNotices(supervisor)).toEqual([disconnected]);
    expect(await channelNotices(agent)).toEqual([]);

    // 第 4 次失败：不再通知
    t.clock.advance({ minutes: 1 });
    expect(await poll(JIJIA, failed)).toBeNull();
    expect(await channelNotices(admin)).toHaveLength(1);

    // 恢复：生产者给出排队后按顺序执行的动作数
    t.clock.advance({ minutes: 1 });
    expect(await poll(JIJIA, { ok: true, count: 2 })).toBe('recovered');
    expect(await status(JIJIA)).toBe('ok');
    const recovered = {
      type: 'channel_recovered',
      title: '积加已恢复',
      body: '已重新连接，排队的 2 个动作已按顺序执行',
      object: { type: 'channel', id: 'jijia', label: 'P18 · 积加 ERP' },
    };
    expect(await channelNotices(admin)).toEqual([recovered, disconnected]);
    expect(await channelNotices(supervisor)).toEqual([recovered, disconnected]);
    // 再成功一次不再发
    t.clock.advance({ minutes: 1 });
    expect(await poll(JIJIA, { ok: true })).toBeNull();
    expect(await channelNotices(admin)).toHaveLength(2);

    // 连接异常另发钉钉工作通知（11.4）；恢复只发站内
    await flushDingtalk();
    expect(dingtalkRecipients('积加连接异常')).toEqual(RECIPIENTS);
    expect(dingtalkRecipients('积加已恢复')).toEqual([]);
    await forgetNotices();
  });

  it('积加：超过 10 分钟没成功为延迟（6.9），失败不满 3 次不改「延迟」', async () => {
    await poll(JIJIA, { ok: true });
    t.clock.advance({ minutes: 10 });
    expect(await status(JIJIA)).toBe('ok');
    t.clock.advance({ minutes: 1 });
    expect(await status(JIJIA)).toBe('delayed');
    await poll(JIJIA, failed);
    expect(await status(JIJIA)).toBe('delayed');
    await poll(JIJIA, { ok: true });
    expect(await status(JIJIA)).toBe('ok');
    expect((await connectionHealthOf(t.runtime.db, JIJIA))?.lastSuccessAt).toEqual(t.clock.now());
    expect(await channelNotices(admin)).toEqual([]);
  });

  it('17TRACK（不分店铺）：连续 3 次查询失败为连接异常并通知；恢复写补查了几个单号；超过 5 小时没成功为延迟', async () => {
    await poll(TRACK17, { ok: true });
    for (let i = 0; i < 3; i += 1) {
      t.clock.advance({ minutes: 30 });
      await poll(TRACK17, { ok: false, error: new Error('track17 gettrackinfo：调用失败（503）') });
    }
    expect(await status(TRACK17)).toBe('abnormal');
    const disconnected = {
      type: 'channel_disconnected',
      title: '17TRACK 连接异常',
      body: '连续 3 次查询失败，物流轨迹暂停更新',
      object: { type: 'channel', id: 'track17', label: 'P18 · 17TRACK' },
    };
    expect(await channelNotices(supervisor)).toEqual([disconnected]);

    t.clock.advance({ minutes: 30 });
    expect(await poll(TRACK17, { ok: true, count: 12 })).toBe('recovered');
    expect((await channelNotices(admin))[0]).toEqual({
      type: 'channel_recovered',
      title: '17TRACK 已恢复',
      body: '已重新连接，补查 12 个单号',
      object: { type: 'channel', id: 'track17', label: 'P18 · 17TRACK' },
    });

    t.clock.advance({ hours: 5 });
    expect(await status(TRACK17)).toBe('ok');
    t.clock.advance({ minutes: 1 });
    expect(await status(TRACK17)).toBe('delayed');
  });

  it('生产者没给补做了多少：恢复只写「已重新连接」', async () => {
    await forgetNotices();
    for (let i = 0; i < 3; i += 1) await poll(TRACK17, failed);
    expect(await poll(TRACK17, { ok: true })).toBe('recovered');
    expect((await channelNotices(admin))[0]).toMatchObject({
      title: '17TRACK 已恢复',
      body: '已重新连接',
    });
  });
});
