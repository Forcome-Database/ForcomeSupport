import { randomUUID } from 'node:crypto';
import { businessDateTime } from '@forcome/calendar';
import {
  amazonDomains,
  myOutboundsSchema,
  notificationListSchema,
  replyComposerSchema,
  replySendResultSchema,
  ticketDetailSchema,
  type ReplyComposer,
  type TicketDetail,
} from '@forcome/contracts';
import { getDemoFixture } from '@forcome/fixtures';
import { sql } from 'drizzle-orm';
import PostalMime from 'postal-mime';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createJobHandlers, eventRegistry } from '../src/jobs';
import {
  ACCEPTED_STALE,
  gmailSyncJob,
  imapPollJob,
  mailboxSyncedEvent,
  MANUAL_SYNC_WAIT,
  OUTBOUND_STALE,
  outboundHeldEvent,
  outboundUnknownEvent,
  outboundWatchdogJob,
  SENT_CHECK_AFTER,
  SENT_CHECK_GIVE_UP,
  sendOutboundJob,
  UNSYNCED_DEFER,
  UNSYNCED_LIMIT,
} from '../src/modules/channel';
import { attemptSend } from '../src/modules/channel/outbound';
import { waitForMailboxSync } from '../src/modules/channel/outbound-gate';
import {
  createEventRegistry,
  handleJob,
  silentLogger,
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
import {
  sendReply,
  ticketOutboundGate,
  ticketReplySentEvent,
  type TicketReplyInput,
} from '../src/modules/ticket';
import type { ApiClient } from './api-client';
import { NO_SYNC_WAIT, startTestHarness, type TestHarness } from './harness';
import { interleave } from './tx-barrier';

/*
 * 发信通道 ②（合并期待办 11；规格 3.5「发出前再核对」「结果不明不自动重发」、1.8「发信记录」「意图记录」的兜底、5.3 竞争表
 * 「发信排队或重试中 vs 客户又来信」，PRD E-35、AC-TK-34、AC-TK-35，N-M2、C-3、M-2、N-S9、N-S11）：
 * 来信经 Fake Gmail / Fake IMAP 进来、归并成工单 → 经 ticket.sendReply 建发信记录（手动发送带发送人；自动发送带 auto_send_id、
 * 绑定回复带 approval_id，两者带邮箱同步的参照时刻 sync_ref_at）→ 跑任务、推时钟、注入故障 → 断言发信记录、事件、通知、回复框与接口。
 * 测试里的任务不管 startAfter（run-jobs.ts）：顺延、等查「已发送」排上的任务会被立即取到、按「还没到时刻」跳过；推进时钟后再排一次
 * channel.send_outbound 就是到点的那一次。坐席手动发送开头等邮箱同步的节奏由夹具换成不等（NO_SYNC_WAIT），等待本身单测在最后一组。
 */

const fixture = getDemoFixture();
const storeNamed = (name: string) => fixture.stores.find((s) => s.name === name)!;
/** Shopify（Gmail）：直邮客户 */
const COM = storeNamed('forcome.com');
/** Shopify（Gmail）：连接异常（待发队列）的用例单用 */
const MX = storeNamed('forcome.mx');
/** 亚马逊（163 企业邮箱，SMTP 发信 + 补写「已发送」） */
const AUTO = storeNamed('Forcome Auto');
const RELAY_US = amazonDomains.US.relay;
const liTing = fixture.members.find((m) => m.name === '李婷')!;
const chenChen = fixture.members.find((m) => m.name === '陈晨')!;

const BODY = 'Hi, your order is on the way.';
const slug = (name: string) => name.toLowerCase().replace(/\W+/g, '.');
const iso = (at: Date | string) => new Date(at).toISOString();
const clockOf = (at: Date | string) => businessDateTime(new Date(at)).slice(11, 16);
const after = (at: Date, duration: { minutes?: number; seconds?: number }) =>
  new Date(at.getTime() + ((duration.minutes ?? 0) * 60 + (duration.seconds ?? 0)) * 1000);

/** 直邮客户来信（Shopify 店铺）；n 是这位客户的第几封 */
function directLetter(
  store: { mailbox: string },
  customer: string,
  at: Date,
  n = 1,
): FakeMailInput {
  return {
    to: store.mailbox,
    from: { name: customer, address: `${slug(customer)}@customer.example` },
    subject: 'Where is my order?',
    text: n === 1 ? `Hello from ${customer}` : `Any update? (${n})`,
    at,
    messageId: `<${slug(customer)}-${n}@customer.example>`,
  };
}

/** 亚马逊买家消息（经中转地址） */
function amazonLetter(store: { mailbox: string }, buyer: string, at: Date, n = 1): FakeMailInput {
  return {
    to: store.mailbox,
    from: { name: buyer, address: `${slug(buyer)}@${RELAY_US}` },
    subject: 'Question about my order',
    text: n === 1 ? `Hello from ${buyer}` : `Any update? (${n})`,
    at,
    messageId: `<${slug(buyer)}-${n}@buyer.example>`,
  };
}

const onHeld = subscribe(outboundHeldEvent, 'testobs');
const onUnknown = subscribe(outboundUnknownEvent, 'testobs');
const onMailboxSynced = subscribe(mailboxSyncedEvent, 'testobs');
const onReplySent = subscribe(ticketReplySentEvent, 'testobs');
const received: { queue: string; payload: Record<string, unknown> }[] = [];

function recorder<T extends object>(job: JobDefinition<T>) {
  return handleJob(job, (payload) => {
    const { _event: _envelope, ...rest } = payload as Record<string, unknown>;
    received.push({ queue: job.name, payload: rest });
    return Promise.resolve();
  });
}

const eventsOf = (queue: string, outboundId: string) =>
  received.filter((e) => e.queue === queue && e.payload.outboundId === outboundId);
const payloadsOf = (queue: string, outboundId: string) =>
  eventsOf(queue, outboundId).map((e) => e.payload);
const syncedEvents = (mailbox: string) =>
  received.filter((e) => e.queue === onMailboxSynced.name && e.payload.mailbox === mailbox);

let t: TestHarness;
let gmail: FakeGmail;
let imap: FakeImap;
let smtp: FakeSmtp;
let admin: ApiClient;
let supervisor: ApiClient;
let liting: ApiClient;
let chenchen: ApiClient;
const seenNotices = new Set<string>();

/** 某封来信（按 Message-ID）：入库的 id、所在工单 */
async function letterOf(rfcMessageId: string) {
  const { rows } = await t.runtime.db.execute<{
    message_id: string;
    ticket_id: string;
    number: string;
    received_at: Date | string;
  }>(sql`
    SELECT m.id AS message_id, k.id AS ticket_id, k.number, m.received_at
      FROM channel.message m
      JOIN ticket.ticket_message tm ON tm.channel_message_id = m.id
      JOIN ticket.ticket k ON k.id = tm.ticket_id
     WHERE m.rfc_message_id = ${rfcMessageId} AND m.direction = 'inbound'
       AND m.duplicate_of_id IS NULL`);
  expect(rows, `来信 ${rfcMessageId} 没有归到工单`).toHaveLength(1);
  const row = rows[0]!;
  return {
    messageId: row.message_id,
    ticketId: row.ticket_id,
    number: row.number,
    receivedAt: new Date(row.received_at),
  };
}

type Letter = Awaited<ReturnType<typeof letterOf>>;

/** 给某封来信所在的工单发回复（ticket.sendReply，在一个事务里）：默认李婷手动发送（系统侧测试不经编辑锁） */
async function replyTo(letter: Letter, key: string, extra: Partial<TicketReplyInput> = {}) {
  return transaction(t.runtime, (tx) =>
    sendReply(tx, {
      ticketId: letter.ticketId,
      inReplyTo: letter.messageId,
      body: BODY,
      replyType: 'conclusive',
      senderId: liTing.id,
      idempotencyKey: key,
      manual: false,
      ...extra,
    }),
  );
}

/** 自动发送（没有发送人，参照时刻为到点时刻 send_at） */
const autoSend = (sendAt: Date): Partial<TicketReplyInput> => ({
  senderId: null,
  autoSendId: randomUUID(),
  syncRefAt: sendAt,
});

interface OutboundRow {
  status: string;
  attempts: number;
  next_attempt_at: string | null;
  sent_at: string | null;
  last_error: string | null;
  message_id: string;
  held_message_id: string | null;
  resent_as_id: string | null;
  result_unknown_at: string | null;
  first_deferred_at: string | null;
  sender_id: string | null;
}

async function outboundRow(id: string): Promise<OutboundRow> {
  const { rows } = await t.runtime.db.execute<OutboundRow & Record<string, unknown>>(sql`
    SELECT status, attempts, next_attempt_at, sent_at, last_error, message_id, held_message_id, resent_as_id,
           result_unknown_at, first_deferred_at, sender_id
      FROM channel.outbound WHERE id = ${id}`);
  const row = rows[0]!;
  const stamp = (v: unknown) => (v === null ? null : iso(v as string));
  return {
    ...row,
    next_attempt_at: stamp(row.next_attempt_at),
    sent_at: stamp(row.sent_at),
    result_unknown_at: stamp(row.result_unknown_at),
    first_deferred_at: stamp(row.first_deferred_at),
  };
}

/** 发信的意图记录（幂等键 outbound:<发信记录的幂等键>） */
async function attemptOf(key: string) {
  const { rows } = await t.runtime.db.execute<{ status: string; tries: number }>(
    sql`SELECT status, tries FROM integration.action_attempt
         WHERE idempotency_key = ${`outbound:${key}`}`,
  );
  return rows[0] ?? null;
}

/** 到点再试一次（推进时钟后排一次 channel.send_outbound） */
async function retryAfter(outboundId: string, duration: Parameters<typeof t.clock.advance>[0]) {
  t.clock.advance(duration);
  await t.enqueue(sendOutboundJob, { outboundId });
  return t.runJobs({ allowFailures: true });
}

/** 发信看门狗跑一轮（模拟每分钟的定时触发） */
async function watchdog() {
  await t.enqueue(outboundWatchdogJob, {});
  return t.runJobs({ allowFailures: true });
}

async function detailOf(number: string): Promise<TicketDetail> {
  const res = await liting.get(`/api/tickets/${number}`);
  expect(res.status).toBe(200);
  return ticketDetailSchema.parse(await res.json());
}

async function composerOf(client: ApiClient, number: string): Promise<ReplyComposer> {
  const res = await client.get(`/api/inbox/tickets/${number}/reply`);
  expect(res.status, await res.clone().text()).toBe(200);
  return replyComposerSchema.parse(await res.json());
}

/** 工单上的「发送结果不明」标记 */
async function unknownMark(ticketId: string) {
  const { rows } = await t.runtime.db.execute<{ id: string | null }>(
    sql`SELECT send_unknown_outbound_id AS id FROM ticket.ticket WHERE id = ${ticketId}`,
  );
  return rows[0]!.id;
}

/** 这个邮箱排着（还没跑）的增量同步任务条数 */
async function queuedSyncs(mailbox: string) {
  const { rows } = await t.runtime.db.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM pgboss.job
     WHERE name IN ('channel.gmail_sync', 'channel.imap_sync') AND state IN ('created', 'retry')
       AND singleton_key = ${mailbox}`);
  return rows[0]!.n;
}

async function syncRequestedAt(mailbox: string) {
  const { rows } = await t.runtime.db.execute<{ at: string | null }>(
    sql`SELECT sync_requested_at AS at FROM channel.mailbox_sync WHERE address = ${mailbox}`,
  );
  return rows[0]?.at ? iso(rows[0].at) : null;
}

/** 新收到的、给某人的通知（标题、说明、对象） */
async function newNotices(client: ApiClient, types: readonly string[]) {
  const res = await client.get('/api/notifications');
  const items = notificationListSchema
    .parse(await res.json())
    .items.filter((n) => types.includes(n.type) && !seenNotices.has(n.id));
  for (const item of items) seenNotices.add(item.id);
  return items.map((n) => ({ type: n.type, title: n.title, body: n.body }));
}

async function messageIdOf(raw: Uint8Array) {
  return (await PostalMime.parse(raw)).messageId;
}

/** 客户又来了一封信：同步进来、归入工单（流水线还没接手，掐掉桩，工单停在分诊中） */
async function customerWritesAgain(input: FakeMailInput, via: 'gmail' | 'imap' = 'gmail') {
  if (via === 'gmail') gmail.deliver(input);
  else imap.deliver(input);
  await t.runJobs({
    only: ['channel.gmail_sync', 'channel.imap_sync', 'ticket.on_inbound_received'],
    allowFailures: true,
  });
  await t.dropJobs('ai.on_inbound_ready');
  return letterOf(input.messageId!);
}

/**
 * 模拟进程崩溃（规格 Testing「掐掉正常推进」）：Fake 的这个操作在效果做完之后抛一个不是外部错误的异常——统一动作不回写，
 * 意图记录停在 submitting，发信记录停在发送中（之后的兜底由看门狗接）
 */
function crashAfterEffect(
  faults: { afterEffect(operation: string): Promise<void> },
  operation: string,
) {
  const original = faults.afterEffect.bind(faults);
  faults.afterEffect = (op) => {
    if (op !== operation) return original(op);
    faults.afterEffect = original;
    return Promise.reject(new Error(`进程崩溃（模拟）：${operation} 已生效、回写之前`));
  };
}

beforeAll(async () => {
  t = await startTestHarness({
    now: '2026-09-11T10:00:00+08:00',
    events: createEventRegistry([
      ...eventRegistry.subscriptions,
      onHeld,
      onUnknown,
      onMailboxSynced,
      onReplySent,
    ]),
    jobHandlers: (deps) => [
      ...createJobHandlers(deps),
      recorder(onHeld),
      recorder(onUnknown),
      recorder(onMailboxSynced),
      recorder(onReplySent),
    ],
  });
  await t.loadFixtures();
  gmail = t.clients.fake(gmailClient);
  imap = t.clients.fake(imapClient);
  smtp = t.clients.fake(smtpClient);
  // 邮箱开始监听（Gmail watch、163 企业邮箱 IDLE），之后到达的来信与「已发送」才同步进来
  await t.runJobs();
  admin = await t.loginAs('管理员');
  supervisor = await t.loginAs('客服主管');
  liting = await t.loginAs({ member: 'liting' });
  chenchen = await t.loginAs({ member: 'chenchen' });
  for (const client of [admin, supervisor, liting, chenchen]) {
    const res = await client.get('/api/notifications');
    for (const item of notificationListSchema.parse(await res.json()).items) {
      seenNotices.add(item.id);
    }
  }
});

afterAll(async () => {
  await t.close();
});

beforeEach(async () => {
  received.length = 0;
  // 上一条用例没用完的故障安排、没看的通知不带到下一条
  for (const fake of [gmail, imap, smtp]) fake.faults.reset();
  for (const client of [supervisor, liting, chenchen]) {
    await newNotices(client, ['reply_send_failed', 'reply_send_unknown', 'reply_held_new_inbound']);
  }
});

describe('发出前复核新来信：提交之后客户又来信的不发出（M-2、S-16；三种处理，3.5）', () => {
  it('AC-TK-34 坐席手动发送：等自动重试时客户又来信——重试前核对到，不发出（未发出 · 客户又来信），站内通知发送人；回复框的「未发出」卡与正文只给发送人', async () => {
    gmail.deliver(directLetter(COM, 'Ava Bloom', t.clock.now()));
    await t.runJobs();
    const letter = await letterOf('<ava.bloom-1@customer.example>');
    gmail.faults.failNext({ kind: 'error', status: 503 }, { operation: 'users.messages.send' });
    const { outboundId } = await replyTo(letter, 'req-ava-1');
    await t.runJobs({ allowFailures: true });
    expect(await outboundRow(outboundId)).toMatchObject({ status: 'queued', attempts: 1 });
    const sentBefore = gmail.sentMessages.length;

    t.clock.advance({ seconds: 30 });
    const again = await customerWritesAgain(directLetter(COM, 'Ava Bloom', t.clock.now(), 2));
    expect(again.ticketId).toBe(letter.ticketId);
    expect((await detailOf(letter.number)).ticket.status).toBe('triage');

    await retryAfter(outboundId, { seconds: 30 });
    expect(await outboundRow(outboundId)).toMatchObject({
      status: 'held_new_inbound',
      attempts: 1,
      held_message_id: again.messageId,
      next_attempt_at: null,
    });
    expect(gmail.sentMessages).toHaveLength(sentBefore);
    expect(payloadsOf(onHeld.name, outboundId)).toEqual([
      expect.objectContaining({ reason: 'new_inbound', newMessageId: again.messageId }),
    ]);
    // 工单照新来信回到分诊中重新处理；两封来信都还没回复（SLA 继续计时）
    const detail = await detailOf(letter.number);
    expect(detail.ticket.status).toBe('triage');
    expect(
      detail.messages.filter((m) => m.direction === 'inbound').map((m) => m.firstReplyAt),
    ).toEqual([null, null]);

    expect(await newNotices(liting, ['reply_held_new_inbound'])).toEqual([
      {
        type: 'reply_held_new_inbound',
        title: '回复未发出 · 客户又来信',
        body: `Ava Bloom ${clockOf(again.receivedAt)} 又来了一封信，这封回复没有发出，正文已保留`,
      },
    ]);
    expect(await newNotices(chenchen, ['reply_held_new_inbound'])).toEqual([]);

    // 回复框（I5 ⑤）：发送人看到正文与拦下它的那封；别人只看到状态（正文不给）
    const mine = await composerOf(liting, letter.number);
    expect(mine.ticketStatus).toBe('triage');
    expect(mine.lastOutbound).toMatchObject({
      id: outboundId,
      status: 'held_new_inbound',
      body: BODY,
      sender: { id: liTing.id, name: '李婷' },
      customer: 'Ava Bloom',
      heldBy: { messageId: again.messageId, receivedAt: iso(again.receivedAt) },
    });
    const theirs = await composerOf(chenchen, letter.number);
    expect(theirs.lastOutbound).toMatchObject({ status: 'held_new_inbound', body: null });

    // 不再自动尝试；对账再跑也不重复通知
    await retryAfter(outboundId, { minutes: 5 });
    expect((await outboundRow(outboundId)).status).toBe('held_new_inbound');
    t.clock.advance({ minutes: 3 });
    await t.scanTimeLimits({ allowFailures: true });
    expect(await newNotices(liting, ['reply_held_new_inbound'])).toEqual([]);
  });

  it('待发队列里的回复（E-02）：邮箱恢复冲刷时核对到客户又来信，同样不发出、通知发送人', async () => {
    imap.deliver(amazonLetter(AUTO, 'Bo Carter', t.clock.now()));
    await t.runJobs();
    const letter = await letterOf('<bo.carter-1@buyer.example>');
    smtp.rejectLogin(AUTO.mailbox, 'auth_failed');
    const { outboundId } = await replyTo(letter, 'req-bo-1');
    await t.runJobs({ allowFailures: true });
    await retryAfter(outboundId, { minutes: 1 });
    await retryAfter(outboundId, { minutes: 5 });
    expect(await outboundRow(outboundId)).toMatchObject({
      status: 'queued',
      next_attempt_at: null,
    });
    const sentBefore = smtp.sentMessages.length;

    // 发信中断、收信照常：客户又来信，归入工单
    t.clock.advance({ minutes: 1 });
    const again = await customerWritesAgain(
      amazonLetter(AUTO, 'Bo Carter', t.clock.now(), 2),
      'imap',
    );
    expect(again.ticketId).toBe(letter.ticketId);

    // 「重新检测」SMTP 登录成功：恢复、冲刷待发队列——这封核对到新来信，不发出
    smtp.acceptLogin(AUTO.mailbox);
    const recheck = await admin.post('/api/channel/connection-tests/qiye163');
    expect(recheck.status, await recheck.clone().text()).toBe(200);
    await t.runJobs({ allowFailures: true });
    expect(await outboundRow(outboundId)).toMatchObject({
      status: 'held_new_inbound',
      held_message_id: again.messageId,
    });
    expect(smtp.sentMessages).toHaveLength(sentBefore);
    expect(await newNotices(liting, ['reply_held_new_inbound'])).toEqual([
      expect.objectContaining({ title: '回复未发出 · 客户又来信' }),
    ]);
  });

  it('自动发送与绑定回复：客户又来信同样不发出，发 channel.outbound_held 交 ai（取消自动发送）与 approval（暂停待确认）；ticket 不通知', async () => {
    gmail.deliver(directLetter(COM, 'Cal Dunn', t.clock.now()));
    gmail.deliver(directLetter(COM, 'Dee Ellis', t.clock.now()));
    await t.runJobs();
    const cal = await letterOf('<cal.dunn-1@customer.example>');
    const dee = await letterOf('<dee.ellis-1@customer.example>');
    const sendAt = t.clock.now();
    const auto = await replyTo(cal, 'auto-cal-1', autoSend(sendAt));
    const bound = await replyTo(dee, 'approval-dee-1', {
      approvalId: randomUUID(),
      syncRefAt: sendAt,
    });
    // 两封都还没来得及发（任务排着），客户先又来信
    await t.dropJobs(sendOutboundJob);
    t.clock.advance({ seconds: 20 });
    const calAgain = await customerWritesAgain(directLetter(COM, 'Cal Dunn', t.clock.now(), 2));
    const deeAgain = await customerWritesAgain(directLetter(COM, 'Dee Ellis', t.clock.now(), 2));
    const sentBefore = gmail.sentMessages.length;
    for (const { outboundId } of [auto, bound]) {
      await t.enqueue(sendOutboundJob, { outboundId });
    }
    await t.runJobs({ allowFailures: true });

    expect(gmail.sentMessages).toHaveLength(sentBefore);
    for (const [{ outboundId }, again] of [
      [auto, calAgain],
      [bound, deeAgain],
    ] as const) {
      expect(await outboundRow(outboundId)).toMatchObject({
        status: 'held_new_inbound',
        held_message_id: again.messageId,
      });
      expect(payloadsOf(onHeld.name, outboundId)).toEqual([
        expect.objectContaining({ reason: 'new_inbound', newMessageId: again.messageId }),
      ]);
    }
    expect(eventsOf(onHeld.name, auto.outboundId)[0]!.payload.autoSendId).toEqual(
      expect.any(String),
    );
    expect(eventsOf(onHeld.name, bound.outboundId)[0]!.payload.approvalId).toEqual(
      expect.any(String),
    );
    expect(await newNotices(liting, ['reply_held_new_inbound'])).toEqual([]);
  });

  it('客户又来信之前提交的回复照常发出；提交之前已归入、已回复或标了无需回复的来信不拦', async () => {
    gmail.deliver(directLetter(COM, 'Eve Fox', t.clock.now()));
    await t.runJobs();
    const letter = await letterOf('<eve.fox-1@customer.example>');
    t.clock.advance({ seconds: 10 });
    const { outboundId } = await replyTo(letter, 'req-eve-1');
    await t.runJobs();
    expect((await outboundRow(outboundId)).status).toBe('sent');
    expect(eventsOf(onHeld.name, outboundId)).toEqual([]);
  });

  /*
   * 与 R-SL-08 乱序归并同一口径（待办 13 核对、协调者 2026-12-06 定）：「回复覆盖哪几封」按归入本工单的时刻（endTimersForSentReply：
   * attached_at ≤ 提交时刻），复核新来信也按归入时刻，不按到达时刻。回复先发出、晚到的来信后归并的那一半见 outbound.int.test.ts
   * 「R-SL-08 乱序只看系统外回复」；这里是回复还没发出、晚到的来信先归并的一半
   */
  it('R-SL-08 乱序：到达早于回复提交、归入工单晚于提交的来信，复核照新来信拦下（按归入时刻，不按到达时刻）；重新提交的回复两封一起覆盖', async () => {
    gmail.deliver(directLetter(COM, 'Ivy Jones', t.clock.now()));
    await t.runJobs();
    const letter = await letterOf('<ivy.jones-1@customer.example>');

    // 第二封到达邮箱、同步入库，归并任务还没跑：工单里还看不到它
    t.clock.advance({ seconds: 20 });
    gmail.deliver(directLetter(COM, 'Ivy Jones', t.clock.now(), 2));
    await t.runJobs({ only: ['channel.gmail_sync'] });

    // 坐席这时提交回复（第一次尝试时复核放行，Gmail 报错进 E-04 重试）
    t.clock.advance({ seconds: 20 });
    const submittedAt = t.clock.now();
    gmail.faults.failNext({ kind: 'error', status: 503 }, { operation: 'users.messages.send' });
    const { outboundId } = await replyTo(letter, 'req-ivy-1');
    await t.runJobs({ only: ['channel.send_outbound'], allowFailures: true });
    expect(await outboundRow(outboundId)).toMatchObject({ status: 'queued', attempts: 1 });
    const sentBefore = gmail.sentMessages.length;

    // 第二封随后才归并：到达早于提交，归入晚于提交（与提交同一刻归入的算被这封回复覆盖，同 endTimersForSentReply 的 ≤）
    t.clock.advance({ seconds: 10 });
    await t.runJobs({ only: ['ticket.on_inbound_received'] });
    await t.dropJobs('ai.on_inbound_ready');
    const again = await letterOf('<ivy.jones-2@customer.example>');
    expect(again.ticketId).toBe(letter.ticketId);
    expect(again.receivedAt.getTime()).toBeLessThan(submittedAt.getTime());

    // 到点重试（E-04 第一次重试在失败 1 分钟后）：复核找到它，不发出
    await retryAfter(outboundId, { seconds: 50 });
    expect(await outboundRow(outboundId)).toMatchObject({
      status: 'held_new_inbound',
      attempts: 1,
      held_message_id: again.messageId,
    });
    expect(gmail.sentMessages).toHaveLength(sentBefore);
    let detail = await detailOf(letter.number);
    expect(detail.ticket.status).toBe('triage');
    expect(
      detail.messages
        .filter((m) => m.direction === 'inbound')
        .map((m) => [m.firstReplyAt, m.sla?.result ?? null]),
    ).toEqual([
      [null, 'pending'],
      [null, 'pending'],
    ]);
    // 通知与「未发出」卡写的是它到达的时刻（早于点发送也照实写）
    expect(await newNotices(liting, ['reply_held_new_inbound'])).toEqual([
      {
        type: 'reply_held_new_inbound',
        title: '回复未发出 · 客户又来信',
        body: `Ivy Jones ${clockOf(again.receivedAt)} 又来了一封信，这封回复没有发出，正文已保留`,
      },
    ]);
    expect((await composerOf(liting, letter.number)).lastOutbound).toMatchObject({
      id: outboundId,
      status: 'held_new_inbound',
      heldBy: { messageId: again.messageId, receivedAt: iso(again.receivedAt) },
    });

    // 坐席看过新来信重新提交：两封都在提交之前归入，发出后一起结束计时
    t.clock.advance({ minutes: 1 });
    const second = await replyTo(again, 'req-ivy-2');
    await t.runJobs({ allowFailures: true });
    const row = await outboundRow(second.outboundId);
    expect(row.status).toBe('sent');
    detail = await detailOf(letter.number);
    expect(
      detail.messages
        .filter((m) => m.direction === 'inbound')
        .map((m) => [m.firstReplyAt, m.sla?.result ?? null]),
    ).toEqual([
      [row.sent_at, 'met'],
      [row.sent_at, 'met'],
    ]);
  });
});

describe('5.3「发信排队或重试中 vs 客户又来信」：复核锁工单行，与来信归并串行（两事务屏障）', () => {
  /** 一封排着的手动回复（发信任务掐掉，由测试自己调 attemptSend），客户的第二封已同步进来、还没归入工单 */
  async function racing(customer: string) {
    gmail.deliver(directLetter(COM, customer, t.clock.now()));
    await t.runJobs();
    const letter = await letterOf(`<${slug(customer)}-1@customer.example>`);
    t.clock.advance({ seconds: 10 });
    const { outboundId } = await replyTo(letter, `req-${slug(customer)}-race`);
    await t.dropJobs(sendOutboundJob);
    t.clock.advance({ seconds: 5 });
    gmail.deliver(directLetter(COM, customer, t.clock.now(), 2));
    // 同步到此刻（晚于提交时刻）：手动发送开头不再排同步，复核是 attemptSend 的第一个事务
    await t.enqueue(gmailSyncJob, { mailbox: COM.mailbox });
    await t.runJobs({ only: ['channel.gmail_sync'] });
    const deps = {
      runtime: t.runtime,
      clients: t.clients,
      logger: silentLogger,
      appEnv: 'test' as const,
      gate: ticketOutboundGate,
      syncWait: NO_SYNC_WAIT,
    };
    return {
      letter,
      outboundId,
      send: () => attemptSend(deps, outboundId),
      merge: () => t.runJobs({ only: ['ticket.on_inbound_received'] }),
    };
  }

  it('来信归并先提交：复核在等工单行锁，放行后核对到新来信，不发出', async () => {
    const race = await racing('Fay Gold');
    const sentBefore = gmail.sentMessages.length;
    // 归并任务的第 2 个事务是归并本身（第 1 个只读：查过没归并过）
    const result = await interleave(
      t.runtime,
      { first: race.merge, second: race.send },
      { pauseAt: { first: 2 } },
    );
    expect(result.secondBlocked).toBe(true);
    expect(result.second).toMatchObject({ status: 'fulfilled', value: null });
    await t.dropJobs('ai.on_inbound_ready');
    const again = await letterOf('<fay.gold-2@customer.example>');
    expect(await outboundRow(race.outboundId)).toMatchObject({
      status: 'held_new_inbound',
      held_message_id: again.messageId,
    });
    expect(gmail.sentMessages).toHaveLength(sentBefore);
  });

  it('复核先提交：来信归并在等工单行锁，回复照常发出；新来信照常进工单（回复已发出时工单在分诊中，不迁移，M-03）', async () => {
    const race = await racing('Gus Hale');
    const sentBefore = gmail.sentMessages.length;
    const result = await interleave(
      t.runtime,
      { first: race.send, second: race.merge },
      { pauseAt: { second: 2 } },
    );
    expect(result.secondBlocked).toBe(true);
    expect(result.first).toMatchObject({ status: 'fulfilled', value: 'sent' });
    expect(gmail.sentMessages).toHaveLength(sentBefore + 1);
    await t.dropJobs('ai.on_inbound_ready');
    await t.runJobs({ allowFailures: true });
    await t.dropJobs('ai.on_inbound_ready');
    expect(await outboundRow(race.outboundId)).toMatchObject({ status: 'sent' });
    const detail = await detailOf(race.letter.number);
    expect(detail.ticket.status).toBe('triage');
    const inbound = detail.messages.filter((m) => m.direction === 'inbound');
    expect(inbound.map((m) => m.firstReplyAt === null)).toEqual([false, true]);
    expect(eventsOf(onReplySent.name, race.outboundId)).toHaveLength(1);
  });
});

describe('邮箱同步按固定参照时刻（N-M2、C-3）', () => {
  it('系统替人发的：同步水位早于参照时刻时不发，主动排增量同步（同一邮箱并发的请求只排一条），水位推过参照时刻之后才发出；channel.mailbox_synced 只在按需同步完成时发', async () => {
    gmail.deliver(directLetter(COM, 'Hal Ivers', t.clock.now()));
    gmail.deliver(directLetter(COM, 'Ida Jones', t.clock.now()));
    await t.runJobs();
    const hal = await letterOf('<hal.ivers-1@customer.example>');
    const ida = await letterOf('<ida.jones-1@customer.example>');
    expect(await queuedSyncs(COM.mailbox)).toBe(0);

    // 到点时刻晚于最近一次同步：自动发送与绑定回复各一封，同一个邮箱
    t.clock.advance({ minutes: 2 });
    const sendAt = t.clock.now();
    const auto = await replyTo(hal, 'auto-hal-1', autoSend(sendAt));
    const bound = await replyTo(ida, 'approval-ida-1', {
      approvalId: randomUUID(),
      syncRefAt: sendAt,
    });
    const sentBefore = gmail.sentMessages.length;
    await t.runJobs({ only: ['channel.send_outbound'] });
    for (const { outboundId } of [auto, bound]) {
      expect(await outboundRow(outboundId)).toMatchObject({
        status: 'queued',
        attempts: 0,
        next_attempt_at: iso(after(sendAt, UNSYNCED_DEFER)),
        first_deferred_at: iso(sendAt),
      });
    }
    expect(gmail.sentMessages).toHaveLength(sentBefore);
    expect(await queuedSyncs(COM.mailbox)).toBe(1);
    expect(await syncRequestedAt(COM.mailbox)).toBe(iso(sendAt));

    // 增量同步跑完、水位过了参照时刻：发 mailbox_synced，等这个邮箱的两封立即再试、发出（不等那 1 分钟）
    await t.runJobs({ allowFailures: true });
    expect(syncedEvents(COM.mailbox)).toEqual([
      {
        queue: onMailboxSynced.name,
        payload: { mailbox: COM.mailbox, syncedThrough: iso(sendAt) },
      },
    ]);
    expect(await syncRequestedAt(COM.mailbox)).toBeNull();
    for (const { outboundId } of [auto, bound]) {
      expect(await outboundRow(outboundId)).toMatchObject({ status: 'sent', attempts: 1 });
    }
    expect(gmail.sentMessages).toHaveLength(sentBefore + 2);

    // 定时同步（每 5 分钟的轮询兜底）不发 mailbox_synced
    t.clock.advance({ minutes: 5 });
    await t.scanTimeLimits({ allowFailures: true });
    expect(syncedEvents(COM.mailbox)).toHaveLength(1);
  });

  it('同步一直没跑成：满 15 分钟（从发信记录建立起）不发出，转 held_unsynced，发 channel.outbound_held（mailbox_unsynced）交 ai、approval', async () => {
    gmail.deliver(directLetter(COM, 'Jay Kemp', t.clock.now()));
    await t.runJobs();
    const letter = await letterOf('<jay.kemp-1@customer.example>');
    t.clock.advance({ minutes: 1 });
    const created = t.clock.now();
    const { outboundId } = await replyTo(letter, 'auto-jay-1', autoSend(created));
    const sentBefore = gmail.sentMessages.length;
    // 每分钟再试一次，排的同步都丢了（掐掉）
    for (let minute = 0; minute < 15; minute += 1) {
      await t.runJobs({ only: ['channel.send_outbound'] });
      await t.dropJobs(gmailSyncJob);
      expect((await outboundRow(outboundId)).status).toBe('queued');
      t.clock.advance(UNSYNCED_DEFER);
      await t.enqueue(sendOutboundJob, { outboundId });
    }
    expect(t.clock.now().getTime() - created.getTime()).toBe(15 * 60_000);
    await t.runJobs({ only: ['channel.send_outbound'] });
    await t.runJobs({ only: [onHeld.name] });
    expect(await outboundRow(outboundId)).toMatchObject({
      status: 'held_unsynced',
      attempts: 0,
      held_message_id: null,
    });
    expect(gmail.sentMessages).toHaveLength(sentBefore);
    expect(payloadsOf(onHeld.name, outboundId)).toEqual([
      expect.objectContaining({ reason: 'mailbox_unsynced', newMessageId: null }),
    ]);
    expect(UNSYNCED_LIMIT).toEqual({ minutes: 15 });
  });

  it('坐席手动发送开头先排一次同步、每 0.5 秒读一次水位、最多等 5 秒；没等到也不阻塞（只核对新来信后发出）', async () => {
    expect(MANUAL_SYNC_WAIT).toMatchObject({ maxMs: 5_000, pollMs: 500 });
    gmail.deliver(directLetter(COM, 'Kit Lane', t.clock.now()));
    await t.runJobs();
    const syncedBefore = syncedEvents(COM.mailbox).length;
    t.clock.advance({ seconds: 20 });
    const submittedAt = t.clock.now();
    const deps = { runtime: t.runtime, logger: silentLogger, appEnv: 'test' as const };

    // 同步没跑：读 10 次水位（每次 0.5 秒）后放弃
    const slept: number[] = [];
    const timeout = await waitForMailboxSync(
      deps,
      { ...MANUAL_SYNC_WAIT, sleep: (ms) => Promise.resolve(void slept.push(ms)) },
      COM.mailbox,
      submittedAt,
    );
    expect(timeout).toBe('timeout');
    expect(slept).toEqual(Array.from({ length: 10 }, () => 500));
    expect(await queuedSyncs(COM.mailbox)).toBe(1);

    // 同步在第 3 次读水位之前跑完：读到就停（并发的第二次请求并进同一条同步任务）
    let polls = 0;
    const synced = await waitForMailboxSync(
      deps,
      {
        ...MANUAL_SYNC_WAIT,
        sleep: async () => {
          polls += 1;
          expect(await queuedSyncs(COM.mailbox)).toBe(1);
          if (polls === 3) await t.runJobs({ only: ['channel.gmail_sync'] });
        },
      },
      COM.mailbox,
      submittedAt,
    );
    expect(synced).toBe('synced');
    expect(polls).toBe(3);
    await t.runJobs({ only: [onMailboxSynced.name] });
    expect(syncedEvents(COM.mailbox)).toHaveLength(syncedBefore + 1);

    // 已同步过提交时刻：不再排同步、不等
    expect(
      await waitForMailboxSync(
        deps,
        { ...MANUAL_SYNC_WAIT, sleep: () => Promise.reject(new Error('不该等')) },
        COM.mailbox,
        submittedAt,
      ),
    ).toBe('synced');
    expect(await queuedSyncs(COM.mailbox)).toBe(0);
  });
});

describe('结果不明（M-05、E-35、AC-TK-35）：不自动重发，2 分钟后查「已发送」，查不到交人确认', () => {
  it('响应前断开（其实已发出）：2 分钟后按 Message-ID 在「已发送」里查到，记已发送，不重发', async () => {
    gmail.deliver(directLetter(COM, 'Lou Mars', t.clock.now()));
    await t.runJobs();
    const letter = await letterOf('<lou.mars-1@customer.example>');
    gmail.faults.failNext({ kind: 'lost_after_effect' }, { operation: 'users.messages.send' });
    const at = t.clock.now();
    const sentBefore = gmail.sentMessages.length;
    const { outboundId } = await replyTo(letter, 'req-lou-1');
    await t.runJobs({ allowFailures: true });
    expect(await outboundRow(outboundId)).toMatchObject({
      status: 'sending',
      attempts: 1,
      result_unknown_at: iso(at),
      next_attempt_at: iso(after(at, SENT_CHECK_AFTER)),
    });
    await retryAfter(outboundId, SENT_CHECK_AFTER);
    expect(await outboundRow(outboundId)).toMatchObject({ status: 'sent', attempts: 1 });
    expect(gmail.sentMessages).toHaveLength(sentBefore + 1);
    expect(eventsOf(onUnknown.name, outboundId)).toEqual([]);
    expect(await unknownMark(letter.ticketId)).toBeNull();
  });

  it('AC-TK-35 接口超时、「已发送」里没查到：置结果不明、不重发；工单标「发送结果不明」、通知发送人；回复框 I5 ④；「已发出」按回复已发出处理（结束 SLA、转等客户、清标记）', async () => {
    gmail.deliver(directLetter(COM, 'Max Noble', t.clock.now()));
    await t.runJobs();
    const letter = await letterOf('<max.noble-1@customer.example>');
    const statusBefore = (await detailOf(letter.number)).ticket.status;
    gmail.faults.failNext({ kind: 'timeout' }, { operation: 'users.messages.send' });
    const at = t.clock.now();
    const sentBefore = gmail.sentMessages.length;
    const { outboundId } = await replyTo(letter, 'req-max-1');
    await t.runJobs({ allowFailures: true });
    expect((await outboundRow(outboundId)).status).toBe('sending');
    // 不到 2 分钟不查
    await retryAfter(outboundId, { minutes: 1 });
    expect((await outboundRow(outboundId)).status).toBe('sending');
    await retryAfter(outboundId, { minutes: 1 });
    const checkedAt = t.clock.now();
    expect(await outboundRow(outboundId)).toMatchObject({
      status: 'unknown',
      attempts: 1,
      result_unknown_at: iso(at),
      next_attempt_at: null,
    });
    expect((await outboundRow(outboundId)).last_error).toContain('调用超时');
    expect(gmail.sentMessages).toHaveLength(sentBefore);
    expect(eventsOf(onUnknown.name, outboundId)).toHaveLength(1);
    expect(await unknownMark(letter.ticketId)).toBe(outboundId);
    expect(await newNotices(liting, ['reply_send_unknown'])).toEqual([
      {
        type: 'reply_send_unknown',
        title: '回复发送结果不明',
        body: 'Max Noble · 可能已经发出，系统无法确认，请核对后选「已发出」或「重新发送」',
      },
    ]);
    // 选之前工单保持原状态，SLA 照常计时
    let detail = await detailOf(letter.number);
    expect(detail.ticket.status).toBe(statusBefore);
    expect(detail.messages.find((m) => m.direction === 'inbound')!.firstReplyAt).toBeNull();

    // 回复框 I5 ④：原因、结果不明的时刻、查「已发送」的时刻、正文保留；新来信之后照给（工单标着）
    expect((await composerOf(chenchen, letter.number)).lastOutbound).toMatchObject({
      id: outboundId,
      status: 'unknown',
      reason: 'Gmail 接口超时',
      resultUnknownAt: iso(at),
      changedAt: iso(checkedAt),
      mailbox: COM.mailbox,
      body: BODY,
    });
    // 不再自动尝试
    await retryAfter(outboundId, { minutes: 10 });
    expect(gmail.sentMessages).toHaveLength(sentBefore);

    // 「已发出」（陈晨核对过「已发送」）：按回复已发出处理，发出时刻取结果不明的那次调用
    const path = `/api/inbox/tickets/${letter.number}/outbounds/${outboundId}/confirm-sent`;
    const requestId = randomUUID();
    const confirm = await chenchen.post(path, { requestId, memberId: chenChen.id });
    expect(confirm.status, await confirm.clone().text()).toBe(200);
    expect(await confirm.json()).toEqual({ outboundId });
    expect(await outboundRow(outboundId)).toMatchObject({ status: 'sent', sent_at: iso(at) });
    await t.runJobs({ allowFailures: true });
    detail = await detailOf(letter.number);
    expect(detail.ticket.status).toBe('awaiting_customer');
    expect(detail.messages.find((m) => m.direction === 'inbound')!.firstReplyAt).toBe(iso(at));
    expect(await unknownMark(letter.ticketId)).toBeNull();
    expect(eventsOf(onReplySent.name, outboundId)).toHaveLength(1);
    expect(gmail.sentMessages).toHaveLength(sentBefore);
    // 同一个请求再来返回第一次的结果；换一个请求已不是结果不明，409
    const replay = await chenchen.post(path, { requestId, memberId: chenChen.id });
    expect(replay.status).toBe(200);
    const again = await chenchen.post(path, { requestId: randomUUID(), memberId: chenChen.id });
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ error: 'outbound_changed' });
  });

  it('「重新发送」不带 confirmedResend 返回 400；带了换新的 Message-ID 与幂等键再发一次（按手动发送），原来那封留在结果不明、记下重发成哪一封，之后不能再确认或重发', async () => {
    gmail.deliver(directLetter(COM, 'Ned Owen', t.clock.now()));
    await t.runJobs();
    const letter = await letterOf('<ned.owen-1@customer.example>');
    gmail.faults.failNext({ kind: 'timeout' }, { operation: 'users.messages.send' });
    const { outboundId } = await replyTo(letter, 'req-ned-1');
    await t.runJobs({ allowFailures: true });
    await retryAfter(outboundId, SENT_CHECK_AFTER);
    expect((await outboundRow(outboundId)).status).toBe('unknown');
    await t.runJobs();
    expect(await unknownMark(letter.ticketId)).toBe(outboundId);
    expect(await newNotices(liting, ['reply_send_unknown'])).toHaveLength(1);
    const sentBefore = gmail.sentMessages.length;

    const path = `/api/ai/tickets/${letter.number}/outbounds/${outboundId}/resend`;
    const unconfirmed = await liting.post(path, { requestId: randomUUID(), memberId: liTing.id });
    expect(unconfirmed.status).toBe(400);
    expect(await unconfirmed.json()).toMatchObject({ error: 'invalid_request' });
    const no = await liting.post(path, {
      requestId: randomUUID(),
      memberId: liTing.id,
      confirmedResend: false,
    });
    expect(no.status).toBe(400);

    const requestId = randomUUID();
    const resend = await liting.post(path, {
      requestId,
      memberId: liTing.id,
      confirmedResend: true,
    });
    expect(resend.status, await resend.clone().text()).toBe(200);
    const result = replySendResultSchema.parse(await resend.json());
    expect(result).toMatchObject({ mailbox: COM.mailbox, outbox: false });
    expect(result.outboundId).not.toBe(outboundId);
    expect(await outboundRow(outboundId)).toMatchObject({
      status: 'unknown',
      resent_as_id: result.outboundId,
    });
    expect(await unknownMark(letter.ticketId)).toBeNull();
    await t.runJobs({ allowFailures: true });
    const original = await outboundRow(outboundId);
    const fresh = await outboundRow(result.outboundId);
    expect(fresh).toMatchObject({ status: 'sent', sender_id: liTing.id });
    expect(fresh.message_id).not.toBe(original.message_id);
    expect(gmail.sentMessages).toHaveLength(sentBefore + 1);
    expect(await messageIdOf(gmail.sentMessages.at(-1)!.raw)).toBe(fresh.message_id);
    expect(await attemptOf(requestId)).toMatchObject({ status: 'succeeded' });

    // 同一个请求再来只发一封；原来那封已重发，确认与再重发都 409
    const replay = await liting.post(path, {
      requestId,
      memberId: liTing.id,
      confirmedResend: true,
    });
    expect(replay.status).toBe(200);
    expect(replySendResultSchema.parse(await replay.json()).outboundId).toBe(result.outboundId);
    const twice = await liting.post(path, {
      requestId: randomUUID(),
      memberId: liTing.id,
      confirmedResend: true,
    });
    expect(twice.status).toBe(409);
    const confirm = await liting.post(
      `/api/inbox/tickets/${letter.number}/outbounds/${outboundId}/confirm-sent`,
      { requestId: randomUUID(), memberId: liTing.id },
    );
    expect(confirm.status).toBe(409);
    await t.runJobs();
    expect(gmail.sentMessages).toHaveLength(sentBefore + 1);
  });

  it('自动发送的结果不明：没有发送人，通知工单负责人（没有负责人通知客服主管）', async () => {
    gmail.deliver(directLetter(COM, 'Oda Pike', t.clock.now()));
    await t.runJobs();
    const letter = await letterOf('<oda.pike-1@customer.example>');
    gmail.faults.failNext({ kind: 'timeout' }, { operation: 'users.messages.send' });
    const { outboundId } = await replyTo(letter, 'auto-oda-1', autoSend(t.clock.now()));
    await t.runJobs({ allowFailures: true });
    await retryAfter(outboundId, SENT_CHECK_AFTER);
    expect((await outboundRow(outboundId)).status).toBe('unknown');
    expect(await unknownMark(letter.ticketId)).toBe(outboundId);
    expect(await newNotices(supervisor, ['reply_send_unknown'])).toEqual([
      expect.objectContaining({
        title: '回复发送结果不明',
        body: 'Oda Pike · 可能已经发出，系统无法确认，请核对后选「已发出」或「重新发送」',
      }),
    ]);
    expect(await newNotices(liting, ['reply_send_unknown'])).toEqual([]);
  });

  it('「已发送」一直查不成（邮箱连不上）：每 2 分钟再查，从结果不明的那次调用起满 10 分钟置结果不明交人，原因留第一次的', async () => {
    gmail.deliver(directLetter(COM, 'Pam Quill', t.clock.now()));
    await t.runJobs();
    const letter = await letterOf('<pam.quill-1@customer.example>');
    gmail.faults.failNext({ kind: 'timeout' }, { operation: 'users.messages.send' });
    const at = t.clock.now();
    const { outboundId } = await replyTo(letter, 'req-pam-1');
    await t.runJobs({ allowFailures: true });
    gmail.faults.failNext(
      { kind: 'error', status: 500 },
      { operation: 'users.messages.list', times: 10 },
    );
    for (let check = 1; check <= 4; check += 1) {
      await retryAfter(outboundId, SENT_CHECK_AFTER);
      expect((await outboundRow(outboundId)).status, `第 ${check} 次查`).toBe('sending');
    }
    await retryAfter(outboundId, SENT_CHECK_AFTER);
    expect(t.clock.now().getTime() - at.getTime()).toBe(10 * 60_000);
    expect(SENT_CHECK_GIVE_UP).toEqual({ minutes: 10 });
    const row = await outboundRow(outboundId);
    expect(row).toMatchObject({ status: 'unknown', result_unknown_at: iso(at) });
    expect(row.last_error).toContain('调用超时');
    expect((await composerOf(liting, letter.number)).lastOutbound?.reason).toBe('Gmail 接口超时');
    expect(eventsOf(onUnknown.name, outboundId)).toHaveLength(1);
  });
});

describe('发送失败的「立即重试」（E-04，I5 ①③）', () => {
  it('等自动重试时立即重试：同一条发信记录马上再试（幂等键与 Message-ID 不变）；重试用尽的重新排上，再失败照 E-04 自动重试', async () => {
    gmail.deliver(directLetter(COM, 'Quin Reed', t.clock.now()));
    await t.runJobs();
    const letter = await letterOf('<quin.reed-1@customer.example>');
    gmail.faults.failNext({ kind: 'error', status: 503 }, { operation: 'users.messages.send' });
    const first = t.clock.now();
    const { outboundId } = await replyTo(letter, 'req-quin-1');
    await t.runJobs({ allowFailures: true });
    const composer = await composerOf(liting, letter.number);
    expect(composer.lastOutbound).toMatchObject({
      status: 'queued',
      attempts: 1,
      attemptTimes: [iso(first)],
      nextAttemptAt: iso(after(first, { minutes: 1 })),
      reason: 'Gmail 返回错误（503）',
      body: BODY,
    });

    t.clock.advance({ seconds: 12 });
    const path = `/api/inbox/tickets/${letter.number}/outbounds/${outboundId}/retry`;
    const retry = await liting.post(path, { requestId: randomUUID(), memberId: liTing.id });
    expect(retry.status, await retry.clone().text()).toBe(200);
    await t.runJobs({ allowFailures: true });
    const row = await outboundRow(outboundId);
    expect(row).toMatchObject({ status: 'sent', attempts: 2 });
    expect(await messageIdOf(gmail.sentMessages.at(-1)!.raw)).toBe(row.message_id);
    // 已发出的再点 409
    const late = await liting.post(path, { requestId: randomUUID(), memberId: liTing.id });
    expect(late.status).toBe(409);

    // 重试用尽（I5 ③）：失败、通知发送人；立即重试重新排上
    gmail.deliver(directLetter(COM, 'Rae Stone', t.clock.now()));
    await t.runJobs();
    const rae = await letterOf('<rae.stone-1@customer.example>');
    gmail.faults.failNext(
      { kind: 'error', status: 503 },
      { operation: 'users.messages.send', times: 4 },
    );
    const exhausted = await replyTo(rae, 'req-rae-1');
    await t.runJobs({ allowFailures: true });
    for (const minutes of [1, 5, 15]) await retryAfter(exhausted.outboundId, { minutes });
    expect(await outboundRow(exhausted.outboundId)).toMatchObject({
      status: 'failed',
      attempts: 4,
    });
    const failed = (await composerOf(liting, rae.number)).lastOutbound!;
    expect(failed).toMatchObject({ status: 'failed', reason: 'Gmail 返回错误（503）', body: BODY });
    expect(failed.attemptTimes).toHaveLength(4);
    expect(await newNotices(liting, ['reply_send_failed'])).toHaveLength(1);
    const again = await liting.post(
      `/api/inbox/tickets/${rae.number}/outbounds/${exhausted.outboundId}/retry`,
      { requestId: randomUUID(), memberId: liTing.id },
    );
    expect(again.status, await again.clone().text()).toBe(200);
    await t.runJobs({ allowFailures: true });
    expect(await outboundRow(exhausted.outboundId)).toMatchObject({
      status: 'sent',
      attempts: 1,
    });
    // 别人持着编辑锁：409
    const lock = await chenchen.post(`/api/inbox/tickets/${rae.number}/edit-lock`);
    expect(lock.status).toBe(200);
    const held = await liting.post(
      `/api/inbox/tickets/${rae.number}/outbounds/${exhausted.outboundId}/retry`,
      { requestId: randomUUID(), memberId: liTing.id },
    );
    expect(held.status).toBe(409);
    expect(await held.json()).toMatchObject({ error: 'edit_locked' });
  });

  it('不可重试的失败（发件邮箱已不在店铺里，failed_permanent）：不自动重试；回复框与浮层写原因与怎么办、不给「立即重试」（接口 409）；通知不写「请手动重试」', async () => {
    gmail.deliver(directLetter(COM, 'Ola Grant', t.clock.now()));
    await t.runJobs();
    const letter = await letterOf('<ola.grant-1@customer.example>');
    const { outboundId } = await replyTo(letter, 'req-ola-1');
    // 发出之前发件邮箱已不在店铺里（模拟：发信记录的发件邮箱换成店铺里没有的地址），统一动作记 failed_permanent
    await t.runtime.db.execute(
      sql`UPDATE channel.outbound SET mailbox = 'gone@forcome.com' WHERE id = ${outboundId}`,
    );
    await t.runJobs({ allowFailures: true });
    expect(await outboundRow(outboundId)).toMatchObject({ status: 'failed', attempts: 1 });
    expect(await attemptOf('req-ola-1')).toMatchObject({ status: 'failed_permanent' });
    const remedy = '请管理员在「设置 · 渠道与店铺」把这个邮箱加回店铺后，复制草稿重新发送';
    expect((await composerOf(liting, letter.number)).lastOutbound).toMatchObject({
      status: 'failed',
      permanent: true,
      reason: '发件邮箱已不在这个店铺里',
      remedy,
      body: BODY,
    });
    expect(await newNotices(liting, ['reply_send_failed'])).toEqual([
      {
        type: 'reply_send_failed',
        title: '回复发送失败',
        body: `Ola Grant · 发件邮箱已不在这个店铺里，未能发出，草稿已保留。${remedy}`,
      },
    ]);
    const mine = await liting.get(`/api/inbox/outbounds?ids=${outboundId}`);
    expect(myOutboundsSchema.parse(await mine.json()).outbounds).toEqual([
      expect.objectContaining({ status: 'failed', permanent: true, remedy }),
    ]);
    // 直接调「立即重试」也不重试（同一个幂等键不再调用）
    const sent = gmail.sentMessages.length;
    const retry = await liting.post(
      `/api/inbox/tickets/${letter.number}/outbounds/${outboundId}/retry`,
      { requestId: randomUUID(), memberId: liTing.id },
    );
    expect(retry.status).toBe(409);
    expect(await retry.json()).toMatchObject({ error: 'outbound_changed' });
    await t.runJobs({ allowFailures: true });
    expect(gmail.sentMessages).toHaveLength(sent);
    expect((await outboundRow(outboundId)).status).toBe('failed');
  });
});

describe('1.8 发信记录与意图记录的兜底：掐掉正常推进后，扫描把对象推进或交给人', () => {
  it('排队：发信任务没跑（事件丢了）→ 看门狗在过了下次尝试时刻 1 分钟后重排，发出', async () => {
    gmail.deliver(directLetter(COM, 'Sal Tate', t.clock.now()));
    await t.runJobs();
    const letter = await letterOf('<sal.tate-1@customer.example>');
    const { outboundId } = await replyTo(letter, 'req-sal-1');
    expect(await t.dropJobs(sendOutboundJob)).toBe(1);
    t.clock.advance({ seconds: 50 });
    await watchdog();
    expect((await outboundRow(outboundId)).status).toBe('queued');
    t.clock.advance({ seconds: 20 });
    await watchdog();
    expect(await outboundRow(outboundId)).toMatchObject({ status: 'sent', attempts: 1 });
    expect(OUTBOUND_STALE.pastNextAttempt).toEqual({ minutes: 1 });
  });

  it('发送中（意图 submitting）：Gmail 调用已生效、进程回写前死掉 → 最近一次活动满 10 分钟看门狗重排，先查「已发送」，查到记已发送，不重发', async () => {
    gmail.deliver(directLetter(COM, 'Tad Upton', t.clock.now()));
    await t.runJobs();
    const letter = await letterOf('<tad.upton-1@customer.example>');
    crashAfterEffect(gmail.faults, 'users.messages.send');
    const sentBefore = gmail.sentMessages.length;
    const { outboundId } = await replyTo(letter, 'req-tad-1');
    await t.runJobs({ allowFailures: true });
    await t.dropJobs(sendOutboundJob);
    expect(await outboundRow(outboundId)).toMatchObject({
      status: 'sending',
      next_attempt_at: null,
    });
    expect(await attemptOf('req-tad-1')).toMatchObject({ status: 'submitting' });
    expect(gmail.sentMessages).toHaveLength(sentBefore + 1);

    t.clock.advance({ minutes: 9 });
    await watchdog();
    expect((await outboundRow(outboundId)).status).toBe('sending');
    t.clock.advance({ minutes: 2 });
    await watchdog();
    expect(await outboundRow(outboundId)).toMatchObject({ status: 'sent', attempts: 1 });
    expect(gmail.sentMessages).toHaveLength(sentBefore + 1);
  });

  it('意图 submitting（163，N-S11）：SMTP 已发出、进程回写前死掉 → 看门狗重排，「已发送」里查不到（没有补写）→ 结果不明交人，不补写 APPEND、不重发', async () => {
    imap.deliver(amazonLetter(AUTO, 'Uma Vale', t.clock.now()));
    await t.runJobs();
    const letter = await letterOf('<uma.vale-1@buyer.example>');
    crashAfterEffect(smtp.faults, 'smtp.send');
    const sentBefore = smtp.sentMessages.length;
    const { outboundId } = await replyTo(letter, 'req-uma-1');
    await t.runJobs({ allowFailures: true });
    await t.dropJobs(sendOutboundJob);
    expect(await attemptOf('req-uma-1')).toMatchObject({ status: 'submitting' });
    expect(smtp.sentMessages).toHaveLength(sentBefore + 1);
    const appendsBefore = imap.faults.calls.filter((c) => c === 'append').length;

    t.clock.advance({ minutes: 11 });
    await watchdog();
    expect(await outboundRow(outboundId)).toMatchObject({ status: 'unknown', attempts: 1 });
    expect(smtp.sentMessages).toHaveLength(sentBefore + 1);
    expect(imap.faults.calls.filter((c) => c === 'append')).toHaveLength(appendsBefore);
    await t.runJobs();
    expect(await unknownMark(letter.ticketId)).toBe(outboundId);
  });

  it('意图 accepted（163，N-S11）：SMTP 已接受、记下 accepted 后进程死掉（发信记录没推进）→ 看门狗满 5 分钟重排，补写 APPEND、记已发送，不重发', async () => {
    imap.deliver(amazonLetter(AUTO, 'Val Wren', t.clock.now()));
    await t.runJobs();
    const letter = await letterOf('<val.wren-1@buyer.example>');
    imap.faults.failNext({ kind: 'error', status: 500 }, { operation: 'append' });
    const sentBefore = smtp.sentMessages.length;
    const { outboundId } = await replyTo(letter, 'req-val-1');
    await t.runJobs({ allowFailures: true });
    expect(await attemptOf('req-val-1')).toMatchObject({ status: 'accepted' });
    // 进程死在推进发信记录之前：没有补写的任务，发信记录还是 begin 之后的样子（发送中、没有下次时刻）
    await t.dropJobs(sendOutboundJob);
    await t.runtime.db.execute(
      sql`UPDATE channel.outbound SET next_attempt_at = NULL WHERE id = ${outboundId}`,
    );

    t.clock.advance({ minutes: 4 });
    await watchdog();
    expect((await outboundRow(outboundId)).status).toBe('sending');
    t.clock.advance({ minutes: 2 });
    await watchdog();
    expect(await outboundRow(outboundId)).toMatchObject({ status: 'sent', attempts: 1 });
    expect(await attemptOf('req-val-1')).toMatchObject({ status: 'succeeded' });
    expect(smtp.sentMessages).toHaveLength(sentBefore + 1);
    expect(ACCEPTED_STALE).toEqual({ minutes: 5 });
  });

  it('待发队列：邮箱恢复后排的冲刷没跑 → 看门狗在恢复后第一轮同步完成、进队列满 1 分钟后排冲刷，按提交顺序发出', async () => {
    gmail.deliver(directLetter(MX, 'Wil Xu', t.clock.now()));
    await t.runJobs();
    const letter = await letterOf('<wil.xu-1@customer.example>');
    gmail.faults.failNext({ kind: 'timeout' }, { operation: 'users.history.list', times: 3 });
    for (let round = 0; round < 3; round += 1) {
      t.clock.advance({ minutes: 1 });
      await t.enqueue(gmailSyncJob, { mailbox: MX.mailbox });
      await t.runJobs({ only: ['channel.gmail_sync'], allowFailures: true });
    }
    const { outboundId } = await replyTo(letter, 'req-wil-1');
    expect(await outboundRow(outboundId)).toMatchObject({
      status: 'queued',
      next_attempt_at: null,
    });

    // 恢复：第一轮同步成功的同一事务排的冲刷丢了
    t.clock.advance({ seconds: 30 });
    await t.enqueue(gmailSyncJob, { mailbox: MX.mailbox });
    await t.runJobs({ only: ['channel.gmail_sync'] });
    expect(await t.dropJobs('channel.flush_outbox')).toBeGreaterThan(0);
    await watchdog();
    expect((await outboundRow(outboundId)).status).toBe('queued');
    t.clock.advance({ minutes: 1 });
    await watchdog();
    expect(await outboundRow(outboundId)).toMatchObject({ status: 'sent', attempts: 1 });
  });

  it('失败、结果不明、未发出：交人的事件丢了 → ticket.time_limits 按发信记录对账，补上通知与「发送结果不明」标记，只补一次', async () => {
    gmail.deliver(directLetter(COM, 'Xia Young', t.clock.now()));
    gmail.deliver(directLetter(COM, 'Yan Zhou', t.clock.now()));
    gmail.deliver(directLetter(COM, 'Zed Abel', t.clock.now()));
    await t.runJobs();
    const failedLetter = await letterOf('<xia.young-1@customer.example>');
    const unknownLetter = await letterOf('<yan.zhou-1@customer.example>');
    const heldLetter = await letterOf('<zed.abel-1@customer.example>');

    // 失败（自动重试用尽）
    gmail.faults.failNext(
      { kind: 'error', status: 503 },
      { operation: 'users.messages.send', times: 4 },
    );
    const failed = await replyTo(failedLetter, 'req-xia-1');
    await t.runJobs({ only: ['channel.send_outbound'], allowFailures: true });
    for (const minutes of [1, 5, 15]) {
      t.clock.advance({ minutes });
      await t.enqueue(sendOutboundJob, { outboundId: failed.outboundId });
      await t.runJobs({ only: ['channel.send_outbound'], allowFailures: true });
    }
    // 结果不明
    gmail.faults.failNext({ kind: 'timeout' }, { operation: 'users.messages.send' });
    const unknown = await replyTo(unknownLetter, 'req-yan-1');
    await t.runJobs({ only: ['channel.send_outbound'], allowFailures: true });
    t.clock.advance(SENT_CHECK_AFTER);
    await t.enqueue(sendOutboundJob, { outboundId: unknown.outboundId });
    await t.runJobs({ only: ['channel.send_outbound'], allowFailures: true });
    // 未发出（客户又来信）
    const held = await replyTo(heldLetter, 'req-zed-1');
    await t.dropJobs(sendOutboundJob);
    t.clock.advance({ seconds: 5 });
    await customerWritesAgain(directLetter(COM, 'Zed Abel', t.clock.now(), 2));
    await t.enqueue(sendOutboundJob, { outboundId: held.outboundId });
    await t.runJobs({ only: ['channel.send_outbound'], allowFailures: true });

    expect((await outboundRow(failed.outboundId)).status).toBe('failed');
    expect((await outboundRow(unknown.outboundId)).status).toBe('unknown');
    expect((await outboundRow(held.outboundId)).status).toBe('held_new_inbound');
    // 交人的事件都没送到（ticket 的三个订阅掐掉）
    await t.dropJobs(
      'ticket.on_outbound_failed',
      'ticket.on_outbound_unknown',
      'ticket.on_outbound_held',
    );
    await t.runJobs({ allowFailures: true });
    await t.dropJobs('ai.on_inbound_ready');
    const types = ['reply_send_failed', 'reply_send_unknown', 'reply_held_new_inbound'];
    expect(await newNotices(liting, types)).toEqual([]);
    expect(await unknownMark(unknownLetter.ticketId)).toBeNull();

    // 对账留 2 分钟宽限（订阅正常处理的时间），之后补上
    t.clock.advance({ minutes: 3 });
    await t.scanTimeLimits({ allowFailures: true });
    expect((await newNotices(liting, types)).map((n) => [n.type, n.title])).toEqual(
      expect.arrayContaining([
        ['reply_send_failed', expect.any(String)],
        ['reply_send_unknown', '回复发送结果不明'],
        ['reply_held_new_inbound', '回复未发出 · 客户又来信'],
      ]),
    );
    expect(await unknownMark(unknownLetter.ticketId)).toBe(unknown.outboundId);
    t.clock.advance({ minutes: 1 });
    await t.scanTimeLimits({ allowFailures: true });
    expect(await newNotices(liting, types)).toEqual([]);
  });
});

describe('发信看门狗只接停住的：正常推进中的不动', () => {
  it('等自动重试、等查「已发送」、刚进待发队列的，没过时限看门狗不抢', async () => {
    gmail.deliver(directLetter(COM, 'Abe Bain', t.clock.now()));
    await t.runJobs();
    const letter = await letterOf('<abe.bain-1@customer.example>');
    gmail.faults.failNext({ kind: 'error', status: 503 }, { operation: 'users.messages.send' });
    const { outboundId } = await replyTo(letter, 'req-abe-1');
    await t.runJobs({ allowFailures: true });
    const before = await outboundRow(outboundId);
    expect(before).toMatchObject({ status: 'queued', attempts: 1 });
    t.clock.advance({ seconds: 90 });
    await t.dropJobs(sendOutboundJob);
    await watchdog();
    // 过了下次尝试时刻 30 秒（< 1 分钟）：不抢
    expect(await outboundRow(outboundId)).toEqual(before);
  });
});

describe('imap 轮询下的按需同步（163 企业邮箱）', () => {
  it('系统替人发的 163 回复同样等同步到参照时刻：排 channel.imap_sync（同一邮箱一条），同步后发出', async () => {
    imap.deliver(amazonLetter(AUTO, 'Cyd Dorn', t.clock.now()));
    await t.runJobs();
    const letter = await letterOf('<cyd.dorn-1@buyer.example>');
    t.clock.advance({ minutes: 2 });
    const { outboundId } = await replyTo(letter, 'auto-cyd-1', autoSend(t.clock.now()));
    await t.runJobs({ only: ['channel.send_outbound'] });
    expect((await outboundRow(outboundId)).status).toBe('queued');
    expect(await queuedSyncs(AUTO.mailbox)).toBe(1);
    await t.enqueue(imapPollJob, {});
    await t.runJobs({ allowFailures: true });
    expect((await outboundRow(outboundId)).status).toBe('sent');
    expect(syncedEvents(AUTO.mailbox)).toHaveLength(1);
  });
});
