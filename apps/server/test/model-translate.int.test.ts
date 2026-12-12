import {
  amazonDomains,
  ticketDetailSchema,
  ticketListSchema,
  type TicketDetail,
} from '@forcome/contracts';
import { getDemoFixture } from '@forcome/fixtures';
import { asc, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { summarizeTicketJob } from '../src/modules/ai';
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
 * translate、summarize 接到来信（合并期第 6 片，待办 07；R-LG-01、E-03，规格 4.6「其余用途」）：非中文来信入库（ticket.inbound_ready）
 * 后生成中文译文，P05 详情带出（生成时刻与原文语言，R-AI-01）；中文来信不翻译（汉字多且没有假名、谚文），模型判出 zh 的不存；
 * 对话摘要延后 1 分钟、同一工单合并成一次。失败按 E-03 的时间线（第一次失败后 1、5、15 分钟各再排一次，第 2 次起网关先主后备），
 * 429 取 Retry-After 与时间线较晚的；用尽记「暂无译文」。测试里 runJobs 不等延后开始的时刻，排的时刻读 pg-boss 的任务行核对。
 */

const fixture = getDemoFixture();
const AUTO = fixture.stores.find((s) => s.name === 'Forcome Auto')!;
const RELAY_US = amazonDomains.US.relay;
const MAIN = 'deepseek-v4.1-flash';
const BACKUP = 'gemini-3.5-flash';
const slug = (buyer: string) => buyer.toLowerCase().replace(/\W+/g, '.');

let t: TestHarness;
let gmail: FakeGmail;
let fake: FakeModels;
let agent: ApiClient;
let seq = 0;

/** 客户来信（亚马逊买家消息） */
function deliver(buyer: string, text: string, at: string): void {
  seq += 1;
  gmail.deliver({
    to: AUTO.mailbox,
    from: { name: buyer, address: `${slug(buyer)}@${RELAY_US}` },
    subject: 'Question about my order',
    text,
    at,
    messageId: `<${slug(buyer)}-${seq}@buyer.example>`,
  });
}

async function detailOf(buyer: string): Promise<TicketDetail> {
  const res = await agent.get('/api/tickets?inbound=90d');
  expect(res.status).toBe(200);
  const [ticket] = ticketListSchema
    .parse(await res.json())
    .tickets.filter((item) => item.customer.name === buyer);
  expect(ticket, `${buyer} 的工单`).toBeDefined();
  const detail = await agent.get(`/api/tickets/${ticket!.number}`);
  expect(detail.status).toBe(200);
  return ticketDetailSchema.parse(await detail.json());
}

/** 这个工具（submit_translation、submit_summary）的模型调用 */
const callsOf = (tool: string) => fake.calls.filter((c) => c.tool?.name === tool);

/** pg-boss 里这个队列、这个对象的任务：第几次尝试与排定的开始时刻 */
async function queued(queue: string, key: string, value: string) {
  const { rows } = await t.runtime.db.execute<{
    attempt: number;
    start_after: Date;
    created_on: Date;
  }>(sql`
    SELECT (data->>'attempt')::int AS attempt, start_after, created_on FROM pgboss.job
     WHERE name = ${queue} AND data->>${key} = ${value} ORDER BY (data->>'attempt')::int`);
  return rows.map((r) => ({
    attempt: r.attempt,
    startAfter: new Date(r.start_after).toISOString(),
    delayMs: new Date(r.start_after).getTime() - new Date(r.created_on).getTime(),
  }));
}

beforeAll(async () => {
  t = await startTestHarness();
  await t.loadFixtures();
  await t.useGmailForFixtureMailboxes();
  gmail = t.clients.fake(gmailClient);
  fake = t.clients.fake(modelClient);
  await t.runJobs();
});

afterAll(async () => {
  await t.close();
});

beforeEach(async () => {
  fake.reset();
  await t.runtime.db.delete(modelBreaker);
  await t.runtime.db.delete(modelCall);
});

describe('translate：非中文来信的中文译文（R-LG-01）', () => {
  it('英文来信：生成中文译文，P05 详情带出生成时刻与原文语言；来信放在 user 消息的定界里', async () => {
    t.clock.set('2026-09-11T10:02:00+08:00');
    agent = await t.loginAs('坐席');
    fake.respondWith((request) =>
      request.tool?.name === 'submit_translation'
        ? { output: { sourceLanguage: 'en', translation: '我的订单两周了还没到，请帮忙查一下。' } }
        : request.tool?.name === 'submit_summary'
          ? { output: { summary: '客户反映订单两周未到，请求查件。' } }
          : undefined,
    );
    deliver(
      'Ada Stone',
      'My order has not arrived after two weeks. Please check.',
      '2026-09-11T10:00:00+08:00',
    );
    await t.runJobs();
    const detail = await detailOf('Ada Stone');
    const message = detail.messages[0]!;
    expect(detail.translations).toEqual([
      {
        messageId: message.id,
        text: '我的订单两周了还没到，请帮忙查一下。',
        sourceLanguage: 'en',
        at: new Date('2026-09-11T10:02:00+08:00').toISOString(),
      },
    ]);
    const [request] = callsOf('submit_translation');
    expect(request!.model).toBe(MAIN);
    expect(request!.messages[0]!.role).toBe('system');
    expect(request!.messages[0]!.content).not.toContain('two weeks');
    expect(request!.messages[1]!.content).toContain(
      '<customer_message>\nMy order has not arrived after two weeks. Please check.\n</customer_message>',
    );
    expect(detail.summary).toEqual({
      text: '客户反映订单两周未到，请求查件。',
      at: new Date('2026-09-11T10:02:00+08:00').toISOString(),
      messageId: message.id,
    });
  });

  it('中文来信不翻译（不调模型）；日文、韩文有汉字也照样翻译', async () => {
    t.clock.set('2026-09-11T11:02:00+08:00');
    deliver(
      'Bo Chen',
      '你好，我上周买的吸尘器充不进电，订单号 113-4455667，麻烦看一下。',
      '2026-09-11T11:00:00+08:00',
    );
    deliver(
      'Kenji Sato',
      '注文した掃除機が届きません。確認をお願いします。',
      '2026-09-11T11:00:10+08:00',
    );
    deliver('Minji Park', '주문한 청소기가 아직 도착하지 않았습니다.', '2026-09-11T11:00:20+08:00');
    await t.runJobs();
    expect((await detailOf('Bo Chen')).translations).toEqual([]);
    expect((await detailOf('Kenji Sato')).translations).toHaveLength(1);
    expect((await detailOf('Minji Park')).translations).toHaveLength(1);
    expect(callsOf('submit_translation')).toHaveLength(2);
  });

  it('模型判出原文是中文（zh）：不存译文', async () => {
    t.clock.set('2026-09-11T12:02:00+08:00');
    fake.respondWith((request) =>
      request.tool?.name === 'submit_translation'
        ? { output: { sourceLanguage: 'zh', translation: 'Hello 订单 order 状态 status' } }
        : undefined,
    );
    deliver('Cai Lin', 'Hello 订单 order 状态 status', '2026-09-11T12:00:00+08:00');
    await t.runJobs();
    expect(callsOf('submit_translation')).toHaveLength(1);
    expect((await detailOf('Cai Lin')).translations).toEqual([]);
  });
});

describe('E-03：失败按尝试次数选模型、按 1、5、15 分钟再排', () => {
  it('主模型失败 1 分钟后再试，仍失败这一封改用备用', async () => {
    t.clock.set('2026-09-11T13:02:00+08:00');
    fake.respondWith((request) =>
      request.tool?.name === 'submit_translation' && request.model === MAIN
        ? { error: 'server_error', status: 503 }
        : request.tool?.name === 'submit_translation'
          ? { output: { sourceLanguage: 'es', translation: '我的订单在哪里？' } }
          : undefined,
    );
    deliver('Diego Ruiz', '¿Dónde está mi pedido?', '2026-09-11T13:00:00+08:00');
    await t.runJobs();
    const detail = await detailOf('Diego Ruiz');
    expect(callsOf('submit_translation').map((c) => c.model)).toEqual([MAIN, MAIN, BACKUP]);
    expect(await queued('ai.translate', 'messageId', detail.messages[0]!.id)).toMatchObject([
      { attempt: 1 },
      { attempt: 2, startAfter: new Date('2026-09-11T13:03:00+08:00').toISOString() },
    ]);
    expect(detail.translations).toMatchObject([{ text: '我的订单在哪里？', sourceLanguage: 'es' }]);
    const calls = await t.runtime.db
      .select({
        model: modelCall.requestedModel,
        attempt: modelCall.attempt,
        fallback: modelCall.fallback,
      })
      .from(modelCall)
      // 只看来信的译文：起草出的西班牙语草稿另有中文译文（ai.translate_draft，调用记录带草稿，第 21 张）
      .where(sql`${modelCall.use} = 'translate' AND ${modelCall.draftId} IS NULL`)
      .orderBy(asc(modelCall.attempt), asc(modelCall.fallback));
    expect(calls).toEqual([
      { model: MAIN, attempt: 1, fallback: false },
      { model: MAIN, attempt: 2, fallback: false },
      { model: BACKUP, attempt: 2, fallback: true },
    ]);
  });

  it('主备都失败：第一次失败后 1、5、15 分钟各再试一次，用尽记「暂无译文」（I4）', async () => {
    t.clock.set('2026-09-11T14:02:00+08:00');
    fake.respondWith((request) =>
      request.tool?.name === 'submit_translation' ? { error: 'timeout' } : undefined,
    );
    deliver('Emma Ross', 'Where is my refund?', '2026-09-11T14:00:00+08:00');
    await t.runJobs();
    const detail = await detailOf('Emma Ross');
    expect(callsOf('submit_translation').map((c) => c.model)).toEqual([
      MAIN,
      MAIN,
      BACKUP,
      MAIN,
      BACKUP,
      MAIN,
      BACKUP,
    ]);
    const at = (time: string) => new Date(`2026-09-11T${time}+08:00`).toISOString();
    expect(
      (await queued('ai.translate', 'messageId', detail.messages[0]!.id)).map((j) => [
        j.attempt,
        j.attempt === 1 ? null : j.startAfter,
      ]),
    ).toEqual([
      [1, null],
      [2, at('14:03:00')],
      [3, at('14:07:00')],
      [4, at('14:17:00')],
    ]);
    expect(detail.translations).toEqual([
      { messageId: detail.messages[0]!.id, text: null, sourceLanguage: null, at: at('14:02:00') },
    ]);
  });

  it('429：下一次取 Retry-After 与时间线较晚的', async () => {
    t.clock.set('2026-09-11T15:02:00+08:00');
    let first = true;
    fake.respondWith((request) => {
      if (request.tool?.name !== 'submit_translation') return undefined;
      if (first) {
        first = false;
        return { error: 'rate_limited', status: 429, retryAfterMs: 10 * 60_000 };
      }
      return { output: { sourceLanguage: 'en', translation: '谢谢。' } };
    });
    deliver('Finn Hale', 'Thanks a lot.', '2026-09-11T15:00:00+08:00');
    await t.runJobs();
    const detail = await detailOf('Finn Hale');
    expect(await queued('ai.translate', 'messageId', detail.messages[0]!.id)).toMatchObject([
      { attempt: 1 },
      { attempt: 2, startAfter: new Date('2026-09-11T15:12:00+08:00').toISOString() },
    ]);
    expect(detail.translations).toMatchObject([{ text: '谢谢。' }]);
  });
});

describe('summarize：工单的对话摘要（规格 4.6）', () => {
  it('同一工单 1 分钟内的几封来信合并成一次摘要，依据到最后一封；延后 1 分钟开始', async () => {
    t.clock.set('2026-09-11T16:02:00+08:00');
    fake.respondWith((request) =>
      request.tool?.name === 'submit_summary'
        ? { output: { summary: '客户两次询问退货地址。' } }
        : undefined,
    );
    deliver('Gia Moss', 'What is the return address?', '2026-09-11T16:00:00+08:00');
    deliver(
      'Gia Moss',
      'Hello? Still waiting for the return address.',
      '2026-09-11T16:00:30+08:00',
    );
    await t.runJobs();
    const detail = await detailOf('Gia Moss');
    expect(detail.messages).toHaveLength(2);
    const summaries = callsOf('submit_summary');
    expect(summaries).toHaveLength(1);
    const conversation = summaries[0]!.messages[1]!.content;
    expect(conversation).toContain('<conversation>');
    expect(conversation).toContain('【客户 · 2026-09-11 16:00】');
    expect(conversation).toContain('Still waiting for the return address.');
    expect(detail.summary).toMatchObject({
      text: '客户两次询问退货地址。',
      messageId: detail.messages[1]!.id,
    });
    // 每次变化各排一条、都延后 1 分钟；先跑的那条读到了两封，后一条看到摘要已依据到最后一封、不再调模型
    const jobs = await queued('ai.summarize', 'ticketId', detail.ticket.id);
    expect(jobs).toHaveLength(2);
    for (const job of jobs) expect(job.delayMs).toBeGreaterThanOrEqual(59_000);
    // 没有新消息时不再调用
    await t.enqueue(summarizeTicketJob, {
      ticketId: detail.ticket.id,
      attempt: 1,
      firstFailureAt: null,
    });
    await t.runJobs();
    expect(callsOf('submit_summary')).toHaveLength(1);
  });
});
