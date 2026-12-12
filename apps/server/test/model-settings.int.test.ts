import {
  modelBreakerCardSchema,
  modelSettingsSchema,
  modelUses,
  type ModelSettings,
  type ModelUseEdit,
  type ModelUseRow,
} from '@forcome/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { silentLogger } from '../src/modules/core';
import { modelClient, ModelGateway, type FakeModels } from '../src/modules/integration';
import type { ApiClient } from './api-client';
import { startTestHarness, type TestHarness } from './harness';

/*
 * P25 设置 · 模型与 K28 模型编辑抽屉的接口（合并期第 6 片，待办 07；规格 3.2 HTTP、4.6，PRD P25，原型 SettingsModels、K28）：
 * GET /api/settings/models 列 11 个用途（迁移 0053 的起点配置）、可选的模型与 ai 登记的提示词与模式版本；PUT 保存栏一次保存几行，
 * 按行版本做乐观并发（任一行被别人改过整批不存，409），字段不对 400，改了的行各记一条审计「修改模型配置」；POST pause-preview 是
 * K28 二次确认里「会被暂停的意图与格」的接口位置（第 47、51 张接上，本张为空）；GET /api/system/model-breakers 是 P26 模型熔断卡。
 * 只有管理员（settings.admin_system）。
 */

let t: TestHarness;
let admin: ApiClient;
let fake: FakeModels;

async function settings(): Promise<ModelSettings> {
  const res = await admin.get('/api/settings/models');
  expect(res.status, await res.clone().text()).toBe(200);
  return modelSettingsSchema.parse(await res.json());
}

const rowOf = (s: ModelSettings, use: string): ModelUseRow => s.rows.find((r) => r.use === use)!;

/** 一行现在的值作为改动的起点 */
function editOf(row: ModelUseRow): ModelUseEdit {
  return {
    use: row.use,
    version: row.version,
    primaryModel: row.primaryModel,
    fallbackModel: row.fallbackModel,
    thinking: row.thinking,
    maxOutputTokens: row.maxOutputTokens,
    timeoutSeconds: row.timeoutSeconds,
    promptVersion: row.promptVersion,
    schemaVersion: row.schemaVersion,
  };
}

async function save(changes: ModelUseEdit[]) {
  const res = await admin.put('/api/settings/models', { changes });
  return { status: res.status, body: (await res.json()) as { message?: string } };
}

beforeAll(async () => {
  t = await startTestHarness();
  await t.loadFixtures();
  t.clock.set('2026-09-11T10:20:00+08:00');
  admin = await t.loginAs('管理员');
  fake = t.clients.fake(modelClient);
});

afterAll(async () => {
  await t.close();
});

describe('GET /api/settings/models（P25）', () => {
  it('11 个用途按 P25 的顺序，起点配置（迁移 0053）：主备模型、思考、输出上限、时限、版本', async () => {
    const s = await settings();
    expect(s.rows.map((r) => r.use)).toEqual([...modelUses]);
    expect(
      s.rows.map((r) => [
        r.use,
        r.primaryModel,
        r.fallbackModel,
        r.thinking,
        r.timeoutSeconds,
        r.promptVersion,
      ]),
    ).toEqual([
      ['translate', 'deepseek-v4.1-flash', 'gemini-3.5-flash', 'default', 20, 'v1'],
      ['summarize', 'deepseek-v4.1-flash', 'gemini-3.5-flash', 'default', 30, 'v1'],
      // 其余用途的提示词由用到它的待办登记（分诊、起草与检查、知识库、judge 等），登记前版本为空
      ['extract', 'deepseek-v4.1-flash', 'gemini-3.5-flash', 'default', 15, null],
      ['assess', 'deepseek-v4.1-flash', 'gemini-3.5-flash', 'default', 60, null],
      // triage@v1 随合并期待办 18（分诊）登记，迁移 0065 写上在用版本
      ['triage', 'deepseek-v4.1-flash', 'gemini-3.5-flash', 'default', 30, 'v1'],
      // draft@v1 随合并期待办 21（起草与检查）登记，迁移 0067 写上在用版本
      ['draft', 'deepseek-v4.1-flash', 'gemini-3.5-flash', 'off', 120, 'v1'],
      // check@v1 随合并期待办 10（手写回复的模型项检查）登记
      ['check', 'deepseek-v4.1-flash', 'gemini-3.5-flash', 'default', 45, 'v1'],
      // knowledge@v1 随合并期待办 20（知识缺口起草与聚类、FAQ 候选、相近合并）登记
      ['knowledge', 'deepseek-v4.1-flash', 'gemini-3.5-flash', 'default', 60, 'v1'],
      ['judge', 'gemini-3.5-flash', null, 'default', 120, null],
      ['embed', 'text-embedding-3-small', null, null, 10, null],
      ['rerank', 'Qwen/Qwen3-Reranker-8B', null, null, 10, null],
    ]);
    // 备用的硬规则层只标 triage、draft、check（还没跑过：未过 · 已停用）
    expect(
      s.rows.filter((r) => r.fallbackHardRule).map((r) => [r.use, r.fallbackHardRule]),
    ).toEqual([
      ['triage', { result: 'failed', at: null }],
      ['draft', { result: 'failed', at: null }],
      ['check', { result: 'failed', at: null }],
    ]);
    expect(rowOf(s, 'translate')).toMatchObject({
      status: { kind: 'normal' },
      breaker: null,
      drift: { primary: null, fallback: null },
      last24h: { calls: 0, failureRate: 0, costUsd: '0.00' },
    });
    expect(s.catalog.chat).toEqual(['deepseek-v4.1-flash', 'gemini-3.5-flash', 'Qwen3.5-27B']);
    // 版本下拉：ai 登记的版本（加入日期）；没有提示词的用途为空
    expect(s.versions.translate).toEqual({
      prompts: [{ version: 'v1', label: 'v1 · 12-05' }],
      schemas: [{ version: 'v1', label: 'translate-schema v1 · 原文语言与正文译文' }],
    });
    expect(s.versions.embed).toEqual({ prompts: [], schemas: [] });
  });

  it('近 24 小时的调用次数、失败率与成本；熔断时状态写「已切到备用」并带原因', async () => {
    const gateway = new ModelGateway({
      runtime: t.runtime,
      clients: t.clients,
      logger: silentLogger,
    });
    const prompt = () => ({ messages: [{ role: 'user' as const, content: '你好' }] });
    for (let i = 0; i < 6; i += 1) {
      fake.failTimes('deepseek-v4.1-flash', 1, 'timeout');
      await gateway.callModel('summarize', { attempt: 1, prompt });
    }
    t.clock.advance({ seconds: 1 });
    const row = rowOf(await settings(), 'summarize');
    // 第 5 次失败后主模型熔断，第 6 次直接走备用并成功：6 次调用里失败 5 次
    expect(row.last24h).toMatchObject({ calls: 6, failureRate: 5 / 6 });
    expect(row.status).toEqual({
      kind: 'fallback',
      since: new Date('2026-09-11T10:20:00+08:00').toISOString(),
    });
    expect(row.breaker).toMatchObject({ reason: '5 分钟内超时 5 次' });
  });

  it('只有管理员：客服主管 403', async () => {
    const supervisor = await t.loginAs('客服主管');
    expect((await supervisor.get('/api/settings/models')).status).toBe(403);
    expect((await supervisor.put('/api/settings/models', { changes: [] })).status).toBe(403);
    expect(
      (await supervisor.post('/api/settings/models/pause-preview', { changes: [] })).status,
    ).toBe(403);
    expect((await supervisor.get('/api/system/model-breakers')).status).toBe(403);
  });
});

describe('PUT /api/settings/models（保存栏）', () => {
  it('保存改了的行：版本加 1，每行一条审计（改前改后）；之后的调用用新的主模型', async () => {
    const before = await settings();
    const extract = rowOf(before, 'extract');
    const res = await save([
      {
        ...editOf(extract),
        primaryModel: 'gemini-3.5-flash',
        fallbackModel: 'deepseek-v4.1-flash',
        timeoutSeconds: 20,
      },
      editOf(rowOf(before, 'assess')),
    ]);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const after = rowOf(modelSettingsSchema.parse(res.body), 'extract');
    expect(after).toMatchObject({
      version: extract.version + 1,
      primaryModel: 'gemini-3.5-flash',
      fallbackModel: 'deepseek-v4.1-flash',
      timeoutSeconds: 20,
    });
    expect(rowOf(modelSettingsSchema.parse(res.body), 'assess').version).toBe(
      rowOf(before, 'assess').version,
    );
    const audits = await t.auditRecords({ action: 'setting.update_model' });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      objectType: 'setting',
      objectLabel: '模型 · 抽取 extract',
      before: {
        primaryModel: 'deepseek-v4.1-flash',
        fallbackModel: 'gemini-3.5-flash',
        timeoutSeconds: 15,
      },
      after: {
        primaryModel: 'gemini-3.5-flash',
        fallbackModel: 'deepseek-v4.1-flash',
        timeoutSeconds: 20,
      },
    });
    fake.reset();
    const gateway = new ModelGateway({
      runtime: t.runtime,
      clients: t.clients,
      logger: silentLogger,
    });
    await gateway.callModel('extract', {
      attempt: 1,
      prompt: () => ({ messages: [{ role: 'user', content: '你好' }] }),
    });
    expect(fake.calls.map((c) => c.model)).toEqual(['gemini-3.5-flash']);
  });

  it('有一行被别人改过（版本对不上）：409，整批都不存', async () => {
    const s = await settings();
    const res = await save([
      { ...editOf(rowOf(s, 'knowledge')), timeoutSeconds: 90 },
      {
        ...editOf(rowOf(s, 'translate')),
        version: rowOf(s, 'translate').version - 1,
        timeoutSeconds: 25,
      },
    ]);
    expect(res.status).toBe(409);
    expect(res.body.message).toBe(
      '译文 translate 的配置刚被别人改过，整批都没有保存，请刷新后重改',
    );
    expect(rowOf(await settings(), 'knowledge').timeoutSeconds).toBe(60);
  });

  it.each([
    [
      '主模型不在可选的模型里',
      'translate',
      { primaryModel: 'gpt-x' },
      '译文 translate：主模型 gpt-x 不在可选的模型里',
    ],
    [
      '备用与主模型相同',
      'translate',
      { fallbackModel: 'deepseek-v4.1-flash' },
      '译文 translate：备用模型不能与主模型相同',
    ],
    ['评测不设备用', 'judge', { fallbackModel: 'deepseek-v4.1-flash' }, '评测 judge：评测不设备用'],
    [
      '开思考时 draft 输出上限不低于 8,000',
      'draft',
      { thinking: 'on', maxOutputTokens: 4000 },
      '草稿 draft：开思考时输出上限不低于 8,000',
    ],
    [
      '没有登记的提示词版本',
      'summarize',
      { promptVersion: 'v9' },
      '摘要 summarize：没有提示词版本 v9',
    ],
    ['嵌入不配思考', 'embed', { thinking: 'off' }, '嵌入 embed：嵌入与重排只配主模型与时限'],
  ] as const)('字段不对 400：%s', async (_name, use, patch, message) => {
    const s = await settings();
    const res = await save([{ ...editOf(rowOf(s, use)), ...patch }]);
    expect(res.status).toBe(400);
    expect(res.body.message).toBe(message);
  });
});

describe('K28 二次确认与 P26 模型熔断卡', () => {
  it('「会被暂停的意图与格」：接口位置在，第 47、51 张接上之前为空（保存不弹确认）', async () => {
    const s = await settings();
    const res = await admin.post('/api/settings/models/pause-preview', {
      changes: [{ ...editOf(rowOf(s, 'draft')), thinking: 'default' }],
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ items: [] });
  });

  it('P26：11 个用途的主模型熔断、备用能不能用与近 24h 切换；没有积压时不给「排队等 AI 的来信」', async () => {
    const res = await admin.get('/api/system/model-breakers');
    expect(res.status).toBe(200);
    const card = modelBreakerCardSchema.parse(await res.json());
    expect(card.rows.map((r) => r.use)).toEqual([...modelUses]);
    expect(card.rows.find((r) => r.use === 'summarize')).toMatchObject({
      state: 'open',
      fallbackUsable: true,
      switches24h: 1,
    });
    expect(card.rows.find((r) => r.use === 'judge')).toMatchObject({
      state: 'closed',
      fallbackModel: null,
      fallbackUsable: false,
    });
    expect(card.backlog).toBeNull();
  });
});
