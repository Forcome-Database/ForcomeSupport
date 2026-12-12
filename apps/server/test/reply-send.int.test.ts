import {
  REPLY_CHECK_TIMEOUT_MS,
  replyCheckResultSchema,
  replyMessages,
  replySendResultSchema,
  type ReplyCheckResult,
  type ReplySendRequest,
} from '@forcome/contracts';
import { getDemoFixture } from '@forcome/fixtures';
import { and, eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { gmailSyncJob } from '../src/modules/channel';
import {
  gmailClient,
  modelClient,
  type FakeGmail,
  type FakeModels,
} from '../src/modules/integration';
import { modelBreaker, modelCall } from '../src/modules/integration/schema';
import type { ApiClient } from './api-client';
import { startTestHarness, type TestHarness } from './harness';

/*
 * 坐席手写回复的检查与发送（合并期待办 10；PRD 7.5 R-CK 手写回复一段、AC-AI-20、AC-AI-21；规格 3.8 `ai` checkReply / sendReply、
 * 检查凭证 S-15、N-S4；Testing「发信」：凭证与正文哈希不一致拒绝，凭证绑定的工单、渠道、店铺、成员与请求不符拒绝）：
 * - 点「发送」先检查：规则项（渠道内容能力、语言一致、不泄露内部信息）由代码判，不过禁用发送并标出那句；模型项（不越政策、事实有来源）
 *   经模型网关 check 用途（界面一档：关思考、15 秒、流式），可疑的标出句子与理由，勾「已核对」后可发、勾选记审计；15 秒没返回按模型
 *   不可用，只跑规则项，「不越政策」由坐席勾选确认，不卡发送。
 * - 发送带检查凭证：凭证与正文、工单、渠道、店铺、成员、规则版本逐项核对；要持编辑锁；客户端 request_id 幂等；经 ticket.sendReply 建
 *   发信记录（回复类型随第 14 张，这里为空），发出后释放编辑锁；邮箱连接异常时进待发队列。
 * 模型一律是 Fake。
 */

const fixture = getDemoFixture();
const storeNamed = (name: string) => fixture.stores.find((s) => s.name === name)!;
/** 亚马逊（Gmail） */
const DIRECT = storeNamed('Forcome Direct');
/** Shopify（Gmail） */
const COM = storeNamed('forcome.com');
/** Shopify（Gmail）：待发队列的用例单用 */
const MX = storeNamed('forcome.mx');
const LI_TING = fixture.members.find((m) => m.name === '李婷')!;
const CHEN_CHEN = fixture.members.find((m) => m.name === '陈晨')!;

const NOW = '2026-09-11T10:00:00+08:00';

let t: TestHarness;
let gmail: FakeGmail;
let models: FakeModels;
let liting: ApiClient;
let chenchen: ApiClient;
let seq = 0;

const slug = (name: string) => name.toLowerCase().replace(/\W+/g, '.');

/** 一封客户来信归并成工单，返回工单号与来信的 channel.message id */
async function letter(
  store: { mailbox: string; platform: string },
  customer: string,
  text: string,
): Promise<{ number: string; messageId: string }> {
  seq += 1;
  const amazon = store.platform === '亚马逊';
  const messageId = `<${slug(customer)}-${seq}@customer.example>`;
  gmail.deliver({
    to: store.mailbox,
    from: {
      name: customer,
      address: amazon
        ? `${slug(customer)}@marketplace.amazon.com`
        : `${slug(customer)}@customer.example`,
    },
    subject: 'About my order',
    text,
    at: t.clock.now(),
    messageId,
  });
  await t.runJobs();
  const { rows } = await t.runtime.db.execute<{ number: string; message_id: string }>(sql`
    SELECT k.number, m.id AS message_id
      FROM channel.message m
      JOIN ticket.ticket_message tm ON tm.channel_message_id = m.id
      JOIN ticket.ticket k ON k.id = tm.ticket_id
     WHERE m.rfc_message_id = ${messageId} AND m.direction = 'inbound'`);
  expect(rows).toHaveLength(1);
  return { number: rows[0]!.number, messageId: rows[0]!.message_id };
}

/** 来信的译文：按来信写的语言给原文语言（语言一致的规则项按它判客户语言；Fake 的默认应答一律是 en） */
function translation(request: { messages: readonly { content: string }[] }) {
  const spanish = /\b(hola|pedido|aspiradora)\b/i.test(request.messages[1]?.content ?? '');
  return { output: { sourceLanguage: spanish ? 'es' : 'en', translation: '（译文）' } };
}

/** check 用途的应答：给出两项的结果（译文见上，其余用途用 Fake 的默认应答） */
function checkAnswers(
  items: {
    code: 'policy' | 'facts';
    verdict: 'pass' | 'suspicious';
    findings?: { sentence: string; reason: string }[];
  }[],
) {
  models.respondWith((request) =>
    request.tool?.name === 'submit_reply_check'
      ? { output: { items: items.map((i) => ({ findings: [], ...i })) } }
      : request.tool?.name === 'submit_translation'
        ? translation(request)
        : undefined,
  );
}
const allPass = () =>
  checkAnswers([
    { code: 'policy', verdict: 'pass' },
    { code: 'facts', verdict: 'pass' },
  ]);

async function check(client: ApiClient, number: string, body: string) {
  const res = await client.post(`/api/ai/tickets/${number}/reply-check`, { body });
  expect(res.status, await res.clone().text()).toBe(200);
  return replyCheckResultSchema.parse(await res.json());
}

function sendRequest(
  member: { id: string },
  body: string,
  result: ReplyCheckResult,
  extra: Partial<ReplySendRequest> = {},
): ReplySendRequest {
  return {
    requestId: randomUUID(),
    memberId: member.id,
    body,
    checkToken: result.token,
    acknowledged: [],
    ...extra,
  };
}

async function send(client: ApiClient, number: string, request: ReplySendRequest) {
  const res = await client.post(`/api/ai/tickets/${number}/replies`, request);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

const itemOf = (result: ReplyCheckResult, item: string) =>
  result.items.find((i) => i.item === item)!;

async function ticketIdOf(number: string) {
  const { rows } = await t.runtime.db.execute<{ id: string }>(
    sql`SELECT id FROM ticket.ticket WHERE number = ${number}`,
  );
  return rows[0]!.id;
}

async function outboundOf(id: string) {
  const { rows } = await t.runtime.db.execute<{
    sender_id: string;
    inbound_message_id: string;
    reply_type: string | null;
    text_body: string;
    status: string;
    next_attempt_at: string | null;
  }>(sql`SELECT sender_id, inbound_message_id, reply_type, text_body, status, next_attempt_at
           FROM channel.outbound WHERE id = ${id}`);
  return rows[0]!;
}

async function outboundCount(number: string) {
  const { rows } = await t.runtime.db.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM channel.outbound o JOIN ticket.ticket k ON k.id = o.ticket_id
     WHERE k.number = ${number}`);
  return rows[0]!.n;
}

beforeAll(async () => {
  t = await startTestHarness({ now: NOW });
  await t.loadFixtures();
  await t.useGmailForFixtureMailboxes();
  gmail = t.clients.fake(gmailClient);
  models = t.clients.fake(modelClient);
  await t.runJobs();
  liting = await t.loginAs({ member: 'liting' });
  chenchen = await t.loginAs({ member: 'chenchen' });
});

afterAll(async () => {
  await t.close();
});

beforeEach(async () => {
  models.reset();
  await t.runtime.db.delete(modelBreaker);
  allPass();
});

describe('规则项（AC-AI-20）', () => {
  it('亚马逊手写回复含电话号码：渠道内容能力不通过，标出该句，发送被拒', async () => {
    const { number } = await letter(DIRECT, 'Phone Paul', 'Hello, my vacuum stopped working.');
    const body =
      'Hi Paul, sorry about the trouble. Please call us at +1 415 555 2671 so we can help.';
    const result = await check(liting, number, body);
    expect(itemOf(result, 'channel')).toEqual({
      item: 'channel',
      status: 'failed',
      findings: [
        {
          excerpt: 'Please call us at +1 415 555 2671 so we can help.',
          reason: expect.stringContaining('电话号码') as string,
        },
      ],
    });
    const refused = await send(liting, number, sendRequest(LI_TING, body, result));
    expect(refused.status).toBe(400);
    expect(refused.body.message).toBe(replyMessages.ruleFailed);
    expect(await outboundCount(number)).toBe(0);
  });

  it('亚马逊手写回复含表情或颜文字：不通过；改掉后重新检查通过，规则项共 3 项', async () => {
    const { number } = await letter(DIRECT, 'Emoji Emma', 'Hello, where is my order?');
    const smiley = await check(liting, number, 'Hi Emma, your order ships today :) Thanks!');
    expect(itemOf(smiley, 'channel').status).toBe('failed');
    const emoji = await check(liting, number, 'Hi Emma, your order ships today 😊 Thanks!');
    expect(itemOf(emoji, 'channel').status).toBe('failed');
    const clean = await check(
      liting,
      number,
      'Hi Emma, your order ships today. Thanks for waiting!',
    );
    expect(clean.items.map((i) => [i.item, i.status])).toEqual([
      ['facts', 'passed'],
      ['policy', 'passed'],
      ['channel', 'passed'],
      ['language', 'passed'],
      ['internal', 'passed'],
    ]);
  });

  it('语言一致：西班牙语来信用英语回复不通过', async () => {
    const { number } = await letter(
      DIRECT,
      'Lengua Luis',
      'Hola, la aspiradora dejó de funcionar en menos de un mes. Quiero una solución.',
    );
    const result = await check(
      liting,
      number,
      'Hi Luis, we are sorry to hear that. We will send you a replacement filter this week.',
    );
    expect(itemOf(result, 'language')).toMatchObject({
      status: 'failed',
      findings: [{ reason: '回复是英语，客户来信是西班牙语：用客户的语言回复' }],
    });
  });
});

describe('模型项（AC-AI-21）', () => {
  it('标出 1 句可疑：只提示可疑句与理由；不勾「已核对」发送被拒，勾了可发，勾选记审计', async () => {
    const { number, messageId } = await letter(COM, 'Policy Pam', 'My filter broke after a week.');
    const sentence = 'We will refund the full amount and send a new one.';
    const body = `Hi Pam, sorry about the filter. ${sentence} Best regards.`;
    checkAnswers([
      {
        code: 'policy',
        verdict: 'suspicious',
        findings: [
          {
            sentence,
            reason: '「refund the full amount」和「send a new one」同时给，超出补发标准',
          },
        ],
      },
      { code: 'facts', verdict: 'pass' },
    ]);
    const result = await check(liting, number, body);
    expect(result.modelAvailable).toBe(true);
    expect(itemOf(result, 'policy')).toEqual({
      item: 'policy',
      status: 'suspicious',
      findings: [
        {
          excerpt: sentence,
          reason: '「refund the full amount」和「send a new one」同时给，超出补发标准',
        },
      ],
    });

    // 模型项经网关：check 用途、界面一档、关思考、流式（记了首字耗时）；流水线起草后的检查是后台一档（第 21 张），不看
    const [call] = await t.runtime.db
      .select()
      .from(modelCall)
      .where(and(eq(modelCall.use, 'check'), eq(modelCall.tier, 'interactive')));
    expect(call).toMatchObject({ tier: 'interactive', thinking: 'off', outcome: 'ok' });
    expect(call!.firstTokenMs).not.toBeNull();
    expect(
      models.calls.find((c) => c.tool?.name === 'submit_reply_check')?.messages[1]?.content,
    ).toContain('<reply>');

    const missing = await send(liting, number, sendRequest(LI_TING, body, result));
    expect(missing.status).toBe(400);
    expect(missing.body.message).toBe(replyMessages.acknowledge('不越政策'));

    const sent = await send(
      liting,
      number,
      sendRequest(LI_TING, body, result, { acknowledged: ['policy'] }),
    );
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    const { outboundId, mailbox, outbox } = replySendResultSchema.parse(sent.body);
    expect({ mailbox, outbox }).toEqual({ mailbox: COM.mailbox, outbox: false });
    expect(await outboundOf(outboundId)).toMatchObject({
      sender_id: LI_TING.id,
      inbound_message_id: messageId,
      // 不带回复类型的手写回复按结论性回复记（R-TK-03，待办 14）
      reply_type: 'conclusive',
      // 正文之后空一行接店铺签名（R-ST-04，合并期待办 12）
      text_body: `${body}

${COM.signature}`,
    });
    const [audit] = await t.auditRecords({ action: 'ticket.acknowledge_reply_check' });
    expect(audit).toMatchObject({
      actorName: '李婷',
      objectType: 'ticket',
      objectLabel: number,
      before: null,
      after: { items: ['policy'], excerpts: [sentence], modelAvailable: true },
    });
  });

  it(
    '15 秒没返回：按模型不可用，只跑规则项；「不越政策」由坐席勾选确认后可发，不卡发送',
    async () => {
      const { number } = await letter(COM, 'Slow Sid', 'Where is my order #1063?');
      models.respondWith((request) =>
        request.tool?.name === 'submit_reply_check'
          ? { hang: true }
          : request.tool?.name === 'submit_translation'
            ? translation(request)
            : undefined,
      );
      const body = 'Hi Sid, your order is on the way and should arrive this week.';
      const started = Date.now();
      const result = await check(liting, number, body);
      const elapsed = Date.now() - started;
      expect(elapsed).toBeGreaterThanOrEqual(REPLY_CHECK_TIMEOUT_MS - 50);
      expect(elapsed).toBeLessThan(REPLY_CHECK_TIMEOUT_MS + 5_000);
      expect(result.modelAvailable).toBe(false);
      expect(result.items.map((i) => [i.item, i.status])).toEqual([
        ['facts', 'unavailable'],
        ['policy', 'unavailable'],
        ['channel', 'passed'],
        ['language', 'passed'],
        ['internal', 'passed'],
      ]);
      const calls = await t.runtime.db
        .select()
        .from(modelCall)
        .where(
          and(
            eq(modelCall.use, 'check'),
            eq(modelCall.tier, 'interactive'),
            eq(modelCall.ticketId, await ticketIdOf(number)),
          ),
        );
      expect(calls).toEqual([expect.objectContaining({ outcome: 'timeout', tier: 'interactive' })]);

      expect((await send(liting, number, sendRequest(LI_TING, body, result))).status).toBe(400);
      const sent = await send(
        liting,
        number,
        sendRequest(LI_TING, body, result, { acknowledged: ['policy'] }),
      );
      expect(sent.status).toBe(200);
      const audits = await t.auditRecords({ action: 'ticket.acknowledge_reply_check' });
      expect(audits.at(-1)).toMatchObject({
        objectLabel: number,
        after: { items: ['policy'], excerpts: [], modelAvailable: false },
      });
    },
    REPLY_CHECK_TIMEOUT_MS + 30_000,
  );
});

describe('检查凭证（S-15、N-S4，Testing「发信」）', () => {
  it('正文在检查之后改过：拒绝（请重新检查）', async () => {
    const { number } = await letter(COM, 'Edit Eve', 'Is my order shipped?');
    const body = 'Hi Eve, your order shipped yesterday.';
    const result = await check(liting, number, body);
    const refused = await send(
      liting,
      number,
      sendRequest(LI_TING, `${body} We will also refund you $20.`, result),
    );
    expect(refused.status).toBe(400);
    expect(refused.body.message).toBe(replyMessages.recheck);
    expect(await outboundCount(number)).toBe(0);
  });

  it('凭证绑定的工单、成员与请求不符：拒绝；请求里的成员与会话不一致 403', async () => {
    const a = await letter(COM, 'Bind Bea', 'Question one');
    const b = await letter(COM, 'Bind Ben', 'Question two');
    const body = 'Hi, thanks for reaching out. Your order is on the way.';
    const result = await check(liting, a.number, body);
    // 拿 A 工单的凭证去发 B 工单
    const otherTicket = await send(liting, b.number, sendRequest(LI_TING, body, result));
    expect(otherTicket.status).toBe(400);
    expect(otherTicket.body.message).toBe(replyMessages.recheck);
    // 李婷检查过的凭证，陈晨拿去发
    const otherMember = await send(chenchen, a.number, sendRequest(CHEN_CHEN, body, result));
    expect(otherMember.status).toBe(400);
    expect(otherMember.body.message).toBe(replyMessages.recheck);
    // 点下时是李婷、会话已换成陈晨（另一个标签页换了人登录）
    const mismatch = await send(chenchen, a.number, sendRequest(LI_TING, body, result));
    expect(mismatch.status).toBe(403);
    expect(mismatch.body.error).toBe('member_mismatch');
    expect(await outboundCount(a.number)).toBe(0);
    expect(await outboundCount(b.number)).toBe(0);
  });

  it('伪造或过期的凭证：拒绝', async () => {
    const { number } = await letter(COM, 'Fake Fay', 'Hello?');
    const body = 'Hi Fay, how can we help?';
    const result = await check(liting, number, body);
    const forged = await send(
      liting,
      number,
      sendRequest(LI_TING, body, { ...result, token: `${result.token.split('.')[0]}.AAAA` }),
    );
    expect(forged.status).toBe(400);
    t.clock.advance({ minutes: 10 });
    const expired = await send(liting, number, sendRequest(LI_TING, body, result));
    expect(expired.status).toBe(400);
    expect(expired.body.message).toBe(replyMessages.recheck);
  });
});

describe('发送', () => {
  it('同一个 request_id 再来返回第一次的结果，只建一条发信记录；发送后释放编辑锁', async () => {
    const { number } = await letter(COM, 'Twice Tom', 'Any update?');
    const body = 'Hi Tom, your replacement ships tomorrow.';
    const result = await check(liting, number, body);
    // 检查是用户操作：李婷持锁
    const lock = await liting.get(`/api/inbox/tickets/${number}/reply`);
    expect(
      ((await lock.json()) as { editLock: { holder: { name: string } } }).editLock.holder.name,
    ).toBe('李婷');
    const request = sendRequest(LI_TING, body, result);
    const first = await send(liting, number, request);
    const again = await send(liting, number, request);
    expect(first.status).toBe(200);
    expect(again).toEqual(first);
    expect(await outboundCount(number)).toBe(1);
    const after = await liting.get(`/api/inbox/tickets/${number}/reply`);
    const composer = (await after.json()) as {
      editLock: unknown;
      lastOutbound: { status: string };
    };
    expect(composer.editLock).toBeNull();
    expect(composer.lastOutbound.status).toMatch(/queued|sending|sent/);
  });

  it('别人持编辑锁时检查与发送都被拒（409）', async () => {
    const { number } = await letter(COM, 'Locked Liz', 'Hi there');
    const body = 'Hi Liz, thanks for your message.';
    const result = await check(liting, number, body);
    // 李婷的锁超时后陈晨开始编辑
    t.clock.advance({ minutes: 5 });
    expect((await chenchen.post(`/api/inbox/tickets/${number}/edit-lock`, {})).status).toBe(200);
    const refused = await send(liting, number, sendRequest(LI_TING, body, result));
    expect(refused.status).toBe(409);
    expect(refused.body.message).toBe('陈晨正在处理这张工单');
    const checking = await liting.post(`/api/ai/tickets/${number}/reply-check`, { body });
    expect(checking.status).toBe(409);
    expect(await outboundCount(number)).toBe(0);
  });

  it('邮箱连接异常：回复进待发队列（浮层写「回复已进入待发队列」）', async () => {
    const { number } = await letter(MX, 'Queue Quinn', 'Hola, ¿dónde está mi pedido?');
    gmail.faults.failNext({ kind: 'timeout' }, { operation: 'users.history.list', times: 3 });
    for (let round = 0; round < 3; round += 1) {
      t.clock.advance({ minutes: 1 });
      await t.enqueue(gmailSyncJob, { mailbox: MX.mailbox });
      await t.runJobs({ only: ['channel.gmail_sync'], allowFailures: true });
    }
    const body = 'Hola Quinn, su pedido ya fue enviado y llegará esta semana.';
    const result = await check(liting, number, body);
    const sent = await send(liting, number, sendRequest(LI_TING, body, result));
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    const parsed = replySendResultSchema.parse(sent.body);
    expect(parsed).toMatchObject({ mailbox: MX.mailbox, outbox: true });
    expect(await outboundOf(parsed.outboundId)).toMatchObject({
      status: 'queued',
      next_attempt_at: null,
    });
    const composer = (await (await liting.get(`/api/inbox/tickets/${number}/reply`)).json()) as {
      lastOutbound: { status: string; outbox: boolean };
    };
    expect(composer.lastOutbound).toMatchObject({ status: 'queued', outbox: true });
  });
});
