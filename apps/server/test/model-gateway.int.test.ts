import { randomUUID } from 'node:crypto';
import {
  callRecordListSchema,
  modelBreakerCardSchema,
  modelSettingsSchema,
  notificationListSchema,
  type ModelBreakerRow,
} from '@forcome/contracts';
import { asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { onModelAvailabilityChanged, onModelDriftDetected } from '../src/modules/ai';
import { silentLogger } from '../src/modules/core';
import {
  MODEL_CALL_BODY_RETENTION_DAYS,
  modelAvailabilityWatchJob,
  modelClient,
  ModelGateway,
  purgeCallRecordsJob,
  type FakeModels,
  type ModelPrompt,
} from '../src/modules/integration';
import {
  modelAvailability,
  modelBreaker,
  modelBreakerChange,
  modelCall,
  modelCallBody,
  modelObserved,
} from '../src/modules/integration/schema';
import type { ApiClient } from './api-client';
import { startTestHarness, type TestHarness } from './harness';

/*
 * 模型网关（合并期第 6 片，待办 07；规格 3.2、4.6，PRD E-03，ADR 0012 修订第 6 片落地）：Fake 模型注入超时、5xx、网络错误、429、
 * 校验不合格、finish_reason=length 与实际型号变化，核对 E-03 的选模型（第 1 次主模型失败不当场改备用、第 2 次起失败当场改备用、
 * 熔断打开直接用备用）、熔断按「用途 × 模型」的开合与半开试探（4xx 请求错误不计）、调用记录的字段与 30 天正文清理、实际型号变化与
 * AI 起草主备都不可用的通知。按尝试次数再排（1、5、15 分钟）的时间线由调用方（ai.translate）按 nextModelAttemptAt 排，见
 * model-translate.int.test.ts。用途用 summarize（主 deepseek-v4.1-flash、备 gemini-3.5-flash，迁移 0053 的起点配置）。
 */

const MAIN = 'deepseek-v4.1-flash';
const BACKUP = 'gemini-3.5-flash';
const T0 = '2026-09-11T10:00:00+08:00';

let t: TestHarness;
let admin: ApiClient;
let fake: FakeModels;
let gateway: ModelGateway;

const answerSchema = z.object({ answer: z.string() });
const prompt = (): ModelPrompt<z.infer<typeof answerSchema>> => ({
  messages: [
    { role: 'system', content: '回答问题。' },
    { role: 'user', content: '你好' },
  ],
  output: { name: 'submit_answer', description: '提交回答', schema: answerSchema },
});

type CallOptions = Partial<Parameters<ModelGateway['callModel']>[1]>;
const call = (
  attempt: number,
  options: CallOptions = {},
  use: 'summarize' | 'triage' = 'summarize',
) => gateway.callModel(use, { attempt, prompt, ...options });

/** 调用记录（按时间先后）的几列 */
async function records() {
  return t.runtime.db.select().from(modelCall).orderBy(asc(modelCall.startedAt), asc(modelCall.id));
}

async function breakerCard(): Promise<ModelBreakerRow[]> {
  const res = await admin.get('/api/system/model-breakers');
  expect(res.status, await res.clone().text()).toBe(200);
  return modelBreakerCardSchema.parse(await res.json()).rows;
}

async function breakerOf(use: string): Promise<ModelBreakerRow> {
  return (await breakerCard()).find((row) => row.use === use)!;
}

/** 主模型失败一次（第 1 次尝试，不改备用） */
async function failMain(
  kind: 'server_error' | 'timeout' = 'server_error',
  use: 'summarize' | 'triage' = 'summarize',
) {
  fake.failTimes(MAIN, 1, kind, kind === 'server_error' ? { status: 503 } : {});
  return call(1, {}, use);
}

beforeAll(async () => {
  t = await startTestHarness();
  await t.loadFixtures();
  admin = await t.loginAs('管理员');
  fake = t.clients.fake(modelClient);
  gateway = new ModelGateway({ runtime: t.runtime, clients: t.clients, logger: silentLogger });
});

afterAll(async () => {
  await t.close();
});

beforeEach(async () => {
  t.clock.set(T0);
  fake.reset();
  // 上一个用例发了没跑的事件（实际型号变了、AI 起草可用变了）不带进这一个
  await t.dropJobs(onModelDriftDetected, onModelAvailabilityChanged);
  await t.runtime.db.delete(modelCall);
  await t.runtime.db.delete(modelBreaker);
  await t.runtime.db.delete(modelBreakerChange);
  await t.runtime.db.delete(modelObserved);
  await t.runtime.db.delete(modelAvailability);
});

describe('E-03：按本封第几次尝试选主模型或备用', () => {
  it('第 1 次：主模型失败不当场改备用，返回失败（1 分钟后由调用方再排第 2 次）', async () => {
    const result = await failMain();
    expect(result).toMatchObject({ ok: false, reason: 'server_error' });
    expect(fake.calls.map((c) => c.model)).toEqual([MAIN]);
    expect(
      (await records()).map((r) => [r.requestedModel, r.attempt, r.fallback, r.outcome]),
    ).toEqual([[MAIN, 1, false, 'server_error']]);
  });

  it('第 2 次起：主模型仍失败，这一封当场改用备用；两次调用各记一条', async () => {
    fake.failTimes(MAIN, 1, 'timeout');
    fake.script(BACKUP, { output: { answer: '好' } });
    const result = await call(2);
    expect(result).toMatchObject({
      ok: true,
      output: { answer: '好' },
      model: BACKUP,
      fallback: true,
    });
    expect(fake.calls.map((c) => c.model)).toEqual([MAIN, BACKUP]);
    expect(
      (await records()).map((r) => [
        r.requestedModel,
        r.attempt,
        r.fallback,
        r.outcome,
        r.breakerSample,
      ]),
    ).toEqual([
      [MAIN, 2, false, 'timeout', true],
      [BACKUP, 2, true, 'ok', true],
    ]);
  });

  it('主备都失败：返回最后一个的失败，交给调用方按 5、15 分钟再排', async () => {
    fake.failTimes(MAIN, 1, 'server_error', { status: 502 });
    fake.failTimes(BACKUP, 1, 'network');
    const result = await call(3);
    expect(result).toMatchObject({ ok: false, reason: 'network' });
    expect(fake.calls.map((c) => c.model)).toEqual([MAIN, BACKUP]);
  });

  it('超时由网关按单次时限计：到点停止请求，记 timeout', async () => {
    fake.script(MAIN, { hang: true });
    const result = await call(1, { timeoutMs: 1000 });
    expect(result).toMatchObject({ ok: false, reason: 'timeout' });
    const [row] = await records();
    expect(row).toMatchObject({ outcome: 'timeout', error: '超过时限 1 秒', breakerSample: true });
  });

  it('429：把 Retry-After 交给调用方（时间线取它与 1、5、15 分钟中较晚的）', async () => {
    fake.failTimes(MAIN, 1, 'rate_limited', { status: 429, retryAfterMs: 120_000 });
    const result = await call(1);
    expect(result).toMatchObject({ ok: false, reason: 'rate_limited', retryAfterMs: 120_000 });
    expect((await records())[0]).toMatchObject({ httpStatus: 429, outcome: 'rate_limited' });
  });

  it('熔断打开：第 1 次尝试也直接用备用，不打主模型', async () => {
    for (let i = 0; i < 5; i += 1) {
      await failMain();
      t.clock.advance({ seconds: 30 });
    }
    expect((await breakerOf('summarize')).state).toBe('open');
    fake.calls.length = 0;
    const result = await call(1);
    expect(result).toMatchObject({ ok: true, model: BACKUP, fallback: true });
    expect(fake.calls.map((c) => c.model)).toEqual([BACKUP]);
  });
});

describe('一次尝试里的两种重试', () => {
  it('校验不合格：带上校验错误重试 1 次；只有最后一次进熔断样本', async () => {
    fake.script(MAIN, { output: { answer: 1 } }, { output: { answer: '好' } });
    const result = await call(1);
    expect(result).toMatchObject({ ok: true, output: { answer: '好' } });
    expect(
      (await records()).map((r) => [r.retryKind, r.outcome, r.validation, r.breakerSample]),
    ).toEqual([
      [null, 'invalid_output', 'failed', false],
      ['validation', 'ok', 'passed', true],
    ]);
    const retry = fake.calls[1]!.messages;
    expect(retry.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'user']);
    expect(retry[3]!.content).toContain('上一次调用 submit_answer 的参数没有通过校验：answer：');
  });

  it('重试后仍不合格：记 invalid_output，计熔断失败', async () => {
    fake.script(MAIN, { invalidJson: '{"answer"' }, { output: {} });
    const result = await call(1);
    expect(result).toMatchObject({ ok: false, reason: 'invalid_output' });
    expect((await records()).map((r) => [r.retryKind, r.breakerSample])).toEqual([
      [null, false],
      ['validation', true],
    ]);
  });

  it('finish_reason=length：没关思考的关思考重试 1 次', async () => {
    fake.script(MAIN, { finishReason: 'length' }, { output: { answer: '好' } });
    const result = await call(1);
    expect(result.ok).toBe(true);
    expect(fake.calls.map((c) => c.thinking)).toEqual(['default', 'off']);
    expect(
      (await records()).map((r) => [r.retryKind, r.thinking, r.outcome, r.finishReason]),
    ).toEqual([
      [null, 'default', 'length', 'length'],
      ['length', 'off', 'ok', 'tool-calls'],
    ]);
  });

  it('已关思考（draft 的起点配置）再截断不重试，记 length', async () => {
    fake.script(MAIN, { finishReason: 'length' });
    const result = await gateway.callModel('draft', { attempt: 1, prompt });
    expect(result).toMatchObject({ ok: false, reason: 'length' });
    expect(fake.calls.map((c) => c.thinking)).toEqual(['off']);
  });
});

describe('熔断按「用途 × 模型」（规格 4.6，口径 #19）', () => {
  it('5 分钟内失败 ≥ 5 次且失败率 ≥ 50% 才打开；失败率不到一半不开', async () => {
    for (let i = 0; i < 6; i += 1) await call(1);
    for (let i = 0; i < 5; i += 1) await failMain();
    expect((await breakerOf('summarize')).state).toBe('closed');
    await failMain();
    expect((await breakerOf('summarize')).state).toBe('open');
    // 同一模型在别的用途照常
    expect((await breakerOf('translate')).state).toBe('closed');
  });

  it('超出 5 分钟的失败不计', async () => {
    for (let i = 0; i < 4; i += 1) await failMain();
    t.clock.advance({ minutes: 6 });
    await failMain();
    expect((await breakerOf('summarize')).state).toBe('closed');
  });

  it('4xx 请求错误不计失败、不进样本', async () => {
    for (let i = 0; i < 6; i += 1) {
      fake.failTimes(MAIN, 1, 'request_error', { status: 400 });
      expect(await call(1)).toMatchObject({ ok: false, reason: 'request_error' });
    }
    expect((await breakerOf('summarize')).state).toBe('closed');
    expect((await records()).every((r) => !r.breakerSample && r.httpStatus === 400)).toBe(true);
  });

  it('半开试探：打开 30 分钟后第一个调用试探主模型，失败再开 30 分钟，成功关闭；P26 看得到状态与近 24h 切换次数', async () => {
    for (let i = 0; i < 5; i += 1) await failMain();
    const opened = await breakerOf('summarize');
    expect(opened).toMatchObject({
      state: 'open',
      openedAt: new Date(T0).toISOString(),
      probeAt: new Date(new Date(T0).getTime() + 30 * 60_000).toISOString(),
      fallbackUsable: true,
      switches24h: 1,
    });
    // 不到 30 分钟：不试探
    t.clock.advance({ minutes: 29 });
    fake.calls.length = 0;
    await call(1);
    expect(fake.calls.map((c) => c.model)).toEqual([BACKUP]);
    // 到点：试探失败，重新打开 30 分钟
    t.clock.advance({ minutes: 1 });
    fake.calls.length = 0;
    await failMain();
    expect(fake.calls.map((c) => c.model)).toEqual([MAIN]);
    expect(await breakerOf('summarize')).toMatchObject({
      state: 'open',
      probeAt: new Date(t.clock.now().getTime() + 30 * 60_000).toISOString(),
    });
    // 再到点：试探成功，关闭
    t.clock.advance({ minutes: 30 });
    fake.calls.length = 0;
    expect(await call(1)).toMatchObject({ ok: true, model: MAIN, fallback: false });
    expect((await breakerOf('summarize')).state).toBe('closed');
    const changes = await t.runtime.db
      .select({ from: modelBreakerChange.fromState, to: modelBreakerChange.toState })
      .from(modelBreakerChange)
      .orderBy(asc(modelBreakerChange.at), asc(modelBreakerChange.id));
    expect(changes.map((c) => `${c.from}→${c.to}`)).toEqual([
      'closed→open',
      'open→half_open',
      'half_open→open',
      'open→half_open',
      'half_open→closed',
    ]);
  });

  it('试探进行中别的调用不再试探，改用备用', async () => {
    for (let i = 0; i < 5; i += 1) await failMain();
    t.clock.advance({ minutes: 30 });
    fake.calls.length = 0;
    // 试探由测试放行才失败：原来让它挂到 1 秒的时限、睡 100 毫秒再看半开，机器慢时 100 毫秒里还没抢到半开，
    // 或下面几次查询还没做完试探就已超时
    let fail = () => {};
    const failed = new Promise<void>((resolve) => (fail = resolve));
    fake.script(MAIN, { until: failed, error: 'timeout' });
    const probing = call(1);
    await vi.waitFor(() => expect(fake.calls).toHaveLength(1), { timeout: 10_000 });
    expect((await breakerOf('summarize')).state).toBe('half_open');
    expect(await call(1)).toMatchObject({ ok: true, model: BACKUP });
    fail();
    expect(await probing).toMatchObject({ ok: false, reason: 'timeout' });
    expect(fake.calls.map((c) => c.model)).toEqual([MAIN, BACKUP]);
    expect((await breakerOf('summarize')).state).toBe('open');
  });
});

describe('调用记录（规格 3.2，ADR 0012 修订第二批）与 30 天正文清理（规格 1.6）', () => {
  it('字段齐全：用途、档位、请求模型、实际型号、版本、思考、耗时、token、成本、停止原因、校验、关联对象；正文另存', async () => {
    const ticketId = randomUUID();
    const messageId = randomUUID();
    fake.script(MAIN, {
      output: { answer: '好' },
      usage: { inputTokens: 1200, outputTokens: 300, reasoningTokens: 0, cachedInputTokens: 1000 },
    });
    await call(1, { context: { ticketId, messageId } });
    const [row] = await records();
    expect(row).toMatchObject({
      use: 'summarize',
      tier: 'background',
      requestedModel: MAIN,
      actualModel: MAIN,
      fallback: false,
      attempt: 1,
      retryKind: null,
      promptVersion: 'v1',
      schemaVersion: 'v1',
      thinking: 'default',
      startedAt: new Date(T0),
      inputTokens: 1200,
      outputTokens: 300,
      reasoningTokens: 0,
      cachedInputTokens: 1000,
      finishReason: 'tool-calls',
      outcome: 'ok',
      httpStatus: 200,
      validation: 'passed',
      breakerSample: true,
      ticketId,
      messageId,
    });
    expect(row!.durationMs).toBeGreaterThanOrEqual(0);
    // 成本按迁移 0053 的起点单价：(200 × 输入 + 1000 × 缓存命中 + 300 × 输出) / 1,000,000
    expect(Number(row!.costUsd)).toBeGreaterThan(0);
    const [body] = await t.runtime.db
      .select()
      .from(modelCallBody)
      .where(eq(modelCallBody.callId, row!.id));
    expect(body!.request).toMatchObject({ model: MAIN, thinking: 'default' });
    expect(body!.response).toMatchObject({ toolInput: { ok: true, value: { answer: '好' } } });
  });

  it('K26 外部调用记录并进模型调用，带用途筛选（P25「查看调用记录」）：kind、用途、请求模型与实际型号', async () => {
    fake.reportModel(BACKUP, 'gemini-3.6-flash');
    fake.failTimes(MAIN, 1, 'server_error', { status: 503 });
    await call(2);
    await gateway.callModel('translate', { attempt: 1, prompt });
    // 时间范围是 [起, 止)，止默认为此刻：手动时钟停在调用的那一刻，往前走 1 秒
    t.clock.advance({ seconds: 1 });
    const res = await admin.get('/api/system/call-records?uses=summarize');
    expect(res.status, await res.clone().text()).toBe(200);
    const list = callRecordListSchema.parse(await res.json());
    // 同一次尝试的两次调用同一时刻开始，按请求模型排好再比
    const items = [...list.items].sort((a, b) =>
      (a.requestedModel ?? '').localeCompare(b.requestedModel ?? ''),
    );
    expect(
      items.map((i) => [i.kind, i.system, i.use, i.requestedModel, i.actualModel, i.outcome]),
    ).toEqual([
      ['model', 'newapi', 'summarize', MAIN, null, 'failed'],
      ['model', 'newapi', 'summarize', BACKUP, 'gemini-3.6-flash', 'ok'],
    ]);
    expect(items[1]!.request).toContain('备用');
    expect({ total: list.total, failed: list.failed }).toEqual({ total: 2, failed: 1 });
    // P25「查看失败记录」的地址（contracts 的 callRecordsHref）：只该用途的失败调用，total、failed 也按筛选范围算
    fake.failTimes(MAIN, 1, 'timeout');
    await gateway.callModel('translate', { attempt: 1, prompt });
    t.clock.advance({ seconds: 1 });
    const failedSummaries = callRecordListSchema.parse(
      await (await admin.get('/api/system/call-records?uses=summarize&failedOnly=true')).json(),
    );
    expect(failedSummaries.items.map((i) => [i.use, i.requestedModel, i.outcome])).toEqual([
      ['summarize', MAIN, 'failed'],
    ]);
    expect({ total: failedSummaries.total, failed: failedSummaries.failed }).toEqual({
      total: 1,
      failed: 1,
    });
    const failedBoth = callRecordListSchema.parse(
      await (
        await admin.get('/api/system/call-records?uses=summarize,translate&failedOnly=true')
      ).json(),
    );
    expect(failedBoth.items.map((i) => [i.use, i.outcome])).toEqual([
      ['translate', 'timeout'],
      ['summarize', 'failed'],
    ]);
    expect({ total: failedBoth.total, failed: failedBoth.failed }).toEqual({ total: 2, failed: 2 });
  });

  it(`model_call_body 只删 ${MODEL_CALL_BODY_RETENTION_DAYS} 天前到期的，调用元数据长期保留`, async () => {
    await call(1);
    t.clock.advance({ days: 29 });
    await call(1);
    t.clock.advance({ days: 2 });
    await t.enqueue(purgeCallRecordsJob, {});
    await t.runJobs({ only: [purgeCallRecordsJob.name] });
    const calls = await records();
    expect(calls).toHaveLength(2);
    const bodies = await t.runtime.db.select({ id: modelCallBody.callId }).from(modelCallBody);
    expect(bodies.map((b) => b.id)).toEqual([calls[1]!.id]);
  });
});

describe('通知：实际型号变了（11.4 v2.60）与 AI 起草暂不可用（G10 ⑭）', () => {
  async function notificationsOf(client: ApiClient) {
    const res = await client.get('/api/notifications');
    expect(res.status).toBe(200);
    return notificationListSchema.parse(await res.json()).items;
  }

  it('摘要的备用模型返回的实际型号变了：通知管理员（只站内），客服主管不收', async () => {
    fake.reportModel(BACKUP, 'gemini-3.6-flash');
    fake.failTimes(MAIN, 1, 'server_error', { status: 503 });
    await call(2);
    // 同一个实际型号再看到不再发
    fake.failTimes(MAIN, 1, 'server_error', { status: 503 });
    await call(2);
    await t.runJobs();
    const items = (await notificationsOf(admin)).filter((n) => n.type === 'model_drift');
    expect(items.map((n) => [n.title, n.body, n.object.label])).toEqual([
      [
        '模型实际型号变了 · 摘要 summarize',
        '备用模型 gemini-3.5-flash 实际返回 gemini-3.6-flash，首次看到 09-11 10:00',
        'P25 · 模型',
      ],
    ]);
    const supervisor = await t.loginAs('客服主管');
    expect((await notificationsOf(supervisor)).some((n) => n.type === 'model_drift')).toBe(false);
  });

  it('triage 的实际型号变了不发这一条（暂停与重跑随第 45、48 张）；P25 照样标黄', async () => {
    const before = (await notificationsOf(admin)).filter((n) => n.type === 'model_drift').length;
    fake.reportModel(MAIN, 'deepseek-v4.2-flash');
    await call(1, {}, 'triage');
    await t.runJobs();
    expect((await notificationsOf(admin)).filter((n) => n.type === 'model_drift')).toHaveLength(
      before,
    );
    const res = await admin.get('/api/settings/models');
    const triage = modelSettingsSchema.parse(await res.json()).rows.find((r) => r.use === 'triage');
    expect(triage?.drift.primary).toMatchObject({ actualModel: 'deepseek-v4.2-flash' });
  });

  it('triage 主备都不可用（主模型熔断、备用硬规则层没过）连续满 10 分钟：通知管理员与客服主管，同一次故障只发一次', async () => {
    for (let i = 0; i < 5; i += 1) await failMain('server_error', 'triage');
    expect((await breakerOf('triage')).fallbackUsable).toBe(false);
    const watch = async () => {
      await t.enqueue(modelAvailabilityWatchJob, {});
      await t.runJobs();
    };
    await watch();
    t.clock.advance({ minutes: 9 });
    await watch();
    const unavailable = async (client: ApiClient) =>
      (await notificationsOf(client)).filter((n) => n.type === 'ai_unavailable');
    expect(await unavailable(admin)).toEqual([]);
    t.clock.advance({ minutes: 1 });
    await watch();
    t.clock.advance({ minutes: 1 });
    await watch();
    const sent = await unavailable(admin);
    expect(sent.map((n) => [n.title, n.body, n.object.label])).toEqual([
      ['AI 起草暂不可用', '自 10:00 起，新来信先排队重试，仍不成功的转人工', 'P26 · 模型调用'],
    ]);
    expect(await unavailable(await t.loginAs('客服主管'))).toHaveLength(1);
    // 试探恢复后的下一轮扫描清掉这次故障（「AI 起草已恢复」随第 18 张的恢复补跑发），再坏一次重新计时、再发一次
    t.clock.advance({ minutes: 30 });
    expect(await call(1, {}, 'triage')).toMatchObject({ ok: true });
    await watch();
    for (let i = 0; i < 5; i += 1) await failMain('server_error', 'triage');
    await watch();
    t.clock.advance({ minutes: 10 });
    await watch();
    expect(await unavailable(admin)).toHaveLength(2);
  });

  it('只有摘要（不是 triage、draft）主备都不可用：不算 AI 起草不可用', async () => {
    fake.failTimes(BACKUP, 10, 'server_error', { status: 503 });
    for (let i = 0; i < 5; i += 1) {
      fake.failTimes(MAIN, 1, 'server_error', { status: 503 });
      await call(2);
    }
    expect(await breakerOf('summarize')).toMatchObject({ state: 'open', fallbackUsable: false });
    const before = (await notificationsOf(admin)).filter((n) => n.type === 'ai_unavailable').length;
    for (const minutes of [0, 10, 1]) {
      t.clock.advance({ minutes });
      await t.enqueue(modelAvailabilityWatchJob, {});
      await t.runJobs();
    }
    expect((await notificationsOf(admin)).filter((n) => n.type === 'ai_unavailable')).toHaveLength(
      before,
    );
  });
});
