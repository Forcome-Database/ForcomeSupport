import {
  amazonDomains,
  auditLogSchema,
  channelAlertsSchema,
  channelSettingsSchema,
  connectionTestResultSchema,
  notificationListSchema,
  ticketDetailSchema,
  ticketListSchema,
  trackingRefreshResultSchema,
  type ChannelCard,
  type Site,
  type TicketDetail,
} from '@forcome/contracts';
import { getDemoFixture } from '@forcome/fixtures';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listOrderStores } from '../src/modules/channel';
import { loadTrack17Connection } from '../src/modules/channel/connections';
import { createEventRegistry, handleJob, subscribe, transaction } from '../src/modules/core';
import { createJobHandlers, eventRegistry } from '../src/jobs';
import {
  amazonOrdersClient,
  connectionHealthOf,
  gmailClient,
  IntegrationClients,
  pollTracking,
  shopifyClient,
  TRACK17_CONNECTION,
  track17Client,
  trackingPollJob,
  type FakeAmazonOrders,
  type FakeGmail,
  type FakeShopify,
  type FakeShopifyOrderInput,
  type FakeTrack17,
} from '../src/modules/integration';
import {
  amazonPollJob,
  getOrderFacts,
  orderTrackingStore,
  registerTracking,
  registerTrackingJob,
  resolvePlatformOrderId,
  shopifyPollJob,
  trackingUpdatedEvent,
  type OrderFactsResult,
  type OrderRef,
  type TrackingUpdated,
} from '../src/modules/order';
import type { ApiClient } from './api-client';
import { startTestHarness, type TestHarness } from './harness';

/*
 * 订单事实与物流轨迹（待办 17，合并期第 11 片；规格 3.4 order、3.2 integration.tracking_poll，1.8「外部连接 · 连接异常（17TRACK）」，
 * PRD E-33、6.9、K7、G4、K20，协调者 2026-12-06 定 Q1（按需注册）、Q2（预计送达）：
 * - 按需注册：来信归入工单、关联到订单时（归并事务里、流水线之前）把订单上没注册过的单号注册 17TRACK（下单不满 60 天的），
 *   同一单号只注册一次；17TRACK 还没取回的，事实照实写「轨迹查询中」；工单打开订单卡时即时查一次（15 分钟内查过的不再查）；
 *   订单镜像的写入（同步、补拉）不注册；
 * - getOrderFacts 按来信时刻截断：Shopify 的履约与退款按平台记录的时间，其余变化按那一版的平台更新时间（亚马逊全部按版本时间）；
 *   截不出（镜像没有、还没下单、早于镜像开始留历史）返回 unrecoverable；
 * - 17TRACK 的连接状态：integration.tracking_poll 每 4 小时一轮，没有在途运单时查一次额度；连续 3 次失败为连接异常、超过 5 小时为延迟、
 *   一次成功清零——P18 17TRACK 卡、G4 横幅、管理员与客服主管的通知、审计；异常期间轨迹返回「暂不可用」（E-33）；
 * - 1.8 的掐掉测试：恢复的那一轮被掐掉（处理者抛错直到重试用尽），兜底是下一轮周期调用本身；注册任务丢了由 tracking_poll 补注册。
 * 测试只用示例数据夹具（Fake SP-API、Fake 17TRACK 回放 data.py 的订单与轨迹）与测试里造的订单。同一个库上的用例按顺序进行，时钟前后相接。
 */

const fixture = getDemoFixture();
const storeNamed = (name: string) => fixture.stores.find((s) => s.name === name)!;
const DIRECT = storeNamed('Forcome Direct');
const AUTO = storeNamed('Forcome Auto');
const COM = storeNamed('forcome.com');

/** 原型 Main（P01）的订单：Sarah Mitchell，UPS 在途，平台承诺 09-09 送达 */
const P01_ORDER = '113-4567890-1234567';
const P01_TRACKING = '1Z4R28830358229017';
/** 原型 TicketEscalated（P03）的订单：Mateo Rivas，Estafeta 08-27 签收 */
const P03_ORDER = '302-8811234-9901122';
const P03_TRACKING = '8055123450001';

/** 下单超过 60 天的订单（不注册） */
const OLD_ORDER = '113-0600000-0000060';
const OLD_TRACKING = '1Z4R28830300000060';
/** 刚发货、17TRACK 还没取回轨迹的订单 */
const NEW_ORDER = '113-0909000-0000101';
const NEW_TRACKING = '1Z4R28830300000101';
/** 注册任务丢了的单号（tracking_poll 兜底补注册） */
const LOST_TRACKING = '1Z4R28830300000202';

let t: TestHarness;
let gmail: FakeGmail;
let amazon: FakeAmazonOrders;
let shopify: FakeShopify;
let track17: FakeTrack17;
let admin: ApiClient;
let supervisor: ApiClient;
let agent: ApiClient;

/** 示例数据里已有的通知：只看测试里新产生的 */
const seenNotices = new Set<string>();

/** 订阅 order.tracking_updated 的探针（ticket 的订阅由后面的待办接上）：记下收到的事件 */
const trackingProbe = subscribe(trackingUpdatedEvent, 'testtracking');
const trackingUpdates: TrackingUpdated[] = [];

beforeAll(async () => {
  t = await startTestHarness({
    events: createEventRegistry([...eventRegistry.subscriptions, trackingProbe]),
    jobHandlers: (deps) => [
      ...createJobHandlers(deps),
      handleJob(trackingProbe, (payload) => {
        trackingUpdates.push(payload);
        return Promise.resolve();
      }),
    ],
  });
  await t.loadFixtures();
  // 本文件测来信归并：示例的 amz-auto@forcome.com 是 163 企业邮箱，改成 Gmail 用 Fake Gmail 放信
  await t.useGmailForFixtureMailboxes();
  gmail = t.clients.fake(gmailClient);
  amazon = t.clients.fake(amazonOrdersClient);
  shopify = t.clients.fake(shopifyClient);
  track17 = t.clients.fake(track17Client);
  // 示例订单（Fake SP-API）与示例轨迹（Fake 17TRACK：只放事件，注册由系统按需发起）
  amazon.replay(fixture);
  track17.replay(fixture);
  // 邮箱开始监听（之后到达的来信才同步进来）
  await t.runJobs();
  admin = await t.loginAs('管理员');
  supervisor = await t.loginAs('客服主管');
  agent = await t.loginAs('坐席');
  for (const client of [admin, supervisor, agent]) {
    for (const item of await noticeItems(client)) seenNotices.add(item.id);
  }
});

afterAll(async () => {
  await t.close();
});

// ---------------------------------------------------------------- 工具

const at = (iso: string) => new Date(iso);

/** 亚马逊买家消息（经该站点的中转地址发到店铺邮箱） */
function amazonLetter(
  store: { readonly mailbox: string },
  site: Site,
  buyer: string,
  text: string,
  receivedAt: string,
) {
  gmail.deliver({
    to: store.mailbox,
    from: {
      name: buyer,
      address: `${buyer.toLowerCase().replace(/\W+/g, '.')}@${amazonDomains[site].relay}`,
    },
    subject: 'Question about my order',
    text,
    at: receivedAt,
  });
}

/** 某位客户的工单号（各用例用不同的客户） */
async function ticketNumberOf(customer: string): Promise<string> {
  const res = await agent.get('/api/tickets?inbound=custom&from=2000-01-01&to=2099-12-31');
  expect(res.status).toBe(200);
  const list = ticketListSchema.parse(await res.json());
  const ticket = list.tickets.find((row) => row.customer?.name === customer);
  if (!ticket) throw new Error(`没有 ${customer} 的工单`);
  return ticket.number;
}

async function ticketDetail(number: string): Promise<TicketDetail> {
  const res = await agent.get(`/api/tickets/${number}`);
  expect(res.status).toBe(200);
  return ticketDetailSchema.parse(await res.json());
}

/** 工单右栏订单卡的物流 */
async function cardLogistics(customer: string) {
  const detail = await ticketDetail(await ticketNumberOf(customer));
  if (!detail.order) throw new Error(`${customer} 的工单没有订单卡`);
  return detail.order.logistics;
}

/** 收件箱里打开订单卡：即时查一次轨迹 */
async function refreshCard(customer: string) {
  const res = await agent.post(
    `/api/inbox/tickets/${await ticketNumberOf(customer)}/tracking-refresh`,
  );
  expect(res.status).toBe(200);
  return trackingRefreshResultSchema.parse(await res.json());
}

/** 订单在 asOf 时的事实（系统流程的取法：第 18、21 张就这样调） */
function facts(
  store: { readonly id: string; readonly platform: 'amazon' | 'shopify' },
  ref: OrderRef,
  asOf: string | Date,
  clients: IntegrationClients = t.clients,
): Promise<OrderFactsResult> {
  return getOrderFacts(
    { db: t.runtime.db, clients, now: t.clock.now() },
    { store, ref },
    { asOf: typeof asOf === 'string' ? at(asOf) : asOf },
  );
}

/** 截得出的事实（截不出时让用例失败并写明原因） */
async function okFacts(...args: Parameters<typeof facts>) {
  const result = await facts(...args);
  if (result.status !== 'ok') throw new Error(`截不出：${result.reason} ${result.detail}`);
  return result.facts;
}

const amazonStore = (store: { readonly id: string }) => ({
  id: store.id,
  platform: 'amazon' as const,
});
const shopifyStore = (store: { readonly id: string }) => ({
  id: store.id,
  platform: 'shopify' as const,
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

async function track17Card(): Promise<ChannelCard> {
  const res = await admin.get('/api/channel/settings');
  expect(res.status).toBe(200);
  return channelSettingsSchema.parse(await res.json()).channels.find((c) => c.kind === 'track17')!;
}

async function alerts(client: ApiClient = agent) {
  const res = await client.get('/api/channel/alerts');
  expect(res.status).toBe(200);
  return channelAlertsSchema.parse(await res.json()).alerts;
}

/** 跑一轮 17TRACK 轮询（每 4 小时一轮，先推时钟） */
async function pollTrackingRound(
  options: { readonly allowFailures?: boolean; readonly advanceHours?: number } = {},
) {
  t.clock.advance({ hours: options.advanceHours ?? 4 });
  await t.enqueue(trackingPollJob, {});
  return t.runJobs({ allowFailures: options.allowFailures });
}

/** 17TRACK 上这次之后的调用（按操作名） */
function track17CallsSince(mark: number): string[] {
  return track17.faults.calls.slice(mark);
}

// ---------------------------------------------------------------- 用例

describe('没有在途运单（integration.tracking_poll 兼作 17TRACK 的连接状态，规格 3.2）', () => {
  it('还没轮询过为未连接；这一轮只查一次额度，记一次成功，P18 17TRACK 卡为已连接并带本月额度', async () => {
    expect(await track17Card()).toMatchObject({ status: 'not_connected', quota: null });
    const mark = track17.faults.calls.length;
    await pollTrackingRound({ advanceHours: 0 });
    expect(track17CallsSince(mark)).toEqual(['getquota']);
    expect(await track17Card()).toMatchObject({
      status: 'connected',
      simulated: true,
      lastSyncAt: t.clock.now().toISOString(),
      issues: [],
      quota: { used: 0, total: 10_000 },
    });
  });
});

describe('按需注册：来信归入工单、关联到订单时（协调者 Q1 ①）', () => {
  it('P01 的订单：注册一次、即时取回轨迹；事实按来信时刻、订单卡写最后扫描、平台承诺送达与超预计送达', async () => {
    amazonLetter(
      DIRECT,
      'US',
      'Sarah Mitchell',
      `Where is my package? It was supposed to arrive by now.\n\nOrder ID: ${P01_ORDER}`,
      '2026-09-11T09:30:00+08:00',
    );
    await t.runJobs();

    expect(track17.isRegistered(P01_TRACKING)).toBe(true);
    expect(track17.quotaUsed).toBe(1);

    const p01 = await okFacts(
      amazonStore(DIRECT),
      { platformOrderId: P01_ORDER },
      '2026-09-11T09:30:00+08:00',
    );
    expect(p01.order).toMatchObject({ number: P01_ORDER, status: 'SHIPPED' });
    expect(p01.expectedDelivery).toEqual({
      platform: { by: '2026-09-09T15:59:00.000Z' },
      carrier: null,
    });
    expect(p01.tracking).toEqual([
      {
        number: P01_TRACKING,
        carrier: 'UPS',
        state: 'available',
        queriedAt: t.clock.now().toISOString(),
        stage: 'Departure',
        deliveredAt: null,
        carrierEstimate: null,
        events: [
          expect.objectContaining({ at: '2026-09-04T10:20:00.000Z', stage: 'InfoReceived' }),
          expect.objectContaining({ at: '2026-09-04T13:45:00.000Z', stage: 'PickedUp' }),
          expect.objectContaining({
            at: '2026-09-05T06:10:00.000Z',
            description: 'Arrived at Facility',
            location: 'Louisville, KY',
            stage: 'Arrival',
          }),
          expect.objectContaining({ at: '2026-09-05T11:35:00.000Z', stage: 'Departure' }),
        ],
      },
    ]);

    // 订单卡（原型 Main：最后扫描 09-05 Louisville, KY；预计送达 09-09（已超 2 天）；超预计送达）
    expect(await cardLogistics('Sarah Mitchell')).toEqual({
      tracking: 'available',
      lastScan: { at: '2026-09-05T11:35:00.000Z', location: 'Louisville, KY' },
      deliveredAt: null,
      expectedDelivery: { at: '2026-09-09T15:59:00.000Z', source: 'platform' },
      overdueDays: 2,
    });

    // 取回了新事件：发 order.tracking_updated（订阅方收到单号、主状态与新记下的事件数）
    expect(trackingUpdates.filter((u) => u.number === P01_TRACKING)).toEqual([
      expect.objectContaining({
        number: P01_TRACKING,
        status: 'InTransit',
        deliveredAt: null,
        events: 4,
      }),
    ]);
  });

  it('同一订单再来一封信：单号已注册，不再注册、不占额度（同一单号只注册一次）', async () => {
    const mark = track17.faults.calls.length;
    amazonLetter(
      DIRECT,
      'US',
      'Sarah Mitchell',
      `Any update?\n\nOrder ID: ${P01_ORDER}`,
      '2026-09-11T10:00:00+08:00',
    );
    await t.runJobs();
    expect(track17CallsSince(mark)).not.toContain('register');
    expect(track17.quotaUsed).toBe(1);
  });

  it('P03 的订单（已签收）：预计送达两个都给、标明来源（Q2）；订单卡写签收，平台承诺优先，不判超预计送达', async () => {
    amazonLetter(
      DIRECT,
      'MX',
      'Mateo Rivas',
      `El producto dejó de funcionar.\n\nOrder ID: ${P03_ORDER}`,
      '2026-09-11T09:40:00+08:00',
    );
    await t.runJobs();
    expect(track17.isRegistered(P03_TRACKING)).toBe(true);

    const p03 = await okFacts(
      amazonStore(DIRECT),
      { platformOrderId: P03_ORDER },
      '2026-09-11T09:40:00+08:00',
    );
    expect(p03.expectedDelivery).toEqual({
      platform: { by: '2026-08-28T15:59:00.000Z' },
      carrier: {
        number: P03_TRACKING,
        from: '2026-08-26T16:00:00.000Z',
        to: '2026-08-28T15:59:00.000Z',
      },
    });
    expect(p03.tracking).toEqual([
      expect.objectContaining({
        number: P03_TRACKING,
        carrier: 'Estafeta',
        state: 'available',
        stage: 'Delivered',
        deliveredAt: '2026-08-27T05:05:00.000Z',
        carrierEstimate: { from: '2026-08-26T16:00:00.000Z', to: '2026-08-28T15:59:00.000Z' },
      }),
    ]);

    expect(await cardLogistics('Mateo Rivas')).toEqual({
      tracking: 'available',
      lastScan: { at: '2026-08-27T05:05:00.000Z', location: 'Monterrey, NL' },
      deliveredAt: '2026-08-27T05:05:00.000Z',
      expectedDelivery: { at: '2026-08-28T15:59:00.000Z', source: 'platform' },
      overdueDays: null,
    });
  });

  it('下单超过 60 天的订单（≈ 签收超过 30 天）：不注册；事实写「没有跟踪」，订单卡不显示物流行；打开订单卡也不注册', async () => {
    amazon.put(AUTO.id, {
      orderId: OLD_ORDER,
      createdAt: at('2026-06-20T10:00:00+08:00'),
      updatedAt: at('2026-06-25T10:00:00+08:00'),
      status: 'SHIPPED',
      packages: [{ carrier: 'UPS', trackingNumber: OLD_TRACKING }],
    });
    amazonLetter(
      AUTO,
      'US',
      'Owen Hale',
      `Can I still return this?\n\nOrder ID: ${OLD_ORDER}`,
      '2026-09-11T09:50:00+08:00',
    );
    await t.runJobs();
    expect(track17.isRegistered(OLD_TRACKING)).toBe(false);

    const old = await okFacts(
      amazonStore(AUTO),
      { platformOrderId: OLD_ORDER },
      '2026-09-11T09:50:00+08:00',
    );
    expect(old.tracking).toEqual([{ number: OLD_TRACKING, carrier: 'UPS', state: 'not_tracked' }]);
    expect(await cardLogistics('Owen Hale')).toEqual({
      tracking: null,
      lastScan: null,
      deliveredAt: null,
      expectedDelivery: null,
      overdueDays: null,
    });
    expect(await refreshCard('Owen Hale')).toEqual({ refreshed: false });
    expect(track17.isRegistered(OLD_TRACKING)).toBe(false);
  });

  it('17TRACK 还没取回（NotFound、没有事件）：事实照实写「轨迹查询中」、订单卡同；打开订单卡时 15 分钟内查过的不再查，过了即时查一次', async () => {
    amazon.put(AUTO.id, {
      orderId: NEW_ORDER,
      createdAt: at('2026-09-09T12:00:00+08:00'),
      updatedAt: at('2026-09-09T12:00:00+08:00'),
      status: 'SHIPPED',
      deliverBy: at('2026-09-14T23:59:00+08:00'),
      packages: [{ carrier: 'UPS', trackingNumber: NEW_TRACKING }],
    });
    amazonLetter(
      AUTO,
      'US',
      'Ivy Chen',
      `When will it ship?\n\nOrder ID: ${NEW_ORDER}`,
      '2026-09-11T10:05:00+08:00',
    );
    await t.runJobs();
    expect(track17.isRegistered(NEW_TRACKING)).toBe(true);

    const querying = await okFacts(
      amazonStore(AUTO),
      { platformOrderId: NEW_ORDER },
      '2026-09-11T10:05:00+08:00',
    );
    expect(querying.tracking).toEqual([
      { number: NEW_TRACKING, carrier: 'UPS', state: 'querying' },
    ]);
    expect(await cardLogistics('Ivy Chen')).toEqual({
      tracking: 'querying',
      lastScan: null,
      deliveredAt: null,
      expectedDelivery: { at: '2026-09-14T15:59:00.000Z', source: 'platform' },
      overdueDays: null,
    });

    // 17TRACK 从承运商取到了轨迹
    track17.putEvents(NEW_TRACKING, [
      {
        at: at('2026-09-10T08:00:00+08:00'),
        description: 'Pickup Scan',
        location: 'Phoenix, AZ',
        status: 'PickedUp',
      },
      {
        at: at('2026-09-11T06:00:00+08:00'),
        description: 'Arrived at Facility',
        location: 'Tucson, AZ',
        status: 'Arrival',
      },
    ]);
    // 刚查过（注册后的即时查询）：限流内不再查
    expect(await refreshCard('Ivy Chen')).toEqual({ refreshed: false });
    expect((await cardLogistics('Ivy Chen')).tracking).toBe('querying');

    t.clock.advance({ minutes: 16 });
    expect(await refreshCard('Ivy Chen')).toEqual({ refreshed: true });
    expect(await cardLogistics('Ivy Chen')).toEqual({
      tracking: 'available',
      lastScan: { at: '2026-09-10T22:00:00.000Z', location: 'Tucson, AZ' },
      deliveredAt: null,
      expectedDelivery: { at: '2026-09-14T15:59:00.000Z', source: 'platform' },
      overdueDays: null,
    });

    // 轨迹事件也按来信时刻截断
    const atLetter = await okFacts(
      amazonStore(AUTO),
      { platformOrderId: NEW_ORDER },
      '2026-09-11T10:05:00+08:00',
    );
    expect(atLetter.tracking[0]).toMatchObject({ state: 'available', stage: 'Arrival' });
    expect(atLetter.tracking[0]?.state === 'available' && atLetter.tracking[0].events).toHaveLength(
      2,
    );
    const earlier = await okFacts(
      amazonStore(AUTO),
      { platformOrderId: NEW_ORDER },
      '2026-09-10T12:00:00+08:00',
    );
    expect(earlier.tracking[0]).toMatchObject({
      state: 'available',
      stage: 'PickedUp',
      events: [expect.objectContaining({ location: 'Phoenix, AZ' })],
    });
  });

  it('订单镜像的写入（补拉、同步）不注册：只有来信关联与打开订单卡才注册（Q1 ④）', async () => {
    // 示例订单 113-6677001-2233445（UPS 1Z4R28830370012345）没有来信，补拉进镜像
    expect(await t.findOrder(DIRECT.id, { platformOrderId: '113-6677001-2233445' })).not.toBeNull();
    t.clock.advance({ minutes: 4 });
    await t.enqueue(amazonPollJob, {});
    await t.runJobs();
    expect(track17.isRegistered('1Z4R28830370012345')).toBe(false);
  });
});

describe('订单事实按来信时刻截断（getOrderFacts，镜像带平台时间戳的履约与退款记录）', () => {
  const addressA = {
    name: 'Olivia Turner',
    address1: '1550 Larimer St',
    address2: null,
    city: 'Denver',
    province: 'CO',
    zip: '80202',
    country: 'US',
    phone: null,
  };
  const addressB = { ...addressA, address1: '1600 Glenarm Pl', zip: '80202' };
  const shipped = [{ company: 'UPS', number: '1Z9X4E770300003001' }];
  let base: FakeShopifyOrderInput;

  /** Shopify 每分钟的增量同步（先推一分钟） */
  async function pollShopify() {
    t.clock.advance({ minutes: 1 });
    await t.enqueue(shopifyPollJob, {});
    await t.runJobs();
  }

  it('Shopify：下单 → 履约 → 部分退款 → 改地址，按来信时刻截出每一步的样子', async () => {
    // v1 11:00：下单（10:30），未发货、已付款
    t.clock.set(at('2026-09-11T11:00:00+08:00'));
    base = {
      name: '#3001',
      email: 'buyer3001@example.com',
      createdAt: at('2026-09-11T10:30:00+08:00'),
      updatedAt: t.clock.now(),
      fulfillmentStatus: 'UNFULFILLED',
      financialStatus: 'PAID',
      shippingAddress: addressA,
      tracking: [],
      fulfillments: [],
      refunds: [],
    };
    shopify.put(COM.id, base);
    await pollShopify();
    // v2 12:00：11:30 发货（Shopify 的履约记录带平台时间）
    t.clock.set(at('2026-09-11T12:00:00+08:00'));
    base = {
      ...base,
      updatedAt: t.clock.now(),
      fulfillmentStatus: 'FULFILLED',
      tracking: shipped,
      fulfillments: [
        {
          id: 'gid://shopify/Fulfillment/3001',
          createdAt: at('2026-09-11T11:30:00+08:00'),
          tracking: shipped,
        },
      ],
    };
    shopify.put(COM.id, base);
    await pollShopify();
    // v3 13:00：12:40 部分退款 20 美元
    t.clock.set(at('2026-09-11T13:00:00+08:00'));
    base = {
      ...base,
      updatedAt: t.clock.now(),
      financialStatus: 'PARTIALLY_REFUNDED',
      refunds: [
        {
          id: 'gid://shopify/Refund/3001',
          createdAt: at('2026-09-11T12:40:00+08:00'),
          amount: '20.00',
          currency: 'USD',
        },
      ],
    };
    shopify.put(COM.id, base);
    await pollShopify();
    // v4 14:00：改收件地址（Shopify 不给改地址的时间：按这一版的平台更新时间）
    t.clock.set(at('2026-09-11T14:00:00+08:00'));
    base = { ...base, updatedAt: t.clock.now(), shippingAddress: addressB };
    shopify.put(COM.id, base);
    await pollShopify();

    const store = shopifyStore(COM);
    const ref = { name: '#3001' };

    // 发货之前写的信：未发货、没有单号、没有履约与退款
    const beforeShip = await okFacts(store, ref, '2026-09-11T11:10:00+08:00');
    expect(beforeShip.order).toMatchObject({
      status: 'UNFULFILLED',
      financialStatus: 'PAID',
      tracking: [],
      shipAddress: addressA,
    });
    expect(beforeShip).toMatchObject({
      fulfillments: [],
      refunds: [],
      addressChanges: [],
      cancellation: null,
    });

    // 发货之后、同步之前写的信：已发货（按履约记录的时间，不按同步到的时间）
    const afterShip = await okFacts(store, ref, '2026-09-11T11:45:00+08:00');
    expect(afterShip.order).toMatchObject({ status: 'FULFILLED', tracking: shipped });
    expect(afterShip.fulfillments).toEqual([
      {
        id: expect.any(String) as string,
        at: '2026-09-11T03:30:00.000Z',
        timeSource: 'event',
        tracking: shipped,
        status: { from: 'UNFULFILLED', to: 'FULFILLED' },
      },
    ]);
    expect(afterShip.refunds).toEqual([]);

    // 退款之后：部分退款，金额与时间照平台的退款记录
    const afterRefund = await okFacts(store, ref, '2026-09-11T12:50:00+08:00');
    expect(afterRefund.order.financialStatus).toBe('PARTIALLY_REFUNDED');
    expect(afterRefund.refunds).toEqual([
      {
        id: expect.any(String) as string,
        at: '2026-09-11T04:40:00.000Z',
        timeSource: 'event',
        amount: { amount: '20.00', currency: 'USD' },
        financialStatus: { from: 'PAID', to: 'PARTIALLY_REFUNDED' },
      },
    ]);
    expect(afterRefund.order.shipAddress).toEqual(addressA);

    // 改地址按版本时间：那一版之前还是旧地址，之后是新地址
    expect((await okFacts(store, ref, '2026-09-11T13:59:00+08:00')).addressChanges).toEqual([]);
    const afterChange = await okFacts(store, ref, '2026-09-11T14:00:00+08:00');
    expect(afterChange.order.shipAddress).toEqual(addressB);
    expect(afterChange.addressChanges).toEqual([
      {
        id: expect.any(String) as string,
        at: '2026-09-11T06:00:00.000Z',
        timeSource: 'version',
        from: addressA,
        to: addressB,
      },
    ]);
  });

  it('Shopify：取消（平台给取消时间）与全额退款；截到取消之前没有取消', async () => {
    t.clock.set(at('2026-09-11T15:00:00+08:00'));
    base = {
      ...base,
      updatedAt: t.clock.now(),
      cancelledAt: at('2026-09-11T14:45:00+08:00'),
      financialStatus: 'REFUNDED',
      refunds: [
        ...(base.refunds ?? []),
        {
          id: 'gid://shopify/Refund/3002',
          createdAt: at('2026-09-11T14:46:00+08:00'),
          amount: '34.99',
          currency: 'USD',
        },
      ],
    };
    shopify.put(COM.id, base);
    await pollShopify();

    const store = shopifyStore(COM);
    const beforeCancel = await okFacts(store, { name: '#3001' }, '2026-09-11T14:40:00+08:00');
    expect(beforeCancel.cancellation).toBeNull();
    expect(beforeCancel.order).toMatchObject({
      cancelledAt: null,
      financialStatus: 'PARTIALLY_REFUNDED',
    });
    expect(beforeCancel.refunds).toHaveLength(1);

    const afterCancel = await okFacts(store, { name: '#3001' }, '2026-09-11T14:50:00+08:00');
    expect(afterCancel.cancellation).toEqual({
      id: expect.any(String) as string,
      at: '2026-09-11T06:45:00.000Z',
      timeSource: 'event',
    });
    expect(afterCancel.order).toMatchObject({
      cancelledAt: '2026-09-11T06:45:00.000Z',
      financialStatus: 'REFUNDED',
    });
    expect(afterCancel.refunds.map((r) => r.amount?.amount)).toEqual(['20.00', '34.99']);
  });

  it('亚马逊：没有履约时间，状态与单号按那一版的平台更新时间记——截到那一版之前当作还没发货', async () => {
    const orderId = '113-0911000-0000201';
    t.clock.set(at('2026-09-11T15:30:00+08:00'));
    amazon.put(AUTO.id, {
      orderId,
      createdAt: at('2026-09-11T15:00:00+08:00'),
      updatedAt: t.clock.now(),
      status: 'UNSHIPPED',
      packages: [],
    });
    t.clock.advance({ minutes: 4 });
    await t.enqueue(amazonPollJob, {});
    await t.runJobs();
    t.clock.set(at('2026-09-11T16:00:00+08:00'));
    amazon.put(AUTO.id, {
      orderId,
      createdAt: at('2026-09-11T15:00:00+08:00'),
      updatedAt: t.clock.now(),
      status: 'SHIPPED',
      packages: [{ carrier: 'UPS', trackingNumber: '1Z4R28830300000201' }],
    });
    t.clock.advance({ minutes: 4 });
    await t.enqueue(amazonPollJob, {});
    await t.runJobs();

    const store = amazonStore(AUTO);
    const before = await okFacts(store, { platformOrderId: orderId }, '2026-09-11T15:59:00+08:00');
    expect(before.order).toMatchObject({ status: 'UNSHIPPED', tracking: [] });
    expect(before.fulfillments).toEqual([]);
    expect(before.tracking).toEqual([]);

    const after = await okFacts(store, { platformOrderId: orderId }, '2026-09-11T16:00:00+08:00');
    expect(after.order).toMatchObject({ status: 'SHIPPED' });
    expect(after.fulfillments).toEqual([
      {
        id: expect.any(String) as string,
        at: '2026-09-11T08:00:00.000Z',
        timeSource: 'version',
        tracking: [{ company: 'UPS', number: '1Z4R28830300000201' }],
        status: { from: 'UNSHIPPED', to: 'SHIPPED' },
      },
    ]);
    // 这笔没有来信关联：单号没注册
    expect(after.tracking).toEqual([
      { number: '1Z4R28830300000201', carrier: 'UPS', state: 'not_tracked' },
    ]);
  });

  it('截不出时返回 unrecoverable（不返回空、也不返回当前值）：镜像没有、还没下单、早于镜像开始留历史', async () => {
    const store = shopifyStore(COM);
    expect(await facts(store, { name: '#9999' }, '2026-09-11T12:00:00+08:00')).toEqual({
      status: 'unrecoverable',
      reason: 'not_mirrored',
      detail: expect.any(String) as string,
    });
    // 10:30 下单
    expect(await facts(store, { name: '#3001' }, '2026-09-11T10:00:00+08:00')).toEqual({
      status: 'unrecoverable',
      reason: 'not_placed',
      detail: expect.any(String) as string,
    });
    // 第一次写进镜像的那一版是 11:00 的：10:30–11:00 之间的变化镜像没见过
    expect(await facts(store, { name: '#3001' }, '2026-09-11T10:45:00+08:00')).toEqual({
      status: 'unrecoverable',
      reason: 'history_missing',
      detail: expect.any(String) as string,
    });
    // P01 的订单第一次写进镜像时平台更新时间是 09-05 19:40：在那之前的来信截不出
    expect(
      await facts(amazonStore(DIRECT), { platformOrderId: P01_ORDER }, '2026-09-05T12:00:00+08:00'),
    ).toMatchObject({ status: 'unrecoverable', reason: 'history_missing' });
  });

  it('resolvePlatformOrderId（写动作前）：订单名解析成平台订单号——镜像里有的直接给；镜像没有的按订单名去平台补拉；平台上也没有为 null', async () => {
    const stores = await listOrderStores(t.runtime.db);
    const com = stores.find((s) => s.id === COM.id)!;
    const direct = stores.find((s) => s.id === DIRECT.id)!;
    const mirrored = await t.findOrder(COM.id, { name: '#3001' });
    expect(await resolvePlatformOrderId(t.runtime, t.clients, com, '#3001')).toBe(
      mirrored!.platformOrderId,
    );
    // 亚马逊的订单名就是订单号
    expect(await resolvePlatformOrderId(t.runtime, t.clients, direct, P01_ORDER)).toBe(P01_ORDER);
    // 平台上有、镜像还没同步到（不推时钟、不跑增量同步）：按订单名补拉进镜像
    shopify.put(COM.id, {
      ...base,
      name: '#3002',
      email: 'buyer3002@example.com',
      createdAt: t.clock.now(),
      updatedAt: t.clock.now(),
      fulfillmentStatus: 'UNFULFILLED',
      tracking: [],
      fulfillments: [],
      refunds: [],
    });
    const pulled = await resolvePlatformOrderId(t.runtime, t.clients, com, '#3002');
    expect(pulled).not.toBeNull();
    expect(pulled).not.toBe(mirrored!.platformOrderId);
    expect((await t.findOrder(COM.id, { name: '#3002' }))?.platformOrderId).toBe(pulled);
    expect(await resolvePlatformOrderId(t.runtime, t.clients, com, '#9999')).toBeNull();
  });
});

describe('17TRACK 的连接状态（6.9、K7、G4、K20、E-33；1.8「外部连接 · 连接异常（17TRACK）」）', () => {
  let lastSuccess: string;
  let failingFrom: string;

  it('注册任务丢了（事件不发）：待注册超过 10 分钟的，下一轮 tracking_poll 兜底补注册并取轨迹；每轮记本月额度', async () => {
    t.clock.set(at('2026-09-11T17:00:00+08:00'));
    await transaction(t.runtime, (tx) =>
      registerTracking(tx, [{ number: LOST_TRACKING, carrier: 'UPS' }]),
    );
    expect(await t.dropJobs(registerTrackingJob)).toBe(1);
    expect(track17.isRegistered(LOST_TRACKING)).toBe(false);

    const mark = track17.faults.calls.length;
    t.clock.advance({ minutes: 11 });
    await pollTrackingRound({ advanceHours: 0 });
    expect(track17.isRegistered(LOST_TRACKING)).toBe(true);
    // 补注册一批，在途的（P01、刚发货的、补注册的）一批取轨迹，再查一次额度
    expect(track17CallsSince(mark)).toEqual(['register', 'gettrackinfo', 'getquota']);
    lastSuccess = t.clock.now().toISOString();
    expect(await track17Card()).toMatchObject({
      status: 'connected',
      lastSyncAt: lastSuccess,
      issues: [],
      // P01、P03、刚发货的、补注册的各注册一次
      quota: { used: 4, total: 10_000 },
    });
  });

  it('第 1 次失败仍为已连接；第 2 次失败超过 5 小时没成功为同步延迟（不出横幅、不通知）；第 3 次失败为连接异常：17TRACK 卡、横幅、管理员与客服主管收到通知、审计', async () => {
    track17.faults.disconnect();
    await pollTrackingRound({ allowFailures: true });
    failingFrom = t.clock.now().toISOString();
    expect(await track17Card()).toMatchObject({ status: 'connected', lastSyncAt: lastSuccess });

    await pollTrackingRound({ allowFailures: true });
    expect(await track17Card()).toMatchObject({
      status: 'delayed',
      issues: [{ target: '17TRACK', status: 'delayed', failures: 2 }],
    });
    expect(await alerts()).toEqual([]);
    expect(await channelNotices(admin)).toEqual([]);

    await pollTrackingRound({ allowFailures: true });
    expect(await track17Card()).toMatchObject({
      status: 'error',
      lastSyncAt: lastSuccess,
      issues: [
        {
          target: '17TRACK',
          status: 'error',
          lastSuccessAt: lastSuccess,
          failingSince: failingFrom,
          failures: 3,
        },
      ],
    });
    // G4：横幅对所有登录成员一样
    for (const client of [agent, admin]) {
      expect(await alerts(client)).toEqual([
        { kind: 'track17', targets: ['17TRACK'], since: failingFrom },
      ]);
    }
    const disconnected = {
      type: 'channel_disconnected',
      title: '17TRACK 连接异常',
      body: '连续 3 次查询失败，物流轨迹暂停更新',
      object: { type: 'channel', id: 'track17', label: 'P18 · 17TRACK' },
    };
    expect(await channelNotices(admin)).toEqual([disconnected]);
    expect(await channelNotices(supervisor)).toEqual([disconnected]);
    expect(await channelNotices(agent)).toEqual([]);
    const [audit] = await t.auditRecords({ action: 'channel.disconnected' });
    expect(audit).toMatchObject({
      actorType: 'system',
      objectType: 'channel',
      objectId: 'track17',
      objectLabel: '17TRACK',
    });
  });

  it('E-33：连接异常期间，异常之后才来的信取轨迹返回「暂不可用」（不是空轨迹）；订单卡写暂不可用、不判超预计送达；异常之前已取全的照常可用', async () => {
    const now = t.clock.now();
    const during = await okFacts(amazonStore(DIRECT), { platformOrderId: P01_ORDER }, now);
    expect(during.tracking).toEqual([
      {
        number: P01_TRACKING,
        carrier: 'UPS',
        state: 'unavailable',
        reason: 'connection_abnormal',
        lastQueriedAt: lastSuccess,
      },
    ]);
    // 来信在最后一次查成之前：那时的轨迹已经取全，照常可用
    const earlier = await okFacts(
      amazonStore(DIRECT),
      { platformOrderId: P01_ORDER },
      '2026-09-11T09:30:00+08:00',
    );
    expect(earlier.tracking[0]).toMatchObject({ state: 'available', stage: 'Departure' });

    expect(await cardLogistics('Sarah Mitchell')).toEqual({
      tracking: 'unavailable',
      lastScan: null,
      deliveredAt: null,
      expectedDelivery: { at: '2026-09-09T15:59:00.000Z', source: 'platform' },
      overdueDays: null,
    });
    // 打开订单卡时的即时查询失败：不报错，照显示已有的
    t.clock.advance({ minutes: 20 });
    expect(await refreshCard('Ivy Chen')).toEqual({ refreshed: false });
  });

  it('测试连接（K20）：断开时 502「17TRACK 无法访问」；不改连接状态；只有管理员', async () => {
    const failed = await admin.post('/api/channel/connection-tests/track17');
    expect(failed.status).toBe(502);
    expect(await failed.json()).toEqual({
      error: 'connection_test_failed',
      message: '17TRACK 无法访问',
    });
    expect((await track17Card()).issues[0]?.failures).toBe(3);
    expect((await agent.post('/api/channel/connection-tests/track17')).status).toBe(403);
  });

  it('掐掉恢复的那一轮（处理者抛错直到重试用尽）：仍为连接异常；兜底是下一轮周期调用——推回正常、横幅消失、收到「17TRACK 已恢复 · 补查 N 个单号」、审计「恢复连接」', async () => {
    track17.faults.reconnect();
    t.clock.advance({ hours: 4 });
    await t.enqueue(trackingPollJob, {});
    expect((await t.exhaustJobs(trackingPollJob)).jobs).toBe(1);
    expect(await track17Card()).toMatchObject({ status: 'error' });
    expect(await alerts()).toHaveLength(1);

    await pollTrackingRound();
    expect(await track17Card()).toMatchObject({
      status: 'connected',
      lastSyncAt: t.clock.now().toISOString(),
      issues: [],
      quota: { used: 4, total: 10_000 },
    });
    expect(await alerts()).toEqual([]);
    // 恢复那一轮补查了在途的 3 个单号（P01、刚发货的、补注册的；P03 已签收不查）
    const recovered = {
      type: 'channel_recovered',
      title: '17TRACK 已恢复',
      body: '已重新连接，补查 3 个单号',
      object: { type: 'channel', id: 'track17', label: 'P18 · 17TRACK' },
    };
    expect((await channelNotices(admin))[0]).toEqual(recovered);
    expect((await channelNotices(supervisor))[0]).toEqual(recovered);
    expect(await channelNotices(agent)).toEqual([]);

    const p27 = auditLogSchema.parse(
      await (await admin.get('/api/audit?period=today&type=channel')).json(),
    );
    const rows = p27.entries
      .filter((row) => row.objectLabel === '17TRACK')
      .map((row) => [row.actionLabel, row.summary]);
    expect(rows).toEqual(
      expect.arrayContaining([['恢复连接', '状态：连接异常 → 已连接（补查 3 个单号）']]),
    );
    expect(rows.map(([label]) => label)).toContain('连接异常');

    // 一次成功即清零：轨迹又可用
    const after = await okFacts(amazonStore(DIRECT), { platformOrderId: P01_ORDER }, t.clock.now());
    expect(after.tracking[0]).toMatchObject({
      state: 'available',
      queriedAt: t.clock.now().toISOString(),
    });
  });

  it('测试连接（K20）：可访问时 200，targets 为「17TRACK」，带本月额度', async () => {
    t.clock.advance({ seconds: 2 });
    const res = await admin.post('/api/channel/connection-tests/track17');
    expect(res.status).toBe(200);
    expect(connectionTestResultSchema.parse(await res.json())).toEqual({
      kind: 'track17',
      targets: ['17TRACK'],
      quota: { used: 4, total: 10_000 },
    });
  });

  it('17TRACK 没有配置（生产缺 TRACK17_API_KEY）：不调用、不记连接状态，P18 为未连接；事实里的轨迹写「暂不可用」（没配置）', async () => {
    const unconfigured = new IntegrationClients({
      appEnv: 'test',
      clock: t.clock,
      clientModes: { track17: 'real' },
    });
    const health = await connectionHealthOf(t.runtime.db, TRACK17_CONNECTION);
    const result = await pollTracking(
      t.runtime,
      unconfigured,
      orderTrackingStore,
      t.runtime.logger,
    );
    expect(result.poll).toBe('not_configured');
    expect(await connectionHealthOf(t.runtime.db, TRACK17_CONNECTION)).toEqual(health);
    expect(await loadTrack17Connection(t.runtime.db, unconfigured, t.clock.now())).toMatchObject({
      configured: false,
      status: 'not_connected',
    });
    const withoutTrack17 = await okFacts(
      amazonStore(DIRECT),
      { platformOrderId: P01_ORDER },
      t.clock.now(),
      unconfigured,
    );
    expect(withoutTrack17.tracking[0]).toMatchObject({
      state: 'unavailable',
      reason: 'not_configured',
    });
  });
});
