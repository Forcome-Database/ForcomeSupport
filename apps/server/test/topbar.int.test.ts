import {
  amazonDomains,
  currentMemberSchema,
  navBadgeCountsSchema,
  searchResultSchema,
  storeOptionsSchema,
  ticketListSchema,
  type SearchGroup,
  type SearchResult,
  type TicketList,
} from '@forcome/contracts';
import { getDemoFixture } from '@forcome/fixtures';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { amazonOrdersClient, dingtalkClient, gmailClient } from '../src/modules/integration';
import {
  dingtalkReconcileJob,
  type NavBadgeCounter,
  type NavBadgeViewer,
} from '../src/modules/org';
import type { ApiClient } from './api-client';
import { startTestHarness, type TestHarness } from './harness';

/*
 * 顶栏右侧（PRD 4.1、G10 ⑥⑦，待办 05）：全局搜索、导航角标的架子与顶栏店铺范围；AC-ST-06（新成员按分配的店铺登录后，
 * 列表、顶栏店铺范围与全局搜索只出授权店铺的数据）。
 * 搜索「查看全部」进 P04 一张不漏（协调者 2026-12-05）：链接带该组字段的包含过滤与「最近来信：自定义 since 至今天」。
 */

const fixture = getDemoFixture();
const store = (key: string) => fixture.stores.find((s) => s.key === key)!;
const DIRECT = store('amz-direct');
const AUTO = store('amz-auto');
const COM = store('shop-com');
const RELAY_US = amazonDomains.US.relay;
/** 60 天前（演示时刻 09-11 往前），超出 P04 默认的近 30 天 */
const SIXTY_DAYS_AGO = '2026-07-13T10:00:00+08:00';
const ORDER_OLD = '113-7000001-0000001';
const ORDER_NEW = '113-7000001-0000002';

async function search(
  client: ApiClient,
  q: string,
  extra: Record<string, string> = {},
): Promise<SearchResult> {
  const res = await client.get(`/api/search?${new URLSearchParams({ q, ...extra }).toString()}`);
  expect(res.status, await res.clone().text()).toBe(200);
  return searchResultSchema.parse(await res.json());
}

function group<K extends SearchGroup['kind']>(
  result: SearchResult,
  kind: K,
): Extract<SearchGroup, { kind: K }> | undefined {
  return result.groups.find((g): g is Extract<SearchGroup, { kind: K }> => g.kind === kind);
}

async function list(client: ApiClient, params: Record<string, string> = {}): Promise<TicketList> {
  const query = new URLSearchParams(params).toString();
  const res = await client.get(`/api/tickets${query ? `?${query}` : ''}`);
  expect(res.status, await res.clone().text()).toBe(200);
  return ticketListSchema.parse(await res.json());
}

/** 「最近来信：自定义 since 至今天」（面板拼链接的同一写法） */
const since = (from: string | null, today: string) => ({
  inbound: 'custom',
  from: from ?? today,
  to: today,
});

describe('全局搜索（PRD 4.1、G10 ⑦）', () => {
  let t: TestHarness;
  let supervisor: ApiClient;

  beforeAll(async () => {
    t = await startTestHarness();
    await t.loadFixtures();
    t.clients.replayFixtures(fixture);
    await t.runJobs();
    // 同一位客户的两张工单：一张 60 天前（订单 ORDER_OLD），一张今天（订单 ORDER_NEW）
    const orders = t.clients.fake(amazonOrdersClient);
    for (const [orderId, at] of [
      [ORDER_OLD, '2026-07-10T10:00:00+08:00'],
      [ORDER_NEW, '2026-09-08T10:00:00+08:00'],
    ] as const) {
      orders.put(DIRECT.id, { orderId, createdAt: new Date(at), updatedAt: new Date(at) });
    }
    const gmail = t.clients.fake(gmailClient);
    const from = { name: 'Old Buyer', address: `old.buyer@${RELAY_US}` };
    gmail.deliver({
      to: DIRECT.mailbox,
      from,
      subject: 'Where is my order',
      text: `Order ${ORDER_OLD}`,
      at: SIXTY_DAYS_AGO,
    });
    gmail.deliver({
      to: DIRECT.mailbox,
      from,
      subject: 'Another order',
      text: `Order ${ORDER_NEW}`,
      at: '2026-09-11T09:00:00+08:00',
    });
    await t.runJobs();
    supervisor = await t.loginAs('客服主管');
  });

  afterAll(async () => {
    await t.close();
  });

  it('工单号组：组头命中数等于「查看全部」进 P04 的条数（含 60 天前那张），每组最多 5 条，按最近来信倒序', async () => {
    const result = await search(supervisor, 't-2026');
    expect(result.today).toBe('2026-09-11');
    const tickets = group(result, 'tickets')!;
    // 示例 16 张 + 新来的 2 张；大小写不分
    expect(tickets.total).toBe(fixture.tickets.length + 2);
    expect(tickets.hits).toHaveLength(5);
    expect(tickets.since).toBe('2026-07-13');
    const all = await list(supervisor, {
      q: 't-2026',
      in: 'number',
      ...since(tickets.since, result.today),
    });
    expect(all.total).toBe(tickets.total);
    // 照旧叠加默认近 30 天会漏掉 60 天前那张（这就是链接要带区间的原因）
    expect((await list(supervisor, { q: 't-2026', in: 'number' })).total).toBe(tickets.total - 1);
    // 前 5 条与 P04 按最近来信倒序的前 5 张一致
    const latest = await list(supervisor, {
      q: 't-2026',
      in: 'number',
      sort: 'last_inbound',
      ...since(tickets.since, result.today),
    });
    expect(tickets.hits).toEqual(
      latest.tickets
        .slice(0, 5)
        .map((x) => ({ number: x.number, customer: x.customer.name, status: x.status })),
    );
  });

  it('订单号组每条一个订单；查看全部与点某条进 P04 都一张不漏（含 60 天前那张）', async () => {
    const result = await search(supervisor, '113-7000001');
    expect(result.groups.map((g) => g.kind)).toEqual(['orders']);
    const orders = group(result, 'orders')!;
    expect(orders).toEqual({
      kind: 'orders',
      total: 2,
      since: '2026-07-13',
      hits: [
        { orderNumber: ORDER_NEW, customer: 'Old Buyer', tickets: 1, since: '2026-09-11' },
        { orderNumber: ORDER_OLD, customer: 'Old Buyer', tickets: 1, since: '2026-07-13' },
      ],
    });
    const all = await list(supervisor, {
      q: '113-7000001',
      in: 'order',
      ...since(orders.since, result.today),
    });
    expect(all.tickets.map((x) => x.orderNumber).sort()).toEqual([ORDER_OLD, ORDER_NEW]);
    for (const hit of orders.hits) {
      const one = await list(supervisor, {
        order: hit.orderNumber,
        ...since(hit.since, result.today),
      });
      expect(one.tickets.map((x) => x.orderNumber)).toEqual([hit.orderNumber]);
    }
    // 订单号是精确过滤：只写前一段找不到
    expect(
      (await list(supervisor, { order: '113-7000001', ...since('2026-07-01', result.today) }))
        .total,
    ).toBe(0);
  });

  it('客户组每条一个客户（同一客户多张工单只出一条）；点某条按客户精确过滤，芯片写邮箱', async () => {
    const result = await search(supervisor, 'old buyer');
    const customers = group(result, 'customers')!;
    expect(customers.total).toBe(1);
    expect(customers.hits).toEqual([
      {
        customerId: expect.any(String) as string,
        name: 'Old Buyer',
        address: `old.buyer@${RELAY_US}`,
        tickets: 2,
        since: '2026-07-13',
      },
    ]);
    const [hit] = customers.hits;
    const one = await list(supervisor, {
      customer: hit!.customerId,
      ...since(hit!.since, result.today),
    });
    expect(one.total).toBe(2);
    expect(one.customer).toEqual({ name: 'Old Buyer', address: `old.buyer@${RELAY_US}` });
    // 按地址也能搜到；查看全部只比客户名与地址（工单号组没有命中）
    const byAddress = await search(supervisor, 'old.buyer@');
    expect(byAddress.groups.map((g) => g.kind)).toEqual(['customers']);
    const all = await list(supervisor, {
      q: 'old.buyer@',
      in: 'customer',
      ...since(group(byAddress, 'customers')!.since, byAddress.today),
    });
    expect(all.total).toBe(2);
    // 示例里的 Priya Raman 有两张工单：面板只出一条
    const priya = group(await search(supervisor, 'Priya'), 'customers')!;
    expect(priya.hits).toEqual([expect.objectContaining({ name: 'Priya Raman', tickets: 2 })]);
  });

  it('售后单号组：按售后单号包含，写客户与状态；没有命中的组不出现', async () => {
    const result = await search(supervisor, 'S-20260911');
    expect(result.groups.map((g) => g.kind)).toEqual(['aftersales']);
    const aftersales = group(result, 'aftersales')!;
    const expected = fixture.ledger.filter((row) => row.no.includes('S-20260911'));
    expect(aftersales.total).toBe(expected.length);
    expect(aftersales.since).toBeNull();
    expect(aftersales.hits.map((h) => h.number)).toEqual(
      expected
        .map((row) => row.no)
        .sort()
        .reverse()
        .slice(0, 5),
    );
    // 原型 ⑦ 的搜索词：工单号与售后单号两组，订单号与客户没有命中不出现
    expect((await search(supervisor, '20260911')).groups.map((g) => g.kind)).toEqual([
      'tickets',
      'aftersales',
    ]);
    // 什么都没命中：没有组；% _ \ 按字面
    expect((await search(supervisor, 'zzz-no-such')).groups).toEqual([]);
    expect((await search(supervisor, '%')).groups).toEqual([]);
    expect((await search(supervisor, '_')).groups).toEqual([]);
  });

  it('组按能力出现：知识库负责人没有售后单号组，管理员没有任何组；搜索词为空 400、未登录 401', async () => {
    const knowledge = await t.loginAs('知识库负责人');
    expect((await search(knowledge, '2026')).groups.map((g) => g.kind)).toEqual(['tickets']);
    const admin = await t.loginAs('管理员');
    expect((await search(admin, '2026')).groups).toEqual([]);
    expect((await supervisor.get('/api/search?q=%20')).status).toBe(400);
    expect((await t.api.get('/api/search?q=2026')).status).toBe(401);
  });

  it('只搜数据范围内的店铺，再按顶栏店铺范围收窄；选了范围外的店铺 403 并记越权（R-ST-06、E-24）', async () => {
    const memberId = await t.addMember({
      name: '只管 Forcome Auto 的坐席',
      dept: 'FSH / 客服部',
      roles: ['agent'],
      allStores: false,
      storeIds: [AUTO.id],
    });
    const narrow = await t.loginAs({ memberId });
    // Old Buyer 在 Forcome Direct：范围外搜不到
    expect((await search(narrow, 'Old Buyer')).groups).toEqual([]);
    const own = group(await search(narrow, 'T-2026'), 'tickets')!;
    const autoTickets = await list(narrow, {
      q: 'T-2026',
      in: 'number',
      ...since(own.since, '2026-09-11'),
    });
    expect(own.total).toBe(autoTickets.total);
    expect(autoTickets.tickets.every((x) => x.store.id === AUTO.id)).toBe(true);

    // 客服主管选了顶栏店铺 forcome.com：只出该店铺的
    const all = group(await search(supervisor, 'T-2026'), 'tickets')!;
    const com = group(await search(supervisor, 'T-2026', { store: COM.id }), 'tickets')!;
    expect(com.total).toBe(fixture.tickets.filter((s) => s.storeKey === 'shop-com').length);
    expect(com.total).toBeLessThan(all.total);

    const res = await narrow.get(`/api/search?q=T-2026&store=${COM.id}`);
    expect(res.status).toBe(403);
    expect(await t.auditRecords({ action: 'access.denied' })).toContainEqual(
      expect.objectContaining({
        actorId: memberId,
        objectType: 'store',
        objectId: COM.id,
        objectLabel: 'forcome.com',
        after: expect.objectContaining({ path: '/api/search' }) as unknown,
      }),
    );
  });

  it('AC-ST-06：管理员从钉钉添加成员并分配角色与店铺，该成员扫码登录后进默认首页，列表、顶栏店铺范围与全局搜索只出授权店铺', async () => {
    t.clients.fake(dingtalkClient).replay(fixture);
    await t.enqueue(dingtalkReconcileJob, {});
    await t.runJobs();
    const admin = await t.loginAs('管理员');
    const candidates = (await (await admin.get('/api/org/team/candidates')).json()) as {
      candidates: { id: string; name: string }[];
    };
    const wutong = candidates.candidates.find((c) => c.name === '吴桐')!;
    const added = await admin.post('/api/org/team/members', {
      memberId: wutong.id,
      roles: ['agent'],
      stores: { all: false, storeIds: [DIRECT.id] },
    });
    expect(added.status, await added.clone().text()).toBe(201);

    const { client, response } = await t.scanLogin('wutong');
    expect(response.status).toBe(200);
    const me = currentMemberSchema.parse(await (await client.get('/api/me')).json());
    expect(me).toMatchObject({ home: 'inbox', stores: { all: false, storeIds: [DIRECT.id] } });
    // 顶栏店铺范围只列授权店铺
    const options = storeOptionsSchema.parse(
      await (await client.get('/api/channel/store-options')).json(),
    );
    expect(options.stores.map((s) => s.name)).toEqual(['Forcome Direct']);
    // 工单列表只有授权店铺的
    const page = await list(client, { inbound: '90d' });
    expect(page.total).toBeGreaterThan(0);
    expect(page.tickets.every((x) => x.store.id === DIRECT.id)).toBe(true);
    // 全局搜索只出授权店铺的工单与售后单
    const result = await search(client, '2026');
    const tickets = group(result, 'tickets')!;
    const inScope = await list(client, {
      q: '2026',
      in: 'number',
      ...since(tickets.since, result.today),
    });
    expect(inScope.total).toBe(tickets.total);
    expect(inScope.tickets.every((x) => x.store.id === DIRECT.id)).toBe(true);
    const aftersales = group(result, 'aftersales')!;
    expect(aftersales.total).toBe(
      fixture.ledger.filter((row) => row.storeKey === 'amz-direct').length,
    );
  });
});

describe('导航角标的架子（PRD 4.1 角标表）', () => {
  let t: TestHarness;
  /** 假的计数：记下每次被调用时的查看者，按范围给数（全部店铺 3，只看一个店铺 1） */
  const calls: { section: string; viewer: NavBadgeViewer }[] = [];
  const fake =
    (section: string, all: number, one: number): NavBadgeCounter =>
    (_db, viewer) => {
      calls.push({ section, viewer });
      return Promise.resolve(viewer.stores.all ? all : one);
    };

  beforeAll(async () => {
    t = await startTestHarness({
      navBadgeCounters: {
        inbox: [fake('inbox', 3, 1)],
        // 一个入口挂几项时相加
        approvals: [fake('approvals:mine', 2, 0), fake('approvals:confirm', 1, 0)],
        aftersales: [fake('aftersales', 0, 0)],
      },
    });
    await t.loadFixtures();
  });

  afterAll(async () => {
    await t.close();
  });

  async function badges(client: ApiClient, store?: string) {
    const res = await client.get(`/api/nav/badges${store ? `?store=${store}` : ''}`);
    expect(res.status, await res.clone().text()).toBe(200);
    return navBadgeCountsSchema.parse(await res.json()).badges;
  }

  it('谁看到哪些入口的角标：坐席 收件箱 · 审批，客服主管 收件箱 · 审批，售后负责人 售后 · 审批，知识库负责人与管理员没有', async () => {
    expect(await badges(await t.loginAs('坐席'))).toEqual([
      { section: 'inbox', count: 3 },
      { section: 'approvals', count: 3 },
    ]);
    expect(await badges(await t.loginAs('客服主管'))).toEqual([
      { section: 'inbox', count: 3 },
      { section: 'approvals', count: 3 },
    ]);
    // 售后的数为 0：照样返回，前端不显示
    expect(await badges(await t.loginAs('售后负责人'))).toEqual([
      { section: 'aftersales', count: 0 },
      { section: 'approvals', count: 3 },
    ]);
    expect(await badges(await t.loginAs('知识库负责人'))).toEqual([]);
    expect(await badges(await t.loginAs('管理员'))).toEqual([]);
  });

  it('随顶栏店铺范围变：选了一个店铺时计数函数拿到收窄后的范围；范围外的店铺 403', async () => {
    const supervisor = await t.loginAs('客服主管');
    calls.length = 0;
    expect(await badges(supervisor, DIRECT.id)).toEqual([
      { section: 'inbox', count: 1 },
      { section: 'approvals', count: 0 },
    ]);
    expect(calls.map((c) => c.viewer.stores)).toEqual(
      calls.map(() => ({ all: false, storeIds: [DIRECT.id] })),
    );
    expect(calls[0]?.viewer.roles).toEqual(['supervisor']);

    const memberId = await t.addMember({
      name: '只管 Forcome Auto 的坐席',
      dept: 'FSH / 客服部',
      roles: ['agent'],
      allStores: false,
      storeIds: [AUTO.id],
    });
    const narrow = await t.loginAs({ memberId });
    expect(await badges(narrow)).toEqual([
      { section: 'inbox', count: 1 },
      { section: 'approvals', count: 0 },
    ]);
    expect((await narrow.get(`/api/nav/badges?store=${DIRECT.id}`)).status).toBe(403);
  });

  it('生产的装配：收件箱挂的是 ticket 的需处理计数（待办 06；这里还没有工单，为 0），审批还没挂计数函数，为 0', async () => {
    const plain = await startTestHarness();
    try {
      await plain.loadFixtures();
      const res = await (await plain.loginAs('坐席')).get('/api/nav/badges');
      expect(navBadgeCountsSchema.parse(await res.json()).badges).toEqual([
        { section: 'inbox', count: 0 },
        { section: 'approvals', count: 0 },
      ]);
    } finally {
      await plain.close();
    }
  });
});
