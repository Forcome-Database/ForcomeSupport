import { randomUUID } from 'node:crypto';
import {
  amazonDomains,
  ARCHIVED_MAIL_DAYS,
  archivedMailListSchema,
  currentMemberSchema,
  inboxTicketSchema,
  restoreArchivedMessages,
  restoreArchivedResultSchema,
  shortCircuitBanner,
  unassignedMailListSchema,
  type ArchivedMail,
  type InboxTicket,
} from '@forcome/contracts';
import { getDemoFixture } from '@forcome/fixtures';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { gmailClient, type FakeGmail, type FakeMailInput } from '../src/modules/integration';
import type { ApiClient } from './api-client';
import { startTestHarness, type TestHarness } from './harness';

/*
 * 流水线 ① 短路与已归档来信（合并期待办 15；规格 4.1 ①、1.3、1.6，PRD 7.3 表下「非业务消息与规则短路」、I29、I33）：
 * 7 类各至少一条——生产厂与其他供应商、客户自动回复、退信、平台通知、营销（归档与恢复成工单）、致谢与确认、无法处理的内容
 * （只有附件、乱码、英西以外的语言）。流水线用默认的计算段（没短路的照常分诊，按 triage_result 转人工）。
 * 短路一律不进模型：断言没有分诊、起草等用途的模型调用（来信的译文与摘要另有任务，不在流水线里）；语言检测是离线库（eld）。
 * 来信经 Fake Gmail 进示例店铺的邮箱，时钟只往前走：用例按时间先后排，30 天的放最后。
 */

const fixture = getDemoFixture();
const store = (name: string) => fixture.stores.find((s) => s.name === name)!;
const AUTO = store('Forcome Auto');
const COM = store('forcome.com');
const RELAY_US = amazonDomains.US.relay;

const NOW = '2026-10-12T09:00:00+08:00';

const slug = (buyer: string) => buyer.toLowerCase().replace(/\W+/g, '.');
const relayOf = (buyer: string) => `${slug(buyer)}@${RELAY_US}`;
const rfcOf = (buyer: string, n: number) => `<${slug(buyer)}-${n}@buyer.example>`;

let t: TestHarness;
let gmail: FakeGmail;
let agent: ApiClient;

beforeAll(async () => {
  t = await startTestHarness({ now: NOW });
  await t.loadFixtures();
  await t.useGmailForFixtureMailboxes();
  gmail = t.clients.fake(gmailClient);
  await t.runJobs();
});

afterAll(async () => {
  await t.close();
});

// 时钟会往前跳几天（7 天关闭、30 天保留），会话随之过期：每个用例重新登录
beforeEach(async () => {
  agent = await t.loginAs('坐席');
});

/** 时钟往前走几分钟 */
/**
 * 没短路的来信接着走 ② 代码风险信号与 ③ 分诊（`withShortCircuit(withRiskSignals(triage))`）：这几封都没有命中，
 * 结果带上 ② 的判定（没有命中、普通）与分诊结果
 */
const NO_RISK: unknown = expect.objectContaining({ hits: [], priority: 'normal', bumped: false });
const TRIAGED_STEPS = ['short_circuit', 'risk_signals', 'triage_context', 'triage'];
/** 分诊写的转人工说明与分析结果（内容由 triage.int.test.ts 核对，这里只断言有） */
const TRIAGE_NOTE: unknown = expect.any(String);
const TRIAGE_ANALYSIS: unknown = expect.any(Object);

function advance(minutes: number): Date {
  const next = new Date(t.clock.now().getTime() + minutes * 60_000);
  t.clock.set(next);
  return next;
}

/** 亚马逊买家消息（经美国站中转地址）写到 Forcome Auto 的邮箱，到达时间为此刻 */
function buyerLetter(
  buyer: string,
  n: number,
  text: string,
  extra: Partial<FakeMailInput> = {},
): FakeMailInput {
  return {
    to: AUTO.mailbox,
    from: { name: buyer, address: relayOf(buyer) },
    subject: 'Question about my order',
    text,
    at: t.clock.now(),
    messageId: rfcOf(buyer, n),
    ...extra,
  };
}

/** 店铺邮箱「已发送」里回第 n 封的一封（系统外回复：坐席在店铺邮箱里直接回的） */
function externalReply(buyer: string, n: number): void {
  gmail.send({
    from: AUTO.mailbox,
    to: relayOf(buyer),
    subject: 'Re: Question about my order',
    text: `Hi ${buyer}, the replacement is on its way.`,
    at: t.clock.now(),
    headers: { 'In-Reply-To': rfcOf(buyer, n) },
  });
}

async function deliver(mail: FakeMailInput): Promise<void> {
  gmail.deliver(mail);
  await t.runJobs();
}

interface Letter {
  readonly ticketId: string;
  readonly number: string;
  readonly messageId: string;
}

/** 某封来信（按 Message-ID）：入库的 id、所在工单 */
async function letterOf(rfcMessageId: string): Promise<Letter> {
  const { rows } = await t.runtime.db.execute<{
    message_id: string;
    ticket_id: string;
    number: string;
  }>(sql`
    SELECT m.id AS message_id, k.id AS ticket_id, k.number
      FROM channel.message m
      JOIN ticket.ticket_message tm ON tm.channel_message_id = m.id
      JOIN ticket.ticket k ON k.id = tm.ticket_id
     WHERE m.rfc_message_id = ${rfcMessageId} AND m.direction = 'inbound'`);
  expect(rows, `来信 ${rfcMessageId} 没有归到工单`).toHaveLength(1);
  return { messageId: rows[0]!.message_id, ticketId: rows[0]!.ticket_id, number: rows[0]!.number };
}

/** 收进来的一封来信在 channel 的那一行（归档的不归到工单） */
async function receivedOf(rfcMessageId: string) {
  const { rows } = await t.runtime.db.execute<{
    id: string;
    source: string | null;
    archived_reason: string | null;
    archived_until: string | null;
    restored_at: string | null;
    created_at: string;
    text_body: string | null;
    attached: number;
  }>(sql`
    SELECT m.id, m.source, m.archived_reason, m.archived_until, m.restored_at, m.created_at, m.text_body,
           (SELECT count(*)::int FROM ticket.ticket_message tm WHERE tm.channel_message_id = m.id) AS attached
      FROM channel.message m
     WHERE m.rfc_message_id = ${rfcMessageId} AND m.direction = 'inbound' AND m.duplicate_of_id IS NULL`);
  expect(rows, `没收到 ${rfcMessageId}`).toHaveLength(1);
  return rows[0]!;
}

async function ticketRow(ticketId: string) {
  const { rows } = await t.runtime.db.execute<{
    status: string;
    handoff_reason: string | null;
    source: string;
  }>(sql`SELECT status, handoff_reason, source FROM ticket.ticket WHERE id = ${ticketId}`);
  return rows[0]!;
}

/** 状态变更：事件、来源状态、目标状态、引起迁移的消息 */
async function statusChanges(ticketId: string) {
  const { rows } = await t.runtime.db.execute<{
    event: string;
    from_status: string | null;
    to_status: string;
    channel_message_id: string | null;
  }>(sql`SELECT event, from_status, to_status, channel_message_id FROM ticket.status_change
          WHERE ticket_id = ${ticketId} ORDER BY id`);
  return rows.map((r) => [r.event, r.from_status, r.to_status, r.channel_message_id]);
}

/** 这封来信在工单里的那一行：无需回复的标记、SLA 结果、风险信号与语言 */
async function inboundRow(messageId: string) {
  const { rows } = await t.runtime.db.execute<{
    no_reply_by_id: string | null;
    no_reply_by_name: string | null;
    no_reply_rule: string | null;
    no_reply_at: string | null;
    no_reply_settled_at: string | null;
    sla_result: string | null;
    risk_signals: unknown;
    language: string | null;
  }>(sql`
    SELECT no_reply_by_id, no_reply_by_name, no_reply_rule, no_reply_at, no_reply_settled_at, sla_result,
           risk_signals, language
      FROM ticket.ticket_message WHERE channel_message_id = ${messageId} AND direction = 'inbound'`);
  expect(rows).toHaveLength(1);
  return rows[0]!;
}

/** 这封来信的流水线运行记录（结果与走过的步骤） */
async function runsFor(messageId: string) {
  const { rows } = await t.runtime.db.execute<{
    status: string;
    result: Record<string, unknown> | null;
    steps: { step: string }[];
  }>(sql`SELECT status, result, steps FROM ai.pipeline_run WHERE message_id = ${messageId}
          ORDER BY created_at, id`);
  return rows.map((r) => ({
    status: r.status,
    result: r.result,
    steps: r.steps.map((s) => s.step),
  }));
}

/** 这封来信在流水线里的模型调用（来信的译文与摘要是另外的任务，不算）：短路一律不进模型 */
async function pipelineModelCalls(messageId: string): Promise<string[]> {
  const { rows } = await t.runtime.db.execute<{ use: string }>(sql`
    SELECT use FROM integration.model_call
     WHERE message_id = ${messageId} AND use NOT IN ('translate', 'summarize')
     ORDER BY started_at, id`);
  return rows.map((r) => r.use);
}

async function inboxTicket(number: string): Promise<InboxTicket> {
  const res = await agent.get(`/api/inbox/tickets/${number}`);
  expect(res.status).toBe(200);
  return inboxTicketSchema.parse(await res.json());
}

async function archivedList(client: ApiClient = agent): Promise<ArchivedMail[]> {
  const res = await client.get('/api/inbox/archived');
  expect(res.status).toBe(200);
  return archivedMailListSchema.parse(await res.json()).mails;
}

async function memberIdOf(client: ApiClient): Promise<string> {
  const res = await client.get('/api/me');
  expect(res.status).toBe(200);
  return currentMemberSchema.parse(await res.json()).id;
}

/** 恢复成工单（5 秒撤销窗口结束后才发）：请求体带 request_id 与点下时的成员 id */
async function restore(
  client: ApiClient,
  id: string,
  options: { requestId?: string; memberId?: string } = {},
) {
  return client.post(`/api/inbox/archived/${id}/restore`, {
    requestId: options.requestId ?? randomUUID(),
    memberId: options.memberId ?? (await memberIdOf(client)),
  });
}

const DAY_MS = 24 * 60 * 60_000;

describe('① 短路 · 建了工单的：生产厂与其他供应商、致谢与确认、无法处理的内容（不进模型）', () => {
  it('生产厂来信（AC-TK-20、E-27、R-FT-06）：建工单、来源生产厂，按 supplier_source 转人工（原因「生产厂来信」），不计 SLA；P03 横幅提醒改用工厂工作台', async () => {
    const arrivedAt = advance(5);
    await deliver({
      to: AUTO.mailbox,
      from: { name: 'FQD 品质部', address: 'qc@fqd-forcome.com' },
      subject: '滤芯报价与发货单号',
      text: '新批次 HEPA 滤芯报价 USD 12.50/件，发货单号 FQD-SO-8812，请确认。',
      at: t.clock.now(),
      messageId: '<fqd-quote-1@fqd.example>',
    });
    const letter = await letterOf('<fqd-quote-1@fqd.example>');
    expect(await ticketRow(letter.ticketId)).toEqual({
      status: 'handoff',
      handoff_reason: 'producer',
      source: 'producer',
    });
    expect(await statusChanges(letter.ticketId)).toEqual([
      ['inbound', null, 'triage', letter.messageId],
      ['supplier_source', 'triage', 'handoff', letter.messageId],
    ]);
    expect(await runsFor(letter.messageId)).toEqual([
      {
        status: 'done',
        result: { kind: 'handoff', reason: 'producer' },
        steps: ['short_circuit'],
      },
    ]);
    // 生产厂来信不是应回复来信：不计 SLA（工单量只计客户来信，第一期报表已按来源过滤）
    expect((await inboundRow(letter.messageId)).sla_result).toBeNull();
    const inbox = await inboxTicket(letter.number);
    expect(inbox.handoff).toEqual({
      reason: 'producer',
      sender: 'FQD 品质部',
      at: arrivedAt.toISOString(),
      signals: [],
    });
    expect(shortCircuitBanner(inbox.handoff!)).toEqual({
      tone: 'info',
      title: '生产厂来信 · FQD 品质部',
      detail: '已登记生产厂的邮件，请提醒对方改用工厂工作台；不解析其中的报价与单号',
    });
    expect(await pipelineModelCalls(letter.messageId)).toEqual([]);
  });

  it('其他供应商来信：按 supplier_source 转人工，原因「其他供应商来信」', async () => {
    await t.addSenderRule({
      kind: 'address',
      pattern: 'sales@parts-supply.example',
      headerValue: null,
      source: 'other_supplier',
      label: '配件供应商（测试）',
    });
    advance(5);
    await deliver({
      to: AUTO.mailbox,
      from: { name: 'Parts Supply', address: 'sales@parts-supply.example' },
      subject: 'Invoice 2026-118',
      text: 'Please find the invoice for the October shipment.',
      at: t.clock.now(),
      messageId: '<invoice-118@parts-supply.example>',
    });
    const letter = await letterOf('<invoice-118@parts-supply.example>');
    expect(await ticketRow(letter.ticketId)).toEqual({
      status: 'handoff',
      handoff_reason: 'other_supplier',
      source: 'other_supplier',
    });
    expect((await statusChanges(letter.ticketId)).at(-1)).toEqual([
      'supplier_source',
      'triage',
      'handoff',
      letter.messageId,
    ]);
    const inbox = await inboxTicket(letter.number);
    expect(shortCircuitBanner(inbox.handoff!)).toMatchObject({
      title: '其他供应商来信 · Parts Supply',
    });
    expect(await pipelineModelCalls(letter.messageId)).toEqual([]);
  });

  it('无法处理的内容 · 英西以外的语言（AC-AI-42、R-LG-02、E-16）：法语、检测把握高 → 按风险信号转人工，不起草；来信记信号与语言，横幅写「来信为法语」', async () => {
    const arrivedAt = advance(5);
    const text =
      "Bonjour, j'ai reçu le mauvais filtre pour mon aspirateur. Pouvez-vous m'envoyer le bon modèle rapidement ? Merci beaucoup.";
    await deliver(buyerLetter('Claire Dubois', 1, text));
    const letter = await letterOf(rfcOf('Claire Dubois', 1));
    expect(await ticketRow(letter.ticketId)).toMatchObject({
      status: 'handoff',
      handoff_reason: 'risk_signal',
    });
    expect((await statusChanges(letter.ticketId)).at(-1)).toEqual([
      'triage_handoff',
      'triage',
      'handoff',
      letter.messageId,
    ]);
    const signal = {
      code: 'unprocessable',
      excerpt: "Bonjour, j'ai reçu le mauvais filtre pour mon aspirateur. Po…",
      source: 'code',
      detail: 'unsupported_language',
      language: 'fr',
    };
    expect(await runsFor(letter.messageId)).toEqual([
      {
        status: 'done',
        result: { kind: 'handoff', reason: 'risk_signal', signals: [signal] },
        steps: ['short_circuit'],
      },
    ]);
    expect(await inboundRow(letter.messageId)).toMatchObject({
      risk_signals: [signal],
      language: 'fr',
    });
    const inbox = await inboxTicket(letter.number);
    expect(inbox.handoff).toEqual({
      reason: 'risk_signal',
      sender: 'Claire Dubois',
      at: arrivedAt.toISOString(),
      signals: [signal],
    });
    expect(shortCircuitBanner(inbox.handoff!)).toEqual({
      tone: 'info',
      title: '无法处理的内容 · 已转人工',
      detail: '来信为法语，只支持英语与西班牙语 · 不起草',
    });
    // 不起草：流水线没调模型
    expect(await pipelineModelCalls(letter.messageId)).toEqual([]);
  });

  it('R-LG-02：西班牙语照常往下走；把握低的短句（「Grazie mille」）不在这里拦，交给分诊', async () => {
    advance(5);
    await deliver(
      buyerLetter(
        'Lucía Torres',
        1,
        'Hola, el filtro no encaja en mi aspiradora. ¿Me pueden ayudar?',
      ),
    );
    advance(1);
    await deliver(buyerLetter('Marco Rossi', 1, 'Grazie mille'));
    for (const buyer of ['Lucía Torres', 'Marco Rossi']) {
      const letter = await letterOf(rfcOf(buyer, 1));
      expect(await ticketRow(letter.ticketId), buyer).toMatchObject({
        status: 'handoff',
        handoff_reason: 'triage_result',
      });
      expect(await runsFor(letter.messageId)).toEqual([
        {
          status: 'done',
          result: {
            kind: 'handoff',
            reason: 'triage_result',
            risk: NO_RISK,
            note: TRIAGE_NOTE,
            analysis: TRIAGE_ANALYSIS,
          },
          steps: TRIAGED_STEPS,
        },
      ]);
      // ② 判过、没有命中：空数组（还没判过的为空）
      expect((await inboundRow(letter.messageId)).risk_signals).toEqual([]);
    }
  });

  it('无法处理的内容 · 乱码（E-16）：编码错位的正文 → 按风险信号转人工，横幅「正文无法识别（疑似乱码）」', async () => {
    advance(5);
    const garbled =
      'Hola, Â¿dÃ³nde estÃ¡ mi pedido? Lo comprÃ© hace dos semanas y aÃºn no llega a mi casa.';
    await deliver(buyerLetter('Pablo Ruiz', 1, garbled));
    const letter = await letterOf(rfcOf('Pablo Ruiz', 1));
    expect(await ticketRow(letter.ticketId)).toMatchObject({ handoff_reason: 'risk_signal' });
    const inbox = await inboxTicket(letter.number);
    expect(inbox.handoff!.signals).toEqual([
      expect.objectContaining({ code: 'unprocessable', detail: 'garbled' }),
    ]);
    expect(shortCircuitBanner(inbox.handoff!)).toMatchObject({
      detail: '正文无法识别（疑似乱码）· 不起草',
    });
    expect(await pipelineModelCalls(letter.messageId)).toEqual([]);
  });

  it('无法处理的内容 · 只有附件（E-16）：正文为空、带一张照片 → 按风险信号转人工，横幅「只有附件、没有正文」', async () => {
    advance(5);
    const raw = [
      'Message-ID: <photo-only-1@buyer.example>',
      `Date: ${t.clock.now().toUTCString()}`,
      `From: "Zoe Park" <${relayOf('Zoe Park')}>`,
      `To: ${AUTO.mailbox}`,
      `Delivered-To: ${AUTO.mailbox}`,
      'Subject: Photos',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="b1"',
      '',
      '--b1',
      'Content-Type: text/plain; charset=utf-8',
      '',
      '',
      '--b1',
      'Content-Type: image/jpeg; name="broken-filter.jpg"',
      'Content-Disposition: attachment; filename="broken-filter.jpg"',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from('fake jpeg bytes of a broken filter').toString('base64'),
      '--b1--',
      '',
    ].join('\r\n');
    gmail.deliverRaw(AUTO.mailbox, new Uint8Array(Buffer.from(raw)), t.clock.now());
    await t.runJobs();
    const letter = await letterOf('<photo-only-1@buyer.example>');
    expect(await ticketRow(letter.ticketId)).toMatchObject({ handoff_reason: 'risk_signal' });
    const inbox = await inboxTicket(letter.number);
    expect(inbox.handoff!.signals).toEqual([
      { code: 'unprocessable', excerpt: '', source: 'code', detail: 'attachments_only' },
    ]);
    expect(shortCircuitBanner(inbox.handoff!)).toEqual({
      tone: 'info',
      title: '无法处理的内容 · 已转人工',
      detail: '只有附件、没有正文 · 不起草',
    });
    expect(await pipelineModelCalls(letter.messageId)).toEqual([]);
  });

  it('致谢与确认（AC-TK-31）：「Thanks, got it!」去掉引用与签名后判致谢 → 系统标记无需回复、工单转已解决，7 天无来信自动关闭；之后的客户自动回复归进去、不重开（AC-TK-29）', async () => {
    advance(5);
    await deliver(buyerLetter('Mia Brooks', 1, 'My filter does not fit the vacuum, can you help?'));
    advance(20);
    externalReply('Mia Brooks', 1);
    await t.runJobs();
    const first = await letterOf(rfcOf('Mia Brooks', 1));
    expect((await ticketRow(first.ticketId)).status).toBe('awaiting_customer');

    advance(60);
    const thanks = [
      'Thanks, got it!',
      '',
      'Best,',
      'Mia Brooks',
      '',
      'On Mon, Oct 12, 2026 at 10:30 AM Forcome Auto <amz-auto@forcome.com> wrote:',
      '> Hi Mia Brooks, the replacement is on its way.',
      '',
      'Sent from my iPhone',
    ].join('\n');
    await deliver(buyerLetter('Mia Brooks', 2, thanks));
    const second = await letterOf(rfcOf('Mia Brooks', 2));
    expect(second.ticketId).toBe(first.ticketId);
    expect(await ticketRow(first.ticketId)).toMatchObject({ status: 'resolved' });
    expect((await statusChanges(first.ticketId)).slice(-2)).toEqual([
      ['inbound', 'awaiting_customer', 'triage', second.messageId],
      ['thanks_detected', 'triage', 'resolved', second.messageId],
    ]);
    expect(await runsFor(second.messageId)).toEqual([
      { status: 'done', result: { kind: 'no_reply', rule: 'thanks' }, steps: ['short_circuit'] },
    ]);
    // 系统标记：标记人 id 为空、姓名「系统」、记规则；立即 settle，没有撤销窗口；应回复来信的 SLA 改为无需回复
    const marked = await inboundRow(second.messageId);
    expect(marked).toMatchObject({
      no_reply_by_id: null,
      no_reply_by_name: '系统',
      no_reply_rule: 'thanks',
      sla_result: 'not_required',
    });
    expect(marked.no_reply_at).not.toBeNull();
    expect(marked.no_reply_settled_at).toEqual(marked.no_reply_at);
    expect(await pipelineModelCalls(second.messageId)).toEqual([]);

    // 7 天无来信自动关闭
    t.clock.set(new Date(t.clock.now().getTime() + 7 * DAY_MS + 60_000));
    await t.scanTimeLimits();
    expect((await ticketRow(first.ticketId)).status).toBe('closed');

    // 关闭后 30 天内来了一封客户的自动回复：归进这张，不重开、不跑流水线
    advance(60);
    await deliver(
      buyerLetter('Mia Brooks', 3, 'I am away until Monday and will reply when I am back.', {
        subject: 'Automatic reply: Re: Question about my order',
      }),
    );
    const auto = await letterOf(rfcOf('Mia Brooks', 3));
    expect(auto.ticketId).toBe(first.ticketId);
    expect((await ticketRow(first.ticketId)).status).toBe('closed');
    expect((await statusChanges(first.ticketId)).at(-1)?.[0]).toBe('idle_7_days');
    expect(await inboundRow(auto.messageId)).toMatchObject({
      no_reply_by_id: null,
      no_reply_by_name: '系统',
      no_reply_rule: 'auto_reply',
    });
    expect(await runsFor(auto.messageId)).toEqual([]);
  });

  it('致谢前面还有没回复的问题（工单里有别的未回复来信）时不短路：交给后面的步骤', async () => {
    advance(5);
    await deliver(buyerLetter('Noah Hill', 1, 'Where is my refund for the returned vacuum?'));
    advance(2);
    await deliver(buyerLetter('Noah Hill', 2, 'Thanks!'));
    const second = await letterOf(rfcOf('Noah Hill', 2));
    expect(await runsFor(second.messageId)).toEqual([
      {
        status: 'done',
        result: {
          kind: 'handoff',
          reason: 'triage_result',
          risk: NO_RISK,
          note: TRIAGE_NOTE,
          analysis: TRIAGE_ANALYSIS,
        },
        steps: TRIAGED_STEPS,
      },
    ]);
    expect((await inboundRow(second.messageId)).no_reply_at).toBeNull();
  });

  it('有问号的不算致谢（AC-TK-31）：「Thanks! When will the new one ship?」照常往下走', async () => {
    advance(5);
    await deliver(buyerLetter('Ella Stone', 1, 'Thanks! When will the new one ship?'));
    const letter = await letterOf(rfcOf('Ella Stone', 1));
    expect(await ticketRow(letter.ticketId)).toMatchObject({ handoff_reason: 'triage_result' });
    expect((await inboundRow(letter.messageId)).no_reply_rule).toBeNull();
  });

  it('系统标记的表约束：标记人 id 为空 ⇔ 记了规则（系统标记）；只记姓名不记规则的写不进去', async () => {
    const letter = await letterOf(rfcOf('Ella Stone', 1));
    await expect(
      t.runtime.db.execute(sql`
        UPDATE ticket.ticket_message
           SET no_reply_by_id = NULL, no_reply_by_name = '李婷', no_reply_at = now(), no_reply_rule = NULL
         WHERE channel_message_id = ${letter.messageId}`),
    ).rejects.toMatchObject({ cause: { constraint: 'ticket_message_no_reply' } });
    const liTing = fixture.members.find((m) => m.name === '李婷')!;
    await expect(
      t.runtime.db.execute(sql`
        UPDATE ticket.ticket_message
           SET no_reply_by_id = ${liTing.id}, no_reply_by_name = '李婷', no_reply_at = now(), no_reply_rule = 'thanks'
         WHERE channel_message_id = ${letter.messageId}`),
    ).rejects.toMatchObject({ cause: { constraint: 'ticket_message_no_reply' } });
  });
});

describe('入库与归并时归档的：平台通知、营销、对不上的退信、找不到原工单的客户自动回复', () => {
  it('平台通知（AC-TK-21）：亚马逊平台通知归档、不建工单，列在「已归档来信」，原因「平台通知」、保留至 = 归档时刻 + 30 天', async () => {
    advance(5);
    await deliver({
      to: AUTO.mailbox,
      from: { name: 'Amazon Seller Notifications', address: 'seller-notification@amazon.com' },
      subject: 'Your Amazon.com payout has been initiated',
      text: 'Your payout of $1,204.33 has been initiated.',
      at: t.clock.now(),
      messageId: '<payout-1@amazon.com>',
    });
    const row = await receivedOf('<payout-1@amazon.com>');
    expect(row).toMatchObject({
      source: 'platform_notification',
      archived_reason: 'platform_notification',
      restored_at: null,
      attached: 0,
    });
    expect(new Date(row.archived_until!).getTime()).toBe(
      new Date(row.created_at).getTime() + ARCHIVED_MAIL_DAYS * DAY_MS,
    );
    expect((await archivedList()).find((m) => m.id === row.id)).toEqual({
      id: row.id,
      from: { name: 'Amazon Seller Notifications', address: 'seller-notification@amazon.com' },
      subject: 'Your Amazon.com payout has been initiated',
      reason: 'platform_notification',
      receivedAt: expect.any(String) as string,
      archivedUntil: new Date(row.archived_until!).toISOString(),
    });
    expect(await runsFor(row.id)).toEqual([]);
  });

  it('对不上我方发信记录的退信（坐席在邮箱里直接回的）：入库就归档，原因「退信」，不建工单、不进未归属店铺队列', async () => {
    advance(5);
    const raw = [
      'Message-ID: <stray-bounce-15@bounce.example>',
      `Date: ${t.clock.now().toUTCString()}`,
      'From: Mail Delivery Subsystem <mailer-daemon@googlemail.com>',
      `To: ${COM.mailbox}`,
      'Subject: Delivery Status Notification (Failure)',
      'In-Reply-To: <sent-outside-system-15@forcome.com>',
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Your message was not delivered.',
      '',
    ].join('\r\n');
    gmail.deliverRaw(COM.mailbox, new Uint8Array(Buffer.from(raw)), t.clock.now());
    await t.runJobs();
    const row = await receivedOf('<stray-bounce-15@bounce.example>');
    expect(row).toMatchObject({ archived_reason: 'bounce', attached: 0 });
    expect((await archivedList()).find((m) => m.id === row.id)).toMatchObject({
      reason: 'bounce',
      from: { name: 'Mail Delivery Subsystem', address: 'mailer-daemon@googlemail.com' },
    });
    const supervisor = await t.loginAs('客服主管');
    const res = await supervisor.get('/api/channel/unassigned-mail');
    const queue = unassignedMailListSchema.parse(await res.json()).mails;
    expect(queue.find((m) => m.id === row.id)).toBeUndefined();
  });

  it('客户的自动回复（AC-TK-29）：追加到等客户的原工单、系统标记无需回复；状态不变、不跑流水线，不计 SLA', async () => {
    advance(5);
    await deliver(buyerLetter('Owen Clark', 1, 'The suction is weak after two weeks.'));
    advance(20);
    externalReply('Owen Clark', 1);
    await t.runJobs();
    const first = await letterOf(rfcOf('Owen Clark', 1));
    expect((await ticketRow(first.ticketId)).status).toBe('awaiting_customer');
    const before = await statusChanges(first.ticketId);

    advance(5);
    await deliver(
      buyerLetter('Owen Clark', 2, 'I am out of the office this week.', {
        subject: 'Re: Question about my order',
        headers: { 'Auto-Submitted': 'auto-replied' },
      }),
    );
    const auto = await letterOf(rfcOf('Owen Clark', 2));
    expect(auto.ticketId).toBe(first.ticketId);
    expect((await ticketRow(first.ticketId)).status).toBe('awaiting_customer');
    expect(await statusChanges(first.ticketId)).toEqual(before);
    expect(await inboundRow(auto.messageId)).toMatchObject({
      no_reply_by_id: null,
      no_reply_by_name: '系统',
      no_reply_rule: 'auto_reply',
      sla_result: 'not_required',
    });
    expect(await runsFor(auto.messageId)).toEqual([]);
    expect(await pipelineModelCalls(auto.messageId)).toEqual([]);
  });

  it('找不到原工单的客户自动回复（没见过的客户）：不建工单、不建客户，按原因「自动回复」归档', async () => {
    advance(5);
    await deliver(
      buyerLetter('Iris Lane', 1, 'Thank you for your email. I will respond shortly.', {
        subject: 'Out of Office: Your order has shipped',
      }),
    );
    const row = await receivedOf(rfcOf('Iris Lane', 1));
    expect(row).toMatchObject({ archived_reason: 'auto_reply', attached: 0 });
    const { rows: identities } = await t.runtime.db.execute(sql`
      SELECT 1 FROM ticket.customer_identity WHERE address = ${relayOf('Iris Lane')}`);
    expect(identities).toEqual([]);
    expect((await archivedList()).find((m) => m.id === row.id)).toMatchObject({
      reason: 'auto_reply',
    });
    // 按时关闭前的补归并不把它捞回去
    await t.scanTimeLimits();
    expect((await receivedOf(rfcOf('Iris Lane', 1))).attached).toBe(0);
  });
});

describe('已归档来信：恢复成工单（AC-TK-32）与 30 天（规-16、ADR 0004）', () => {
  /** 营销规则（带退订头）误判了一封客户来信 */
  function marketingLetter(name: string, rfc: string): FakeMailInput {
    return {
      to: COM.mailbox,
      from: { name, address: `${slug(name)}@example.net` },
      subject: 'Re: Filter replacement',
      text: 'The replacement filter still does not fit my vacuum.',
      at: t.clock.now(),
      messageId: rfc,
      headers: { 'List-Unsubscribe': '<mailto:unsubscribe@example.net>' },
    };
  }

  it('营销邮件被规则归档 → 坐席恢复成工单：来源改按客户、记审计，建工单进分诊中按五步重新处理；同一个 request_id 重发返回第一次的结果', async () => {
    advance(5);
    await deliver(marketingLetter("Kevin O'Neil", '<kevin-1@example.net>'));
    const archived = await receivedOf('<kevin-1@example.net>');
    expect(archived).toMatchObject({
      source: 'marketing',
      archived_reason: 'marketing',
      attached: 0,
    });
    expect((await archivedList()).find((m) => m.id === archived.id)).toMatchObject({
      reason: 'marketing',
      from: { name: "Kevin O'Neil" },
    });

    // 点下时记下的成员与会话不一致（另一个标签页换了人）：403，不恢复
    const mismatch = await restore(agent, archived.id, { memberId: randomUUID() });
    expect(mismatch.status).toBe(403);

    const requestId = randomUUID();
    const res = await restore(agent, archived.id, { requestId });
    expect(res.status).toBe(200);
    expect(restoreArchivedResultSchema.parse(await res.json())).toEqual({ id: archived.id });
    await t.runJobs();

    const restored = await receivedOf('<kevin-1@example.net>');
    expect(restored).toMatchObject({
      source: 'customer',
      archived_reason: 'marketing',
      attached: 1,
    });
    expect(restored.restored_at).not.toBeNull();
    const letter = await letterOf('<kevin-1@example.net>');
    expect(await ticketRow(letter.ticketId)).toMatchObject({ source: 'customer' });
    // 进分诊中、按五步重新处理（分诊后按 triage_result 转人工）
    expect(await statusChanges(letter.ticketId)).toEqual([
      ['inbound', null, 'triage', letter.messageId],
      ['triage_handoff', 'triage', 'handoff', letter.messageId],
    ]);
    expect(await runsFor(letter.messageId)).toHaveLength(1);
    // 不在「已归档来信」里了
    expect((await archivedList()).find((m) => m.id === archived.id)).toBeUndefined();
    // 审计：归档规则误判
    const audits = await t.auditRecords({ action: 'message.restore_archived' });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      objectType: 'message',
      objectId: archived.id,
      before: { archived: true, source: 'marketing', reason: 'marketing' },
      after: { archived: false, source: 'customer', reason: 'marketing' },
    });

    // 同一个 request_id 再来（keepalive 补交、失败浮层重试）：返回第一次的结果，不重复建单、不重复记审计
    const again = await restore(agent, archived.id, { requestId });
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ id: archived.id });
    await t.runJobs();
    expect(await t.auditRecords({ action: 'message.restore_archived' })).toHaveLength(1);
    expect((await receivedOf('<kevin-1@example.net>')).attached).toBe(1);

    // 新的 request_id：已不在「已归档来信」里，409
    const late = await restore(agent, archived.id);
    expect(late.status).toBe(409);
    expect(await late.json()).toEqual({
      error: 'not_archived',
      message: restoreArchivedMessages.notArchived,
    });
  });

  it('归档过了 30 天：不在「已归档来信」里、不能恢复，原文照旧保留', async () => {
    advance(5);
    await deliver(marketingLetter('Grace Hall', '<grace-1@example.net>'));
    const archived = await receivedOf('<grace-1@example.net>');
    expect((await archivedList()).map((m) => m.id)).toContain(archived.id);

    t.clock.set(new Date(new Date(archived.archived_until!).getTime() + 60_000));
    await t.runJobs();
    agent = await t.loginAs('坐席');
    expect((await archivedList()).map((m) => m.id)).not.toContain(archived.id);
    const res = await restore(agent, archived.id);
    expect(res.status).toBe(409);
    // 原文长期保留（规-16）：来信那一行与正文都在，只是不再列出
    expect(await receivedOf('<grace-1@example.net>')).toMatchObject({
      id: archived.id,
      archived_reason: 'marketing',
      restored_at: null,
      attached: 0,
      text_body: expect.stringContaining('The replacement filter still does not fit') as string,
    });
  });
});
