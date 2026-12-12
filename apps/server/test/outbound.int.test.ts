import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  amazonDomains,
  channelAlertsSchema,
  channelSettingsSchema,
  mailboxTestResultSchema,
  notificationListSchema,
  ticketDetailSchema,
  type StoreMailboxInput,
  type TicketDetail,
} from '@forcome/contracts';
import { businessDateTime } from '@forcome/calendar';
import { getDemoFixture } from '@forcome/fixtures';
import { sql } from 'drizzle-orm';
import nodemailer from 'nodemailer';
import PostalMime from 'postal-mime';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createJobHandlers, eventRegistry } from '../src/jobs';
import {
  CrossStoreReplyError,
  gmailPollJob,
  gmailSyncJob,
  imapPollJob,
  outboundUnknownEvent,
  sendOutboundJob,
  sendReply as channelSendReply,
} from '../src/modules/channel';
import {
  createEventRegistry,
  handleJob,
  subscribe,
  transaction,
  type JobDefinition,
} from '../src/modules/core';
import {
  gmailClient,
  imapClient,
  smtpClient,
  type FakeGmail,
  type FakeImap,
  type FakeMailInput,
  type FakeSmtp,
} from '../src/modules/integration';
import { sendReply, ticketInboundReadyEvent, ticketReplySentEvent } from '../src/modules/ticket';
import type { ApiClient } from './api-client';
import { startTestHarness, type TestHarness } from './harness';

/*
 * 发信通道（待办 09；规格 3.5 `channel` 发信、3.6「回复已发出」M-03、5.3 去向表「发信失败」「邮箱连接异常」，
 * PRD R-ST-03、E-02、E-04、E-31、AC-TK-26、AC-TK-30）：
 * 来信经 Fake Gmail / Fake IMAP 进来、归并成工单 → 经 ticket.sendReply 发回复（上层 ai.sendReply、approval 随后续待办接上，这里直接调）
 * → 跑完任务（channel.send_outbound 经统一动作 reply_customer 发出；Gmail 与 163 SMTP 是 Fake，故障注入）→ 断言发出的 MIME、
 * 发信记录、意图记录、工单状态与 SLA、事件、站内通知。
 * 测试里的任务不管 startAfter（run-jobs.ts）：E-04 的重试排上后会被立即取到、按「还没到下次尝试时刻」跳过；推进时钟后再排一次
 * channel.send_outbound 就是到点的那一次。
 */

const fixture = getDemoFixture();
const storeNamed = (name: string) => fixture.stores.find((s) => s.name === name)!;
/** Shopify（Gmail）：直邮客户 */
const COM = storeNamed('forcome.com');
/** Shopify（Gmail）：待发队列的用例单用，连接异常不影响别的用例 */
const MX = storeNamed('forcome.mx');
/** 亚马逊（Gmail） */
const DIRECT = storeNamed('Forcome Direct');
/** 亚马逊（163 企业邮箱，SMTP 发信） */
const AUTO = storeNamed('Forcome Auto');
const RELAY_US = amazonDomains.US.relay;
const liTing = fixture.members.find((m) => m.name === '李婷')!;

const slug = (name: string) => name.toLowerCase().replace(/\W+/g, '.');
const customerOf = (name: string) => `${slug(name)}@customer.example`;
const relayOf = (buyer: string) => `${slug(buyer)}@${RELAY_US}`;
const iso = (at: Date | string) => new Date(at).toISOString();

/** 直邮客户来信（Shopify 店铺） */
function directLetter(
  store: { mailbox: string },
  customer: string,
  at: Date,
  extra: Partial<FakeMailInput> = {},
): FakeMailInput {
  return {
    to: store.mailbox,
    from: { name: customer, address: customerOf(customer) },
    subject: 'Where is my order?',
    text: `Hello from ${customer}`,
    at,
    messageId: `<${slug(customer)}-1@customer.example>`,
    ...extra,
  };
}

/** 亚马逊买家消息（经中转地址） */
function amazonLetter(store: { mailbox: string }, buyer: string, at: Date, n = 1): FakeMailInput {
  return {
    to: store.mailbox,
    from: { name: buyer, address: relayOf(buyer) },
    subject: 'Question about my order',
    text: `Hello from ${buyer}`,
    at,
    messageId: `<${slug(buyer)}-${n}@buyer.example>`,
  };
}

const onReplySent = subscribe(ticketReplySentEvent, 'testobs');
const onOutboundUnknown = subscribe(outboundUnknownEvent, 'testobs');
const onInboundReady = subscribe(ticketInboundReadyEvent, 'testobs');
const received: { queue: string; payload: Record<string, unknown> }[] = [];

function recorder<T extends object>(job: JobDefinition<T>) {
  return handleJob(job, (payload) => {
    const { _event: _envelope, ...rest } = payload as Record<string, unknown>;
    received.push({ queue: job.name, payload: rest });
    return Promise.resolve();
  });
}

let t: TestHarness;
let gmail: FakeGmail;
let imap: FakeImap;
let smtp: FakeSmtp;
let agent: ApiClient;
let admin: ApiClient;
let sender: ApiClient;
const seenNotices = new Set<string>();

/** 某封来信（按 Message-ID）：入库的 id、所在工单 */
async function letterOf(rfcMessageId: string) {
  const { rows } = await t.runtime.db.execute<{
    message_id: string;
    ticket_id: string;
    number: string;
  }>(sql`
    SELECT m.id AS message_id, k.id AS ticket_id, k.number
      FROM channel.message m
      JOIN ticket.ticket_message tm ON tm.channel_message_id = m.id
      JOIN ticket.ticket k ON k.id = tm.ticket_id
     WHERE m.rfc_message_id = ${rfcMessageId} AND m.direction = 'inbound'
       AND m.duplicate_of_id IS NULL`);
  expect(rows, `来信 ${rfcMessageId} 没有归到工单`).toHaveLength(1);
  return { messageId: rows[0]!.message_id, ticketId: rows[0]!.ticket_id, number: rows[0]!.number };
}

/** 以李婷的身份给某封来信所在的工单发回复（ticket.sendReply，在一个事务里） */
async function replyTo(
  letter: { messageId: string; ticketId: string },
  key: string,
  body = 'Hi, your order is on the way.',
) {
  return transaction(t.runtime, (tx) =>
    sendReply(tx, {
      ticketId: letter.ticketId,
      inReplyTo: letter.messageId,
      body,
      replyType: 'conclusive',
      senderId: liTing.id,
      idempotencyKey: key,
      // 系统侧的发信通道测试：不经编辑锁（坐席手动发送的锁核对见 reply-send.int.test.ts）
      manual: false,
    }),
  );
}

interface OutboundRow {
  status: string;
  attempts: number;
  next_attempt_at: string | null;
  sent_at: string | null;
  last_error: string | null;
  message_id: string;
  in_reply_to: string | null;
  references: string[];
  mailbox: string;
  from_name: string | null;
  to_addresses: string[];
  subject: string;
  sent_message_id: string | null;
  bounced_at: string | null;
  bounce_reason: string | null;
  bounce_message_id: string | null;
  reply_type: string | null;
  created_at: string;
}

async function outboundRow(id: string): Promise<OutboundRow> {
  const { rows } = await t.runtime.db.execute<OutboundRow & Record<string, unknown>>(sql`
    SELECT status, attempts, next_attempt_at, sent_at, last_error, message_id, in_reply_to, "references",
           mailbox, from_name, to_addresses, subject, sent_message_id, bounced_at, bounce_reason,
           bounce_message_id, reply_type, created_at
      FROM channel.outbound WHERE id = ${id}`);
  return rows[0]!;
}

/** 发信的意图记录（幂等键 outbound:<发信记录的幂等键>） */
async function attemptOf(key: string) {
  const { rows } = await t.runtime.db.execute<{ status: string; tries: number; receipt: unknown }>(
    sql`SELECT status, tries, receipt FROM integration.action_attempt
         WHERE idempotency_key = ${`outbound:${key}`}`,
  );
  return rows[0] ?? null;
}

async function detailOf(number: string): Promise<TicketDetail> {
  const res = await agent.get(`/api/tickets/${number}`);
  expect(res.status).toBe(200);
  return ticketDetailSchema.parse(await res.json());
}

async function statusChanges(number: string) {
  const { rows } = await t.runtime.db.execute<{
    event: string;
    to_status: string;
    trigger: string;
  }>(
    sql`SELECT c.event, c.to_status, c.trigger FROM ticket.status_change c
          JOIN ticket.ticket k ON k.id = c.ticket_id
         WHERE k.number = ${number} ORDER BY c.id`,
  );
  return rows.map((r) => [r.event, r.to_status, r.trigger]);
}

/** 到点再试一次（E-04 的重试、163 补写「已发送」） */
async function retryAfter(outboundId: string, duration: Parameters<typeof t.clock.advance>[0]) {
  t.clock.advance(duration);
  await t.enqueue(sendOutboundJob, { outboundId });
  return t.runJobs({ allowFailures: true });
}

/** 进线邮箱收、发两边的连续失败次数（channel.mailbox_sync） */
async function failureCounts(address: string) {
  const { rows } = await t.runtime.db.execute<{ receive: number; send: number }>(
    sql`SELECT consecutive_failures AS receive, send_failures AS send
          FROM channel.mailbox_sync WHERE address = ${address}`,
  );
  return rows[0] ?? null;
}

/** 发信一侧这一串连续失败开始的北京时间「HH:mm」（只有发信异常的通知说明写「10:05 起发信失败」） */
async function sendFailingClock(address: string) {
  const { rows } = await t.runtime.db.execute<{ since: Date | string }>(
    sql`SELECT send_failing_since AS since FROM channel.mailbox_sync WHERE address = ${address}`,
  );
  return businessDateTime(new Date(rows[0]!.since)).slice(11, 16);
}

/** 只有发信异常时站内通知的说明（11.4 渠道连接异常的第二种说明，协调者 2026-12-05） */
async function sendOnlyNoticeBody(address: string) {
  return `${address} ${await sendFailingClock(address)} 起发信失败；来信照常收取。回复进入待发队列，恢复后按提交顺序自动发出。`;
}

/** 全站横幅（GET /api/channel/alerts）里某个服务商的那一条 */
async function alertOf(kind: 'gmail' | 'qiye163') {
  const res = await agent.get('/api/channel/alerts');
  expect(res.status).toBe(200);
  return channelAlertsSchema.parse(await res.json()).alerts.find((a) => a.kind === kind) ?? null;
}

/** P18 渠道卡（GET /api/channel/settings） */
async function channelCard(kind: 'gmail' | 'qiye163') {
  const settings = channelSettingsSchema.parse(
    await (await admin.get('/api/channel/settings')).json(),
  );
  return settings.channels.find((c) => c.kind === kind)!;
}

/** 渠道卡上某个邮箱的异常（别的邮箱随时钟推进可能是同步延迟，不看） */
async function cardIssue(kind: 'gmail' | 'qiye163', target: string) {
  return (await channelCard(kind)).issues.find((issue) => issue.target === target) ?? null;
}

/** 新收到的、给某人的通知（标题、说明、对象） */
async function newNotices(client: ApiClient, types: readonly string[]) {
  const res = await client.get('/api/notifications');
  const items = notificationListSchema
    .parse(await res.json())
    .items.filter((n) => types.includes(n.type) && !seenNotices.has(n.id));
  for (const item of items) seenNotices.add(item.id);
  return items.map((n) => ({ type: n.type, title: n.title, body: n.body, object: n.object }));
}

/** 解析发出的一封：头字段与有没有附件 */
async function parsed(raw: Uint8Array) {
  const mail = await PostalMime.parse(raw);
  const header = (name: string) => mail.headers.find((h) => h.key === name)?.value ?? null;
  return {
    messageId: mail.messageId,
    inReplyTo: mail.inReplyTo ?? null,
    references: mail.references ?? null,
    from: mail.from,
    to: mail.to?.map((a) => a.address),
    subject: mail.subject,
    text: mail.text?.trim(),
    attachments: mail.attachments.length,
    contentType: header('content-type'),
    date: header('date'),
  };
}

const eventsOf = (queue: string, outboundId: string) =>
  received.filter((e) => e.queue === queue && e.payload.outboundId === outboundId);

beforeAll(async () => {
  t = await startTestHarness({
    now: '2026-09-11T09:00:00+08:00',
    events: createEventRegistry([
      ...eventRegistry.subscriptions,
      onReplySent,
      onOutboundUnknown,
      onInboundReady,
    ]),
    jobHandlers: (deps) => [
      ...createJobHandlers(deps),
      recorder(onReplySent),
      recorder(onOutboundUnknown),
      recorder(onInboundReady),
    ],
  });
  await t.loadFixtures();
  gmail = t.clients.fake(gmailClient);
  imap = t.clients.fake(imapClient);
  smtp = t.clients.fake(smtpClient);
  // 邮箱开始监听（Gmail watch、163 企业邮箱 IDLE），之后到达的来信与「已发送」才同步进来
  await t.runJobs();
  agent = await t.loginAs('坐席');
  admin = await t.loginAs('管理员');
  sender = await t.loginAs({ member: 'liting' });
  for (const client of [admin, sender]) {
    const res = await client.get('/api/notifications');
    for (const item of notificationListSchema.parse(await res.json()).items)
      seenNotices.add(item.id);
  }
});

afterAll(async () => {
  await t.close();
});

beforeEach(() => {
  received.length = 0;
});

describe('Gmail 发信（users.messages.send）', () => {
  it('Message-ID 我们生成（域名取进线邮箱）、In-Reply-To 与 References 指向来信，MIME 只有正文；从来信落到的店铺邮箱以店铺名发出（R-ST-03）', async () => {
    const at = t.clock.now();
    gmail.deliver(
      directLetter(COM, 'Ada Stone', at, {
        headers: { References: '<earlier-1@customer.example>' },
      }),
    );
    await t.runJobs();
    const letter = await letterOf('<ada.stone-1@customer.example>');
    const sentBefore = gmail.sentMessages.length;

    const { outboundId, created } = await replyTo(letter, 'req-ada-1');
    expect(created).toBe(true);
    await t.runJobs();

    const row = await outboundRow(outboundId);
    expect(row).toMatchObject({
      status: 'sent',
      attempts: 1,
      mailbox: COM.mailbox,
      from_name: COM.name,
      to_addresses: [customerOf('Ada Stone')],
      subject: 'Re: Where is my order?',
      in_reply_to: '<ada.stone-1@customer.example>',
      references: ['<earlier-1@customer.example>', '<ada.stone-1@customer.example>'],
      reply_type: 'conclusive',
    });
    expect(row.message_id).toMatch(/^<[0-9a-f-]{36}@forcome\.com>$/);
    expect(iso(row.sent_at!)).toBe(iso(t.clock.now()));

    expect(gmail.sentMessages).toHaveLength(sentBefore + 1);
    const sent = gmail.sentMessages.at(-1)!;
    expect(sent.mailbox).toBe(COM.mailbox);
    expect(await parsed(sent.raw)).toEqual({
      messageId: row.message_id,
      inReplyTo: '<ada.stone-1@customer.example>',
      references: '<earlier-1@customer.example> <ada.stone-1@customer.example>',
      from: { name: COM.name, address: COM.mailbox },
      to: [customerOf('Ada Stone')],
      subject: 'Re: Where is my order?',
      // 正文之后空一行接店铺签名（R-ST-04，合并期待办 12）
      text: `Hi, your order is on the way.

${COM.signature}`,
      attachments: 0,
      contentType: expect.stringMatching(/^text\/plain/) as string,
      date: expect.any(String) as string,
    });
    // 意图记录：幂等键 outbound:<请求的幂等键>，回执带 Message-ID
    expect(await attemptOf('req-ada-1')).toMatchObject({
      status: 'succeeded',
      tries: 1,
      receipt: { messageId: row.message_id },
    });
  });

  it('「已发送」同步回来：按 Message-ID 关联回发信记录，挂到工单上；「回复已发出」结束 SLA、工单转等客户、发 ticket.reply_sent', async () => {
    const at = t.clock.now();
    gmail.deliver(directLetter(COM, 'Bea Lund', at));
    await t.runJobs();
    const letter = await letterOf('<bea.lund-1@customer.example>');
    const before = await detailOf(letter.number);
    expect(before.ticket.status).toBe('draft_review');

    t.clock.advance({ minutes: 3 });
    const { outboundId } = await replyTo(letter, 'req-bea-1');
    await t.runJobs();

    const row = await outboundRow(outboundId);
    expect(row.status).toBe('sent');
    expect(row.sent_message_id).not.toBeNull();
    const { rows: copies } = await t.runtime.db.execute<{ id: string; direction: string }>(
      sql`SELECT id, direction FROM channel.message WHERE rfc_message_id = ${row.message_id}`,
    );
    expect(copies).toEqual([{ id: row.sent_message_id, direction: 'outbound' }]);

    const after = await detailOf(letter.number);
    expect(after.ticket.status).toBe('awaiting_customer');
    const inbound = after.messages.filter((m) => m.direction === 'inbound');
    expect(inbound[0]).toMatchObject({ firstReplyAt: iso(t.clock.now()) });
    expect(inbound[0]!.sla?.result).toBe('met');
    expect(after.messages.filter((m) => m.direction === 'outbound')).toEqual([
      expect.objectContaining({ mailbox: COM.mailbox, autoReply: false, sla: null }),
    ]);
    expect(await statusChanges(letter.number)).toEqual([
      ['inbound', 'triage', 'system'],
      ['triage_draft_ready', 'draft_review', 'system'],
      ['reply_sent', 'awaiting_customer', 'system'],
    ]);
    expect(eventsOf(onReplySent.name, outboundId)).toEqual([
      {
        queue: onReplySent.name,
        payload: {
          ticketId: letter.ticketId,
          outboundId,
          inboundMessageId: letter.messageId,
          senderId: liTing.id,
          draftId: null,
          approvalId: null,
          autoSendId: null,
          sentAt: iso(t.clock.now()),
        },
      },
    ]);
  });

  it('同一个幂等键只建一条、只发一封；亚马逊来信回到中转地址，Gmail 线程沿用来信的线程', async () => {
    gmail.deliver(amazonLetter(DIRECT, 'Cal Reed', t.clock.now()));
    await t.runJobs();
    const letter = await letterOf('<cal.reed-1@buyer.example>');
    const first = await replyTo(letter, 'req-cal-1');
    const again = await replyTo(letter, 'req-cal-1', '另一版正文也不会再建');
    expect(again).toEqual({ outboundId: first.outboundId, created: false });
    const sentBefore = gmail.sentMessages.length;
    await t.runJobs();
    expect(gmail.sentMessages).toHaveLength(sentBefore + 1);
    const row = await outboundRow(first.outboundId);
    expect(row).toMatchObject({ status: 'sent', to_addresses: [relayOf('Cal Reed')] });
    const { rows } = await t.runtime.db.execute<{ thread_id: string; direction: string }>(sql`
      SELECT thread_id, direction FROM channel.message
       WHERE rfc_message_id IN (${row.message_id}, '<cal.reed-1@buyer.example>') ORDER BY direction`);
    expect(rows).toHaveLength(2);
    expect(rows[0]!.thread_id).toBe(rows[1]!.thread_id);
  });

  it('E-04：Gmail 返回错误时 1、5、15 分钟后重试，第 4 次仍失败为 failed，通知发送人「回复发送失败」；SLA 不结束、工单状态不变', async () => {
    gmail.deliver(directLetter(COM, 'Dee Park', t.clock.now()));
    await t.runJobs();
    const letter = await letterOf('<dee.park-1@customer.example>');
    gmail.faults.failNext(
      { kind: 'error', status: 503, message: 'Backend Error' },
      { operation: 'users.messages.send', times: 4 },
    );
    const { outboundId } = await replyTo(letter, 'req-dee-1');
    await t.runJobs({ allowFailures: true });

    const start = t.clock.now().getTime();
    const minutes = (n: number) => iso(new Date(start + n * 60_000));
    expect(await outboundRow(outboundId)).toMatchObject({
      status: 'queued',
      attempts: 1,
      next_attempt_at: expect.anything() as string,
    });
    expect(iso((await outboundRow(outboundId)).next_attempt_at!)).toBe(minutes(1));

    await retryAfter(outboundId, { minutes: 1 });
    let row = await outboundRow(outboundId);
    expect([row.status, row.attempts, iso(row.next_attempt_at!)]).toEqual([
      'queued',
      2,
      minutes(6),
    ]);

    await retryAfter(outboundId, { minutes: 5 });
    row = await outboundRow(outboundId);
    expect([row.status, row.attempts, iso(row.next_attempt_at!)]).toEqual([
      'queued',
      3,
      minutes(21),
    ]);

    await retryAfter(outboundId, { minutes: 15 });
    row = await outboundRow(outboundId);
    expect(row).toMatchObject({ status: 'failed', attempts: 4, next_attempt_at: null });
    expect(row.last_error).toContain('Backend Error');
    // 同一个幂等键重试：意图记录一行，调用了 4 次
    expect(await attemptOf('req-dee-1')).toMatchObject({ status: 'failed_retryable', tries: 4 });

    expect(await newNotices(sender, ['reply_send_failed', 'reply_bounced'])).toEqual([
      {
        type: 'reply_send_failed',
        title: '回复发送失败',
        body: 'Dee Park · 3 次自动重试均失败，草稿已保留，请手动重试',
        object: { type: 'ticket', id: letter.number, label: letter.number },
      },
    ]);
    const detail = await detailOf(letter.number);
    expect(detail.ticket.status).toBe('draft_review');
    expect(detail.messages.find((m) => m.direction === 'inbound')?.firstReplyAt).toBeNull();
    expect(eventsOf(onReplySent.name, outboundId)).toEqual([]);
  });

  it('Fake 注入：4xx 与 5xx 都按 E-04 重试，之后发得出去就是已发送（尝试次数照记）', async () => {
    gmail.deliver(directLetter(COM, 'Eli Ford', t.clock.now()));
    await t.runJobs();
    const letter = await letterOf('<eli.ford-1@customer.example>');
    gmail.faults.failNext({ kind: 'error', status: 400 }, { operation: 'users.messages.send' });
    gmail.faults.failNext({ kind: 'error', status: 500 }, { operation: 'users.messages.send' });
    const { outboundId } = await replyTo(letter, 'req-eli-1');
    await t.runJobs({ allowFailures: true });
    expect((await outboundRow(outboundId)).status).toBe('queued');
    await retryAfter(outboundId, { minutes: 1 });
    expect((await outboundRow(outboundId)).attempts).toBe(2);
    await retryAfter(outboundId, { minutes: 5 });
    expect(await outboundRow(outboundId)).toMatchObject({ status: 'sent', attempts: 3 });
    expect((await detailOf(letter.number)).ticket.status).toBe('awaiting_customer');
  });

  it('Fake 注入：连接断开（拿不到响应）分不出发没发出——不自动重发；2 分钟后查「已发送」，查不到才记结果不明、发 channel.outbound_unknown（待办 11：原先当场记结果不明）', async () => {
    gmail.deliver(directLetter(COM, 'Fay Moss', t.clock.now()));
    await t.runJobs();
    const letter = await letterOf('<fay.moss-1@customer.example>');
    gmail.faults.disconnect();
    try {
      const { outboundId } = await replyTo(letter, 'req-fay-1');
      await t.runJobs({ allowFailures: true });
      expect(await outboundRow(outboundId)).toMatchObject({ status: 'sending', attempts: 1 });
      expect(eventsOf(onOutboundUnknown.name, outboundId)).toHaveLength(0);
      gmail.faults.reconnect();
      const sentBefore = gmail.sentMessages.length;
      // 不到 2 分钟不查
      await retryAfter(outboundId, { minutes: 1 });
      expect((await outboundRow(outboundId)).status).toBe('sending');
      await retryAfter(outboundId, { minutes: 1 });
      expect(await outboundRow(outboundId)).toMatchObject({ status: 'unknown', attempts: 1 });
      expect(eventsOf(onOutboundUnknown.name, outboundId)).toHaveLength(1);
      // 不再自动尝试
      await retryAfter(outboundId, { minutes: 10 });
      expect(gmail.sentMessages).toHaveLength(sentBefore);
      expect((await outboundRow(outboundId)).status).toBe('unknown');
    } finally {
      gmail.faults.reconnect();
    }
  });

  it('「回复已发出」时工单已转回分诊中（期间客户又来信）：不迁移，仍结束这封回复覆盖的来信的 SLA 并发 ticket.reply_sent（M-03）', async () => {
    const at = t.clock.now();
    gmail.deliver(directLetter(COM, 'Gil Hart', at));
    await t.runJobs();
    const letter = await letterOf('<gil.hart-1@customer.example>');
    // 已发出、响应前断开：发送中，2 分钟后查「已发送」（排队等重试时客户又来信的，发出前复核拦下，见 outbound-gate.int.test.ts）
    gmail.faults.failNext({ kind: 'lost_after_effect' }, { operation: 'users.messages.send' });
    const { outboundId } = await replyTo(letter, 'req-gil-1');
    await t.runJobs({ allowFailures: true });
    expect((await outboundRow(outboundId)).status).toBe('sending');

    // 等查「已发送」的这 2 分钟里客户又来信：工单回到分诊中（流水线还没接手，掐掉桩）
    t.clock.advance({ seconds: 30 });
    gmail.deliver(
      directLetter(COM, 'Gil Hart', t.clock.now(), {
        messageId: '<gil.hart-2@customer.example>',
        text: 'Any update?',
      }),
    );
    await t.runJobs({ only: ['channel.gmail_sync', 'ticket.on_inbound_received'] });
    await t.dropJobs('ai.on_inbound_ready');
    expect((await detailOf(letter.number)).ticket.status).toBe('triage');

    await retryAfter(outboundId, { seconds: 90 });
    expect((await outboundRow(outboundId)).status).toBe('sent');
    const detail = await detailOf(letter.number);
    expect(detail.ticket.status).toBe('triage');
    const inbound = detail.messages.filter((m) => m.direction === 'inbound');
    expect(inbound.map((m) => m.firstReplyAt)).toEqual([iso(t.clock.now()), null]);
    expect((await statusChanges(letter.number)).at(-1)).toEqual(['inbound', 'triage', 'system']);
    expect(eventsOf(onReplySent.name, outboundId)).toHaveLength(1);
  });

  it('R-SL-08 乱序只看系统外回复：「已发送」副本先挂进工单、到达早于它发出的来信随后才归并 → 不被这封系统回复结束计时（只覆盖提交时已归入的来信，M-2），照新来信处理：未回复、SLA 未到期、回到分诊中、发 ticket.inbound_ready 排流水线（待办 13 核对、协调者 2026-12-06 定）', async () => {
    const start = t.clock.now();
    const at = (minutes: number) => iso(new Date(start.getTime() + minutes * 60_000));
    // 0 分：第一封来信，流水线起草、落待审草稿
    gmail.deliver(directLetter(COM, 'Hugo Lam', start));
    await t.runJobs();
    const letter = await letterOf('<hugo.lam-1@customer.example>');
    expect((await detailOf(letter.number)).ticket.status).toBe('draft_review');

    // 1 分：提交回复，Gmail 报错进 E-04 重试
    t.clock.advance({ minutes: 1 });
    gmail.faults.failNext({ kind: 'error', status: 503 }, { operation: 'users.messages.send' });
    const { outboundId } = await replyTo(letter, 'req-hugo-1');
    await t.runJobs({ allowFailures: true });
    expect((await outboundRow(outboundId)).status).toBe('queued');

    // 2 分：第二封到达邮箱、入库，归并任务还没跑
    t.clock.advance({ minutes: 1 });
    gmail.deliver(
      directLetter(COM, 'Hugo Lam', t.clock.now(), {
        messageId: '<hugo.lam-2@customer.example>',
        text: 'Any update?',
      }),
    );
    await t.runJobs({ only: ['channel.gmail_sync'] });

    // 3 分：重试发出——「回复已发出」结束第一封的 SLA、工单转等客户；「已发送」副本同步回来，先挂进工单
    t.clock.advance({ minutes: 1 });
    await t.enqueue(sendOutboundJob, { outboundId });
    await t.runJobs({
      only: [
        'channel.send_outbound',
        'ticket.on_outbound_sent',
        'channel.gmail_sync',
        'ticket.on_outbound_synced',
      ],
    });
    const row = await outboundRow(outboundId);
    expect([row.status, iso(row.sent_at!)]).toEqual(['sent', at(3)]);
    expect(row.sent_message_id).not.toBeNull();
    let detail = await detailOf(letter.number);
    expect(detail.ticket.status).toBe('awaiting_customer');
    expect(detail.messages.map((m) => [m.direction, m.firstReplyAt])).toEqual([
      ['inbound', at(3)],
      ['outbound', null],
    ]);

    // 第二封随后才归并：到达（2 分）早于那封回复发出（3 分），但不被它结束计时
    received.length = 0;
    await t.runJobs({ only: ['ticket.on_inbound_received', onInboundReady.name] });
    const second = await letterOf('<hugo.lam-2@customer.example>');
    expect(second.ticketId).toBe(letter.ticketId);
    detail = await detailOf(letter.number);
    expect(detail.ticket.status).toBe('triage');
    const inbound = detail.messages.filter((m) => m.direction === 'inbound');
    expect(inbound.map((m) => [m.firstReplyAt, m.sla?.result ?? null])).toEqual([
      [at(3), 'met'],
      [null, 'pending'],
    ]);
    expect((await statusChanges(letter.number)).slice(-2)).toEqual([
      ['reply_sent', 'awaiting_customer', 'system'],
      ['inbound', 'triage', 'system'],
    ]);
    expect(received.filter((e) => e.queue === onInboundReady.name)).toEqual([
      {
        queue: onInboundReady.name,
        payload: { ticketId: letter.ticketId, messageId: second.messageId },
      },
    ]);

    // 排流水线：这封有自己的一次运行（随即起草、落待审草稿）
    await t.runJobs();
    const { rows: runs } = await t.runtime.db.execute<{ trigger: string; status: string }>(
      sql`SELECT trigger, status FROM ai.pipeline_run WHERE message_id = ${second.messageId}`,
    );
    expect(runs).toEqual([{ trigger: 'inbound', status: 'done' }]);
    expect((await detailOf(letter.number)).ticket.status).toBe('draft_review');
  });
});

describe('163 企业邮箱发信（SMTP + 补写「已发送」）', () => {
  it('SMTP 250 后先记 accepted 再 APPEND 进「已发送」：发出的与「已发送」里的是同一份原文，Message-ID 与两个回复头同 Gmail 的规则', async () => {
    imap.deliver(amazonLetter(AUTO, 'Hal Ives', t.clock.now()));
    await t.runJobs();
    const letter = await letterOf('<hal.ives-1@buyer.example>');
    const sentBefore = smtp.sentMessages.length;
    const { outboundId } = await replyTo(letter, 'req-hal-1');
    await t.runJobs();

    const row = await outboundRow(outboundId);
    expect(row).toMatchObject({
      status: 'sent',
      attempts: 1,
      mailbox: AUTO.mailbox,
      from_name: AUTO.name,
      to_addresses: [relayOf('Hal Ives')],
      in_reply_to: '<hal.ives-1@buyer.example>',
      references: ['<hal.ives-1@buyer.example>'],
    });
    expect(row.message_id).toMatch(/^<[0-9a-f-]{36}@forcome\.com>$/);
    expect(smtp.sentMessages).toHaveLength(sentBefore + 1);
    const sent = smtp.sentMessages.at(-1)!;
    expect(sent).toMatchObject({ address: AUTO.mailbox, recipients: [relayOf('Hal Ives')] });
    expect(await parsed(sent.raw)).toMatchObject({
      messageId: row.message_id,
      inReplyTo: '<hal.ives-1@buyer.example>',
      references: '<hal.ives-1@buyer.example>',
      from: { name: AUTO.name, address: AUTO.mailbox },
      subject: 'Re: Question about my order',
      attachments: 0,
    });
    const copies = imap
      .folderMessages(AUTO.mailbox, 'sent')
      .filter((m) => Buffer.from(m.raw).toString('utf8').includes(row.message_id));
    expect(copies).toHaveLength(1);
    expect(Buffer.from(copies[0]!.raw).equals(Buffer.from(sent.raw))).toBe(true);
    expect(await attemptOf('req-hal-1')).toMatchObject({ status: 'succeeded', tries: 1 });

    // 「已发送」下一次同步进来，按 Message-ID 关联回发信记录
    await t.enqueue(imapPollJob, {});
    await t.runJobs();
    expect((await outboundRow(outboundId)).sent_message_id).not.toBeNull();
    expect((await detailOf(letter.number)).ticket.status).toBe('awaiting_customer');
  });

  it('250 之后补写「已发送」失败：意图记录停在 accepted、发信记录停在发送中，1 分钟后再排补写，补上即已发送（不重发）', async () => {
    imap.deliver(amazonLetter(AUTO, 'Ida Jones', t.clock.now()));
    await t.runJobs();
    const letter = await letterOf('<ida.jones-1@buyer.example>');
    imap.faults.failNext({ kind: 'error', status: 500 }, { operation: 'append' });
    const sentBefore = smtp.sentMessages.length;
    const { outboundId } = await replyTo(letter, 'req-ida-1');
    await t.runJobs({ allowFailures: true });

    expect(smtp.sentMessages).toHaveLength(sentBefore + 1);
    expect(await outboundRow(outboundId)).toMatchObject({ status: 'sending', attempts: 1 });
    expect(await attemptOf('req-ida-1')).toMatchObject({ status: 'accepted', tries: 1 });
    const row = await outboundRow(outboundId);
    const inSent = () =>
      imap
        .folderMessages(AUTO.mailbox, 'sent')
        .filter((m) => Buffer.from(m.raw).toString('utf8').includes(row.message_id));
    expect(inSent()).toHaveLength(0);

    // 补写排在 1 分 5 秒后（意图记录满 1 分钟没活动才抢得到补写）
    expect(iso((await outboundRow(outboundId)).next_attempt_at!)).toBe(
      iso(new Date(t.clock.now().getTime() + 65_000)),
    );
    await retryAfter(outboundId, { minutes: 1, seconds: 5 });
    expect(await outboundRow(outboundId)).toMatchObject({ status: 'sent', attempts: 1 });
    expect(await attemptOf('req-ida-1')).toMatchObject({ status: 'succeeded', tries: 1 });
    expect(inSent()).toHaveLength(1);
    expect(smtp.sentMessages).toHaveLength(sentBefore + 1);
  });

  it('网易已把 SMTP 发出的信自动存进「已发送」（先决条件 4b 的另一种情况）：按 Message-ID 查到就不再 APPEND，「已发送」里只有一封', async () => {
    imap.deliver(amazonLetter(AUTO, 'Ivy Long', t.clock.now()));
    await t.runJobs();
    const letter = await letterOf('<ivy.long-1@buyer.example>');
    smtp.savesToSent = true;
    try {
      const { outboundId } = await replyTo(letter, 'req-ivy-1');
      await t.runJobs();

      const row = await outboundRow(outboundId);
      expect(row).toMatchObject({ status: 'sent', attempts: 1 });
      const copies = imap
        .folderMessages(AUTO.mailbox, 'sent')
        .filter((m) => Buffer.from(m.raw).toString('utf8').includes(row.message_id));
      expect(copies).toHaveLength(1);
      expect(await attemptOf('req-ivy-1')).toMatchObject({ status: 'succeeded', tries: 1 });
    } finally {
      smtp.savesToSent = false;
    }
  });

  it('Fake 注入：SMTP 4xx、5xx、连接断开都按 E-04 重试；连不上同时计入邮箱的连续失败（E-02）', async () => {
    imap.deliver(amazonLetter(AUTO, 'Jo Kent', t.clock.now()));
    await t.runJobs();
    const letter = await letterOf('<jo.kent-1@buyer.example>');
    smtp.faults.failNext(
      { kind: 'error', status: 451, message: '451 Temporary local problem' },
      { operation: 'smtp.send' },
    );
    const { outboundId } = await replyTo(letter, 'req-jo-1');
    await t.runJobs({ allowFailures: true });
    expect(await outboundRow(outboundId)).toMatchObject({ status: 'queued', attempts: 1 });
    expect((await outboundRow(outboundId)).last_error).toContain('451');

    smtp.faults.failNext(
      { kind: 'error', status: 554, message: '554 DT:SPM' },
      { operation: 'smtp.send' },
    );
    await retryAfter(outboundId, { minutes: 1 });
    expect(await outboundRow(outboundId)).toMatchObject({ status: 'queued', attempts: 2 });
    expect((await outboundRow(outboundId)).last_error).toContain('554');

    smtp.faults.disconnect();
    try {
      await retryAfter(outboundId, { minutes: 5 });
    } finally {
      smtp.faults.reconnect();
    }
    expect(await outboundRow(outboundId)).toMatchObject({ status: 'queued', attempts: 3 });
    // 收、发各记连续失败（待办 09 验收返工）：SMTP 连不上记在发信一侧
    expect(await failureCounts(AUTO.mailbox)).toEqual({ receive: 0, send: 1 });

    await retryAfter(outboundId, { minutes: 15 });
    expect(await outboundRow(outboundId)).toMatchObject({ status: 'sent', attempts: 4 });
    // 发出成功清零发信一侧（之后的用例从 0 算）
    expect(await failureCounts(AUTO.mailbox)).toEqual({ receive: 0, send: 0 });
  });
});

describe('退信（AC-TK-30、E-31）', () => {
  it('AC-TK-30：我方发给 Shopify 客户的回复被退信（multipart/report，mailer-daemon）→ 不建客户工单，关联回原发信记录、标退信，站内通知发送人', async () => {
    gmail.deliver(directLetter(COM, 'Kim Lowe', t.clock.now()));
    await t.runJobs();
    const letter = await letterOf('<kim.lowe-1@customer.example>');
    gmail.bounce(customerOf('Kim Lowe'));
    const { outboundId } = await replyTo(letter, 'req-kim-1');
    const ticketsBefore = await t.runtime.db.execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM ticket.ticket`,
    );
    await t.runJobs();

    const row = await outboundRow(outboundId);
    expect(row).toMatchObject({
      status: 'failed',
      bounce_reason: '550 5.1.1 The email account that you tried to reach does not exist',
    });
    expect(row.bounced_at).not.toBeNull();
    // 退信原文入库（可查看），但不建工单、不进未归属队列
    const { rows: bounce } = await t.runtime.db.execute<{ from_address: string; id: string }>(
      sql`SELECT id, from_address FROM channel.message WHERE id = ${row.bounce_message_id}`,
    );
    expect(bounce).toEqual([
      { id: row.bounce_message_id, from_address: 'mailer-daemon@googlemail.com' },
    ]);
    const ticketsAfter = await t.runtime.db.execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM ticket.ticket`,
    );
    expect(ticketsAfter.rows[0]!.n).toBe(ticketsBefore.rows[0]!.n);
    const { rows: attached } = await t.runtime.db.execute(
      sql`SELECT 1 FROM ticket.ticket_message WHERE channel_message_id = ${row.bounce_message_id}`,
    );
    expect(attached).toEqual([]);

    expect(await newNotices(sender, ['reply_send_failed', 'reply_bounced'])).toEqual([
      {
        type: 'reply_bounced',
        title: '回复被退信',
        body: 'Kim Lowe · 550 5.1.1 The email account that you tried to reach does not exist',
        object: { type: 'ticket', id: letter.number, label: letter.number },
      },
    ]);
    gmail.stopBouncing(customerOf('Kim Lowe'));
  });

  it('E-31：发往亚马逊中转地址的回复被拒收（163 SMTP，退信自己的头不指向原信，只在附带的原信头里）→ 同样关联回原发信记录、拒收原因记下', async () => {
    imap.deliver(amazonLetter(AUTO, 'Lia Moon', t.clock.now()));
    await t.runJobs();
    const letter = await letterOf('<lia.moon-1@buyer.example>');
    const reason = '550 5.7.1 Message rejected: sender not approved for buyer-seller messaging';
    smtp.bounce(relayOf('Lia Moon'), reason);
    const { outboundId } = await replyTo(letter, 'req-lia-1');
    // 退信落进收件箱，IDLE 通知后同步进来
    await t.runJobs();
    const row = await outboundRow(outboundId);
    expect(row).toMatchObject({ status: 'failed', bounce_reason: reason, last_error: reason });
    expect(await newNotices(sender, ['reply_bounced'])).toEqual([
      expect.objectContaining({ title: '回复被退信', body: `Lia Moon · ${reason}` }),
    ]);
    smtp.stopBouncing(relayOf('Lia Moon'));
  });

  it('对不上我方发信记录的退信（坐席在邮箱里直接回的）：不建客户工单，入库就按原因「退信」归档，可在「已归档来信」恢复（合并期待办 15）', async () => {
    const raw = Buffer.from(
      [
        `Message-ID: <stray-bounce@bounce.example>`,
        `Date: ${t.clock.now().toUTCString()}`,
        'From: Mail Delivery Subsystem <mailer-daemon@googlemail.com>',
        `To: ${COM.mailbox}`,
        'Subject: Delivery Status Notification (Failure)',
        'In-Reply-To: <sent-outside-system@forcome.com>',
        'MIME-Version: 1.0',
        'Content-Type: text/plain; charset=utf-8',
        '',
        'Your message was not delivered.',
        '',
      ].join('\r\n'),
    );
    gmail.deliverRaw(COM.mailbox, new Uint8Array(raw), t.clock.now());
    await t.runJobs();
    const { rows } = await t.runtime.db.execute(sql`
      SELECT m.archived_reason,
             (SELECT count(*)::int FROM ticket.ticket_message tm WHERE tm.channel_message_id = m.id) AS attached
        FROM channel.message m
       WHERE m.rfc_message_id = '<stray-bounce@bounce.example>'`);
    expect(rows).toEqual([{ archived_reason: 'bounce', attached: 0 }]);
  });
});

describe('R-ST-03：同一店铺身份发出，禁止跨店铺', () => {
  it('来信不是工单所在店铺的：channel 拒绝（CrossStoreReplyError），不建发信记录；回复的来信不在这张工单里也拒绝', async () => {
    gmail.deliver(directLetter(COM, 'Max Nolan', t.clock.now()));
    gmail.deliver(directLetter(MX, 'Nia Ortiz', t.clock.now()));
    await t.runJobs();
    const max = await letterOf('<max.nolan-1@customer.example>');
    const nia = await letterOf('<nia.ortiz-1@customer.example>');
    await expect(
      transaction(t.runtime, (tx) =>
        channelSendReply(tx, {
          ticketId: max.ticketId,
          storeId: DIRECT.id,
          inReplyTo: max.messageId,
          body: 'x',
          replyType: null,
          senderId: liTing.id,
          idempotencyKey: 'req-cross-1',
        }),
      ),
    ).rejects.toBeInstanceOf(CrossStoreReplyError);
    await expect(
      transaction(t.runtime, (tx) =>
        sendReply(tx, {
          ticketId: max.ticketId,
          inReplyTo: nia.messageId,
          body: 'x',
          replyType: null,
          senderId: liTing.id,
          idempotencyKey: 'req-cross-2',
          manual: false,
        }),
      ),
    ).rejects.toThrow('回复的来信不在这张工单里');
    const { rows } = await t.runtime.db.execute(
      sql`SELECT 1 FROM channel.outbound WHERE idempotency_key IN ('req-cross-1', 'req-cross-2')`,
    );
    expect(rows).toEqual([]);
  });
});

describe('E-02：邮箱连接中断时进待发队列；收、发各记连续失败，任一边满 3 次为连接异常，两边都好才恢复', () => {
  it('Gmail 收信中断：连续 3 轮同步失败为连接异常，期间的回复直接进待发队列；恢复后第一轮收信同步完成（断开期间的来信先入库）再按提交顺序发出', async () => {
    gmail.deliver(directLetter(MX, 'Uma Vance', t.clock.now()));
    gmail.deliver(directLetter(MX, 'Val West', t.clock.now()));
    await t.runJobs();
    const uma = await letterOf('<uma.vance-1@customer.example>');
    const val = await letterOf('<val.west-1@customer.example>');
    gmail.faults.failNext({ kind: 'timeout' }, { operation: 'users.history.list', times: 3 });
    for (let round = 0; round < 3; round += 1) {
      t.clock.advance({ minutes: 1 });
      await t.enqueue(gmailSyncJob, { mailbox: MX.mailbox });
      await t.runJobs({ only: ['channel.gmail_sync'], allowFailures: true });
    }
    expect(await failureCounts(MX.mailbox)).toEqual({ receive: 3, send: 0 });
    expect(await newNotices(admin, ['channel_disconnected'])).toEqual([
      expect.objectContaining({ title: 'Gmail 连接异常' }),
    ]);
    const issue = await cardIssue('gmail', MX.mailbox);
    expect(issue).toMatchObject({ status: 'error', failures: 3 });
    expect(issue!.sendOnly).toBeUndefined();

    const first = await replyTo(uma, 'req-uma-vance-1');
    t.clock.advance({ minutes: 1 });
    const second = await replyTo(val, 'req-val-west-1');
    for (const { outboundId } of [first, second]) {
      expect(await outboundRow(outboundId)).toMatchObject({
        status: 'queued',
        attempts: 0,
        next_attempt_at: null,
      });
    }
    const sentBefore = gmail.sentMessages.length;

    // 恢复：断开期间到的来信先随这一轮同步入库，同步成功的同一事务排冲刷，之后才发
    gmail.deliver(directLetter(MX, 'Wes Young', t.clock.now()));
    await t.enqueue(gmailPollJob, {});
    await t.runJobs({ only: ['channel.gmail_poll', 'channel.gmail_sync'] });
    expect(gmail.sentMessages).toHaveLength(sentBefore);
    expect((await t.receivedMail({ mailbox: MX.mailbox })).map((m) => m.from.address)).toContain(
      customerOf('Wes Young'),
    );
    await t.runJobs();
    const sent = gmail.sentMessages.slice(sentBefore);
    const [a, b] = [await outboundRow(first.outboundId), await outboundRow(second.outboundId)];
    expect(await Promise.all(sent.map(async (m) => (await parsed(m.raw)).messageId))).toEqual([
      a.message_id,
      b.message_id,
    ]);
    expect([a.status, b.status]).toEqual(['sent', 'sent']);
    expect(await newNotices(admin, ['channel_recovered'])).toEqual([
      expect.objectContaining({ title: 'Gmail 已恢复' }),
    ]);
  });

  it('Gmail 发信中断：发信登录失败（401）记在发信一侧，满 3 次为连接异常，这封移进待发队列（不算用掉重试）；收信同步成功不清发信一侧、仍不发；「重新检测」发信权限通过即恢复，不等收信、按提交顺序发出', async () => {
    gmail.deliver(directLetter(MX, 'Ona Price', t.clock.now()));
    gmail.deliver(directLetter(MX, 'Pia Quinn', t.clock.now()));
    await t.runJobs();
    const ona = await letterOf('<ona.price-1@customer.example>');
    const pia = await letterOf('<pia.quinn-1@customer.example>');
    gmail.faults.failNext(
      { kind: 'error', status: 401, message: 'Invalid Credentials' },
      { operation: 'users.messages.send', times: 3 },
    );
    const first = await replyTo(ona, 'req-ona-1');
    await t.runJobs({ allowFailures: true });
    await retryAfter(first.outboundId, { minutes: 1 });
    await retryAfter(first.outboundId, { minutes: 5 });
    expect(await outboundRow(first.outboundId)).toMatchObject({
      status: 'queued',
      attempts: 0,
      next_attempt_at: null,
    });
    expect(await failureCounts(MX.mailbox)).toEqual({ receive: 0, send: 3 });
    // 只有发信异常：标题照 11.4 不变，说明写发信失败、来信照常收取；横幅带 sendOnly（「Gmail 发信中断，回复暂存待发队列」）
    expect(await newNotices(admin, ['channel_disconnected'])).toEqual([
      expect.objectContaining({
        title: 'Gmail 连接异常',
        body: await sendOnlyNoticeBody(MX.mailbox),
      }),
    ]);
    expect(await cardIssue('gmail', MX.mailbox)).toMatchObject({
      status: 'error',
      failures: 3,
      sendOnly: true,
    });
    expect(await alertOf('gmail')).toMatchObject({ targets: [MX.mailbox], sendOnly: true });

    t.clock.advance({ minutes: 1 });
    const second = await replyTo(pia, 'req-pia-1');
    expect(await outboundRow(second.outboundId)).toMatchObject({
      status: 'queued',
      next_attempt_at: null,
    });
    const sentBefore = gmail.sentMessages.length;

    // 收信照常：来信入库，但发信一侧不清零，邮箱仍是连接异常，待发的不发
    gmail.deliver(directLetter(MX, 'Ray Sato', t.clock.now()));
    await t.enqueue(gmailPollJob, {});
    await t.runJobs({ allowFailures: true });
    expect((await t.receivedMail({ mailbox: MX.mailbox })).map((m) => m.from.address)).toContain(
      customerOf('Ray Sato'),
    );
    expect(await failureCounts(MX.mailbox)).toEqual({ receive: 0, send: 3 });
    expect(await cardIssue('gmail', MX.mailbox)).toMatchObject({ status: 'error', sendOnly: true });
    expect(gmail.sentMessages).toHaveLength(sentBefore);
    expect(await newNotices(admin, ['channel_recovered'])).toEqual([]);

    // 「重新检测」：发信权限（换 gmail.send 的新令牌）通过即清零发信一侧，这一刻恢复并冲刷待发队列
    t.clock.advance({ minutes: 2 });
    const recheck = await admin.post('/api/channel/connection-tests/gmail');
    expect(recheck.status, await recheck.clone().text()).toBe(200);
    expect(await failureCounts(MX.mailbox)).toEqual({ receive: 0, send: 0 });
    expect(await newNotices(admin, ['channel_recovered'])).toEqual([
      expect.objectContaining({
        title: 'Gmail 已恢复',
        body: `${MX.mailbox} 已重新连接，补拉 0 封来信`,
      }),
    ]);
    await t.runJobs();
    const sent = gmail.sentMessages.slice(sentBefore);
    const [a, b] = [await outboundRow(first.outboundId), await outboundRow(second.outboundId)];
    expect(await Promise.all(sent.map(async (m) => (await parsed(m.raw)).messageId))).toEqual([
      a.message_id,
      b.message_id,
    ]);
    expect([a.status, b.status]).toEqual(['sent', 'sent']);
  });

  it('163 企业邮箱只有 SMTP 坏了：IMAP 照常、SMTP 连续 3 次登录失败为连接异常并通知，卡上写 SMTP 的恢复指引（sendOnly）、不写来信暂存；之后的回复直接进待发队列；「重新检测」SMTP 登录成功后恢复，按提交顺序发出', async () => {
    imap.deliver(amazonLetter(AUTO, 'Kim Lund', t.clock.now()));
    imap.deliver(amazonLetter(AUTO, 'Lea Moss', t.clock.now()));
    await t.runJobs();
    const kim = await letterOf('<kim.lund-1@buyer.example>');
    const lea = await letterOf('<lea.moss-1@buyer.example>');
    smtp.rejectLogin(AUTO.mailbox, 'auth_failed');
    const first = await replyTo(kim, 'req-kim-lund-1');
    await t.runJobs({ allowFailures: true });
    await retryAfter(first.outboundId, { minutes: 1 });
    await retryAfter(first.outboundId, { minutes: 5 });
    expect(await outboundRow(first.outboundId)).toMatchObject({
      status: 'queued',
      attempts: 0,
      next_attempt_at: null,
    });
    expect(await failureCounts(AUTO.mailbox)).toEqual({ receive: 0, send: 3 });
    expect(await newNotices(admin, ['channel_disconnected'])).toEqual([
      {
        type: 'channel_disconnected',
        title: '163 企业邮箱连接异常',
        body: await sendOnlyNoticeBody(AUTO.mailbox),
        object: { type: 'channel', id: 'qiye163', label: 'P18 · 163 企业邮箱' },
      },
    ]);
    expect(await cardIssue('qiye163', AUTO.mailbox)).toMatchObject({
      status: 'error',
      failures: 3,
      sendOnly: true,
    });
    expect(await alertOf('qiye163')).toMatchObject({ targets: [AUTO.mailbox], sendOnly: true });

    t.clock.advance({ minutes: 1 });
    const second = await replyTo(lea, 'req-lea-moss-1');
    expect(await outboundRow(second.outboundId)).toMatchObject({
      status: 'queued',
      next_attempt_at: null,
    });
    // 收信照常（IMAP 没坏）：来信入库，发信一侧不清零，待发的不发
    imap.deliver(amazonLetter(AUTO, 'Max Nash', t.clock.now()));
    await t.runJobs({ allowFailures: true });
    await letterOf('<max.nash-1@buyer.example>');
    expect(await failureCounts(AUTO.mailbox)).toEqual({ receive: 0, send: 3 });
    expect(await outboundRow(second.outboundId)).toMatchObject({ status: 'queued' });

    // 管理员在网易后台重新开了 SMTP，点「重新检测」：SMTP 登录成功清零发信一侧，这一刻恢复、冲刷待发队列（不等收信）
    smtp.acceptLogin(AUTO.mailbox);
    const sentBefore = smtp.sentMessages.length;
    t.clock.advance({ minutes: 2 });
    const recheck = await admin.post('/api/channel/connection-tests/qiye163');
    expect(recheck.status, await recheck.clone().text()).toBe(200);
    expect(await newNotices(admin, ['channel_recovered'])).toEqual([
      expect.objectContaining({
        title: '163 企业邮箱已恢复',
        body: `${AUTO.mailbox} 已重新连接，补拉 0 封来信`,
      }),
    ]);
    await t.runJobs();
    const [a, b] = [await outboundRow(first.outboundId), await outboundRow(second.outboundId)];
    expect([a.status, b.status]).toEqual(['sent', 'sent']);
    const sent = smtp.sentMessages.slice(sentBefore);
    expect(await Promise.all(sent.map(async (m) => (await parsed(m.raw)).messageId))).toEqual([
      a.message_id,
      b.message_id,
    ]);
    expect(await failureCounts(AUTO.mailbox)).toEqual({ receive: 0, send: 0 });
  });

  it('收信同步成功不清发信一侧：SMTP 失败与收信成功交替，发信一侧照样累计到 3 次为连接异常；按行测试 SMTP 通过不改连接状态（测的是没保存的配置），「重新检测」通过才恢复', async () => {
    imap.deliver(amazonLetter(AUTO, 'Ned Ortiz', t.clock.now()));
    await t.runJobs();
    const letter = await letterOf('<ned.ortiz-1@buyer.example>');
    smtp.rejectLogin(AUTO.mailbox, 'auth_failed');
    const { outboundId } = await replyTo(letter, 'req-ned-ortiz-1');
    await t.runJobs({ allowFailures: true });
    expect(await failureCounts(AUTO.mailbox)).toEqual({ receive: 0, send: 1 });

    // 收信成功用别的客户的来信（同一客户又来信会被发出前复核拦下，待办 11）
    for (const [n, minutes] of [
      [1, 1],
      [2, 5],
    ] as const) {
      imap.deliver(amazonLetter(AUTO, 'Uma Reyes', t.clock.now(), n));
      await t.runJobs({ allowFailures: true });
      await letterOf(`<uma.reyes-${n}@buyer.example>`);
      expect((await failureCounts(AUTO.mailbox))!.receive).toBe(0);
      await retryAfter(outboundId, { minutes });
    }
    expect(await failureCounts(AUTO.mailbox)).toEqual({ receive: 0, send: 3 });
    expect(await cardIssue('qiye163', AUTO.mailbox)).toMatchObject({
      status: 'error',
      failures: 3,
    });
    expect(await newNotices(admin, ['channel_disconnected'])).toEqual([
      expect.objectContaining({ title: '163 企业邮箱连接异常' }),
    ]);
    expect(await outboundRow(outboundId)).toMatchObject({
      status: 'queued',
      next_attempt_at: null,
    });

    // 店铺抽屉里按行「测试连接」（K8）：SMTP 一行通过，但测的是抽屉里当前填的、还没保存的配置——不改连接状态（PRD P18），发信计数不变
    smtp.acceptLogin(AUTO.mailbox);
    const test = await admin.post('/api/channel/mailbox-tests', {
      address: AUTO.mailbox,
      imapHost: 'imap.qiye.163.com',
      imapPort: 993,
      storeId: AUTO.id,
    });
    expect(test.status, await test.clone().text()).toBe(200);
    expect(mailboxTestResultSchema.parse(await test.json()).smtp.ok).toBe(true);
    expect(await failureCounts(AUTO.mailbox)).toEqual({ receive: 0, send: 3 });
    expect(await cardIssue('qiye163', AUTO.mailbox)).toMatchObject({
      status: 'error',
      sendOnly: true,
    });
    expect(await newNotices(admin, ['channel_recovered'])).toEqual([]);
    await t.runJobs();
    expect(await outboundRow(outboundId)).toMatchObject({
      status: 'queued',
      next_attempt_at: null,
    });

    // 渠道卡「重新检测」用已保存的配置：SMTP 登录成功清零发信一侧，恢复并发出
    const recheck = await admin.post('/api/channel/connection-tests/qiye163');
    expect(recheck.status, await recheck.clone().text()).toBe(200);
    expect(await failureCounts(AUTO.mailbox)).toEqual({ receive: 0, send: 0 });
    expect(await newNotices(admin, ['channel_recovered'])).toEqual([
      expect.objectContaining({ title: '163 企业邮箱已恢复' }),
    ]);
    await t.runJobs();
    expect(await outboundRow(outboundId)).toMatchObject({ status: 'sent' });
  });

  it('AC-TK-26（163 企业邮箱，带 SMTP）：授权码失效时 SMTP 登录连续失败到 3 次为连接异常，回复进待发队列；管理员重新填写授权码后恢复，发「163 企业邮箱已恢复」，待发的回复随后发出', async () => {
    imap.deliver(amazonLetter(AUTO, 'Sam Tate', t.clock.now()));
    await t.runJobs();
    const letter = await letterOf('<sam.tate-1@buyer.example>');
    smtp.rejectLogin(AUTO.mailbox, 'auth_failed');
    const { outboundId } = await replyTo(letter, 'req-sam-1');
    await t.runJobs({ allowFailures: true });
    await retryAfter(outboundId, { minutes: 1 });
    await retryAfter(outboundId, { minutes: 5 });
    expect(await outboundRow(outboundId)).toMatchObject({
      status: 'queued',
      next_attempt_at: null,
    });
    expect((await outboundRow(outboundId)).last_error).toContain('auth_failed');

    const settings = channelSettingsSchema.parse(
      await (await admin.get('/api/channel/settings')).json(),
    );
    expect(settings.channels.find((c) => c.kind === 'qiye163')).toMatchObject({
      status: 'error',
      issues: [{ target: AUTO.mailbox, status: 'error', failures: 3 }],
    });
    // 这里只有 SMTP 登录失败（IMAP 照常收信）：通知写只有发信异常的说明
    expect(await newNotices(admin, ['channel_disconnected'])).toEqual([
      {
        type: 'channel_disconnected',
        title: '163 企业邮箱连接异常',
        body: await sendOnlyNoticeBody(AUTO.mailbox),
        object: { type: 'channel', id: 'qiye163', label: 'P18 · 163 企业邮箱' },
      },
    ]);

    // 管理员在 P18 重新填写授权码（网易后台重新生成的）：常驻连接重连、先同步一次，恢复后冲刷待发队列
    smtp.acceptLogin(AUTO.mailbox);
    const store = settings.stores.find((s) => s.id === AUTO.id)!;
    const row: StoreMailboxInput = {
      address: AUTO.mailbox,
      provider: 'qiye163',
      imapHost: 'imap.qiye.163.com',
      imapPort: 993,
      smtpHost: 'smtp.qiye.163.com',
      smtpPort: 465,
      authCode: 'renewed-code-2',
    };
    const res = await admin.put(`/api/channel/stores/${AUTO.id}`, {
      name: store.name,
      platform: store.platform,
      sites: store.sites,
      defaultSite: store.defaultSite,
      mailboxes: [row],
      platformId: store.platformId,
      version: store.version,
    });
    expect(res.status, await res.clone().text()).toBe(200);
    await t.runJobs();
    expect(await newNotices(admin, ['channel_recovered'])).toEqual([
      expect.objectContaining({ title: '163 企业邮箱已恢复' }),
    ]);
    expect(await outboundRow(outboundId)).toMatchObject({ status: 'sent', attempts: 1 });
    expect((await detailOf(letter.number)).ticket.status).toBe('awaiting_customer');
  });
});

describe('来信附件（channel.attachment）', () => {
  const composer = nodemailer.createTransport({
    streamTransport: true,
    buffer: true,
    newline: 'windows',
  });
  const photo = Buffer.from('fake-jpeg-bytes-of-a-broken-hose');
  const logo = Buffer.from('fake-png-logo');

  async function mailWithAttachments(customer: string, n: number) {
    const info = await composer.sendMail({
      from: { name: customer, address: customerOf(customer) },
      to: COM.mailbox,
      subject: 'Broken hose',
      text: 'See the photo attached.',
      html: '<p>See the photo attached.</p><img src="cid:logo@customer.example">',
      messageId: `<${slug(customer)}-att-${n}@customer.example>`,
      date: t.clock.now(),
      attachments: [
        { filename: 'hose.JPG', content: photo, contentType: 'IMAGE/JPEG' },
        {
          filename: 'logo.png',
          content: logo,
          contentType: 'image/png',
          cid: 'logo@customer.example',
        },
      ],
    });
    return new Uint8Array(info.message as Buffer);
  }

  it('来信的附件按内容哈希存一份文件、一行 attachment，记 MIME 类型（小写）与大小；每封信记自己的文件名、顺序、内联与 Content-ID', async () => {
    gmail.deliverRaw(COM.mailbox, await mailWithAttachments('Tom Ueda', 1), t.clock.now());
    gmail.deliverRaw(COM.mailbox, await mailWithAttachments('Uma Vale', 1), t.clock.now());
    await t.runJobs();
    const hash = (content: Buffer) => createHash('sha256').update(content).digest('hex');
    const { rows } = await t.runtime.db.execute<{
      rfc_message_id: string;
      position: number;
      filename: string;
      content_type: string;
      inline: boolean;
      content_id: string | null;
      content_hash: string;
      size: number;
      storage_path: string;
      attachment_type: string;
    }>(sql`
      SELECT m.rfc_message_id, ma.position, ma.filename, ma.content_type, ma.inline, ma.content_id,
             a.content_hash, a.size, a.storage_path, a.content_type AS attachment_type
        FROM channel.message_attachment ma
        JOIN channel.message m ON m.id = ma.message_id
        JOIN channel.attachment a ON a.id = ma.attachment_id
       WHERE m.rfc_message_id IN ('<tom.ueda-att-1@customer.example>', '<uma.vale-att-1@customer.example>')
       ORDER BY m.rfc_message_id DESC, ma.position`);
    // 顺序按信里的 MIME 树：内联的 logo 在 multipart/related 里，排在后面那个附件之前
    const photoRow = {
      position: 1,
      filename: 'hose.JPG',
      content_type: 'image/jpeg',
      inline: false,
      content_id: null,
      content_hash: hash(photo),
      size: photo.byteLength,
      storage_path: `${hash(photo).slice(0, 2)}/${hash(photo)}`,
      attachment_type: 'image/jpeg',
    };
    const logoRow = {
      position: 0,
      filename: 'logo.png',
      content_type: 'image/png',
      inline: true,
      content_id: 'logo@customer.example',
      content_hash: hash(logo),
      size: logo.byteLength,
      storage_path: `${hash(logo).slice(0, 2)}/${hash(logo)}`,
      attachment_type: 'image/png',
    };
    expect(rows).toEqual([
      { rfc_message_id: '<uma.vale-att-1@customer.example>', ...logoRow },
      { rfc_message_id: '<uma.vale-att-1@customer.example>', ...photoRow },
      { rfc_message_id: '<tom.ueda-att-1@customer.example>', ...logoRow },
      { rfc_message_id: '<tom.ueda-att-1@customer.example>', ...photoRow },
    ]);
    // 同一份内容只存一行、一个文件；文件内容的哈希对得上
    const { rows: stored } = await t.runtime.db.execute<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM channel.attachment WHERE content_hash IN (${hash(photo)}, ${hash(logo)})`);
    expect(stored[0]!.n).toBe(2);
    for (const content of [photo, logo]) {
      const file = await readFile(
        join(t.runtime.attachmentDir, hash(content).slice(0, 2), hash(content)),
      );
      expect(createHash('sha256').update(file).digest('hex')).toBe(hash(content));
    }
  });
});
