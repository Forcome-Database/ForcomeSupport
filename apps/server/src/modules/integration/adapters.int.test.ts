import { randomUUID } from 'node:crypto';
import { count, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createTestDatabase,
  createTestRuntime,
  type TestDatabase,
  type TestRuntime,
} from '../../../test/database';
import {
  approvalItemKey,
  createActionRunner,
  fsRef,
  outcomeOfError,
  type ActionDefinition,
  type ActionRunner,
  type ActionStoreSource,
} from './actions';
import {
  adapterActions,
  cancelAmazon,
  cancelShopify,
  changeAddressShopify,
  createOutbound,
  inventoryLookup,
  orderLookupAmazon,
  orderLookupShopify,
  orderNoteAmazon,
  orderNoteShopify,
  refundAmazon,
  refundShopify,
  shopifyCancelAction,
  trackingLookup,
} from './adapters';
import { amazonOrdersClient, type FakeAmazonOrders } from './amazon-orders';
import { IntegrationClients } from './clients';
import { RateLimitWaitError, type FaultInjector } from './faults';
import { JIJIA_CODES, jijiaClient, type FakeJijia } from './jijia';
import { actionAttempt } from './schema';
import { shopifyClient, type FakeShopify } from './shopify';
import { amazonFeedsClient, type FakeFeeds } from './sp-api-feeds';
import { track17Client, type FakeTrack17 } from './track17';

/*
 * 10 个统一动作的适配器（待办 23 验收「每个适配器的 Fake 注入成功、失败、超时、pending 回执、unknown、连接中断」）：
 * 经第 08 张的统一动作框架（runner.query / runAction / reconcileAction）跑每个适配器，Fake 注入故障。
 * - 只读的四个（查订单两个平台、查物流、查库存）经 runner.query，不写意图记录；没有 pending（同步读）。
 * - 写的：建售后出库单（积加，异步回执、重做有损失）、订单备注（亚马逊系统内、Shopify 先读后写）、退款（亚马逊 Feeds 异步、
 *   Shopify 同步带对方幂等键）、改地址（Shopify）、取消（亚马逊 Feeds 异步，Shopify 异步 job 在适配器内等）。
 *   同步的写动作没有 pending 回执；异步的 pending 由 jijia_poll、feeds_poll 补写（test/action-polls.int.test.ts）。
 * - unknown：超时、已生效但响应前断开（lost_after_effect）、连接中断都记结果不明，之后对账：重做无害的查不到自动重提，
 *   重做有损失的查不到交人核对（needsReview）。
 * 回复客户在第 09 张（发信），查件两类店铺都没有接口（P22 固定为人工操作清单），亚马逊改地址平台不支持，都没有适配器。
 */

const AMAZON = randomUUID();
const SHOPIFY = randomUUID();
const SELLER = 'A1FORCOMEDIRECT';
const SHOP = 'forcome-mx.myshopify.com';
const stores: ActionStoreSource = (_db, id) =>
  Promise.resolve(
    id === AMAZON
      ? { id, adapterMode: 'fake', platformId: SELLER }
      : id === SHOPIFY
        ? { id, adapterMode: 'fake', platformId: SHOP }
        : null,
  );

/** 示例数据里的订单写法（原型 A6：Forcome Direct · MX 的 302-8811234-9901122；Shopify #1042） */
const AMAZON_ORDER = '302-8811234-9901122';
const SHOPIFY_NAME = '#1042';
const SHOPIFY_ORDER = 'gid://shopify/Order/1042';
const TRACKING = '1Z999AA10123456784';
const SKU = 'V2-VAC-BLK';

/** 测试里 Shopify 取消的 job 不真等：轮询两次（第二次完成） */
const quickCancelShopify = shopifyCancelAction({ pollDelaysMs: [0, 0] });
/** job 一直没完：轮询一次就放弃（结果不明，对账读 cancelledAt） */
const impatientCancelShopify = shopifyCancelAction({ pollDelaysMs: [0] });

let database: TestDatabase;
let t: TestRuntime;
let clients: IntegrationClients;
let runner: ActionRunner;
let amazon: FakeAmazonOrders;
let feeds: FakeFeeds;
let shopify: FakeShopify;
let jijia: FakeJijia;
let track17: FakeTrack17;

function makeRunner(cancel = quickCancelShopify) {
  return createActionRunner({
    runtime: t.runtime,
    clients,
    stores,
    actions: [...adapterActions.filter((a) => a !== cancelShopify), cancel],
  });
}

beforeAll(async () => {
  database = await createTestDatabase();
  t = await createTestRuntime(database.url);
  clients = new IntegrationClients({ appEnv: 'test', clock: t.clock });
  amazon = clients.fake(amazonOrdersClient);
  feeds = clients.fake(amazonFeedsClient);
  shopify = clients.fake(shopifyClient);
  jijia = clients.fake(jijiaClient);
  track17 = clients.fake(track17Client);
});

afterAll(async () => {
  await t.close();
  await database.drop();
});

beforeEach(() => {
  t.clock.set('2026-09-11T02:45:00Z');
  for (const fake of [amazon, feeds, shopify, jijia, track17]) fake.reset();
  runner = makeRunner();
  amazon.put(AMAZON, {
    orderId: AMAZON_ORDER,
    updatedAt: t.clock.now(),
    status: 'UNSHIPPED',
    fulfilledBy: 'MERCHANT',
  });
  shopify.put(SHOPIFY, { name: SHOPIFY_NAME, updatedAt: t.clock.now() });
});

function run<I, C>(action: ActionDefinition<I, C>, input: I, storeId: string, key?: string) {
  const itemId = randomUUID();
  return runner.runAction(action, input, {
    idempotencyKey: key ?? approvalItemKey(itemId, 0),
    storeId,
    actorId: null,
    subject: { type: 'approval_item', id: itemId },
    ticketId: null,
  });
}

async function attempts(action: string): Promise<number> {
  const [row] = await t.runtime.db
    .select({ n: count() })
    .from(actionAttempt)
    .where(eq(actionAttempt.action, action));
  return row?.n ?? 0;
}

// ---------------------------------------------------------------- 只读

interface ReadCase {
  readonly name: string;
  readonly action: ActionDefinition<never, unknown>;
  readonly input: unknown;
  readonly storeId: string;
  readonly faults: () => FaultInjector;
  readonly operation: string;
  readonly seed: () => void;
  readonly expectData: (data: Readonly<Record<string, unknown>>) => void;
}

const READS: readonly ReadCase[] = [
  {
    name: '查订单 · 亚马逊（SP-API getOrder）',
    action: orderLookupAmazon as unknown as ActionDefinition<never, unknown>,
    input: { orderId: AMAZON_ORDER },
    storeId: AMAZON,
    faults: () => amazon.faults,
    operation: 'getOrder',
    seed: () => undefined,
    expectData: (data) => expect(data.order).toMatchObject({ orderId: AMAZON_ORDER }),
  },
  {
    name: '查订单 · Shopify（Admin API）',
    action: orderLookupShopify as unknown as ActionDefinition<never, unknown>,
    input: { orderId: SHOPIFY_ORDER },
    storeId: SHOPIFY,
    faults: () => shopify.faults,
    operation: 'order_for_write',
    seed: () => undefined,
    expectData: (data) => expect(data.order).toMatchObject({ id: SHOPIFY_ORDER, name: '#1042' }),
  },
  {
    name: '查物流（17TRACK，两类店铺同一个）',
    action: trackingLookup as unknown as ActionDefinition<never, unknown>,
    input: { trackingNumber: TRACKING },
    storeId: SHOPIFY,
    faults: () => track17.faults,
    operation: 'register',
    seed: () =>
      track17.putEvents(TRACKING, [
        {
          at: new Date('2026-09-10T08:00:00Z'),
          description: 'Delivered',
          status: 'Delivered',
        },
      ]),
    expectData: (data) =>
      expect(data.tracking).toMatchObject({ number: TRACKING, status: 'Delivered' }),
  },
  {
    name: '查库存（积加，易仓的库存经积加读）',
    action: inventoryLookup as unknown as ActionDefinition<never, unknown>,
    input: { skus: [SKU] },
    storeId: AMAZON,
    faults: () => jijia.faults,
    operation: 'inventory.page',
    seed: () =>
      jijia.putInventory({
        sku: SKU,
        warehouseId: 1001,
        warehouseName: '易仓美西仓',
        available: 35,
        inbound: 0,
      }),
    expectData: (data) => expect(data.rows).toEqual([expect.objectContaining({ sku: SKU })]),
  },
];

describe('只读动作（runner.query：不写意图记录，同步读没有 pending）', () => {
  it.each(READS)('$name：成功', async (c) => {
    c.seed();
    const result = await runner.query(c.action, c.input as never, { storeId: c.storeId });
    expect(result.ok).toBe(true);
    if (result.ok) c.expectData(result.data);
    expect(await attempts(c.action.name)).toBe(0);
  });

  it.each(READS)('$name：失败（4xx）为不可重试的失败', async (c) => {
    c.seed();
    c.faults().failNext(
      { kind: 'error', status: 403, message: '没有权限' },
      {
        operation: c.operation,
      },
    );
    expect(await runner.query(c.action, c.input as never, { storeId: c.storeId })).toMatchObject({
      ok: false,
      outcome: 'failed_permanent',
    });
  });

  it.each(READS)('$name：超时、连接中断为结果不明（读重查即可）', async (c) => {
    c.seed();
    c.faults().failNext({ kind: 'timeout' }, { operation: c.operation });
    expect(await runner.query(c.action, c.input as never, { storeId: c.storeId })).toMatchObject({
      ok: false,
      outcome: 'unknown',
    });
    c.faults().disconnect();
    expect(await runner.query(c.action, c.input as never, { storeId: c.storeId })).toMatchObject({
      ok: false,
      outcome: 'unknown',
    });
    c.faults().reconnect();
    expect((await runner.query(c.action, c.input as never, { storeId: c.storeId })).ok).toBe(true);
  });

  it('查订单查无此单、17TRACK 拒收单号：不可重试的失败，写明原因', async () => {
    expect(
      await runner.query(
        orderLookupAmazon,
        { orderId: '302-0000000-0000000' },
        { storeId: AMAZON },
      ),
    ).toMatchObject({
      ok: false,
      outcome: 'failed_permanent',
      error: expect.stringContaining('没有这个订单') as string,
    });
    track17.quotaUsed = track17.quotaTotal;
    expect(
      await runner.query(trackingLookup, { trackingNumber: 'LX123456789CN' }, { storeId: AMAZON }),
    ).toMatchObject({
      ok: false,
      outcome: 'failed_permanent',
      error: expect.stringContaining('额度不足') as string,
    });
  });

  it('写动作不能经 query 走（只读才不记意图）', async () => {
    await expect(
      runner.query(
        refundShopify,
        {
          orderId: SHOPIFY_ORDER,
          amount: '10.00',
          currency: 'USD',
        },
        { storeId: SHOPIFY },
      ),
    ).rejects.toThrow(/不是只读动作/);
  });
});

// ---------------------------------------------------------------- 创建售后出库单（积加）

const outboundInput = {
  orderId: AMAZON_ORDER,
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
  lines: [{ sku: SKU, quantity: 1 }],
};

describe('创建售后出库单（积加补单 V2：异步回执，重做有损失）', () => {
  it('成功：提交即 pending，参考号 FS-ref 写进 sourceCode，原订单号写进客服备注', async () => {
    const key = approvalItemKey(randomUUID(), 0);
    const result = await run(createOutbound, outboundInput, AMAZON, key);
    const reference = fsRef(key);
    expect(result).toMatchObject({
      outcome: 'pending',
      receipt: { reference, orderCode: expect.stringMatching(/^SO/) as string },
    });
    expect(jijia.reissue(reference)).toMatchObject({
      reference,
      sellerRemark: `原订单 ${AMAZON_ORDER} · 补发 1 台`,
      guard: { storePlatformId: SELLER, orderId: AMAZON_ORDER },
    });
    expect(jijia.effects).toBe(1);
  });

  it('失败：积加业务错误（不可重试）为 failed_permanent，没有建单', async () => {
    jijia.faults.failNext(
      { kind: 'error', status: 400, code: '50005', message: 'SKU 不存在', retryable: false },
      { operation: 'mfnOrder.create' },
    );
    expect(await run(createOutbound, outboundInput, AMAZON)).toMatchObject({
      outcome: 'failed_permanent',
      error: expect.stringContaining('SKU 不存在') as string,
    });
    expect(jijia.effects).toBe(0);
  });

  it('网关没转给 ERP（50095 无可用节点）为可重试；网关超时一类（504）为结果不明', async () => {
    jijia.faults.failNext(
      { kind: 'error', status: 503, code: JIJIA_CODES.noNode },
      { operation: 'mfnOrder.create' },
    );
    expect((await run(createOutbound, outboundInput, AMAZON)).outcome).toBe('failed_retryable');
    jijia.faults.failNext(
      { kind: 'error', status: 504, code: '50091' },
      { operation: 'mfnOrder.create' },
    );
    expect((await run(createOutbound, outboundInput, AMAZON)).outcome).toBe('unknown');
  });

  it('限流：积加返回 90008 与本地令牌桶等不及都是可重试的失败，不算结果不明', async () => {
    jijia.simulateRateLimit = true;
    expect((await run(createOutbound, outboundInput, AMAZON)).outcome).toBe('pending');
    // 同一秒第二单：积加按每秒 1 次限流
    expect(await run(createOutbound, outboundInput, AMAZON)).toMatchObject({
      outcome: 'failed_retryable',
      error: expect.stringContaining('90008') as string,
    });
    expect(
      outcomeOfError(new RateLimitWaitError('jijia', 'mfnOrder.create', 45_000), createOutbound),
    ).toMatchObject({ status: 'failed_retryable' });
  });

  it('超时：结果不明；15 分钟后对账查不到（确实没建）→ 交人核对，不自动重提', async () => {
    jijia.faults.failNext({ kind: 'timeout' }, { operation: 'mfnOrder.create' });
    const key = approvalItemKey(randomUUID(), 0);
    const first = await run(createOutbound, outboundInput, AMAZON, key);
    expect(first.outcome).toBe('unknown');
    t.clock.advance({ minutes: 16 });
    expect(await runner.reconcileAction(first.attemptId)).toMatchObject({
      outcome: 'unknown',
      needsReview: true,
    });
    // 再跑同一个键也不重提（重做会多发一单货）
    expect((await run(createOutbound, outboundInput, AMAZON, key)).outcome).toBe('unknown');
    expect(jijia.effects).toBe(0);
  });

  it('已生效但响应前断开：结果不明；对账按参考号查到销售订单 → 回到 pending，等 jijia_poll', async () => {
    jijia.faults.failNext({ kind: 'lost_after_effect' }, { operation: 'mfnOrder.create' });
    const key = approvalItemKey(randomUUID(), 0);
    const first = await run(createOutbound, outboundInput, AMAZON, key);
    expect(first.outcome).toBe('unknown');
    // 查到了就按查到的写（不等 reconcileAfter）；还没推送易仓（Fake 满 10 分钟推送）
    t.clock.advance({ minutes: 2 });
    expect(await runner.reconcileAction(first.attemptId)).toMatchObject({
      outcome: 'pending',
      receipt: { reference: fsRef(key) },
    });
    expect(jijia.effects).toBe(1);
  });

  it('连接中断：结果不明；恢复后对账没查到 → 交人核对', async () => {
    jijia.faults.disconnect();
    const first = await run(createOutbound, outboundInput, AMAZON);
    expect(first.outcome).toBe('unknown');
    jijia.faults.reconnect();
    t.clock.advance({ minutes: 16 });
    expect(await runner.reconcileAction(first.attemptId)).toMatchObject({
      outcome: 'unknown',
      needsReview: true,
    });
    expect(jijia.effects).toBe(0);
  });

  it('同一参考号积加已有单（重复，50000）：按参考号查到即按查到的写，不报失败', async () => {
    const key = approvalItemKey(randomUUID(), 0);
    // 别的进程已经用这个参考号建过单
    await clients.global(jijiaClient).createReissueOrder({
      reference: fsRef(key),
      sellerRemark: `原订单 ${AMAZON_ORDER}`,
      receiver: outboundInput.receiver,
      lines: outboundInput.lines,
      guard: { storePlatformId: SELLER, orderId: AMAZON_ORDER },
    });
    expect(await run(createOutbound, outboundInput, AMAZON, key)).toMatchObject({
      outcome: 'pending',
      receipt: { reference: fsRef(key) },
    });
    expect(jijia.effects).toBe(1);
  });

  it('pending 回执：配货单推送易仓后对账查到为成功（带易仓单号、运单号），缺货为失败（带配货单号）', async () => {
    const ok = approvalItemKey(randomUUID(), 0);
    const short = approvalItemKey(randomUUID(), 0);
    const a = await run(createOutbound, outboundInput, AMAZON, ok);
    t.clock.advance({ seconds: 2 });
    const b = await run(createOutbound, outboundInput, AMAZON, short);
    jijia.settle(fsRef(ok), 'pushed');
    jijia.settle(fsRef(short), 'out_of_stock');
    t.clock.advance({ minutes: 16 });
    // pending 的记录不由对账改写（回执由 jijia_poll 补写），这里直接看适配器的对账结论
    const finding = (key: string, submittedAt: Date) =>
      createOutbound.reconcile(
        {
          client: clients.global(jijiaClient),
          store: { id: AMAZON, platformId: SELLER, mailboxes: [] },
          idempotencyKey: key,
          actorId: null,
          markAccepted: () => Promise.resolve(),
          readStoredFile: () => Promise.reject(new Error('积加对账不读文件')),
          now: () => t.clock.now(),
        },
        outboundInput,
        { submittedAt, tries: 1, receipt: null },
      );
    expect(await finding(ok, t.clock.now())).toMatchObject({
      found: true,
      result: {
        status: 'succeeded',
        receipt: {
          warehouseRefCode: expect.stringMatching(/^EC/) as string,
          trackingNo: expect.any(String) as string,
        },
      },
    });
    expect(await finding(short, t.clock.now())).toMatchObject({
      found: true,
      result: {
        status: 'failed_permanent',
        receipt: { reason: 'out_of_stock', foOrderNo: expect.any(String) as string },
      },
    });
    expect([a.outcome, b.outcome]).toEqual(['pending', 'pending']);
  });
});

// ---------------------------------------------------------------- 订单备注

describe('订单备注（亚马逊系统内备注；Shopify 先读后写，重做无害）', () => {
  it('亚马逊：系统内备注，不调外部接口', async () => {
    expect(
      await run(orderNoteAmazon, { orderId: AMAZON_ORDER, note: '已补发' }, AMAZON),
    ).toMatchObject({ outcome: 'succeeded', receipt: { system: true } });
    expect(amazon.faults.calls).toEqual([]);
  });

  it('Shopify 成功：原备注后追加一行，带〔FS-ref〕；同键再来不再写', async () => {
    const key = approvalItemKey(randomUUID(), 0);
    await run(orderNoteShopify, { orderId: SHOPIFY_ORDER, note: '客户要求周末送' }, SHOPIFY);
    expect(
      await run(orderNoteShopify, { orderId: SHOPIFY_ORDER, note: '已补发' }, SHOPIFY, key),
    ).toMatchObject({ outcome: 'succeeded', receipt: { reference: `〔${fsRef(key)}〕` } });
    const order = await clients
      .forStore(shopifyClient, { id: SHOPIFY, adapterMode: 'fake' })
      .orderForWrite(SHOPIFY_ORDER);
    expect(order?.note?.split('\n')).toEqual([
      expect.stringMatching(/^客户要求周末送〔FS-/),
      `已补发〔${fsRef(key)}〕`,
    ]);
    expect(shopify.effects).toBe(2);
  });

  it('Shopify 失败：没授权 write_orders 为不可重试的失败', async () => {
    shopify.denyWrite(SHOPIFY);
    expect(
      await run(orderNoteShopify, { orderId: SHOPIFY_ORDER, note: '已补发' }, SHOPIFY),
    ).toMatchObject({
      outcome: 'failed_permanent',
      error: expect.stringContaining('ACCESS_DENIED') as string,
    });
  });

  it('Shopify 超时：结果不明；对账查不到，同键再跑自动重提并成功（只写一次）', async () => {
    shopify.faults.failNext({ kind: 'timeout' }, { operation: 'order_update' });
    const key = approvalItemKey(randomUUID(), 0);
    expect(
      (await run(orderNoteShopify, { orderId: SHOPIFY_ORDER, note: '已补发' }, SHOPIFY, key))
        .outcome,
    ).toBe('unknown');
    t.clock.advance({ minutes: 2 });
    expect(
      await run(orderNoteShopify, { orderId: SHOPIFY_ORDER, note: '已补发' }, SHOPIFY, key),
    ).toMatchObject({ outcome: 'succeeded', called: true });
    expect(shopify.effects).toBe(1);
  });

  it('Shopify 已生效但响应前断开：结果不明；对账在备注里认出〔FS-ref〕即成功，不重写', async () => {
    shopify.faults.failNext({ kind: 'lost_after_effect' }, { operation: 'order_update' });
    const first = await run(orderNoteShopify, { orderId: SHOPIFY_ORDER, note: '已补发' }, SHOPIFY);
    expect(first.outcome).toBe('unknown');
    t.clock.advance({ minutes: 2 });
    expect((await runner.reconcileAction(first.attemptId)).outcome).toBe('succeeded');
    expect(shopify.effects).toBe(1);
  });

  it('Shopify 连接中断：结果不明；恢复后同键再跑成功', async () => {
    shopify.faults.disconnect();
    const key = approvalItemKey(randomUUID(), 0);
    expect(
      (await run(orderNoteShopify, { orderId: SHOPIFY_ORDER, note: '已补发' }, SHOPIFY, key))
        .outcome,
    ).toBe('unknown');
    shopify.faults.reconnect();
    t.clock.advance({ minutes: 2 });
    expect(
      (await run(orderNoteShopify, { orderId: SHOPIFY_ORDER, note: '已补发' }, SHOPIFY, key))
        .outcome,
    ).toBe('succeeded');
  });
});

// ---------------------------------------------------------------- 退款 · 亚马逊（Feeds）

const amazonRefundInput = {
  orderId: AMAZON_ORDER,
  marketplaceId: 'A1AM78C64UM0Y8',
  currency: 'MXN',
  reason: 'CustomerReturn' as const,
  items: [{ orderItemId: '12345678901234', amount: '889.00' }],
};

describe('退款 · 亚马逊（Feeds 订单调整：异步回执，重做有损失）', () => {
  it('成功：提交即 pending，带 feedId；调整的 MerchantAdjustmentItemID 是 FS-ref', async () => {
    const key = approvalItemKey(randomUUID(), 0);
    const result = await run(refundAmazon, amazonRefundInput, AMAZON, key);
    expect(result).toMatchObject({
      outcome: 'pending',
      receipt: {
        reference: fsRef(key),
        feedId: expect.any(String) as string,
        feedDocumentId: expect.any(String) as string,
      },
    });
    const [feed] = feeds.feeds();
    expect(feed?.content).toContain(`<MerchantAdjustmentItemID>${fsRef(key)}`);
    expect(feed?.content).toContain('<Amount currency="MXN">889.00</Amount>');
  });

  it('失败：建文档就被拒（不可重试）为 failed_permanent；建文档可重试的错为 failed_retryable', async () => {
    feeds.faults.failNext(
      { kind: 'error', status: 400, message: '文档格式不对' },
      { operation: 'createFeedDocument' },
    );
    expect((await run(refundAmazon, amazonRefundInput, AMAZON)).outcome).toBe('failed_permanent');
    feeds.faults.failNext({ kind: 'error', status: 503 }, { operation: 'createFeedDocument' });
    expect((await run(refundAmazon, amazonRefundInput, AMAZON)).outcome).toBe('failed_retryable');
    expect(feeds.effects).toBe(0);
  });

  it('超时（createFeed）：结果不明；对账没找到 feed、也没有财务线索 → 交人核对', async () => {
    feeds.faults.failNext({ kind: 'timeout' }, { operation: 'createFeed' });
    const first = await run(refundAmazon, amazonRefundInput, AMAZON);
    expect(first.outcome).toBe('unknown');
    t.clock.advance({ minutes: 6 });
    expect(await runner.reconcileAction(first.attemptId)).toMatchObject({
      outcome: 'unknown',
      needsReview: true,
    });
  });

  it('财务事件查不成（没有 Finance and Accounting 角色，403）：线索只是补充，照常交人核对', async () => {
    feeds.faults.failNext({ kind: 'timeout' }, { operation: 'createFeed' });
    const first = await run(refundAmazon, amazonRefundInput, AMAZON);
    expect(first.outcome).toBe('unknown');
    feeds.faults.failNext(
      { kind: 'error', status: 403, message: 'Access to requested resource is denied.' },
      { operation: 'listFinancialEventsByOrderId' },
    );
    t.clock.advance({ minutes: 6 });
    const settled = await runner.reconcileAction(first.attemptId);
    expect(settled).toMatchObject({ outcome: 'unknown', needsReview: true });
    expect(settled.receipt?.clues).toBeUndefined();
  });

  it('已生效但响应前断开：对账按「提交前 5 分钟起」列出 feed、在输入文档里认出 FS-ref，按处理报告写成功', async () => {
    feeds.faults.failNext({ kind: 'lost_after_effect' }, { operation: 'createFeed' });
    const first = await run(refundAmazon, amazonRefundInput, AMAZON);
    expect(first.outcome).toBe('unknown');
    t.clock.advance({ minutes: 6 });
    expect(await runner.reconcileAction(first.attemptId)).toMatchObject({
      outcome: 'succeeded',
      receipt: { successful: 1, withError: 0 },
    });
    expect(feeds.effects).toBe(1);
  });

  it('连接中断：建文档时就断了为还没提交（可重试）；提交时断开为结果不明，对账没找到 feed，财务事件里金额一致的退款只作线索交人核对', async () => {
    feeds.faults.disconnect();
    expect((await run(refundAmazon, amazonRefundInput, AMAZON)).outcome).toBe('failed_retryable');
    feeds.faults.reconnect();
    // 提交（createFeed）时网络断开：没有状态码，不知道亚马逊收到没有
    feeds.faults.failNext({ kind: 'error' }, { operation: 'createFeed' });
    const first = await run(refundAmazon, amazonRefundInput, AMAZON);
    expect(first.outcome).toBe('unknown');
    feeds.putRefundEvent(AMAZON_ORDER, {
      postedAt: t.clock.now(),
      amount: '-889.00',
      currency: 'MXN',
    });
    t.clock.advance({ minutes: 6 });
    expect(await runner.reconcileAction(first.attemptId)).toMatchObject({
      outcome: 'unknown',
      needsReview: true,
      receipt: { clues: [expect.stringContaining('金额与本次一致')] },
    });
  });
});

// ---------------------------------------------------------------- 退款 · Shopify

const shopifyRefundInput = {
  orderId: SHOPIFY_ORDER,
  amount: '54.99',
  currency: 'USD',
  note: '商品破损',
};

describe('退款 · Shopify（refundCreate 带对方幂等键，同步；重做有损失）', () => {
  it('成功：带完整幂等键与〔FS-ref〕备注，同步成功（没有 pending）', async () => {
    const key = approvalItemKey(randomUUID(), 0);
    const result = await run(refundShopify, shopifyRefundInput, SHOPIFY, key);
    expect(result).toMatchObject({
      outcome: 'succeeded',
      receipt: {
        reference: fsRef(key),
        refundId: expect.stringMatching(/^gid:\/\/shopify\/Refund\//) as string,
      },
    });
    expect(shopify.refundsOf(SHOPIFY_ORDER)).toEqual([
      expect.objectContaining({ note: `商品破损〔${fsRef(key)}〕`, amount: '54.99' }),
    ]);
  });

  it('失败：没授权 write_orders 为不可重试的失败', async () => {
    shopify.denyWrite(SHOPIFY);
    expect((await run(refundShopify, shopifyRefundInput, SHOPIFY)).outcome).toBe(
      'failed_permanent',
    );
  });

  it('超时：结果不明；对方 24 小时内留着这个键——对账查不到时同键重发，对方去重，只退一次', async () => {
    shopify.faults.failNext({ kind: 'timeout' }, { operation: 'refund_create' });
    const key = approvalItemKey(randomUUID(), 0);
    expect((await run(refundShopify, shopifyRefundInput, SHOPIFY, key)).outcome).toBe('unknown');
    t.clock.advance({ minutes: 3 });
    expect((await run(refundShopify, shopifyRefundInput, SHOPIFY, key)).outcome).toBe('succeeded');
    expect(shopify.refundsOf(SHOPIFY_ORDER)).toHaveLength(1);
  });

  it('已生效但响应前断开：对账在退款备注里认出〔FS-ref〕即成功', async () => {
    shopify.faults.failNext({ kind: 'lost_after_effect' }, { operation: 'refund_create' });
    const first = await run(refundShopify, shopifyRefundInput, SHOPIFY);
    expect(first.outcome).toBe('unknown');
    t.clock.advance({ minutes: 3 });
    expect((await runner.reconcileAction(first.attemptId)).outcome).toBe('succeeded');
    expect(shopify.effects).toBe(1);
  });

  it('连接中断且过了对方的保留期（24 小时）：对账查不到不再重发，交人核对', async () => {
    shopify.faults.disconnect();
    const key = approvalItemKey(randomUUID(), 0);
    expect((await run(refundShopify, shopifyRefundInput, SHOPIFY, key)).outcome).toBe('unknown');
    shopify.faults.reconnect();
    t.clock.advance({ hours: 25 });
    expect(await run(refundShopify, shopifyRefundInput, SHOPIFY, key)).toMatchObject({
      outcome: 'unknown',
      needsReview: true,
    });
    expect(shopify.effects).toBe(0);
  });
});

// ---------------------------------------------------------------- 改地址 · Shopify

const address = {
  name: 'Mateo Rivas',
  address1: 'Av. Juárez 123',
  address2: 'Int. 4',
  city: 'Guadalajara',
  province: 'Jalisco',
  zip: '44100',
  country: 'MX',
  phone: null,
};

describe('改地址 · Shopify（先读后写，重做无害；亚马逊平台不支持）', () => {
  it('成功：改成目标地址；已是目标地址的不再写', async () => {
    expect(
      (await run(changeAddressShopify, { orderId: SHOPIFY_ORDER, address }, SHOPIFY)).outcome,
    ).toBe('succeeded');
    expect(shopify.orders(SHOPIFY)[0]?.shippingAddress).toMatchObject({ address2: 'Int. 4' });
    expect(
      (await run(changeAddressShopify, { orderId: SHOPIFY_ORDER, address }, SHOPIFY)).outcome,
    ).toBe('succeeded');
    expect(shopify.effects).toBe(1);
  });

  it('失败：没授权 write_orders 为不可重试的失败', async () => {
    shopify.denyWrite(SHOPIFY);
    expect(
      (await run(changeAddressShopify, { orderId: SHOPIFY_ORDER, address }, SHOPIFY)).outcome,
    ).toBe('failed_permanent');
  });

  it('超时：结果不明；同键再跑对账查不到，自动重提成功', async () => {
    shopify.faults.failNext({ kind: 'timeout' }, { operation: 'order_update' });
    const key = approvalItemKey(randomUUID(), 0);
    expect(
      (await run(changeAddressShopify, { orderId: SHOPIFY_ORDER, address }, SHOPIFY, key)).outcome,
    ).toBe('unknown');
    t.clock.advance({ minutes: 2 });
    expect(
      (await run(changeAddressShopify, { orderId: SHOPIFY_ORDER, address }, SHOPIFY, key)).outcome,
    ).toBe('succeeded');
  });

  it('已生效但响应前断开：对账读到已是目标地址即成功', async () => {
    shopify.faults.failNext({ kind: 'lost_after_effect' }, { operation: 'order_update' });
    const first = await run(changeAddressShopify, { orderId: SHOPIFY_ORDER, address }, SHOPIFY);
    expect(first.outcome).toBe('unknown');
    t.clock.advance({ minutes: 2 });
    expect((await runner.reconcileAction(first.attemptId)).outcome).toBe('succeeded');
  });

  it('连接中断：结果不明', async () => {
    shopify.faults.disconnect();
    expect(
      (await run(changeAddressShopify, { orderId: SHOPIFY_ORDER, address }, SHOPIFY)).outcome,
    ).toBe('unknown');
    shopify.faults.reconnect();
  });
});

// ---------------------------------------------------------------- 取消 · 亚马逊（Feeds）

const amazonCancelInput = {
  orderId: AMAZON_ORDER,
  marketplaceId: 'A1AM78C64UM0Y8',
  reason: 'BuyerCanceled' as const,
};

describe('取消 · 亚马逊（Feeds 订单确认：只有 MFN 且未发货能取消；异步回执，重做无害）', () => {
  it('前提：FBA 订单、已发货的不能取消（不提交）；已取消的直接算成功', async () => {
    amazon.put(AMAZON, { orderId: AMAZON_ORDER, updatedAt: t.clock.now(), fulfilledBy: 'AMAZON' });
    expect(await run(cancelAmazon, amazonCancelInput, AMAZON)).toMatchObject({
      outcome: 'failed_permanent',
      error: 'FBA 订单由亚马逊配送，卖家不能取消',
    });
    amazon.put(AMAZON, { orderId: AMAZON_ORDER, updatedAt: t.clock.now(), status: 'SHIPPED' });
    expect(await run(cancelAmazon, amazonCancelInput, AMAZON)).toMatchObject({
      outcome: 'failed_permanent',
      error: '订单已发货，不能取消',
    });
    amazon.put(AMAZON, { orderId: AMAZON_ORDER, updatedAt: t.clock.now(), status: 'CANCELLED' });
    expect((await run(cancelAmazon, amazonCancelInput, AMAZON)).outcome).toBe('succeeded');
    expect(feeds.effects).toBe(0);
  });

  it('成功：提交即 pending，带 feedId（处理报告由 feeds_poll 补写）', async () => {
    expect(await run(cancelAmazon, amazonCancelInput, AMAZON)).toMatchObject({
      outcome: 'pending',
      receipt: { feedId: expect.any(String) as string },
    });
    expect(feeds.feeds()[0]?.content).toContain('<StatusCode>Failure</StatusCode>');
  });

  it('失败：createFeed 被拒（不可重试）为 failed_permanent', async () => {
    feeds.faults.failNext({ kind: 'error', status: 400 }, { operation: 'createFeed' });
    expect((await run(cancelAmazon, amazonCancelInput, AMAZON)).outcome).toBe('failed_permanent');
  });

  it('超时：结果不明；同键再跑对账看订单还没取消、没有 feedId → 重做无害，重新提交', async () => {
    feeds.faults.failNext({ kind: 'timeout' }, { operation: 'createFeed' });
    const key = approvalItemKey(randomUUID(), 0);
    expect((await run(cancelAmazon, amazonCancelInput, AMAZON, key)).outcome).toBe('unknown');
    t.clock.advance({ minutes: 6 });
    expect((await run(cancelAmazon, amazonCancelInput, AMAZON, key)).outcome).toBe('pending');
    expect(feeds.effects).toBe(1);
  });

  it('已生效但响应前断开：对账看效果本身——订单已取消即成功', async () => {
    feeds.faults.failNext({ kind: 'lost_after_effect' }, { operation: 'createFeed' });
    const first = await run(cancelAmazon, amazonCancelInput, AMAZON);
    expect(first.outcome).toBe('unknown');
    // 亚马逊处理了确认 feed，订单变为已取消
    amazon.put(AMAZON, { orderId: AMAZON_ORDER, updatedAt: t.clock.now(), status: 'CANCELLED' });
    t.clock.advance({ minutes: 6 });
    expect(await runner.reconcileAction(first.attemptId)).toMatchObject({
      outcome: 'succeeded',
      receipt: { orderStatus: 'CANCELLED' },
    });
  });

  it('连接中断：结果不明', async () => {
    feeds.faults.disconnect();
    amazon.faults.disconnect();
    expect((await run(cancelAmazon, amazonCancelInput, AMAZON)).outcome).toBe('unknown');
    feeds.faults.reconnect();
    amazon.faults.reconnect();
  });
});

// ---------------------------------------------------------------- 取消 · Shopify

describe('取消 · Shopify（orderCancel 异步 job，适配器内等；只有未发货能取消；重做无害）', () => {
  it('前提：已发货的不能取消；已取消的直接算成功', async () => {
    shopify.put(SHOPIFY, {
      name: SHOPIFY_NAME,
      updatedAt: t.clock.now(),
      fulfillmentStatus: 'FULFILLED',
    });
    expect(await run(quickCancelShopify, { orderId: SHOPIFY_ORDER }, SHOPIFY)).toMatchObject({
      outcome: 'failed_permanent',
      error: '订单已发货，不能取消',
    });
    shopify.put(SHOPIFY, {
      name: SHOPIFY_NAME,
      updatedAt: t.clock.now(),
      cancelledAt: t.clock.now(),
    });
    expect((await run(quickCancelShopify, { orderId: SHOPIFY_ORDER }, SHOPIFY)).outcome).toBe(
      'succeeded',
    );
    expect(shopify.effects).toBe(0);
  });

  it('成功：job 当场完成或轮询到完成都为成功（没有 pending），staffNote 带〔FS-ref〕', async () => {
    const key = approvalItemKey(randomUUID(), 0);
    shopify.cancelJobPending = true;
    expect((await run(quickCancelShopify, { orderId: SHOPIFY_ORDER }, SHOPIFY, key)).outcome).toBe(
      'succeeded',
    );
    const order = await clients
      .forStore(shopifyClient, { id: SHOPIFY, adapterMode: 'fake' })
      .orderForWrite(SHOPIFY_ORDER);
    expect(order?.cancelledAt).not.toBeNull();
    expect(order?.note).toContain(`客服取消〔${fsRef(key)}〕`);
  });

  it('job 一直没完：结果不明；对账读到 cancelledAt 即成功', async () => {
    runner = makeRunner(impatientCancelShopify);
    shopify.cancelJobPending = true;
    const first = await run(impatientCancelShopify, { orderId: SHOPIFY_ORDER }, SHOPIFY);
    expect(first.outcome).toBe('unknown');
    t.clock.advance({ minutes: 6 });
    expect((await runner.reconcileAction(first.attemptId)).outcome).toBe('succeeded');
    expect(shopify.effects).toBe(1);
  });

  it('失败：没授权 write_orders 为不可重试的失败', async () => {
    shopify.denyWrite(SHOPIFY);
    expect((await run(quickCancelShopify, { orderId: SHOPIFY_ORDER }, SHOPIFY)).outcome).toBe(
      'failed_permanent',
    );
  });

  it('超时：结果不明；同键再跑对账查不到，自动重提成功', async () => {
    shopify.faults.failNext({ kind: 'timeout' }, { operation: 'order_cancel' });
    const key = approvalItemKey(randomUUID(), 0);
    expect((await run(quickCancelShopify, { orderId: SHOPIFY_ORDER }, SHOPIFY, key)).outcome).toBe(
      'unknown',
    );
    t.clock.advance({ minutes: 6 });
    expect((await run(quickCancelShopify, { orderId: SHOPIFY_ORDER }, SHOPIFY, key)).outcome).toBe(
      'succeeded',
    );
    expect(shopify.effects).toBe(1);
  });

  it('连接中断：结果不明', async () => {
    shopify.faults.disconnect();
    expect((await run(quickCancelShopify, { orderId: SHOPIFY_ORDER }, SHOPIFY)).outcome).toBe(
      'unknown',
    );
    shopify.faults.reconnect();
  });
});
