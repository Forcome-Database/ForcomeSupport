import {
  inboxQueueSchema,
  inboxTicketSchema,
  markResolvedResultSchema,
  notificationListSchema,
  ownerCandidatesSchema,
  ownerChangeMessages,
  ownerChangeResultSchema,
  replyCheckResultSchema,
  ticketDetailSchema,
  ticketUndoMessages,
  type InboxTicket,
  type ReplySendRequest,
  type TicketWaitingOn,
} from '@forcome/contracts';
import { getDemoFixture } from '@forcome/fixtures';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import nodemailer from 'nodemailer';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createJobHandlers, eventRegistry } from '../src/jobs';
import { devFakeMailJob } from '../src/modules/channel';
import {
  CHANGE_CHANNEL,
  createEventRegistry,
  handleJob,
  subscribe,
  transaction,
  type JobDefinition,
} from '../src/modules/core';
import {
  gmailClient,
  modelClient,
  type FakeGmail,
  type FakeMailInput,
  type FakeModelResponder,
  type FakeModels,
} from '../src/modules/integration';
import { trackingUpdatedEvent } from '../src/modules/order';
import {
  excludeFromRepeatContact,
  getRepeatContactCount,
  onTrackingUpdated,
  ticketStatusChangedEvent,
  ticketTimeLimitsJob,
} from '../src/modules/ticket';
import type { ApiClient } from './api-client';
import { startTestHarness, type TestHarness } from './harness';
import { handOffAsUnknownIntent } from './pipeline-handoff';

/*
 * 工单操作（合并期待办 14；规格 3.6「认领与改派、等外部、标记解决、回复已发出」、1.3、1.8；PRD R-TK-03、R-SL-09、AC-TK-01、
 * AC-TK-15、AC-TK-33，P01 操作表与「更多」菜单、I22–I24）：
 * - 每封我方回复带回复类型（手写回复由坐席发送时选，默认结论性回复）；客户来信归入工单的同一事务里判重复联系：它之前我方最近一封回复是
 *   结论性回复就计一次，逐封计；排查步骤、索要信息、进展回复与没有回复类型的系统外回复不计；
 * - 发送时勾选「发送后转『等外部』」写在等谁，回复真正发出后工单转等外部；之后每满 3 个工作日站内提醒负责人（没有负责人提醒客服主管），
 *   不自动关闭（1.8「工单 · 等外部」的兜底就是这个扫描）；
 * - 认领、改派（客服主管）、转客服主管（坐席也能用）与 5 秒内撤销；候选按店铺范围筛；
 * - 标记解决立即生效、5 秒内可撤销，ticket.status_changed 等 settle 时才发（1.8「留痕迹操作 · 已生效未 settle」）。
 * 模型一律是 Fake。
 */

const fixture = getDemoFixture();
const DIRECT = fixture.stores.find((s) => s.name === 'Forcome Direct')!;
const AUTO = fixture.stores.find((s) => s.name === 'Forcome Auto')!;
const COM = fixture.stores.find((s) => s.name === 'forcome.com')!;
const member = (name: string) => fixture.members.find((m) => m.name === name)!;
const LI_TING = member('李婷');
const CHEN_CHEN = member('陈晨');
const ZHOU_MIN = member('周敏');

const onStatusChanged = subscribe(ticketStatusChangedEvent, 'testobs');
const statusEvents: { ticketId: string; event: string }[] = [];

function recorder<T extends object>(job: JobDefinition<T>) {
  return handleJob(job, (payload) => {
    const p = payload as unknown as { ticketId: string; event: string };
    statusEvents.push({ ticketId: p.ticketId, event: p.event });
    return Promise.resolve();
  });
}

let t: TestHarness;
let gmail: FakeGmail;
let models: FakeModels;
let liting: ApiClient;
let chenchen: ApiClient;
let zhoumin: ApiClient;
let seq = 0;

const slug = (name: string) => name.toLowerCase().replace(/\W+/g, '.');
const at = (iso: string, plusMs = 0) => new Date(new Date(iso).getTime() + plusMs).toISOString();

/** 回复检查的模型项一律通过；译文、起草等按 Fake 的默认应答 */
const passingChecks: FakeModelResponder = (request) =>
  request.tool?.name === 'submit_reply_check'
    ? {
        output: {
          items: [
            { code: 'policy', verdict: 'pass', findings: [] },
            { code: 'facts', verdict: 'pass', findings: [] },
          ],
        },
      }
    : undefined;

beforeAll(async () => {
  t = await startTestHarness({
    now: '2026-09-07T09:00:00+08:00',
    events: createEventRegistry([...eventRegistry.subscriptions, onStatusChanged]),
    jobHandlers: (deps) => [...createJobHandlers(deps), recorder(onStatusChanged)],
  });
  await t.loadFixtures();
  await t.useGmailForFixtureMailboxes();
  gmail = t.clients.fake(gmailClient);
  models = t.clients.fake(modelClient);
  models.respondWith(passingChecks);
  await t.runJobs();
  liting = await t.loginAs({ member: 'liting' });
  chenchen = await t.loginAs({ member: 'chenchen' });
  zhoumin = await t.loginAs({ member: 'zhoumin' });
});

afterAll(async () => {
  await t.close();
});

/** 一位亚马逊买家给店铺写的一封信（不同用例用不同的买家）；rfc 是它的 Message-ID */
function buyerMail(
  customer: string,
  store: { mailbox: string } = DIRECT,
  extra: Partial<FakeMailInput> = {},
): { rfc: string; mail: FakeMailInput } {
  seq += 1;
  const rfc = `<${slug(customer)}-${seq}@buyer.example>`;
  return {
    rfc,
    mail: {
      to: store.mailbox,
      from: { name: customer, address: `${slug(customer)}@marketplace.amazon.com` },
      subject: 'About my order',
      text: `Hello (${seq})`,
      at: t.clock.now(),
      messageId: rfc,
      ...extra,
    },
  };
}

/** 一位亚马逊买家给店铺写一封信，跑完任务；返回工单号与来信的 channel.message id */
async function letter(
  customer: string,
  store: { mailbox: string } = DIRECT,
  extra: Partial<FakeMailInput> = {},
): Promise<{ number: string; messageId: string }> {
  const { rfc, mail } = buyerMail(customer, store, extra);
  gmail.deliver(mail);
  await t.runJobs();
  const { rows } = await t.runtime.db.execute<{ number: string; message_id: string }>(sql`
    SELECT k.number, m.id AS message_id
      FROM channel.message m
      JOIN ticket.ticket_message tm ON tm.channel_message_id = m.id
      JOIN ticket.ticket k ON k.id = tm.ticket_id
     WHERE m.rfc_message_id = ${rfc} AND m.direction = 'inbound'`);
  expect(rows).toHaveLength(1);
  return { number: rows[0]!.number, messageId: rows[0]!.message_id };
}

/** 检查并发送一封手写回复，跑完任务（真正发出、「回复已发出」）；返回发送接口的状态与返回体 */
async function reply(
  client: ApiClient,
  memberId: string,
  number: string,
  extra: Partial<ReplySendRequest> = {},
) {
  const body = 'Hi, thanks for writing. We will refund the order today.';
  const checked = await client.post(`/api/ai/tickets/${number}/reply-check`, { body });
  expect(checked.status, await checked.clone().text()).toBe(200);
  const { token } = replyCheckResultSchema.parse(await checked.json());
  const request: ReplySendRequest = {
    requestId: randomUUID(),
    memberId,
    body,
    checkToken: token,
    acknowledged: [],
    ...extra,
  };
  const res = await client.post(`/api/ai/tickets/${number}/replies`, request);
  expect(res.status, await res.clone().text()).toBe(200);
  await t.runJobs();
}

async function inboxTicket(number: string, client: ApiClient = liting): Promise<InboxTicket> {
  const res = await client.get(`/api/inbox/tickets/${number}`);
  expect(res.status, await res.clone().text()).toBe(200);
  return inboxTicketSchema.parse(await res.json());
}

async function ticketRow(number: string) {
  const { rows } = await t.runtime.db.execute<{
    id: string;
    status: string;
    owner_id: string | null;
    priority: string;
    waiting_on: string | null;
  }>(
    sql`SELECT id, status, owner_id, priority, waiting_on FROM ticket.ticket WHERE number = ${number}`,
  );
  return rows[0]!;
}

async function replyTypes(number: string): Promise<(string | null)[]> {
  const { rows } = await t.runtime.db.execute<{ reply_type: string | null }>(sql`
    SELECT o.reply_type FROM channel.outbound o JOIN ticket.ticket k ON k.id = o.ticket_id
     WHERE k.number = ${number} ORDER BY o.created_at`);
  return rows.map((r) => r.reply_type);
}

/** 时钟跳过 7 天以上之后重新登录（会话 7 天未操作即失效） */
async function relogin() {
  liting = await t.loginAs({ member: 'liting' });
  chenchen = await t.loginAs({ member: 'chenchen' });
  zhoumin = await t.loginAs({ member: 'zhoumin' });
}

/** 时钟往前走一点（下一封信、下一个操作） */
function tick(minutes = 1) {
  t.clock.set(at(t.clock.now().toISOString(), minutes * 60_000));
}

async function notices(client: ApiClient, type: string) {
  const res = await client.get('/api/notifications');
  expect(res.status).toBe(200);
  return notificationListSchema
    .parse(await res.json())
    .items.filter((n) => n.type === type)
    .map((n) => ({ title: n.title, body: n.body, object: n.object?.label ?? null }));
}

// 每条都要回放来信、跑流水线与发信任务、拨手动时钟扫描几轮；全量并发跑、机器忙时会超过默认的 30 秒
describe(
  '等外部每满 3 个工作日提醒（R-SL-09、AC-TK-33；1.8「工单 · 等外部」）',
  { timeout: 120_000 },
  () => {
    async function intoWaiting(
      customer: string,
      enteredAt: string,
      waitingOn: TicketWaitingOn,
      owner: { client: ApiClient; id: string } | null,
    ) {
      t.clock.set(at(enteredAt, -60_000));
      const { number } = await letter(customer);
      if (owner) await owner.client.post(`/api/tickets/${number}/claim`, {});
      t.clock.set(enteredAt);
      await reply(owner?.client ?? zhoumin, owner?.id ?? ZHOU_MIN.id, number, { waitingOn });
      expect((await ticketRow(number)).status).toBe('awaiting_external');
      return number;
    }

    it('AC-TK-33：09-07 10:00 进入等外部（平台申诉，负责人陈晨）→ 09-10 10:00 提醒陈晨；之后每满 3 个工作日再提醒，直到离开', async () => {
      const number = await intoWaiting(
        'Daniel Brooks',
        '2026-09-07T10:00:00+08:00',
        'platform_appeal',
        {
          client: chenchen,
          id: CHEN_CHEN.id,
        },
      );
      // 不满 3 个工作日不提醒（1.8 兜底：没有人推进，也只有扫描在看）
      t.clock.set('2026-09-10T09:59:00+08:00');
      await t.scanTimeLimits();
      expect(await notices(chenchen, 'awaiting_external_due')).toEqual([]);

      t.clock.set('2026-09-10T10:00:00+08:00');
      await t.scanTimeLimits();
      await t.runJobs();
      expect(await notices(chenchen, 'awaiting_external_due')).toEqual([
        {
          title: '等外部已满 3 个工作日',
          body: 'Daniel Brooks · 在等：平台申诉 · 已等 3 天',
          object: number,
        },
      ]);
      // 同一轮不重复：再扫一次不再发
      t.clock.set('2026-09-10T10:01:00+08:00');
      await t.scanTimeLimits();
      expect(await notices(chenchen, 'awaiting_external_due')).toHaveLength(1);

      // 下一次：09-10 10:00 之后再满 3 个工作日（周五、周一、周二）→ 09-15 10:00；那一分钟的扫描丢了，下一分钟照样提醒（1.8）
      t.clock.set('2026-09-15T10:00:00+08:00');
      await relogin();
      await t.enqueue(ticketTimeLimitsJob, {});
      expect(await t.dropJobs(ticketTimeLimitsJob)).toBe(1);
      t.clock.set('2026-09-15T10:01:00+08:00');
      await t.scanTimeLimits();
      await t.runJobs();
      expect((await notices(chenchen, 'awaiting_external_due'))[0]).toEqual({
        title: '等外部已满 3 个工作日',
        body: 'Daniel Brooks · 在等：平台申诉 · 已等 8 天',
        object: number,
      });
      // 不自动关闭
      expect((await ticketRow(number)).status).toBe('awaiting_external');
    });

    it('没有负责人时提醒客服主管；停了很久的扫描只补一次提醒，不连发', async () => {
      t.clock.set('2026-09-21T14:00:00+08:00');
      await relogin();
      const before = (await notices(zhoumin, 'awaiting_external_due')).length;
      const number = await intoWaiting(
        'Ray Nobody',
        '2026-09-21T15:00:00+08:00',
        'warehouse',
        null,
      );
      await t.runtime.db.execute(
        sql`UPDATE ticket.ticket SET owner_id = NULL WHERE number = ${number}`,
      );
      // 6 个工作日之后才扫到：只提醒一次，下一次按「满 3 个工作日」的整数倍往后排
      t.clock.set('2026-09-29T16:00:00+08:00');
      await relogin();
      await t.scanTimeLimits();
      await t.runJobs();
      const got = await notices(zhoumin, 'awaiting_external_due');
      expect(got.length - before).toBe(1);
      expect(got[0]).toEqual({
        title: '等外部已满 3 个工作日',
        body: 'Ray Nobody · 在等：易仓 · 已等 8 天',
        object: number,
      });
    });
  },
);

// 每条都要回放来信、跑流水线与发信任务、拨手动时钟扫描几轮；全量并发跑、机器忙时会超过默认的 30 秒
describe('回复类型与重复联系（R-TK-03、AC-TK-01、AC-TK-15）', { timeout: 120_000 }, () => {
  it('手写回复不选回复类型按结论性回复记；选了的照选的记', async () => {
    tick();
    const first = await letter('Una Default');
    await reply(liting, LI_TING.id, first.number);
    const second = await letter('Vic Chosen');
    await reply(liting, LI_TING.id, second.number, { replyType: 'request_info' });
    expect(await replyTypes(first.number)).toEqual(['conclusive']);
    expect(await replyTypes(second.number)).toEqual(['request_info']);
  });

  it('AC-TK-01：我方上一封是结论性回复，客户再来信追加到原工单，重复联系 +1；之后再来一封（中间我方没回）再 +1（逐封计）', async () => {
    tick();
    const first = await letter('Wes Repeat');
    expect((await inboxTicket(first.number)).head.repeatContactCount).toBe(0);
    await reply(liting, LI_TING.id, first.number, { replyType: 'conclusive' });
    tick();
    const second = await letter('Wes Repeat');
    expect(second.number).toBe(first.number);
    expect((await inboxTicket(first.number)).head.repeatContactCount).toBe(1);
    tick();
    await letter('Wes Repeat');
    expect((await inboxTicket(first.number)).head.repeatContactCount).toBe(2);
    const { id } = await ticketRow(first.number);
    expect(await transaction(t.runtime, (tx) => getRepeatContactCount(tx, id))).toBe(2);
  });

  it('AC-TK-15：上一封是排查步骤（或索要信息、进展回复）时客户再来信，次数不变、优先级不变', async () => {
    for (const [customer, replyType] of [
      ['Xia Steps', 'troubleshooting'],
      ['Yan Info', 'request_info'],
      ['Zed Progress', 'progress'],
    ] as const) {
      tick();
      const first = await letter(customer);
      await reply(liting, LI_TING.id, first.number, { replyType });
      tick();
      await letter(customer);
      expect([customer, (await inboxTicket(first.number)).head.repeatContactCount]).toEqual([
        customer,
        0,
      ]);
      expect((await ticketRow(first.number)).priority).toBe('normal');
    }
  });

  it('只看这封来信之前我方最近一封回复：结论性之后又发了排查步骤，客户再来信不计', async () => {
    tick();
    const first = await letter('Abe Latest');
    await reply(liting, LI_TING.id, first.number, { replyType: 'conclusive' });
    tick();
    await letter('Abe Latest');
    expect((await inboxTicket(first.number)).head.repeatContactCount).toBe(1);
    await reply(liting, LI_TING.id, first.number, { replyType: 'troubleshooting' });
    tick();
    await letter('Abe Latest');
    // 只增不减：之后的回复不清零，这封也不计
    expect((await inboxTicket(first.number)).head.repeatContactCount).toBe(1);
  });

  it('系统外回复（在店铺邮箱里直接回的，没有回复类型）不计为结论性回复（D-27）', async () => {
    tick();
    const first = await letter('Bea Outside');
    const firstRfc = `<${slug('Bea Outside')}-${seq}@buyer.example>`;
    await reply(liting, LI_TING.id, first.number, { replyType: 'conclusive' });
    tick();
    // 结论性回复之后坐席又在店铺邮箱里直接回了一封：这封来信之前我方最近一封回复是系统外回复，没有回复类型
    gmail.send({
      from: DIRECT.mailbox,
      to: `${slug('Bea Outside')}@marketplace.amazon.com`,
      subject: 'Re: About my order',
      text: 'We have refunded the order.',
      at: t.clock.now(),
      headers: { 'In-Reply-To': firstRfc },
    });
    await t.runJobs();
    const { rows } = await t.runtime.db.execute<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM ticket.ticket_message tm JOIN ticket.ticket k ON k.id = tm.ticket_id
       WHERE k.number = ${first.number} AND tm.direction = 'outbound'`);
    expect(rows[0]!.n).toBe(2);
    tick();
    await letter('Bea Outside');
    expect((await inboxTicket(first.number)).head.repeatContactCount).toBe(0);
  });

  it('excludeFromRepeatContact：把一封撤出计数；重复调用无害', async () => {
    tick();
    const first = await letter('Cal Exclude');
    await reply(liting, LI_TING.id, first.number, { replyType: 'conclusive' });
    tick();
    const again = await letter('Cal Exclude');
    const { id } = await ticketRow(first.number);
    expect(await transaction(t.runtime, (tx) => getRepeatContactCount(tx, id))).toBe(1);
    await transaction(t.runtime, (tx) => excludeFromRepeatContact(tx, id, again.messageId));
    expect(await transaction(t.runtime, (tx) => getRepeatContactCount(tx, id))).toBe(0);
    await transaction(t.runtime, (tx) => excludeFromRepeatContact(tx, id, again.messageId));
    expect((await inboxTicket(first.number)).head.repeatContactCount).toBe(0);
  });
});

/*
 * 第 15 张的短路与归档接上之后（合并期待办 14 合入主线，协调者 2026-12-06）：系统按规则标记无需回复（致谢与确认、客户的自动回复）
 * 在同一事务里撤出重复联系；入库就归档的来信（对不上发信记录的退信、找不到原工单的客户自动回复）不归到工单、不计；
 * 从「已归档来信」恢复的走来信正常归并，按 R-TK-03 照常计
 */
describe(
  '重复联系与第 15 张的短路、归档、恢复（R-TK-03、6.1、AC-TK-29、AC-TK-31、AC-TK-32）',
  { timeout: 120_000 },
  () => {
    /** 一封来信在工单里的那一行：计没计重复联系、系统按什么规则标记了无需回复 */
    async function inboundMark(messageId: string) {
      const { rows } = await t.runtime.db.execute<{
        repeat_contact: boolean;
        no_reply_rule: string | null;
      }>(sql`
      SELECT repeat_contact, no_reply_rule FROM ticket.ticket_message WHERE channel_message_id = ${messageId}`);
      return rows[0];
    }

    /** 收进来的一封信在 channel 的那一行：归档原因、归到了几张工单 */
    async function received(rfc: string) {
      const { rows } = await t.runtime.db.execute<{
        id: string;
        archived_reason: string | null;
        attached: number;
      }>(sql`
      SELECT m.id, m.archived_reason,
             (SELECT count(*)::int FROM ticket.ticket_message tm WHERE tm.channel_message_id = m.id) AS attached
        FROM channel.message m
       WHERE m.rfc_message_id = ${rfc} AND m.direction = 'inbound'`);
      expect(rows, `没收到 ${rfc}`).toHaveLength(1);
      return rows[0]!;
    }

    it('致谢与确认（AC-TK-31）：结论性回复之后客户回「Thanks, got it!」，流水线短路标记无需回复、转已解决，同一事务里撤出，次数仍为 0', async () => {
      tick();
      const first = await letter('Tia Thanks', DIRECT, {
        text: 'My filter does not fit the vacuum, can you help?',
      });
      await reply(liting, LI_TING.id, first.number, { replyType: 'conclusive' });
      tick(30);
      const thanks = await letter('Tia Thanks', DIRECT, { text: 'Thanks, got it!' });
      expect(thanks.number).toBe(first.number);
      expect(await inboundMark(thanks.messageId)).toEqual({
        repeat_contact: false,
        no_reply_rule: 'thanks',
      });
      expect((await ticketRow(first.number)).status).toBe('resolved');
      expect((await inboxTicket(first.number)).head.repeatContactCount).toBe(0);
    });

    it('客户的自动回复（AC-TK-29）：结论性回复之后追加到原工单、系统标记无需回复，同一事务里撤出，次数仍为 0、状态不变', async () => {
      tick();
      const first = await letter('Ola Away', DIRECT, {
        text: 'The suction is weak after two weeks.',
      });
      await reply(liting, LI_TING.id, first.number, { replyType: 'conclusive' });
      const before = (await ticketRow(first.number)).status;
      tick(5);
      const auto = await letter('Ola Away', DIRECT, {
        subject: 'Re: About my order',
        text: 'I am out of the office this week.',
        headers: { 'Auto-Submitted': 'auto-replied' },
      });
      expect(auto.number).toBe(first.number);
      expect(await inboundMark(auto.messageId)).toEqual({
        repeat_contact: false,
        no_reply_rule: 'auto_reply',
      });
      expect((await ticketRow(first.number)).status).toBe(before);
      expect((await inboxTicket(first.number)).head.repeatContactCount).toBe(0);
    });

    it('被短路归档的来信不增加次数：对不上发信记录的退信、找不到原工单的客户自动回复都不归到工单', async () => {
      tick();
      const first = await letter('Pia Bounce');
      await reply(liting, LI_TING.id, first.number, { replyType: 'conclusive' });
      tick(5);
      const bounceRfc = `<stray-bounce-14-${seq}@bounce.example>`;
      const raw = [
        `Message-ID: ${bounceRfc}`,
        `Date: ${t.clock.now().toUTCString()}`,
        'From: Mail Delivery Subsystem <mailer-daemon@googlemail.com>',
        `To: ${DIRECT.mailbox}`,
        'Subject: Delivery Status Notification (Failure)',
        'In-Reply-To: <sent-outside-system-14@forcome.com>',
        'MIME-Version: 1.0',
        'Content-Type: text/plain; charset=utf-8',
        '',
        `Your message to ${slug('Pia Bounce')}@marketplace.amazon.com was not delivered.`,
        '',
      ].join('\r\n');
      gmail.deliverRaw(DIRECT.mailbox, new Uint8Array(Buffer.from(raw)), t.clock.now());
      await t.runJobs();
      expect(await received(bounceRfc)).toMatchObject({ archived_reason: 'bounce', attached: 0 });

      tick(5);
      const orphan = buyerMail('Quinn Stranger', DIRECT, {
        subject: 'Out of Office: About my order',
        text: 'Thank you for your email. I will respond shortly.',
      });
      gmail.deliver(orphan.mail);
      await t.runJobs();
      expect(await received(orphan.rfc)).toMatchObject({
        archived_reason: 'auto_reply',
        attached: 0,
      });

      expect((await inboxTicket(first.number)).head.repeatContactCount).toBe(0);
      const { id } = await ticketRow(first.number);
      expect(await transaction(t.runtime, (tx) => getRepeatContactCount(tx, id))).toBe(0);
    });

    it('从「已归档来信」恢复（AC-TK-32）：走来信正常归并，追加到原工单；我方上一封是结论性回复，按 R-TK-03 计一次', async () => {
      tick();
      // Shopify 店铺的客户（亚马逊买家消息经中转地址，营销规则不认）
      const rae = { name: 'Rae Restore', address: 'rae.restore@example.net' };
      const first = await letter(rae.name, COM, {
        from: rae,
        text: 'The replacement filter does not fit my vacuum.',
      });
      await reply(liting, LI_TING.id, first.number, { replyType: 'conclusive' });
      tick(30);
      // 带退订头，被营销规则误判归档
      const misfiled = buyerMail(rae.name, COM, {
        from: rae,
        subject: 'Re: About my order',
        text: 'The new filter still does not fit.',
        headers: { 'List-Unsubscribe': '<mailto:unsubscribe@example.net>' },
      });
      gmail.deliver(misfiled.mail);
      await t.runJobs();
      const archived = await received(misfiled.rfc);
      expect(archived).toMatchObject({ archived_reason: 'marketing', attached: 0 });
      expect((await inboxTicket(first.number)).head.repeatContactCount).toBe(0);

      const res = await liting.post(`/api/inbox/archived/${archived.id}/restore`, {
        requestId: randomUUID(),
        memberId: LI_TING.id,
      });
      expect(res.status, await res.clone().text()).toBe(200);
      await t.runJobs();
      expect((await received(misfiled.rfc)).attached).toBe(1);
      expect(await inboundMark(archived.id)).toEqual({ repeat_contact: true, no_reply_rule: null });
      expect((await inboxTicket(first.number)).head.repeatContactCount).toBe(1);
    });
  },
);

// 每条都要回放来信、跑流水线与发信任务、拨手动时钟扫描几轮；全量并发跑、机器忙时会超过默认的 30 秒
describe('发送后转「等外部」（I24 ②、6.1 补充说明 5）', { timeout: 120_000 }, () => {
  it('勾选「发送后转『等外部』」写了在等谁：回复真正发出后工单转等外部，队列行与工单写在等谁；不勾选的照 6.1 转等客户', async () => {
    tick();
    const waiting = await letter('Dee Carrier');
    await reply(liting, LI_TING.id, waiting.number, {
      replyType: 'progress',
      waitingOn: 'carrier_inquiry',
    });
    const detail = await inboxTicket(waiting.number);
    expect(detail.ticket.status).toBe('awaiting_external');
    expect(detail.ticket.waiting).toEqual({
      on: 'carrier_inquiry',
      since: t.clock.now().toISOString(),
    });
    const queue = inboxQueueSchema.parse(
      await (await liting.get('/api/inbox/queue?segment=waiting')).json(),
    );
    expect(queue.items.find((i) => i.number === waiting.number)).toMatchObject({
      status: 'awaiting_external',
      waitingOn: 'carrier_inquiry',
      executionFailed: false,
    });

    tick();
    const plain = await letter('Eli Plain');
    await reply(liting, LI_TING.id, plain.number, { waitingOn: null });
    expect((await inboxTicket(plain.number)).ticket).toMatchObject({
      status: 'awaiting_customer',
      waiting: null,
    });
  });

  it('等外部时客户又来信：工单离开等外部（回分诊中），不再提醒', async () => {
    tick();
    const first = await letter('Fia Leaves');
    await reply(liting, LI_TING.id, first.number, { waitingOn: 'warehouse' });
    expect((await ticketRow(first.number)).status).toBe('awaiting_external');
    tick();
    await letter('Fia Leaves');
    const row = await ticketRow(first.number);
    expect(row.status).not.toBe('awaiting_external');
    expect(row.waiting_on).toBeNull();
  });
});

describe('认领、改派与转客服主管（I22 ②③、D-32 ⑦）', () => {
  it('负责人为空时认领：负责人为自己，记审计；别人再认领 409', async () => {
    tick();
    const { number } = await letter('Gus Claim');
    expect((await inboxTicket(number)).head.owner).toBeNull();
    const res = await liting.post(`/api/tickets/${number}/claim`, {});
    expect(res.status, await res.clone().text()).toBe(200);
    expect(ownerChangeResultSchema.parse(await res.json())).toMatchObject({
      kind: 'claim',
      from: null,
      to: { id: LI_TING.id, name: '李婷' },
    });
    expect((await inboxTicket(number)).head.owner).toEqual({ id: LI_TING.id, name: '李婷' });
    const again = await chenchen.post(`/api/tickets/${number}/claim`, {});
    expect(again.status).toBe(409);
    expect(((await again.json()) as { message: string }).message).toBe(
      ownerChangeMessages.alreadyOwned('李婷'),
    );
    const { rows } = await t.runtime.db.execute<{ action: string; actor_name: string }>(sql`
      SELECT action, actor_name FROM core.audit_log WHERE object_label = ${number} ORDER BY occurred_at`);
    expect(rows).toEqual([{ action: 'ticket.claim', actor_name: '李婷' }]);
  });

  it('改派候选：店铺范围包含该店铺的在职坐席与客服主管，不含现负责人，带未结工单数；范围外与停用的不列', async () => {
    tick();
    const { number } = await letter('Hal Scope', AUTO);
    await liting.post(`/api/tickets/${number}/claim`, {});
    const outside = await t.addMember({
      name: '孙悦',
      dept: 'FSH / 客服部',
      roles: ['agent'],
      allStores: false,
      storeIds: [DIRECT.id],
    });
    const res = await zhoumin.get(`/api/tickets/${number}/owner-candidates`);
    expect(res.status, await res.clone().text()).toBe(200);
    const body = ownerCandidatesSchema.parse(await res.json());
    expect(body.store.name).toBe('Forcome Auto');
    const names = body.candidates.map((c) => `${c.name}（${c.role}）`);
    expect(names).toContain('陈晨（agent）');
    expect(names).toContain('周敏（supervisor）');
    expect(names).not.toContain('李婷（agent）');
    expect(body.candidates.some((c) => c.id === outside)).toBe(false);
    const liOpen = await t.runtime.db.execute<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM ticket.ticket
       WHERE owner_id = ${CHEN_CHEN.id} AND status NOT IN ('closed', 'merged')`);
    expect(body.candidates.find((c) => c.id === CHEN_CHEN.id)!.openTickets).toBe(liOpen.rows[0]!.n);
  });

  it('客服主管改派：立即生效、记审计；5 秒内撤销回到原负责人；坐席不能改派（403）', async () => {
    tick();
    const { number } = await letter('Ivy Reassign');
    await liting.post(`/api/tickets/${number}/claim`, {});
    expect(
      (await liting.post(`/api/tickets/${number}/reassign`, { ownerId: CHEN_CHEN.id })).status,
    ).toBe(403);

    const res = await zhoumin.post(`/api/tickets/${number}/reassign`, { ownerId: CHEN_CHEN.id });
    expect(res.status, await res.clone().text()).toBe(200);
    const change = ownerChangeResultSchema.parse(await res.json());
    expect(change).toMatchObject({
      kind: 'reassign',
      from: { name: '李婷' },
      to: { name: '陈晨' },
    });
    expect((await ticketRow(number)).owner_id).toBe(CHEN_CHEN.id);

    t.clock.set(at(t.clock.now().toISOString(), 10_000));
    const undo = await zhoumin.post(
      `/api/tickets/${number}/owner-changes/${change.changeId}/undo`,
      {},
    );
    expect(undo.status, await undo.clone().text()).toBe(200);
    expect(ownerChangeResultSchema.parse(await undo.json())).toMatchObject({
      kind: 'undo',
      from: { name: '陈晨' },
      to: { name: '李婷' },
    });
    expect((await ticketRow(number)).owner_id).toBe(LI_TING.id);
    const { rows } = await t.runtime.db.execute<{ action: string }>(sql`
      SELECT action FROM core.audit_log WHERE object_label = ${number} ORDER BY occurred_at`);
    expect(rows.map((r) => r.action)).toEqual([
      'ticket.claim',
      'ticket.reassign',
      'ticket.undo_reassign',
    ]);
  });

  it('撤销改派：只有改派的人能撤（403）；过了 10 秒 409；之后负责人又变过 409「工单已有新的变化」', async () => {
    tick();
    const { number } = await letter('Jay Undo');
    const first = ownerChangeResultSchema.parse(
      await (await zhoumin.post(`/api/tickets/${number}/reassign`, { ownerId: LI_TING.id })).json(),
    );
    expect(first.from).toBeNull();
    expect(
      (await liting.post(`/api/tickets/${number}/owner-changes/${first.changeId}/undo`, {})).status,
    ).toBe(403);
    const second = ownerChangeResultSchema.parse(
      await (
        await zhoumin.post(`/api/tickets/${number}/reassign`, { ownerId: CHEN_CHEN.id })
      ).json(),
    );
    const changed = await zhoumin.post(
      `/api/tickets/${number}/owner-changes/${first.changeId}/undo`,
      {},
    );
    expect(changed.status).toBe(409);
    expect(((await changed.json()) as { message: string }).message).toBe(
      ticketUndoMessages.changed,
    );

    t.clock.set(at(t.clock.now().toISOString(), 10_001));
    const late = await zhoumin.post(
      `/api/tickets/${number}/owner-changes/${second.changeId}/undo`,
      {},
    );
    expect(late.status).toBe(409);
    expect(((await late.json()) as { message: string }).message).toBe(
      ownerChangeMessages.undoExpired('陈晨'),
    );
    expect((await ticketRow(number)).owner_id).toBe(CHEN_CHEN.id);
  });

  it('转客服主管：坐席也能用，只能转给客服主管（转给坐席 400）；改派给现负责人 400', async () => {
    tick();
    const { number } = await letter('Kim Escalate');
    await liting.post(`/api/tickets/${number}/claim`, {});
    const wrong = await liting.post(`/api/tickets/${number}/transfer-to-supervisor`, {
      ownerId: CHEN_CHEN.id,
    });
    expect(wrong.status).toBe(400);
    expect(((await wrong.json()) as { message: string }).message).toBe(
      ownerChangeMessages.notSupervisor,
    );
    const res = await liting.post(`/api/tickets/${number}/transfer-to-supervisor`, {
      ownerId: ZHOU_MIN.id,
    });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(ownerChangeResultSchema.parse(await res.json())).toMatchObject({
      kind: 'to_supervisor',
      from: { name: '李婷' },
      to: { name: '周敏' },
    });
    const same = await zhoumin.post(`/api/tickets/${number}/reassign`, { ownerId: ZHOU_MIN.id });
    expect(same.status).toBe(400);
    expect(((await same.json()) as { message: string }).message).toBe(
      ownerChangeMessages.sameOwner('周敏'),
    );
  });

  it('改派给店铺范围不含该店铺的成员 400；范围外的工单 403（带店铺名，G7）', async () => {
    tick();
    const { number } = await letter('Lee Outside', AUTO);
    const directOnly = await t.addMember({
      name: '钱多',
      dept: 'FSH / 客服部',
      roles: ['supervisor'],
      allStores: false,
      storeIds: [DIRECT.id],
    });
    const res = await zhoumin.post(`/api/tickets/${number}/reassign`, { ownerId: directOnly });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { message: string }).message).toBe(
      ownerChangeMessages.notCandidate,
    );
    const outsider = await t.loginAs({ memberId: directOnly });
    const denied = await outsider.post(`/api/tickets/${number}/claim`, {});
    expect(denied.status).toBe(403);
    expect(((await denied.json()) as { store: { name: string } }).store).toEqual({
      name: AUTO.name,
    });
  });
});

describe('标记解决（I23 ①；留痕迹撤销与 settle，规格 1.3、1.8）', () => {
  // 标记解决从转人工、等客户等出发，不从待审草稿：这一组的来信由流水线按无法识别意图转人工
  beforeAll(() => handOffAsUnknownIntent(t, passingChecks));
  afterAll(() => {
    models.respondWith(passingChecks);
  });

  async function handoffTicket(customer: string) {
    tick();
    const { number } = await letter(customer);
    expect((await ticketRow(number)).status).toBe('handoff');
    return number;
  }

  it('转人工 → 已解决，返回 7 天自动关闭时刻；5 秒内撤销回到转人工、自动关闭取消；整组不发 ticket.status_changed', async () => {
    const number = await handoffTicket('Max Resolve');
    const { id } = await ticketRow(number);
    statusEvents.length = 0;
    const T = t.clock.now().toISOString();
    const res = await liting.post(`/api/tickets/${number}/resolve`, {});
    expect(res.status, await res.clone().text()).toBe(200);
    expect(markResolvedResultSchema.parse(await res.json()).autoCloseAt).toBe(
      at(T, 7 * 24 * 3600_000),
    );
    expect((await ticketRow(number)).status).toBe('resolved');

    t.clock.set(at(T, 10_000));
    const undo = await liting.post(`/api/tickets/${number}/undo-resolve`, {});
    expect(undo.status, await undo.clone().text()).toBe(200);
    const detail = ticketDetailSchema.parse(
      await (await liting.get(`/api/tickets/${number}`)).json(),
    );
    expect(detail.ticket.status).toBe('handoff');
    expect(detail.autoClose).toBeNull();
    t.clock.set(at(T, 70_000));
    await t.scanTimeLimits();
    expect(statusEvents.filter((e) => e.ticketId === id)).toEqual([]);
  });

  it('只有标记的人能撤销（403）；分诊中等不能标记解决的状态 409', async () => {
    const number = await handoffTicket('Ned Other');
    await liting.post(`/api/tickets/${number}/resolve`, {});
    expect((await chenchen.post(`/api/tickets/${number}/undo-resolve`, {})).status).toBe(403);
    // 已解决再标记解决：迁移表没有这一行
    const again = await liting.post(`/api/tickets/${number}/resolve`, {});
    expect(again.status).toBe(409);
  });

  it('C-1：标记解决后客户又来信回到分诊中，再撤销 → 409「工单已有新的变化」，状态不动', async () => {
    const number = await handoffTicket('Oda Racing');
    await liting.post(`/api/tickets/${number}/resolve`, {});
    await letter('Oda Racing');
    expect((await ticketRow(number)).status).not.toBe('resolved');
    const before = (await ticketRow(number)).status;
    const undo = await liting.post(`/api/tickets/${number}/undo-resolve`, {});
    expect(undo.status).toBe(409);
    expect(((await undo.json()) as { message: string }).message).toBe(ticketUndoMessages.changed);
    expect((await ticketRow(number)).status).toBe(before);
  });

  it('1.8「留痕迹操作 · 已生效未 settle」（标记解决）：生效后那一轮扫描丢了，下一轮照样 settle、发 ticket.status_changed 一次', async () => {
    const number = await handoffTicket('Pia Settle');
    const { id } = await ticketRow(number);
    const T = t.clock.now().toISOString();
    await liting.post(`/api/tickets/${number}/resolve`, {});
    statusEvents.length = 0;
    t.clock.set(at(T, 30_000));
    await t.enqueue(ticketTimeLimitsJob, {});
    expect(await t.dropJobs(ticketTimeLimitsJob)).toBe(1);
    await t.runJobs();
    expect(statusEvents.filter((e) => e.ticketId === id)).toEqual([]);
    t.clock.set(at(T, 90_000));
    await t.scanTimeLimits();
    expect(statusEvents.filter((e) => e.ticketId === id)).toEqual([
      { ticketId: id, event: 'mark_resolved' },
    ]);
    // 已 settle 的不能再撤销
    expect((await liting.post(`/api/tickets/${number}/undo-resolve`, {})).status).toBe(409);
  });

  it('1.8「留痕迹操作 · 已生效未 settle」（标记无需回复，收件箱同一接口）：扫描丢了一轮，下一轮照样 settle', async () => {
    const number = await handoffTicket('Quin Mark');
    const { id } = await ticketRow(number);
    const detail = await inboxTicket(number);
    const inbound = detail.messages.find((m) => m.direction === 'inbound')!;
    const T = t.clock.now().toISOString();
    const res = await liting.post(`/api/tickets/${number}/messages/${inbound.id}/no-reply`, {});
    expect(res.status).toBe(200);
    statusEvents.length = 0;
    t.clock.set(at(T, 30_000));
    await t.enqueue(ticketTimeLimitsJob, {});
    expect(await t.dropJobs(ticketTimeLimitsJob)).toBe(1);
    t.clock.set(at(T, 90_000));
    await t.scanTimeLimits();
    expect(statusEvents.filter((e) => e.ticketId === id)).toEqual([
      { ticketId: id, event: 'all_marked_no_reply' },
    ]);
  });
});

describe('来信附件的下载与预览（I24 ③ 附件条；P01、P02、P05）', () => {
  const composer = nodemailer.createTransport({
    streamTransport: true,
    buffer: true,
    newline: 'windows',
  });
  const photo = Buffer.from('fake-jpeg-bytes-of-a-cracked-lid');
  const page = Buffer.from('<script>document.title = "x"</script>');
  let number: string;
  let messageId: string;
  const url = (position: number, preview = false) =>
    `/api/tickets/${number}/messages/${messageId}/attachments/${position}${preview ? '?preview=1' : ''}`;

  beforeAll(async () => {
    tick();
    seq += 1;
    const rfc = `<ann.photo-${seq}@buyer.example>`;
    const info = await composer.sendMail({
      from: { name: 'Ann Photo', address: 'ann.photo@marketplace.amazon.com' },
      to: DIRECT.mailbox,
      subject: 'Cracked lid',
      text: 'Photos attached.',
      messageId: rfc,
      date: t.clock.now(),
      attachments: [
        { filename: '裂缝照片.jpg', content: photo, contentType: 'image/jpeg' },
        { filename: 'receipt.html', content: page, contentType: 'text/html' },
      ],
    });
    gmail.deliverRaw(DIRECT.mailbox, new Uint8Array(info.message as Buffer), t.clock.now());
    await t.runJobs();
    const { rows } = await t.runtime.db.execute<{ number: string; message_id: string }>(sql`
      SELECT k.number, m.id AS message_id
        FROM channel.message m
        JOIN ticket.ticket_message tm ON tm.channel_message_id = m.id
        JOIN ticket.ticket k ON k.id = tm.ticket_id
       WHERE m.rfc_message_id = ${rfc} AND m.direction = 'inbound'`);
    expect(rows).toHaveLength(1);
    number = rows[0]!.number;
    messageId = rows[0]!.message_id;
  });

  it('来信卡带附件条：每项序号、文件名、类型、大小、种类（照片 · 视频 · 文件）与能否预览', async () => {
    const res = await liting.get(`/api/tickets/${number}`);
    expect(res.status).toBe(200);
    const detail = ticketDetailSchema.parse(await res.json());
    const inbound = detail.messages.find((m) => m.id === messageId)!;
    expect(inbound.attachments).toEqual([
      {
        position: 0,
        filename: '裂缝照片.jpg',
        contentType: 'image/jpeg',
        size: photo.length,
        kind: 'photo',
        previewable: true,
      },
      {
        position: 1,
        filename: 'receipt.html',
        contentType: 'text/html',
        size: page.length,
        kind: 'file',
        previewable: false,
      },
    ]);
  });

  it('下载：Content-Disposition: attachment（中文名在 filename*）、类型 application/octet-stream、nosniff；内容原样', async () => {
    const res = await liting.get(url(0));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/octet-stream');
    expect(res.headers.get('content-disposition')).toBe(
      `attachment; filename="____.jpg"; filename*=UTF-8''${encodeURIComponent('裂缝照片.jpg')}`,
    );
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(Buffer.from(await res.arrayBuffer())).toEqual(photo);
  });

  it('预览：白名单内的图片 inline、带原类型；白名单外的（text/html）要预览也按下载返回', async () => {
    const image = await liting.get(url(0, true));
    expect(image.status).toBe(200);
    expect(image.headers.get('content-type')).toBe('image/jpeg');
    expect(image.headers.get('content-disposition')).toMatch(/^inline; /);
    expect(image.headers.get('x-content-type-options')).toBe('nosniff');
    await image.arrayBuffer();

    const html = await liting.get(url(1, true));
    expect(html.status).toBe(200);
    expect(html.headers.get('content-type')).toBe('application/octet-stream');
    expect(html.headers.get('content-disposition')).toBe(
      'attachment; filename="receipt.html"; filename*=UTF-8\'\'receipt.html',
    );
    expect(html.headers.get('x-content-type-options')).toBe('nosniff');
    expect(html.headers.get('content-security-policy')).toContain('sandbox');
    await html.arrayBuffer();
  });

  it('没有的序号、不在这张工单里的信 404；店铺范围不含该店铺 403（带店铺名，同 G7）', async () => {
    expect((await liting.get(url(5))).status).toBe(404);
    const other = await letter('Ann Other');
    const elsewhere = await liting.get(
      `/api/tickets/${other.number}/messages/${messageId}/attachments/0`,
    );
    expect(elsewhere.status).toBe(404);

    const autoOnly = await t.addMember({
      name: '孙一',
      dept: 'FSH / 客服部',
      roles: ['agent'],
      allStores: false,
      storeIds: [AUTO.id],
    });
    const outsider = await t.loginAs({ memberId: autoOnly });
    const denied = await outsider.get(url(0));
    expect(denied.status).toBe(403);
    expect(((await denied.json()) as { store: { name: string } }).store).toEqual({
      name: DIRECT.name,
    });
  });
});

describe('order.tracking_updated（第 17 张）：等外部 · 承运商查件的工单只推送刷新', () => {
  it('有在等承运商查件的等外部工单：推送一次工单变化（开着的页面刷新），不改工单状态', async () => {
    tick();
    const { number } = await letter('Sid Track');
    await reply(liting, LI_TING.id, number, { waitingOn: 'carrier_inquiry' });
    const pool = t.runtime.db.$client;
    const listener = await pool.connect();
    const seen: string[] = [];
    listener.on('notification', (n) => seen.push(n.payload ?? ''));
    await listener.query(`LISTEN ${CHANGE_CHANNEL}`);
    await transaction(t.runtime, (tx) =>
      tx.publish(trackingUpdatedEvent, {
        trackingId: randomUUID(),
        number: '1Z999AA10123456784',
        status: 'InTransit',
        deliveredAt: null,
        events: 1,
      }),
    );
    await t.runJobs({ only: [onTrackingUpdated.name] });
    try {
      await expect.poll(() => seen).toContain(JSON.stringify({ topic: 'tickets' }));
    } finally {
      await listener.query('UNLISTEN *');
      listener.release();
    }
    expect((await ticketRow(number)).status).toBe('awaiting_external');
  });
});

/*
 * 开发投信（channel.dev_fake_mail，POST /api/dev/fake-mail 排它；合并期待办 14）：Playwright 截图要的带附件来信与系统外回复照真实流程
 * 进来——worker 把信投进 Fake 店铺邮箱的收件箱或「已发送」，同步、归并、回复识别都照常走
 */
describe('开发投信：投进 Fake 店铺邮箱，照常同步与归并', () => {
  it('收件箱：带附件的客户来信归并成工单、附件条可下载；「已发送」：系统外回复识别到这张工单、转等客户', async () => {
    tick();
    seq += 1;
    const rfc = `<nia.dev-${seq}@buyer.example>`;
    const customer = { name: 'Nia Dev', address: 'nia.dev@marketplace.amazon.com' };
    await t.enqueue(devFakeMailJob, {
      mailbox: DIRECT.mailbox,
      folder: 'inbox',
      from: customer,
      to: [DIRECT.mailbox],
      subject: 'Photo of the broken latch',
      text: 'The dust bin latch snapped, photo attached.',
      messageId: rfc,
      attachments: [
        {
          filename: 'latch.jpg',
          contentType: 'image/jpeg',
          base64: Buffer.from('fake jpeg bytes').toString('base64'),
        },
      ],
    });
    await t.runJobs();
    const { rows } = await t.runtime.db.execute<{ number: string; message_id: string }>(sql`
      SELECT k.number, m.id AS message_id
        FROM channel.message m
        JOIN ticket.ticket_message tm ON tm.channel_message_id = m.id
        JOIN ticket.ticket k ON k.id = tm.ticket_id
       WHERE m.rfc_message_id = ${rfc} AND m.direction = 'inbound'`);
    expect(rows).toHaveLength(1);
    const { number, message_id: messageId } = rows[0]!;
    const detail = await inboxTicket(number);
    const letterCard = detail.messages.find((m) => m.id === messageId);
    expect(letterCard?.attachments).toEqual([
      expect.objectContaining({ position: 0, filename: 'latch.jpg', kind: 'photo' }),
    ]);
    const download = await liting.get(`/api/tickets/${number}/messages/${messageId}/attachments/0`);
    expect(download.status).toBe(200);
    expect(Buffer.from(await download.arrayBuffer()).toString()).toBe('fake jpeg bytes');

    tick(20);
    await t.enqueue(devFakeMailJob, {
      mailbox: DIRECT.mailbox,
      folder: 'sent',
      from: { address: DIRECT.mailbox },
      to: [customer.address],
      subject: 'Re: Photo of the broken latch',
      text: 'Hi Nia, a new dust bin is on its way.',
      messageId: `<dev-outside-${seq}@forcome.com>`,
      inReplyTo: rfc,
      references: [rfc],
    });
    await t.runJobs();
    const after = await inboxTicket(number);
    const outside = after.messages.filter((m) => m.direction === 'outbound');
    expect(outside).toHaveLength(1);
    expect(outside[0]).toMatchObject({
      from: { address: DIRECT.mailbox },
      reply: { outside: true, sender: null, replyType: null },
    });
    expect((await ticketRow(number)).status).toBe('awaiting_customer');
  });
});
