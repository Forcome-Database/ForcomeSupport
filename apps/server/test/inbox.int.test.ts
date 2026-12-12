import {
  amazonDomains,
  inboxQueueSchema,
  inboxSegments,
  inboxTicketSchema,
  navBadgeCountsSchema,
  outOfScopeErrorSchema,
  type InboxQueue,
  type InboxSegment,
  type TicketEvent,
  type TicketWaitingOn,
} from '@forcome/contracts';
import { getDemoFixture } from '@forcome/fixtures';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { syncExchangeRatesJob, systemActor, transaction, type Actor } from '../src/modules/core';
import { gmailClient, type FakeGmail } from '../src/modules/integration';
import { applyTransition } from '../src/modules/ticket';
import type { ApiClient } from './api-client';
import { startTestHarness, type TestHarness } from './harness';
import { handOffAsUnknownIntent } from './pipeline-handoff';

/*
 * 收件箱队列（合并期待办 06，第 5 片；PRD P01「左栏 · 工单队列」、R-SL-04、4.1 角标表）：
 * - 分段与计数：需处理 = 待审草稿 + 转人工（转人工去掉「审批单在审、且已没有未回复来信」的）、待审草稿、转人工、待审批、
 *   等待中（等客户 + 等内部 + 等外部）、全部（不含已解决、已关闭、已合并）；「只看我的」时计数与列表都只算我的。
 * - 导航角标的收件箱数 = 团队队列的需处理，与分段计数同一口径（不随「只看我的」），随顶栏店铺范围收窄。
 * - 排序（R-SL-04）：有 SLA 计时的按剩余升序（已超时在最前），剩余相同（同一分钟）时依次按优先级、紧急度；没有 SLA 计时的排在其后，
 *   按 转人工 → 待审草稿 → 待审批 → 分诊中 → 等内部 → 等外部 → 等客户 分组（PRD v2.59），组内最近来信倒序。
 * 状态一律经迁移表的写入口 applyTransition 做到（草稿、审批、售后各自的接口还没有，第 21、24、29 张），负责人、优先级、挂着的审批单
 * 直接写列（认领与改派、调整优先级、审批单各在第 14、55、24 张）。
 */

const fixture = getDemoFixture();
const AUTO = fixture.stores.find((s) => s.key === 'amz-auto')!;
const DIRECT = fixture.stores.find((s) => s.key === 'amz-direct')!;
const RELAY_US = amazonDomains.US.relay;
const liTing = fixture.members.find((m) => m.name === '李婷')!;
const chenChen = fixture.members.find((m) => m.name === '陈晨')!;
const LI_TING: Actor = {
  kind: 'member',
  memberId: liTing.id,
  name: liTing.name,
  roles: ['agent'],
  ip: null,
  source: 'intranet',
};

/** 演示的「现在」：09-10 12:00（北京时间） */
const NOW = '2026-09-10T12:00:00+08:00';

const relayOf = (buyer: string) => `${buyer.toLowerCase().replace(/\W+/g, '.')}@${RELAY_US}`;

async function queue(
  client: ApiClient,
  params: { segment?: InboxSegment; mine?: boolean; store?: string } = {},
): Promise<InboxQueue> {
  const query = new URLSearchParams({
    ...(params.segment ? { segment: params.segment } : {}),
    ...(params.mine ? { mine: '1' } : {}),
    ...(params.store ? { store: params.store } : {}),
  }).toString();
  const res = await client.get(`/api/inbox/queue${query ? `?${query}` : ''}`);
  expect(res.status, await res.clone().text()).toBe(200);
  return inboxQueueSchema.parse(await res.json());
}

async function inboxBadge(client: ApiClient, store?: string): Promise<number | undefined> {
  const res = await client.get(`/api/nav/badges${store ? `?store=${store}` : ''}`);
  expect(res.status).toBe(200);
  return navBadgeCountsSchema.parse(await res.json()).badges.find((b) => b.section === 'inbox')
    ?.count;
}

/** 走一步迁移：事件与选项（等外部在等谁；member 为坐席李婷做的，否则为系统） */
type Step = readonly [TicketEvent, { waitingOn?: TicketWaitingOn; member?: boolean }?];

const names = (q: InboxQueue) => q.items.map((item) => item.customer.name);

describe('收件箱队列：分段、计数、排序与角标（R-SL-04）', () => {
  let t: TestHarness;
  let gmail: FakeGmail;
  let agent: ApiClient;
  let supervisor: ApiClient;
  /** 客户名 → 工单 id 与工单号 */
  const tickets = new Map<string, { id: string; number: string }>();

  /** 一位客户在 AUTO 店铺的一封亚马逊来信（流水线按无法识别意图转人工） */
  async function letter(buyer: string, at: string, store = AUTO) {
    gmail.deliver({
      to: store.mailbox,
      from: { name: buyer, address: relayOf(buyer) },
      subject: `Question from ${buyer}`,
      text: 'Hello',
      at,
      messageId: `<${buyer.replace(/\W+/g, '.')}@buyer.example>`,
    });
    await t.runJobs();
    const { rows } = await t.runtime.db.execute<{ id: string; number: string }>(sql`
      SELECT k.id, k.number FROM ticket.ticket k JOIN ticket.customer c ON c.id = k.customer_id
       WHERE c.name = ${buyer}`);
    expect(rows).toHaveLength(1);
    tickets.set(buyer, rows[0]!);
  }

  /** 店铺邮箱「已发送」里回了这位客户：来信有了首次回复，SLA 结束（转人工 → 等客户） */
  async function replyTo(buyer: string, at: string) {
    gmail.send({
      from: AUTO.mailbox,
      to: relayOf(buyer),
      subject: `Re: Question from ${buyer}`,
      text: 'Hi',
      at,
      headers: { 'In-Reply-To': `<${buyer.replace(/\W+/g, '.')}@buyer.example>` },
    });
    await t.runJobs();
  }

  async function move(buyer: string, steps: readonly Step[]) {
    const { id } = tickets.get(buyer)!;
    for (const [event, options = {}] of steps) {
      await transaction(t.runtime, (tx) =>
        applyTransition(tx, id, event, {
          actor: options.member ? LI_TING : systemActor,
          cause: {
            ...(options.waitingOn ? { waitingOn: options.waitingOn } : {}),
            ...(event === 'handoff' ? { handoffReason: 'needs_follow_up' as const } : {}),
          },
        }),
      );
    }
  }

  async function setColumns(buyer: string, set: ReturnType<typeof sql>) {
    await t.runtime.db.execute(
      sql`UPDATE ticket.ticket SET ${set} WHERE id = ${tickets.get(buyer)!.id}`,
    );
  }

  beforeAll(async () => {
    t = await startTestHarness({ now: NOW });
    await t.loadFixtures();
    await t.useGmailForFixtureMailboxes();
    gmail = t.clients.fake(gmailClient);
    // 各状态都从转人工出发构造：来信由流水线按无法识别意图转人工（默认起草落待审草稿，合并期待办 21）
    handOffAsUnknownIntent(t);
    await t.runJobs();
    supervisor = await t.loginAs('客服主管');
    agent = await t.loginAs({ member: 'liting' });

    // ── 有 SLA 计时的（来信未回复，截止 = 到达 + 24 小时）──
    // 已超时：09-09 08:00 到达，截止 09-10 08:00
    await letter('Overdue Olga', '2026-09-09T08:00:00+08:00');
    // 剩 20h：09-10 08:00 到达；剩 22h：09-10 10:00；剩 21h：09-10 09:00
    await letter('Early Ed', '2026-09-10T08:00:00+08:00');
    await letter('Late Lia', '2026-09-10T10:00:00+08:00');
    await letter('Mid Max', '2026-09-10T09:00:00+08:00');
    // 剩余同一分钟（09:00:10 与 Mid Max 的 09:00:00）：优先级紧急在前；同为普通时紧急度高在前
    await letter('Tie Urgent', '2026-09-10T09:00:10+08:00');
    await letter('Tie Urgency', '2026-09-10T09:00:20+08:00');
    await setColumns('Tie Urgent', sql`priority = 'urgent'`);
    await setColumns('Tie Urgency', sql`urgency = 'high'`);
    // 待审草稿（有 SLA）：转人工 → 回到分诊中 → 草稿就绪
    await letter('Draft Dana', '2026-09-10T11:00:00+08:00');
    await move('Draft Dana', [['aftersales_reply_needed'], ['triage_draft_ready']]);

    // ── 没有 SLA 计时的（来信都已回复）：先回信转等客户，再走到各状态；最近来信各不相同 ──
    const noSla: [string, string, Step[]][] = [
      ['Handoff Old', '2026-09-08T09:00:00+08:00', [['handoff', { member: true }]]],
      ['Handoff New', '2026-09-08T12:00:00+08:00', [['handoff', { member: true }]]],
      [
        'Approval Amy',
        '2026-09-08T13:00:00+08:00',
        [
          ['aftersales_reply_needed'],
          ['triage_draft_ready'],
          ['submit_approval', { member: true }],
        ],
      ],
      [
        'Draft Noa',
        '2026-09-08T08:00:00+08:00',
        [['aftersales_reply_needed'], ['triage_draft_ready']],
      ],
      ['Triage Tom', '2026-09-08T14:00:00+08:00', [['aftersales_reply_needed']]],
      ['Internal Ida', '2026-09-08T07:00:00+08:00', [['escalate_aftersales', { member: true }]]],
      [
        'External Eva',
        '2026-09-08T15:00:00+08:00',
        [['aftersales_reply_needed'], ['reply_sent', { waitingOn: 'carrier_inquiry' }]],
      ],
      ['Customer Cal', '2026-09-08T16:00:00+08:00', []],
      ['Customer Cid', '2026-09-08T06:00:00+08:00', []],
    ];
    for (const [buyer, at, path] of noSla) {
      await letter(buyer, at);
      await replyTo(buyer, new Date(Date.parse(at) + 30 * 60_000).toISOString());
      await move(buyer, path);
    }
    // 审批单在审、来信都已回复的转人工：不算需处理（在转人工、全部里）
    await letter('Waiting Approval', '2026-09-08T05:00:00+08:00');
    await replyTo('Waiting Approval', '2026-09-08T05:30:00+08:00');
    await move('Waiting Approval', [['handoff', { member: true }]]);
    await setColumns('Waiting Approval', sql`open_approval_id = gen_random_uuid()`);
    // 审批单在审、但客户又来信（还有未回复来信）的转人工：仍算需处理
    await letter('Approval Again', '2026-09-10T07:30:00+08:00');
    await setColumns('Approval Again', sql`open_approval_id = gen_random_uuid()`);

    // 已解决、已关闭不在收件箱
    await letter('Resolved Rui', '2026-09-09T09:00:00+08:00');
    await move('Resolved Rui', [['mark_resolved', { member: true }]]);
    await letter('Closed Cora', '2026-09-09T10:00:00+08:00');
    await move('Closed Cora', [['close', { member: true }]]);

    // 另一个店铺（DIRECT）的一张转人工：只看 AUTO 时不在
    await letter('Direct Dora', '2026-09-10T06:00:00+08:00', DIRECT);

    // 负责人：李婷负责 Early Ed、Draft Dana、Handoff Old、Customer Cal；陈晨负责 Mid Max
    for (const buyer of ['Early Ed', 'Draft Dana', 'Handoff Old', 'Customer Cal']) {
      await setColumns(buyer, sql`owner_id = ${liTing.id}`);
    }
    await setColumns('Mid Max', sql`owner_id = ${chenChen.id}`);
    // 建库、夹具与二十多张工单逐一走状态，全量并发跑、共用库忙时会超过默认的 60 秒
  }, 300_000);

  afterAll(async () => {
    await t.close();
  });

  const SLA_ORDER = [
    'Overdue Olga',
    'Direct Dora',
    'Approval Again',
    'Early Ed',
    'Tie Urgent',
    'Tie Urgency',
    'Mid Max',
    'Late Lia',
    'Draft Dana',
  ];
  const NO_SLA_ORDER = [
    'Handoff New',
    'Handoff Old',
    'Waiting Approval',
    'Draft Noa',
    'Approval Amy',
    'Triage Tom',
    'Internal Ida',
    'External Eva',
    'Customer Cal',
    'Customer Cid',
  ];

  it('「全部」：有 SLA 的按剩余升序（已超时在前，同一分钟按优先级、紧急度），其后没有 SLA 计时的按状态分组、组内最近来信倒序（R-SL-04）', async () => {
    const all = await queue(supervisor, { segment: 'all' });
    expect(all.segment).toBe('all');
    expect(all.mine).toBe(false);
    expect(all.now).toBe(new Date(NOW).toISOString());
    expect(names(all)).toEqual([...SLA_ORDER, ...NO_SLA_ORDER]);
    // 有计时的带截止与目标（亚马逊为平台 SLA），没有计时的为空
    const byName = new Map(all.items.map((item) => [item.customer.name, item]));
    expect(byName.get('Overdue Olga')!.sla).toEqual({
      target: 'platform',
      dueAt: new Date('2026-09-10T08:00:00+08:00').toISOString(),
    });
    for (const name of NO_SLA_ORDER) expect(byName.get(name)!.sla).toBeNull();
    // 状态与负责人
    expect(byName.get('Draft Dana')).toMatchObject({
      status: 'draft_review',
      owner: { id: liTing.id, name: '李婷' },
    });
    expect(byName.get('Approval Amy')!.status).toBe('approval');
    expect(byName.get('Triage Tom')!.status).toBe('triage');
    expect(byName.get('Internal Ida')!.status).toBe('awaiting_internal');
    expect(byName.get('External Eva')!.status).toBe('awaiting_external');
    expect(byName.get('Overdue Olga')).toMatchObject({
      status: 'handoff',
      owner: null,
      channel: 'amazon',
      site: 'US',
      store: { id: AUTO.id, name: AUTO.name },
    });
  });

  it('各分段只列该分段的工单，顺序同上；需处理去掉「审批单在审、且已没有未回复来信」的转人工', async () => {
    const expectSegment = async (segment: InboxSegment, statuses: readonly string[]) => {
      const all = await queue(supervisor, { segment: 'all' });
      const expected = all.items.filter((item) => statuses.includes(item.status));
      const got = await queue(supervisor, { segment });
      return { got: names(got), expected: expected.map((item) => item.customer.name) };
    };
    const handoff = await expectSegment('handoff', ['handoff']);
    expect(handoff.got).toEqual(handoff.expected);
    expect(handoff.got).toContain('Waiting Approval');
    const draft = await expectSegment('draft_review', ['draft_review']);
    expect(draft.got).toEqual(['Draft Dana', 'Draft Noa']);
    expect((await expectSegment('approval', ['approval'])).got).toEqual(['Approval Amy']);
    expect((await expectSegment('waiting', [])).got).toEqual([
      'Internal Ida',
      'External Eva',
      'Customer Cal',
      'Customer Cid',
    ]);
    const need = await queue(supervisor);
    // 默认分段为需处理
    expect(need.segment).toBe('needs_action');
    expect(names(need)).toEqual([...SLA_ORDER, 'Handoff New', 'Handoff Old', 'Draft Noa']);
    expect(names(need)).not.toContain('Waiting Approval');
    expect(names(need)).toContain('Approval Again');
  });

  it('各分段计数 = 该分段的条数；导航角标的收件箱数 = 团队队列的需处理（同一口径），随顶栏店铺范围收窄', async () => {
    const expected: Record<InboxSegment, number> = {
      needs_action: 12,
      draft_review: 2,
      handoff: 11,
      approval: 1,
      waiting: 4,
      all: 19,
    };
    for (const segment of inboxSegments) {
      const q = await queue(supervisor, { segment });
      expect(q.counts).toEqual(expected);
      expect(q.items).toHaveLength(expected[segment]);
    }
    expect(await inboxBadge(supervisor)).toBe(expected.needs_action);
    expect(await inboxBadge(agent)).toBe(expected.needs_action);

    // 顶栏只看 AUTO：少了 DIRECT 的 Direct Dora（转人工、需处理）
    const auto = await queue(supervisor, { segment: 'all', store: AUTO.id });
    expect(names(auto)).not.toContain('Direct Dora');
    expect(auto.counts).toEqual({ ...expected, needs_action: 11, handoff: 10, all: 18 });
    expect(await inboxBadge(supervisor, AUTO.id)).toBe(11);
  });

  it('「只看我的」：列表与计数都只算负责人是我的；导航角标不随它', async () => {
    const mine = await queue(agent, { segment: 'all', mine: true });
    expect(mine.mine).toBe(true);
    expect(names(mine)).toEqual(['Early Ed', 'Draft Dana', 'Handoff Old', 'Customer Cal']);
    expect(mine.counts).toEqual({
      needs_action: 3,
      draft_review: 1,
      handoff: 2,
      approval: 0,
      waiting: 1,
      all: 4,
    });
    expect(names(await queue(agent, { mine: true }))).toEqual([
      'Early Ed',
      'Draft Dana',
      'Handoff Old',
    ]);
    // 陈晨的不在李婷的「只看我的」里
    expect(names(mine)).not.toContain('Mid Max');
    expect(await inboxBadge(agent)).toBe(12);
  });

  it('店铺范围：只管 DIRECT 的坐席只看到 DIRECT 的工单；顶栏选范围外的店铺 403', async () => {
    const memberId = await t.addMember({
      name: '只管 Forcome Direct 的坐席',
      dept: 'FSH / 客服部',
      roles: ['agent'],
      allStores: false,
      storeIds: [DIRECT.id],
    });
    const narrow = await t.loginAs({ memberId });
    const all = await queue(narrow, { segment: 'all' });
    expect(names(all)).toEqual(['Direct Dora']);
    expect(all.counts.needs_action).toBe(1);
    expect(await inboxBadge(narrow)).toBe(1);
    expect((await narrow.get(`/api/inbox/queue?store=${AUTO.id}`)).status).toBe(403);
  });

  it('只有能处理工单的角色（坐席、客服主管、售后负责人，10.1「回复…」）能取队列：知识库负责人 403', async () => {
    const owner = await t.loginAs('知识库负责人');
    expect((await owner.get('/api/inbox/queue')).status).toBe(403);
    expect((await owner.get(`/api/inbox/tickets/${tickets.get('Early Ed')!.number}`)).status).toBe(
      403,
    );
  });

  it('中栏工单：P05 的详情 + 工单头的负责人与优先级；范围外的工单 403 并带店铺名（G7），不带工单内容', async () => {
    const res = await agent.get(`/api/inbox/tickets/${tickets.get('Tie Urgent')!.number}`);
    expect(res.status).toBe(200);
    const body = inboxTicketSchema.parse(await res.json());
    // 重复联系次数随合并期待办 14（R-TK-03；转人工原因横幅的数据在 handoff，第 15 张起）
    expect(body.head).toEqual({ owner: null, priority: 'urgent', repeatContactCount: 0 });
    expect(body.ticket.customer.name).toBe('Tie Urgent');
    expect(body.messages).toHaveLength(1);

    const own = inboxTicketSchema.parse(
      await (await agent.get(`/api/inbox/tickets/${tickets.get('Early Ed')!.number}`)).json(),
    );
    expect(own.head.owner).toEqual({ id: liTing.id, name: '李婷' });

    const memberId = await t.addMember({
      name: '只管 Forcome Direct 的坐席乙',
      dept: 'FSH / 客服部',
      roles: ['agent'],
      allStores: false,
      storeIds: [DIRECT.id],
    });
    const narrow = await t.loginAs({ memberId });
    const out = await narrow.get(`/api/inbox/tickets/${tickets.get('Early Ed')!.number}`);
    expect(out.status).toBe(403);
    const error = outOfScopeErrorSchema.parse(await out.json());
    expect(error.store).toEqual({ name: AUTO.name });
    expect((await agent.get('/api/inbox/tickets/T-20260910-9999')).status).toBe(404);
  });
});

describe('收件箱工单：右栏订单卡的卖家后台外链（示例夹具的订单镜像）', () => {
  let t: TestHarness;
  let agent: ApiClient;

  beforeAll(async () => {
    t = await startTestHarness();
    await t.loadFixtures();
    await t.useGmailForFixtureMailboxes();
    // 与 worker 启动时一样：Fake 从示例数据夹具回放来信与订单
    t.clients.replayFixtures(fixture);
    await t.enqueue(syncExchangeRatesJob, {});
    await t.runJobs();
    agent = await t.loginAs('坐席');
    // 回放全部示例来信与订单，全量并发跑、共用库忙时会超过默认的 60 秒
  }, 300_000);

  afterAll(async () => {
    await t.close();
  });

  async function inboxTicketOf(customer: string) {
    const { rows } = await t.runtime.db.execute<{ number: string }>(sql`
      SELECT k.number FROM ticket.ticket k JOIN ticket.customer c ON c.id = k.customer_id
       WHERE c.name = ${customer}`);
    expect(rows).toHaveLength(1);
    const res = await agent.get(`/api/inbox/tickets/${rows[0]!.number}`);
    expect(res.status).toBe(200);
    return inboxTicketSchema.parse(await res.json());
  }

  it('亚马逊（加拿大站）：Seller Central 的 CA 域名 + 订单号；Shopify：myshopify 域名前缀 + 订单全局 ID 的数字末段；没有关联订单为空；进线邮箱的服务商', async () => {
    const oliver = await inboxTicketOf('Oliver Grant');
    expect(oliver.ticket.site).toBe('CA');
    expect(oliver.orderAdminUrl).toBe(
      'https://sellercentral.amazon.ca/orders-v3/order/204-5566778-9900112',
    );
    const olivia = await inboxTicketOf('Olivia Turner');
    expect(olivia.order?.number).toBe('#1063');
    // 来信卡头「Gmail · 进线邮箱 · 时刻」：进线邮箱的服务商
    const shopMailbox = fixture.stores.find((s) => s.key === 'shop-com')!.mailbox;
    expect(olivia.messages[0]!.mailbox).toBe(shopMailbox);
    expect(olivia.mailboxProviders).toEqual({ [shopMailbox]: 'gmail' });
    expect(olivia.orderAdminUrl).toBe('https://admin.shopify.com/store/forcome-com/orders/1063');
    const valeria = await inboxTicketOf('Valeria Ríos');
    expect(valeria.order).toBeNull();
    expect(valeria.orderAdminUrl).toBeNull();
  });
});
