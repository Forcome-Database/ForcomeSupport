import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  copyFileSync,
  mkdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  amazonDomains,
  ticketDetailSchema,
  ticketListSchema,
  type TicketDetail,
  type TicketListItem,
} from '@forcome/contracts';
import { getDemoFixture } from '@forcome/fixtures';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createJobHandlers } from '../src/jobs';
import { MIGRATIONS_FOLDER } from '../src/migrations';
import { handleJob, transaction, type Actor } from '../src/modules/core';
import { onInboundReady } from '../src/modules/ai';
import {
  amazonOrdersClient,
  gmailClient,
  type FakeAmazonOrders,
  type FakeGmail,
  type FakeMailInput,
} from '../src/modules/integration';
import { applyTransition, onInboundReceived } from '../src/modules/ticket';
import type { ApiClient } from './api-client';
import { databaseUrl, TEST_ADMIN_URL } from './database-url';
import { startTestHarness, type TestHarness } from './harness';
import { handOffAsUnknownIntent } from './pipeline-handoff';

/*
 * 工单状态机换代（合并期待办 02；规格 2.5、3.6，PRD 6.1、R-TK-05、AC-TK-03、M-08，规格 1.8「工单 · 等客户、已解决」）：
 * 新来信进分诊中、流水线转人工（Fake 分诊给「不确定」，按无法识别意图，pipeline-handoff.ts）；7 天自动关闭从进入等客户或
 * 已解决的时刻起算；向已合并工单的订单来信改投合并目标；等客户、已解决在正常推进都不发生时由时限扫描兜底关闭；回放的落点；
 * 第一期数据的迁移映射。
 * 迁移表本身（6.1 全表的合法与非法迁移）是纯函数，见 src/modules/ticket/lifecycle.test.ts。
 * 各用例用不同的客户与订单，只断言自己的工单。
 */

const fixture = getDemoFixture();
const AUTO = fixture.stores.find((s) => s.name === 'Forcome Auto')!;
const RELAY_US = amazonDomains.US.relay;
const slug = (buyer: string) => buyer.toLowerCase().replace(/\W+/g, '.');
const relayOf = (buyer: string) => `${slug(buyer)}@${RELAY_US}`;
const iso = (at: string) => new Date(at).toISOString();
const liTing = fixture.members.find((m) => m.name === '李婷')!;
/** 坐席李婷（示例数据）：标记解决、合并、手动关闭还没有接口（第 54、55 张等），直接经迁移表的写入口做 */
const LI_TING: Actor = {
  kind: 'member',
  memberId: liTing.id,
  name: liTing.name,
  roles: ['agent'],
  ip: null,
  source: 'intranet',
};

/** 客户来信（亚马逊买家消息）；给了订单号的写在正文里（同一订单的来信按 R-TK-01 归到同一张工单） */
function letter(buyer: string, n: number, at: string, orderId?: string): FakeMailInput {
  return {
    to: AUTO.mailbox,
    from: { name: buyer, address: relayOf(buyer) },
    subject: 'Question about my order',
    text: orderId ? `Hello from ${buyer}\n\nOrder ID: ${orderId}` : `Hello from ${buyer}`,
    at,
    messageId: `<${slug(buyer)}-${n}@buyer.example>`,
  };
}

/** 店铺邮箱「已发送」里回第 n 封来信的我方回信 */
function reply(buyer: string, n: number, at: string): Parameters<FakeGmail['send']>[0] {
  return {
    from: AUTO.mailbox,
    to: relayOf(buyer),
    subject: 'Re: Question about my order',
    text: `Hi ${buyer}`,
    at,
    headers: { 'In-Reply-To': `<${slug(buyer)}-${n}@buyer.example>` },
  };
}

/** 订单镜像里查不到时归并去平台补拉：先在 Fake 亚马逊放好订单 */
function putOrder(amazon: FakeAmazonOrders, orderId: string): void {
  amazon.put(AUTO.id, {
    orderId,
    createdAt: new Date('2026-07-01T10:00:00+08:00'),
    updatedAt: new Date('2026-07-01T10:00:00+08:00'),
  });
}

async function ticketsOf(client: ApiClient, customer: string): Promise<TicketListItem[]> {
  const res = await client.get('/api/tickets?inbound=90d');
  expect(res.status).toBe(200);
  return ticketListSchema
    .parse(await res.json())
    .tickets.filter((ticket) => ticket.customer.name === customer);
}

async function detailOf(client: ApiClient, number: string): Promise<TicketDetail> {
  const res = await client.get(`/api/tickets/${number}`);
  expect(res.status, await res.clone().text()).toBe(200);
  return ticketDetailSchema.parse(await res.json());
}

async function onlyTicketOf(client: ApiClient, customer: string): Promise<TicketDetail> {
  const tickets = await ticketsOf(client, customer);
  expect(tickets, customer).toHaveLength(1);
  return detailOf(client, tickets[0]!.number);
}

/** 工单的状态变更：事件、来源状态、目标状态、触发方、关闭原因，按写入先后 */
async function statusChanges(t: TestHarness, number: string) {
  const { rows } = await t.runtime.db.execute<{
    event: string;
    from_status: string | null;
    to_status: string;
    trigger: string;
    close_reason: string | null;
  }>(sql`
    SELECT c.event, c.from_status, c.to_status, c.trigger, c.close_reason FROM ticket.status_change c
      JOIN ticket.ticket k ON k.id = c.ticket_id WHERE k.number = ${number} ORDER BY c.id`);
  return rows.map((r) => [r.event, r.from_status, r.to_status, r.trigger, r.close_reason]);
}

/** 工单行上本张新加的列：状态、转人工原因、7 天自动关闭的到期时刻、合并目标 */
async function ticketRow(t: TestHarness, number: string) {
  const { rows } = await t.runtime.db.execute<{
    status: string;
    handoff_reason: string | null;
    status_change_due_at: Date | null;
    merged_into_id: string | null;
  }>(sql`
    SELECT status, handoff_reason, status_change_due_at, merged_into_id FROM ticket.ticket
     WHERE number = ${number}`);
  const row = rows[0]!;
  return {
    status: row.status,
    handoffReason: row.handoff_reason,
    dueAt: row.status_change_due_at ? new Date(row.status_change_due_at).toISOString() : null,
    mergedIntoId: row.merged_into_id,
  };
}

/** 直接经迁移表的写入口对工单发生一个事件（坐席李婷，时刻取手动时钟） */
async function apply(
  t: TestHarness,
  ticketId: string,
  event: Parameters<typeof applyTransition>[2],
  cause?: Parameters<typeof applyTransition>[3]['cause'],
): Promise<void> {
  await transaction(t.runtime, (tx) =>
    applyTransition(tx, ticketId, event, { actor: LI_TING, cause }),
  );
}

describe('新来信进分诊中（流水线没接上：不跑流水线桩，AC-TK-03）', () => {
  let t: TestHarness;
  let gmail: FakeGmail;
  let amazon: FakeAmazonOrders;
  let agent: ApiClient;

  beforeAll(async () => {
    // 掐掉流水线：ticket.inbound_ready 照常发布、扇到 ai.on_inbound_ready，但没有处理者，工单停在分诊中
    t = await startTestHarness({
      jobHandlers: (deps) =>
        createJobHandlers(deps).filter((h) => h.job.name !== onInboundReady.name),
    });
    await t.loadFixtures();
    // 本文件测 Gmail 收信，用到示例的 amz-auto@forcome.com（示例里是 163 企业邮箱，待办 35）
    await t.useGmailForFixtureMailboxes();
    gmail = t.clients.fake(gmailClient);
    amazon = t.clients.fake(amazonOrdersClient);
    await t.runJobs();
  });

  afterAll(async () => {
    await t.close();
  });

  /** 拨钟（一跳可能超过 7 天，会话按 7 天无操作过期，拨完重新登录） */
  async function travel(at: string): Promise<void> {
    t.clock.set(at);
    agent = await t.loginAs('坐席');
  }

  it('新建进分诊中；分诊中识别到我方回复转等客户（6.1 分诊中 · 回复发出）', async () => {
    await travel('2026-08-01T10:01:00+08:00');
    gmail.deliver(letter('Uma Ruiz', 1, '2026-08-01T10:00:00+08:00'));
    await t.runJobs();
    const created = await onlyTicketOf(agent, 'Uma Ruiz');
    expect(created.ticket.status).toBe('triage');
    expect(created.autoClose).toBeNull();
    expect(await statusChanges(t, created.ticket.number)).toEqual([
      ['inbound', null, 'triage', 'system', null],
    ]);
    // 流水线的触发照常发出（第 13 张接手订阅）
    const { rows } = await t.runtime.db.execute<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM pgboss.job WHERE name = ${onInboundReady.name}
        AND data->>'ticketId' = ${created.ticket.id}`);
    expect(rows[0]!.n).toBe(1);

    await travel('2026-08-01T10:31:00+08:00');
    gmail.send(reply('Uma Ruiz', 1, '2026-08-01T10:30:00+08:00'));
    await t.runJobs();
    const replied = await onlyTicketOf(agent, 'Uma Ruiz');
    expect(replied.ticket.status).toBe('awaiting_customer');
    expect(replied.autoClose).toEqual({
      at: iso('2026-08-08T10:30:00+08:00'),
      reason: 'customer_no_reply',
    });
  });

  it('AC-TK-03：工单关闭 20 天，同一订单来信 → 原工单重开，状态分诊中', async () => {
    const orderId = '113-4400001-0000001';
    putOrder(amazon, orderId);
    await travel('2026-08-02T10:01:00+08:00');
    gmail.deliver(letter('Vic Hale', 1, '2026-08-02T10:00:00+08:00', orderId));
    await t.runJobs();
    gmail.send(reply('Vic Hale', 1, '2026-08-02T10:30:00+08:00'));
    await travel('2026-08-02T10:31:00+08:00');
    await t.runJobs();
    // 等客户 7 天无来信 → 已关闭（08-09 10:30）
    await travel('2026-08-09T10:30:00+08:00');
    await t.scanTimeLimits();
    const closed = await onlyTicketOf(agent, 'Vic Hale');
    expect(closed.ticket).toMatchObject({ status: 'closed', closeReason: 'customer_no_reply' });

    // 关闭 20 天后同一订单来信
    await travel('2026-08-29T10:31:00+08:00');
    gmail.deliver(letter('Vic Hale', 2, '2026-08-29T10:30:00+08:00', orderId));
    await t.runJobs();
    const reopened = await onlyTicketOf(agent, 'Vic Hale');
    expect(reopened.ticket).toMatchObject({
      number: closed.ticket.number,
      status: 'triage',
      closeReason: null,
    });
    expect((await statusChanges(t, reopened.ticket.number)).at(-1)).toEqual([
      'inbound_reopen',
      'closed',
      'triage',
      'system',
      null,
    ]);
    expect(reopened.statusFlow.at(-1)).toMatchObject({
      event: 'inbound_reopen',
      at: iso('2026-08-29T10:30:00+08:00'),
    });
  });
});

describe('流水线桩与 7 天自动关闭（R-TK-05，手动时钟）', () => {
  let t: TestHarness;
  let gmail: FakeGmail;
  let agent: ApiClient;

  beforeAll(async () => {
    t = await startTestHarness();
    await t.loadFixtures();
    // 本文件测 Gmail 收信，用到示例的 amz-auto@forcome.com（示例里是 163 企业邮箱，待办 35）
    await t.useGmailForFixtureMailboxes();
    gmail = t.clients.fake(gmailClient);
    handOffAsUnknownIntent(t);
    await t.runJobs();
  });

  afterAll(async () => {
    await t.close();
  });

  async function travel(at: string): Promise<void> {
    t.clock.set(at);
    agent = await t.loginAs('坐席');
  }

  async function scanAt(at: string): Promise<void> {
    await travel(at);
    await t.scanTimeLimits();
  }

  it('流水线：新来信进分诊中，分诊判不出意图转人工（intent_unknown）；两步的时刻都取来信的时间', async () => {
    await travel('2026-09-01T10:05:00+08:00');
    gmail.deliver(letter('Wes Holt', 1, '2026-09-01T10:00:00+08:00'));
    await t.runJobs();
    const detail = await onlyTicketOf(agent, 'Wes Holt');
    expect(detail.ticket.status).toBe('handoff');
    expect(await ticketRow(t, detail.ticket.number)).toMatchObject({
      status: 'handoff',
      handoffReason: 'intent_unknown',
      dueAt: null,
    });
    expect(detail.statusFlow.map((s) => [s.event, s.from, s.to, s.at, s.actorName])).toEqual([
      ['inbound', null, 'triage', iso('2026-09-01T10:00:00+08:00'), '系统'],
      ['triage_handoff', 'triage', 'handoff', iso('2026-09-01T10:00:00+08:00'), '系统'],
    ]);
    // 转人工在人手上，不自动关闭
    expect(detail.autoClose).toBeNull();
  });

  it('流水线桩：来信与回复同一批同步（桩还没跑就识别到了回复）→ 分诊中直接转等客户，桩的任务过时、不做事', async () => {
    await travel('2026-09-01T12:05:00+08:00');
    gmail.deliver(letter('Xia Long', 1, '2026-09-01T11:00:00+08:00'));
    gmail.send(reply('Xia Long', 1, '2026-09-01T11:30:00+08:00'));
    await t.runJobs();
    const detail = await onlyTicketOf(agent, 'Xia Long');
    expect(detail.ticket.status).toBe('awaiting_customer');
    expect(await statusChanges(t, detail.ticket.number)).toEqual([
      ['inbound', null, 'triage', 'system', null],
      ['reply_detected', 'triage', 'awaiting_customer', 'system', null],
    ]);
  });

  it('R-TK-05：等客户 7 天从进入时刻起算；期间客户来信离开等客户，计时取消，再次进入重新起算', async () => {
    await travel('2026-09-02T10:01:00+08:00');
    gmail.deliver(letter('Yan Ross', 1, '2026-09-02T10:00:00+08:00'));
    await t.runJobs();
    await travel('2026-09-02T11:01:00+08:00');
    gmail.send(reply('Yan Ross', 1, '2026-09-02T11:00:00+08:00'));
    await t.runJobs();
    const first = await onlyTicketOf(agent, 'Yan Ross');
    expect(first.ticket.status).toBe('awaiting_customer');
    expect(first.autoClose?.at).toBe(iso('2026-09-09T11:00:00+08:00'));

    // 09-04 客户又来信：离开等客户，计时取消
    await travel('2026-09-04T10:01:00+08:00');
    gmail.deliver(letter('Yan Ross', 2, '2026-09-04T10:00:00+08:00'));
    await t.runJobs();
    const back = await onlyTicketOf(agent, 'Yan Ross');
    expect(back.ticket.status).toBe('handoff');
    expect(back.autoClose).toBeNull();
    expect((await ticketRow(t, back.ticket.number)).dueAt).toBeNull();

    // 09-05 15:00 再回复：重新进入等客户，从这一刻起算
    await travel('2026-09-05T15:01:00+08:00');
    gmail.send(reply('Yan Ross', 2, '2026-09-05T15:00:00+08:00'));
    await t.runJobs();
    expect((await onlyTicketOf(agent, 'Yan Ross')).autoClose?.at).toBe(
      iso('2026-09-12T15:00:00+08:00'),
    );

    // 第一次进入的 7 天（09-09 11:00）与最近来信的 7 天（09-11 10:00）都不关；满 7 × 24 小时才关
    await scanAt('2026-09-09T11:00:00+08:00');
    expect((await onlyTicketOf(agent, 'Yan Ross')).ticket.status).toBe('awaiting_customer');
    await scanAt('2026-09-12T14:59:00+08:00');
    expect((await onlyTicketOf(agent, 'Yan Ross')).ticket.status).toBe('awaiting_customer');
    await scanAt('2026-09-12T15:00:00+08:00');
    const closed = await onlyTicketOf(agent, 'Yan Ross');
    expect(closed.ticket).toMatchObject({ status: 'closed', closeReason: 'customer_no_reply' });
    expect(closed.statusFlow.at(-1)).toMatchObject({
      event: 'idle_7_days',
      at: iso('2026-09-12T15:00:00+08:00'),
    });
  });

  it('R-TK-05：已解决从进入时刻起算；撤销标记解决回到之前的状态、计时取消（转人工原因原样有效）', async () => {
    await travel('2026-09-03T10:01:00+08:00');
    gmail.deliver(letter('Zoe Park', 1, '2026-09-03T10:00:00+08:00'));
    await t.runJobs();
    const { ticket } = await onlyTicketOf(agent, 'Zoe Park');

    await travel('2026-09-03T12:00:00+08:00');
    await apply(t, ticket.id, 'mark_resolved');
    expect(await ticketRow(t, ticket.number)).toMatchObject({
      status: 'resolved',
      dueAt: iso('2026-09-10T12:00:00+08:00'),
    });
    await apply(t, ticket.id, 'undo_mark_resolved');
    expect(await ticketRow(t, ticket.number)).toEqual({
      status: 'handoff',
      handoffReason: 'intent_unknown',
      dueAt: null,
      mergedIntoId: null,
    });

    // 再标记解决：从这一刻重新起算
    await travel('2026-09-03T13:00:00+08:00');
    await apply(t, ticket.id, 'mark_resolved');
    await scanAt('2026-09-10T12:59:00+08:00');
    expect((await onlyTicketOf(agent, 'Zoe Park')).ticket.status).toBe('resolved');
    await scanAt('2026-09-10T13:00:00+08:00');
    expect((await onlyTicketOf(agent, 'Zoe Park')).ticket).toMatchObject({
      status: 'closed',
      closeReason: 'resolved_no_inbound',
    });
  });

  it('R-TK-05：等客户上标记解决又撤销 → 回到等客户，到期时刻沿用原来进入等客户的时刻（不因撤销重新起算）', async () => {
    await travel('2026-09-04T09:01:00+08:00');
    gmail.deliver(letter('Ada Moss', 1, '2026-09-04T09:00:00+08:00'));
    await t.runJobs();
    await travel('2026-09-04T09:31:00+08:00');
    gmail.send(reply('Ada Moss', 1, '2026-09-04T09:30:00+08:00'));
    await t.runJobs();
    const { ticket } = await onlyTicketOf(agent, 'Ada Moss');
    expect((await ticketRow(t, ticket.number)).dueAt).toBe(iso('2026-09-11T09:30:00+08:00'));

    await travel('2026-09-06T10:00:00+08:00');
    await apply(t, ticket.id, 'mark_resolved');
    expect((await ticketRow(t, ticket.number)).dueAt).toBe(iso('2026-09-13T10:00:00+08:00'));
    await apply(t, ticket.id, 'undo_mark_resolved');
    expect(await ticketRow(t, ticket.number)).toMatchObject({
      status: 'awaiting_customer',
      dueAt: iso('2026-09-11T09:30:00+08:00'),
    });
  });
});

describe('已合并终态：向已合并工单的订单来信改投合并目标（M-08）', () => {
  let t: TestHarness;
  let gmail: FakeGmail;
  let amazon: FakeAmazonOrders;
  let agent: ApiClient;

  beforeAll(async () => {
    t = await startTestHarness();
    await t.loadFixtures();
    // 本文件测 Gmail 收信，用到示例的 amz-auto@forcome.com（示例里是 163 企业邮箱，待办 35）
    await t.useGmailForFixtureMailboxes();
    gmail = t.clients.fake(gmailClient);
    amazon = t.clients.fake(amazonOrdersClient);
    handOffAsUnknownIntent(t);
    await t.runJobs();
    agent = await t.loginAs('坐席');
  });

  afterAll(async () => {
    await t.close();
  });

  /** 一位客户就一笔订单来信，建一张转人工工单 */
  async function ticketFor(buyer: string, orderId: string, at: string): Promise<TicketDetail> {
    putOrder(amazon, orderId);
    gmail.deliver(letter(buyer, 1, at, orderId));
    await t.runJobs();
    return onlyTicketOf(agent, buyer);
  }

  it('合并后被并工单为已合并、记下合并目标；之后向它的订单来信，归到合并目标（主工单按客户又来信迁移）', async () => {
    t.clock.set('2026-09-11T09:00:00+08:00');
    const merged = await ticketFor('Bea Ford', '113-5500001-0000001', '2026-09-11T08:00:00+08:00');
    const target = await ticketFor('Cy Ford', '113-5500002-0000002', '2026-09-11T08:30:00+08:00');
    await apply(t, merged.ticket.id, 'merge', { mergedInto: target.ticket.id });
    expect(await ticketRow(t, merged.ticket.number)).toMatchObject({
      status: 'merged',
      mergedIntoId: target.ticket.id,
    });

    t.clock.set('2026-09-11T10:01:00+08:00');
    gmail.deliver(letter('Bea Ford', 2, '2026-09-11T10:00:00+08:00', '113-5500001-0000001'));
    await t.runJobs();
    // 被并工单不再收信，也不新建
    const [bea] = await ticketsOf(agent, 'Bea Ford');
    expect(bea).toMatchObject({ number: merged.ticket.number, status: 'merged' });
    expect((await detailOf(agent, merged.ticket.number)).messages).toHaveLength(1);
    const main = await detailOf(agent, target.ticket.number);
    expect(main.messages.map((m) => [m.from.name, m.arrivedAt])).toEqual([
      ['Cy Ford', iso('2026-09-11T08:30:00+08:00')],
      ['Bea Ford', iso('2026-09-11T10:00:00+08:00')],
    ]);
    expect((await statusChanges(t, target.ticket.number)).slice(-2)).toEqual([
      ['inbound', 'handoff', 'triage', 'system', null],
      ['triage_handoff', 'triage', 'handoff', 'system', null],
    ]);
  });

  it('合并链（A 并入 B、B 又并入 C）：一路改投到最终的主工单', async () => {
    t.clock.set('2026-09-11T11:00:00+08:00');
    const a = await ticketFor('Dee Lane', '113-5500003-0000003', '2026-09-11T10:10:00+08:00');
    const b = await ticketFor('Eli Lane', '113-5500004-0000004', '2026-09-11T10:20:00+08:00');
    const c = await ticketFor('Fin Lane', '113-5500005-0000005', '2026-09-11T10:30:00+08:00');
    await apply(t, a.ticket.id, 'merge', { mergedInto: b.ticket.id });
    await apply(t, b.ticket.id, 'merge', { mergedInto: c.ticket.id });

    t.clock.set('2026-09-11T11:31:00+08:00');
    gmail.deliver(letter('Dee Lane', 2, '2026-09-11T11:30:00+08:00', '113-5500003-0000003'));
    await t.runJobs();
    expect((await detailOf(agent, a.ticket.number)).messages).toHaveLength(1);
    expect((await detailOf(agent, b.ticket.number)).messages).toHaveLength(1);
    expect((await detailOf(agent, c.ticket.number)).messages.map((m) => m.from.name)).toEqual([
      'Fin Lane',
      'Dee Lane',
    ]);
  });

  it('合并目标已关闭（30 天内）：按 R-TK-01 重开主工单，不新建', async () => {
    t.clock.set('2026-09-12T09:00:00+08:00');
    const merged = await ticketFor('Gia Holt', '113-5500006-0000006', '2026-09-12T08:00:00+08:00');
    const target = await ticketFor('Hal Holt', '113-5500007-0000007', '2026-09-12T08:30:00+08:00');
    await apply(t, merged.ticket.id, 'merge', { mergedInto: target.ticket.id });
    await apply(t, target.ticket.id, 'close');
    expect((await ticketRow(t, target.ticket.number)).status).toBe('closed');

    t.clock.set('2026-09-20T10:01:00+08:00');
    agent = await t.loginAs('坐席');
    gmail.deliver(letter('Gia Holt', 2, '2026-09-20T10:00:00+08:00', '113-5500006-0000006'));
    await t.runJobs();
    expect(await ticketsOf(agent, 'Gia Holt')).toHaveLength(1);
    expect((await statusChanges(t, target.ticket.number)).slice(-3)).toEqual([
      ['close', 'handoff', 'closed', 'member', 'manual'],
      ['inbound_reopen', 'closed', 'triage', 'system', null],
      ['triage_handoff', 'triage', 'handoff', 'system', null],
    ]);
  });
});

describe('1.8「工单 · 等客户、已解决」：正常推进都不发生时由时限扫描兜底关闭', () => {
  let t: TestHarness;
  let gmail: FakeGmail;
  let agent: ApiClient;
  /** 打开后「来信已接收」的处理者一直抛错（模拟归并任务故障），重试用尽 */
  let mergeBroken = false;

  beforeAll(async () => {
    t = await startTestHarness({
      jobHandlers: (deps) =>
        createJobHandlers(deps).map((handler) =>
          handler.job.name === onInboundReceived.name
            ? handleJob(onInboundReceived, async (payload, context) => {
                if (mergeBroken) throw new Error('归并故障（测试注入）');
                await handler.handle(payload, context);
              })
            : handler,
        ),
    });
    await t.loadFixtures();
    // 本文件测 Gmail 收信，用到示例的 amz-auto@forcome.com（示例里是 163 企业邮箱，待办 35）
    await t.useGmailForFixtureMailboxes();
    gmail = t.clients.fake(gmailClient);
    handOffAsUnknownIntent(t);
    await t.runJobs();
  });

  afterAll(async () => {
    await t.close();
  });

  async function travel(at: string): Promise<void> {
    t.clock.set(at);
    agent = await t.loginAs('坐席');
  }

  /** 来信、30 分钟后回复：等客户，到期 = 回复 + 7 天 */
  async function awaitingCustomer(buyer: string, at: string): Promise<TicketDetail> {
    await travel(at);
    gmail.deliver(letter(buyer, 1, at));
    await t.runJobs();
    const replied = new Date(Date.parse(at) + 30 * 60_000).toISOString();
    t.clock.set(replied);
    gmail.send(reply(buyer, 1, replied));
    await t.runJobs();
    const detail = await onlyTicketOf(agent, buyer);
    expect(detail.ticket.status).toBe('awaiting_customer');
    return detail;
  }

  it('等客户：客户不再来信、也没有人操作（没有任何推进事件）→ 扫描在进入等客户满 7 天时关闭（客户未回复）', async () => {
    const { ticket } = await awaitingCustomer('Ivy Shaw', '2026-09-01T10:00:00+08:00');
    await travel('2026-09-08T10:29:00+08:00');
    await t.scanTimeLimits();
    expect((await onlyTicketOf(agent, 'Ivy Shaw')).ticket.status).toBe('awaiting_customer');
    await travel('2026-09-08T10:30:00+08:00');
    await t.scanTimeLimits();
    expect(await statusChanges(t, ticket.number)).toEqual([
      ['inbound', null, 'triage', 'system', null],
      ['triage_handoff', 'triage', 'handoff', 'system', null],
      ['reply_detected', 'handoff', 'awaiting_customer', 'system', null],
      ['idle_7_days', 'awaiting_customer', 'closed', 'system', 'customer_no_reply'],
    ]);
  });

  it('已解决：标记无需回复后没有新来信 → 扫描在进入已解决满 7 天时关闭（已解决后无来信）', async () => {
    await travel('2026-09-02T10:01:00+08:00');
    gmail.deliver(letter('Jay Shaw', 1, '2026-09-02T10:00:00+08:00'));
    await t.runJobs();
    const detail = await onlyTicketOf(agent, 'Jay Shaw');
    await travel('2026-09-02T10:10:00+08:00');
    const res = await agent.post(
      `/api/tickets/${detail.ticket.number}/messages/${detail.messages[0]!.id}/no-reply`,
      {},
    );
    expect(res.status, await res.clone().text()).toBe(200);
    expect((await onlyTicketOf(agent, 'Jay Shaw')).autoClose).toEqual({
      at: iso('2026-09-09T10:10:00+08:00'),
      reason: 'resolved_no_inbound',
    });
    await travel('2026-09-09T10:10:00+08:00');
    await t.scanTimeLimits();
    expect((await onlyTicketOf(agent, 'Jay Shaw')).ticket).toMatchObject({
      status: 'closed',
      closeReason: 'resolved_no_inbound',
    });
  });

  it('等客户：到期前客户来信，但归并任务一直抛错直到重试用尽 → 入库满 1 小时后扫描不再等它，照常关闭', async () => {
    const { ticket } = await awaitingCustomer('Kay Shaw', '2026-09-03T10:00:00+08:00');
    // 到期 09-10 10:30；到期前 09:00 客户来信，10:35 同步入库时归并开始失败
    mergeBroken = true;
    gmail.deliver(letter('Kay Shaw', 2, '2026-09-10T09:00:00+08:00'));
    await travel('2026-09-10T10:35:00+08:00');
    await t.scanTimeLimits({ allowFailures: true });
    expect((await onlyTicketOf(agent, 'Kay Shaw')).ticket.status).toBe('awaiting_customer');
    // 重试到用尽（retryLimit 5：共 6 次）
    for (let i = 0; i < 10; i += 1) {
      const report = await t.runJobs({ allowFailures: true });
      if (report.completed.length + report.failed.length === 0) break;
    }
    const { rows } = await t.runtime.db.execute<{ state: string; retry_count: number }>(sql`
      SELECT state, retry_count FROM pgboss.job WHERE name = ${onInboundReceived.name}
       ORDER BY created_on DESC LIMIT 1`);
    expect(rows[0]).toEqual({ state: 'failed', retry_count: 5 });

    await travel('2026-09-10T11:34:00+08:00');
    await t.scanTimeLimits();
    expect((await onlyTicketOf(agent, 'Kay Shaw')).ticket.status).toBe('awaiting_customer');
    await travel('2026-09-10T11:35:00+08:00');
    await t.scanTimeLimits();
    expect((await statusChanges(t, ticket.number)).at(-1)).toEqual([
      'idle_7_days',
      'awaiting_customer',
      'closed',
      'system',
      'customer_no_reply',
    ]);
    mergeBroken = false;
  });
});

describe('回放的落点（PRD 14、6.1 回放行；回放期间不跑流水线）', () => {
  let t: TestHarness;
  let gmail: FakeGmail;
  let agent: ApiClient;

  beforeAll(async () => {
    // 此刻 2026-09-11 10:20（北京时间）上线切换：T0 取此刻
    t = await startTestHarness();
    await t.loadFixtures();
    // 本文件测 Gmail 收信，用到示例的 amz-auto@forcome.com（示例里是 163 企业邮箱，待办 35）
    await t.useGmailForFixtureMailboxes();
    gmail = t.clients.fake(gmailClient);
    // 回复在 T0 前 7 天内：T0 时仍是等客户
    gmail.deliver(letter('Lia Gray', 1, '2026-09-08T10:00:00+08:00'));
    gmail.send(reply('Lia Gray', 1, '2026-09-08T12:00:00+08:00'));
    // 回复在 T0 前 7 天以外：回放里 7 天关闭
    gmail.deliver(letter('Mo Gray', 1, '2026-08-20T10:00:00+08:00'));
    gmail.send(reply('Mo Gray', 1, '2026-08-20T12:00:00+08:00'));
    // 没回复：转人工 · 上线前来信
    gmail.deliver(letter('Ned Gray', 1, '2026-09-10T10:00:00+08:00'));
    const output = await t.runMailReplay(['--confirm']);
    expect(output.exitCode, output.stderr).toBe(0);
    agent = await t.loginAs('坐席');
  });

  afterAll(async () => {
    await t.close();
  });

  it('T0 时仍未回复的来信落转人工 · 上线前来信（pre_launch）', async () => {
    const { ticket } = await onlyTicketOf(agent, 'Ned Gray');
    expect(await ticketRow(t, ticket.number)).toMatchObject({
      status: 'handoff',
      handoffReason: 'pre_launch',
      dueAt: null,
    });
    expect(await statusChanges(t, ticket.number)).toEqual([
      ['replay_inbound', null, 'handoff', 'system', null],
    ]);
  });

  it('落等客户：回复在 T0 前 7 天内，到期 = 回复 + 7 天（回放时钟）；T0 之后由实时扫描照常关闭', async () => {
    const detail = await onlyTicketOf(agent, 'Lia Gray');
    expect(detail.ticket.status).toBe('awaiting_customer');
    expect(detail.autoClose).toEqual({
      at: iso('2026-09-15T12:00:00+08:00'),
      reason: 'customer_no_reply',
    });
    expect(await statusChanges(t, detail.ticket.number)).toEqual([
      ['replay_inbound', null, 'handoff', 'system', null],
      ['replay_reply_detected', 'handoff', 'awaiting_customer', 'system', null],
    ]);
    t.clock.set('2026-09-15T12:00:00+08:00');
    await t.scanTimeLimits();
    expect((await statusChanges(t, detail.ticket.number)).at(-1)).toEqual([
      'idle_7_days',
      'awaiting_customer',
      'closed',
      'system',
      'customer_no_reply',
    ]);
  });

  it('落已关闭：回复后 7 天无来信，回放按邮件时间关闭', async () => {
    const detail = await detailOf(
      await t.loginAs('坐席'),
      (await ticketsOf(await t.loginAs('坐席'), 'Mo Gray'))[0]!.number,
    );
    expect(detail.ticket).toMatchObject({ status: 'closed', closeReason: 'customer_no_reply' });
    expect(detail.statusFlow.at(-1)).toMatchObject({
      event: 'idle_7_days',
      at: iso('2026-08-27T12:00:00+08:00'),
    });
  });

  it('回放期间不发 ticket.inbound_ready（不跑流水线），回放落点里没有分诊中', async () => {
    const { rows } = await t.runtime.db.execute<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM pgboss.job WHERE name = ${onInboundReady.name}`);
    expect(rows[0]!.n).toBe(0);
    const { rows: triage } = await t.runtime.db.execute<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM ticket.status_change WHERE to_status = 'triage'`);
    expect(triage[0]!.n).toBe(0);
  });
});

describe('第一期数据迁移映射（迁移 0042–0044，验收附映射表）', () => {
  const name = `ticket_states_migration_${Date.now().toString(36)}`;
  let pool: pg.Pool;

  /** 只含到 0039 的迁移目录（第一期最后一个迁移）：drizzle 按日志登记的条目执行 */
  function foldersUpTo(lastIdx: number): string {
    const dir = mkdtempSync(path.join(tmpdir(), 'ticket-states-migrations-'));
    mkdirSync(path.join(dir, 'meta'));
    const journal = JSON.parse(
      readFileSync(path.join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8'),
    ) as { entries: { idx: number; tag: string }[] };
    const entries = journal.entries.filter((e) => e.idx <= lastIdx);
    writeFileSync(path.join(dir, 'meta', '_journal.json'), JSON.stringify({ ...journal, entries }));
    for (const file of readdirSync(MIGRATIONS_FOLDER)) {
      if (entries.some((e) => `${e.tag}.sql` === file)) {
        copyFileSync(path.join(MIGRATIONS_FOLDER, file), path.join(dir, file));
      }
    }
    return dir;
  }

  async function query<T extends pg.QueryResultRow>(text: string): Promise<T[]> {
    return (await pool.query<T>(text)).rows;
  }

  beforeAll(async () => {
    const admin = new pg.Client({ connectionString: TEST_ADMIN_URL });
    await admin.connect();
    await admin.query(`CREATE DATABASE "${name}"`);
    await admin.end();
    pool = new pg.Pool({ connectionString: databaseUrl(name), max: 2 });
    await migrate(drizzle(pool), { migrationsFolder: foldersUpTo(39) });

    // 第一期的数据：五张工单（待回复、14 天关闭、等客户、标记无需回复后已解决、7 天关闭）
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const store = '01900000-0000-7000-8000-000000000001';
      const {
        rows: [customer],
      } = await client.query<{ id: string }>(
        `INSERT INTO ticket.customer (name, created_at) VALUES ('一期客户', now()) RETURNING id`,
      );
      const ticket = async (
        number: string,
        status: string,
        closeReason: string | null,
        changes: [string, string | null, string, string | null, string | null][],
        marks: [string, string | null][] = [],
      ) => {
        const {
          rows: [row],
        } = await client.query<{ id: string }>(
          `INSERT INTO ticket.ticket (number, store_id, channel, site, source, customer_id, subject, status, close_reason,
             first_inbound_at, last_inbound_at, created_at, updated_at)
           VALUES ($1, $2, 'email', 'US', 'customer', $3, '一期工单', $4, $5,
             '2026-08-01T02:00:00Z', '2026-08-01T02:00:00Z', '2026-08-01T02:00:00Z', '2026-08-01T02:00:00Z')
           RETURNING id`,
          [number, store, customer!.id, status, closeReason],
        );
        await client.query(
          `INSERT INTO ticket.ticket_message (ticket_id, channel_message_id, direction, received_at, created_at)
           VALUES ($1, gen_random_uuid(), 'inbound', '2026-08-01T02:00:00Z', '2026-08-01T02:05:00Z')`,
          [row!.id],
        );
        for (const [i, [event, from, to, reason, due]] of changes.entries()) {
          await client.query(
            `INSERT INTO ticket.status_change (ticket_id, from_status, to_status, event, trigger, actor_name,
               close_reason, occurred_at, due_at)
             VALUES ($1, $2, $3, $4, 'system', '系统', $5, $6, $7)`,
            [row!.id, from, to, event, reason, new Date(Date.UTC(2026, 7, 1 + i * 15, 2)), due],
          );
        }
        for (const [action, to] of marks) {
          await client.query(
            `INSERT INTO ticket.no_reply_event (ticket_id, channel_message_id, action, actor_id, actor_name, to_status, occurred_at)
             VALUES ($1, gen_random_uuid(), $2, gen_random_uuid(), '李婷', $3, now())`,
            [row!.id, action, to],
          );
        }
      };
      await ticket('T-20260801-0001', 'awaiting_reply', null, [
        ['inbound', null, 'awaiting_reply', null, null],
      ]);
      await ticket('T-20260801-0002', 'closed', 'reply_not_detected', [
        ['inbound', null, 'awaiting_reply', null, null],
        ['idle_14_days', 'awaiting_reply', 'closed', 'reply_not_detected', '2026-08-15T02:00:00Z'],
      ]);
      await ticket('T-20260801-0003', 'awaiting_customer', null, [
        ['inbound', null, 'awaiting_reply', null, null],
        ['reply_detected', 'awaiting_reply', 'awaiting_customer', null, null],
      ]);
      await ticket(
        'T-20260801-0004',
        'resolved',
        null,
        [
          ['inbound', null, 'awaiting_reply', null, null],
          ['all_marked_no_reply', 'awaiting_reply', 'resolved', null, null],
          ['undo_mark_no_reply', 'resolved', 'awaiting_reply', null, null],
          ['all_marked_no_reply', 'awaiting_reply', 'resolved', null, null],
        ],
        [
          ['mark', 'resolved'],
          ['undo', 'awaiting_reply'],
          ['mark', 'resolved'],
        ],
      );
      await ticket('T-20260801-0005', 'closed', 'customer_no_reply', [
        ['inbound', null, 'awaiting_reply', null, null],
        ['reply_detected', 'awaiting_reply', 'awaiting_customer', null, null],
        ['idle_7_days', 'awaiting_customer', 'closed', 'customer_no_reply', '2026-08-31T02:00:00Z'],
      ]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

    // 接着执行本张的迁移
    await migrate(drizzle(pool), { migrationsFolder: MIGRATIONS_FOLDER });
  }, 300_000);

  afterAll(async () => {
    await pool?.end();
    const admin = new pg.Client({ connectionString: TEST_ADMIN_URL });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await admin.end();
  });

  it('工单：待回复 → 转人工（0043 记流水线桩，0065 删桩时改成过渡的 triage_result，0067 删过渡原因时改成上线前来信 pre_launch）；14 天关闭 → 客户未回复；等客户、已解决补上 7 天到期时刻；其余不变', async () => {
    const tickets = await query<{
      number: string;
      status: string;
      close_reason: string | null;
      handoff_reason: string | null;
      has_due: boolean;
    }>(`SELECT number, status, close_reason, handoff_reason, status_change_due_at IS NOT NULL AS has_due
          FROM ticket.ticket ORDER BY number`);
    expect(tickets).toEqual([
      {
        number: 'T-20260801-0001',
        status: 'handoff',
        close_reason: null,
        handoff_reason: 'pre_launch',
        has_due: false,
      },
      {
        number: 'T-20260801-0002',
        status: 'closed',
        close_reason: 'customer_no_reply',
        handoff_reason: null,
        has_due: false,
      },
      {
        number: 'T-20260801-0003',
        status: 'awaiting_customer',
        close_reason: null,
        handoff_reason: null,
        has_due: true,
      },
      {
        number: 'T-20260801-0004',
        status: 'resolved',
        close_reason: null,
        handoff_reason: null,
        has_due: true,
      },
      {
        number: 'T-20260801-0005',
        status: 'closed',
        close_reason: 'customer_no_reply',
        handoff_reason: null,
        has_due: false,
      },
    ]);
  });

  it('状态变更记录与事件行：待回复一律改为转人工，idle_14_days 改为 idle_7_days（保留到期时刻）；关闭原因同工单', async () => {
    const changes = await query<{
      number: string;
      event: string;
      from_status: string | null;
      to_status: string;
      close_reason: string | null;
      due_at: Date | null;
    }>(`SELECT k.number, c.event, c.from_status, c.to_status, c.close_reason, c.due_at
          FROM ticket.status_change c JOIN ticket.ticket k ON k.id = c.ticket_id ORDER BY k.number, c.id`);
    expect(
      changes.map((c) => [c.number, c.event, c.from_status, c.to_status, c.close_reason]),
    ).toEqual([
      ['T-20260801-0001', 'inbound', null, 'handoff', null],
      ['T-20260801-0002', 'inbound', null, 'handoff', null],
      ['T-20260801-0002', 'idle_7_days', 'handoff', 'closed', 'customer_no_reply'],
      ['T-20260801-0003', 'inbound', null, 'handoff', null],
      ['T-20260801-0003', 'reply_detected', 'handoff', 'awaiting_customer', null],
      ['T-20260801-0004', 'inbound', null, 'handoff', null],
      ['T-20260801-0004', 'all_marked_no_reply', 'handoff', 'resolved', null],
      ['T-20260801-0004', 'undo_mark_no_reply', 'resolved', 'handoff', null],
      ['T-20260801-0004', 'all_marked_no_reply', 'handoff', 'resolved', null],
      ['T-20260801-0005', 'inbound', null, 'handoff', null],
      ['T-20260801-0005', 'reply_detected', 'handoff', 'awaiting_customer', null],
      ['T-20260801-0005', 'idle_7_days', 'awaiting_customer', 'closed', 'customer_no_reply'],
    ]);
    expect(
      changes.filter((c) => c.due_at).map((c) => [c.number, new Date(c.due_at!).toISOString()]),
    ).toEqual([
      ['T-20260801-0002', '2026-08-15T02:00:00.000Z'],
      ['T-20260801-0005', '2026-08-31T02:00:00.000Z'],
    ]);
    const marks = await query<{ action: string; to_status: string | null }>(
      `SELECT action, to_status FROM ticket.no_reply_event ORDER BY id`,
    );
    expect(marks).toEqual([
      { action: 'mark', to_status: 'resolved' },
      { action: 'undo', to_status: 'handoff' },
      { action: 'mark', to_status: 'resolved' },
    ]);
  });

  it('消息的归入时刻按入库时刻回填', async () => {
    const rows = await query<{ same: boolean }>(
      `SELECT attached_at = created_at AS same FROM ticket.ticket_message`,
    );
    expect(rows).toHaveLength(5);
    expect(rows.every((r) => r.same)).toBe(true);
  });
});
