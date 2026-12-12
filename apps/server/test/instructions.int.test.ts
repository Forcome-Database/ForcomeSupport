import {
  channelSettingsSchema,
  instructionDetailSchema,
  instructionIntentListSchema,
  instructionMessages,
  instructionPublishCheckSchema,
  instructionSuggestionMessages,
  instructionSuggestionsResponseSchema,
  instructionVersionsSchema,
  publishBlockedReason,
  type InstructionDetail,
  type InstructionScope,
  type Intent,
} from '@forcome/contracts';
import { getDemoFixture } from '@forcome/fixtures';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createJobHandlers, eventRegistry } from '../src/jobs';
import {
  FakePublishGate,
  intentFlowPublishedEvent,
  knowledgeWeeklyJob,
  type IntentFlowPublished,
} from '../src/modules/ai';
import { initialInstructions } from '../src/modules/ai/instructions';
import { createEventRegistry, handleJob, subscribe } from '../src/modules/core';
import { gmailClient, modelClient, type FakeModels } from '../src/modules/integration';
import { modelCall } from '../src/modules/integration/schema';
import type { ApiClient } from './api-client';
import { startTestHarness, type TestHarness } from './harness';

/*
 * 处理说明与版本（合并期待办 43；规格 3.8 ai.intent_flow_version、4.4，PRD R-KB-05、R-ST-04，原型 K21，ADR 0014 修订「第 32 片落地」）：
 * 经接口存草稿、发布、回滚，断言版本只增不改（含库里的触发器与唯一约束）、发布门（Fake 的过与不过）、同一事务的审计与
 * ai.intent_flow_published；写入的范围（平台拒绝、店铺只能覆盖四段）；店铺覆盖与 P18「覆盖项」；来信真实走一遍流水线时分诊与起草
 * 取这次计算开始时生效的版本、起草按店铺拼补充段、版本 id 记进调用记录的清单；每周一的修改建议（R-KB-05）：材料由坐席改意图造，
 * 工单号由代码核对，采纳写进草稿、忽略只记处置。来信、店铺都是示例数据。同一个库上的用例按顺序进行，时钟只往前走。
 */

const fixture = getDemoFixture();
const storeNamed = (name: string) => fixture.stores.find((s) => s.name === name)!;
const DIRECT = storeNamed('Forcome Direct');
const COM = storeNamed('forcome.com');
const PATH = '/api/settings/rules/instructions';
const GLOBAL: InstructionScope = { platform: null, storeId: null };
const storeScope = (store: { id: string }): InstructionScope => ({
  platform: null,
  storeId: store.id,
});

const publishedProbe = subscribe(intentFlowPublishedEvent, 'instructionprobe');
const published: IntentFlowPublished[] = [];

let t: TestHarness;
let gate: FakePublishGate;
let supervisor: ApiClient;
let agent: ApiClient;
let fake: FakeModels;

beforeAll(async () => {
  gate = new FakePublishGate();
  t = await startTestHarness({
    now: '2026-09-10T09:00:00+08:00',
    publishGate: gate,
    events: createEventRegistry([...eventRegistry.subscriptions, publishedProbe]),
    jobHandlers: (deps) => [
      ...createJobHandlers(deps),
      handleJob(publishedProbe, (payload) => {
        published.push(payload);
        return Promise.resolve();
      }),
    ],
  });
  await t.loadFixtures();
  await t.useGmailForFixtureMailboxes();
  fake = t.clients.fake(modelClient);
  await t.runJobs();
});

afterAll(async () => {
  await t.close();
});

beforeEach(async () => {
  // 时钟会跨好几天，会话会过期：每个用例重新登录
  supervisor = await t.loginAs({ member: 'zhoumin' });
  agent = await t.loginAs({ member: 'liting' });
  gate.passAgain();
  published.length = 0;
  fake.reset();
});

const query = (storeId?: string) => (storeId ? `?storeId=${storeId}` : '');

async function detailOf(intent: Intent, storeId?: string): Promise<InstructionDetail> {
  const res = await supervisor.get(`${PATH}/${intent}${query(storeId)}`);
  expect(res.status, await res.clone().text()).toBe(200);
  return instructionDetailSchema.parse(await res.json());
}

async function versionsOf(intent: Intent, storeId?: string) {
  const res = await supervisor.get(`${PATH}/${intent}/versions${query(storeId)}`);
  expect(res.status, await res.clone().text()).toBe(200);
  return instructionVersionsSchema.parse(await res.json()).items;
}

/** 存草稿：带当前草稿的 version（没有草稿为 null） */
async function saveDraft(
  intent: Intent,
  scope: InstructionScope,
  patch: Record<string, unknown>,
): Promise<InstructionDetail> {
  const current = await detailOf(intent, scope.storeId ?? undefined);
  const res = await supervisor.put(`${PATH}/${intent}/draft`, {
    scope,
    draftVersion: current.draft?.version ?? null,
    ...patch,
  });
  expect(res.status, await res.clone().text()).toBe(200);
  return instructionDetailSchema.parse(await res.json());
}

function publishRequest(
  intent: Intent,
  scope: InstructionScope,
  draft: InstructionDetail['draft'],
) {
  return supervisor.post(`${PATH}/${intent}/publish`, {
    scope,
    draftId: draft!.id,
    draftVersion: draft!.version,
  });
}

async function publish(intent: Intent, scope: InstructionScope): Promise<InstructionDetail> {
  const { draft } = await detailOf(intent, scope.storeId ?? undefined);
  const res = await publishRequest(intent, scope, draft);
  expect(res.status, await res.clone().text()).toBe(200);
  return instructionDetailSchema.parse(await res.json());
}

/** 库拒绝的原因（drizzle 把 PostgreSQL 的错误放在 cause 里） */
async function refusedBy(query: Promise<unknown>): Promise<string> {
  try {
    await query;
  } catch (error) {
    const cause = (error as { cause?: { message?: string } }).cause;
    return cause?.message ?? (error as Error).message;
  }
  throw new Error('库没有拒绝');
}

async function errorOf(res: Response, status: number) {
  expect(res.status, await res.clone().text()).toBe(status);
  return (await res.json()) as { error: string; message: string; gate?: unknown };
}

describe('读：左栏、初稿与结构化部分（K21）', () => {
  it('12 个意图都没发布过时读代码初稿；结构化部分只读；只有处理规则的能力（客服主管）能看', async () => {
    const list = instructionIntentListSchema.parse(await (await supervisor.get(PATH)).json());
    expect(list.items).toHaveLength(12);
    expect(list.items.every((i) => i.publishedNo === null && i.draftNo === null)).toBe(true);

    const detail = await detailOf('warranty_parts');
    expect(detail).toMatchObject({
      intent: 'warranty_parts',
      storeId: null,
      published: null,
      draft: null,
      initial: true,
      overrides: null,
    });
    expect(detail.sections).toEqual(initialInstructions('warranty_parts').sections);
    expect(detail.examples).toEqual(initialInstructions('warranty_parts').examples);
    expect(detail.structured.map((row) => row.label)).toEqual([
      '需要的信息',
      '预取',
      '允许的动作',
      '前置条件',
      '默认发送方式',
      '置信度阈值',
    ]);

    expect((await agent.get(PATH)).status).toBe(403);
    expect((await agent.get(`${PATH}/warranty_parts`)).status).toBe(403);
    expect(
      (await agent.put(`${PATH}/warranty_parts/draft`, { scope: GLOBAL, draftVersion: null }))
        .status,
    ).toBe(403);
  });
});

describe('版本：存草稿、发布、回滚（规格 4.4，ADR 0014）', () => {
  const INTENT: Intent = 'warranty_parts';
  const STEPS_V1 = '先确认型号与购买日期，再按保修期判断：期内补发配件，期外报价。';
  const STEPS_V2 = '先确认型号与购买日期；配件缺货的写预计到货日，不承诺具体日期以外的时间。';

  it('草稿由代码初稿建，带 version 乐观并发；发布在同一事务里取代原版本、记审计、发 ai.intent_flow_published', async () => {
    const drafted = await saveDraft(INTENT, GLOBAL, { sections: { steps: STEPS_V1 } });
    expect(drafted.draft).toMatchObject({ versionNo: 1, status: 'draft', source: 'edit' });
    expect(drafted.published).toBeNull();
    expect(drafted.sections.steps).toBe(STEPS_V1);
    expect(drafted.sections.applicability).toBe(initialInstructions(INTENT).sections.applicability);

    // 已有草稿还说「没有草稿」、或 version 对不上：409
    const stale = await supervisor.put(`${PATH}/${INTENT}/draft`, {
      scope: GLOBAL,
      draftVersion: null,
      sections: { tone: '语气平和' },
    });
    expect((await errorOf(stale, 409)).message).toBe(instructionMessages.stale);
    const old = await supervisor.put(`${PATH}/${INTENT}/draft`, {
      scope: GLOBAL,
      draftVersion: drafted.draft!.version + 1,
      sections: { tone: '语气平和' },
    });
    expect(old.status).toBe(409);

    const check = instructionPublishCheckSchema.parse(
      await (await supervisor.get(`${PATH}/${INTENT}/publish-check`)).json(),
    );
    expect(check).toEqual({
      gate: expect.objectContaining({ outcome: 'passed', failedCases: 0 }) as unknown,
      impact: null,
    });

    t.clock.advance({ minutes: 1 });
    const v1 = await publish(INTENT, GLOBAL);
    expect(v1.published).toMatchObject({
      versionNo: 1,
      status: 'published',
      publishedBy: '周敏',
    });
    expect(v1.draft).toBeNull();
    expect(v1.initial).toBe(false);
    expect(gate.checked.at(-1)).toMatchObject({ intent: INTENT, versionNo: 1, rollback: false });

    const [audit, ...more] = await t.auditRecords({ action: 'setting.instruction_publish' });
    expect(more).toEqual([]);
    expect(audit).toMatchObject({
      objectType: 'setting',
      objectId: v1.published!.id,
      objectLabel: '处理规则 · 处理说明 · 保修与配件购买',
      before: expect.objectContaining({
        versionNo: null,
        sections: initialInstructions(INTENT).sections,
      }) as unknown,
      after: expect.objectContaining({
        versionNo: 1,
        sections: expect.objectContaining({ steps: STEPS_V1 }) as unknown,
      }) as unknown,
    });
    await t.runJobs();
    expect(published).toEqual([
      {
        intent: INTENT,
        platform: null,
        storeId: null,
        versionId: v1.published!.id,
        versionNo: 1,
        previousVersionId: null,
        rolledBackFromId: null,
        publishedById: fixture.members.find((m) => m.key === 'zhoumin')!.id,
      },
    ]);

    // 再改再发：号接着往上，原版本被取代（内容不改）
    await saveDraft(INTENT, GLOBAL, { sections: { steps: STEPS_V2 } });
    t.clock.advance({ minutes: 1 });
    const v2 = await publish(INTENT, GLOBAL);
    expect(v2.published).toMatchObject({ versionNo: 2 });
    const versions = await versionsOf(INTENT);
    expect(versions.map((v) => [v.versionNo, v.status, v.sections?.steps])).toEqual([
      [2, 'published', STEPS_V2],
      [1, 'superseded', STEPS_V1],
    ]);
    await t.runJobs();
    expect(published.at(-1)).toMatchObject({ versionNo: 2, previousVersionId: v1.published!.id });
    const list = instructionIntentListSchema.parse(await (await supervisor.get(PATH)).json());
    expect(list.items.find((i) => i.intent === INTENT)).toEqual({
      intent: INTENT,
      publishedNo: 2,
      draftNo: null,
    });
  });

  it('库里的约束：已发布与已取代的版本改不了、删不了；同一意图同一范围只有一个发布版本', async () => {
    const [v2, v1] = await versionsOf(INTENT);
    const { db } = t.runtime;
    expect(
      await refusedBy(
        db.execute(
          sql`UPDATE ai.intent_flow_version SET sections = sections || '{"steps":"改"}'::jsonb WHERE id = ${v1!.id}`,
        ),
      ),
    ).toBe('处理说明 warranty_parts 的 v1 已发布过，不能修改（版本只增不改，回滚请发布新版本）');
    // 已取代的不能改回发布；在用的那一版除了改为被取代，什么都不能改
    expect(
      await refusedBy(
        db.execute(
          sql`UPDATE ai.intent_flow_version SET status = 'published' WHERE id = ${v1!.id}`,
        ),
      ),
    ).toMatch(/版本只增不改/);
    expect(
      await refusedBy(
        db.execute(
          sql`UPDATE ai.intent_flow_version SET examples = '[]'::jsonb WHERE id = ${v2!.id}`,
        ),
      ),
    ).toMatch(/版本只增不改/);
    expect(
      await refusedBy(db.execute(sql`DELETE FROM ai.intent_flow_version WHERE id = ${v2!.id}`)),
    ).toBe('处理说明 warranty_parts 的 v2 已发布过，不能删除（版本只增不改）');
    expect(
      await refusedBy(
        db.execute(sql`
          INSERT INTO ai.intent_flow_version
            (intent, version_no, status, source, sections, examples, created_at, created_by_name,
             updated_at, updated_by_name, published_at, published_by_name)
          SELECT intent, 9, 'published', 'edit', sections, examples, now(), '测试', now(), '测试', now(), '测试'
            FROM ai.intent_flow_version WHERE id = ${v2!.id}`),
      ),
    ).toMatch(/duplicate key value violates unique constraint/);
    expect((await versionsOf(INTENT)).map((v) => [v.versionNo, v.status])).toEqual([
      [2, 'published'],
      [1, 'superseded'],
    ]);
  });

  it('回滚：用选中那一版的内容发布新版本，号接着往上、草稿让号；同样过发布门、记审计、发事件', async () => {
    const before = await saveDraft(INTENT, GLOBAL, { sections: { tone: '先致歉再说明' } });
    expect(before.draft!.versionNo).toBe(3);
    const [v2, v1] = (await versionsOf(INTENT)).filter((v) => v.status !== 'draft');

    // 回到草稿、回到在用的那一版、点的时候在用的不是它了：拒绝
    const toDraft = await supervisor.post(`${PATH}/${INTENT}/rollback`, {
      scope: GLOBAL,
      toVersionId: before.draft!.id,
      publishedId: v2!.id,
    });
    expect((await errorOf(toDraft, 400)).message).toBe(instructionMessages.noRollbackTarget);
    const toSame = await supervisor.post(`${PATH}/${INTENT}/rollback`, {
      scope: GLOBAL,
      toVersionId: v2!.id,
      publishedId: v2!.id,
    });
    expect((await errorOf(toSame, 400)).message).toBe(instructionMessages.sameAsPublished);
    const stale = await supervisor.post(`${PATH}/${INTENT}/rollback`, {
      scope: GLOBAL,
      toVersionId: v1!.id,
      publishedId: v1!.id,
    });
    expect(stale.status).toBe(409);

    t.clock.advance({ minutes: 1 });
    const res = await supervisor.post(`${PATH}/${INTENT}/rollback`, {
      scope: GLOBAL,
      toVersionId: v1!.id,
      publishedId: v2!.id,
    });
    expect(res.status, await res.clone().text()).toBe(200);
    const after = instructionDetailSchema.parse(await res.json());
    expect(after.published).toMatchObject({
      versionNo: 3,
      source: 'rollback',
      rolledBackFromNo: 1,
    });
    // 草稿还在，让到下一个号；全局页显示草稿的内容
    expect(after.draft).toMatchObject({ versionNo: 4, status: 'draft' });
    expect(gate.checked.at(-1)).toMatchObject({ versionId: v1!.id, rollback: true });
    const versions = await versionsOf(INTENT);
    expect(versions.map((v) => [v.versionNo, v.status, v.source])).toEqual([
      [4, 'draft', 'edit'],
      [3, 'published', 'rollback'],
      [2, 'superseded', 'edit'],
      [1, 'superseded', 'edit'],
    ]);
    expect(versions[1]!.sections).toEqual(versions[3]!.sections);
    expect(versions[1]!.examples).toEqual(versions[3]!.examples);

    const [audit] = await t.auditRecords({ action: 'setting.instruction_rollback' });
    expect(audit).toMatchObject({
      before: expect.objectContaining({ versionNo: 2 }) as unknown,
      after: expect.objectContaining({ versionNo: 3, rolledBackFromNo: 1 }) as unknown,
    });
    await t.runJobs();
    expect(published).toEqual([
      expect.objectContaining({
        versionNo: 3,
        previousVersionId: v2!.id,
        rolledBackFromId: v1!.id,
      }),
    ]);
  });

  it('发布门没过：发布与回滚都 409，带判定与「还有 n 条…」，什么都不改；过了才能发', async () => {
    gate.failWith(2);
    const check = instructionPublishCheckSchema.parse(
      await (await supervisor.get(`${PATH}/${INTENT}/publish-check`)).json(),
    );
    expect(check.gate).toMatchObject({ outcome: 'failed', failedCases: 2 });
    expect(check.gate.reason).toBe(publishBlockedReason(2));
    expect(publishBlockedReason(2)).toBe('还有 2 条回归样例的代码判定项未通过，全部通过后才能发布');

    const { draft, published: current } = await detailOf(INTENT);
    const refused = await errorOf(await publishRequest(INTENT, GLOBAL, draft), 409);
    expect(refused).toMatchObject({
      error: 'publish_gate',
      message: publishBlockedReason(2),
      gate: expect.objectContaining({ outcome: 'failed', failedCases: 2 }) as unknown,
    });
    const rollback = await supervisor.post(`${PATH}/${INTENT}/rollback`, {
      scope: GLOBAL,
      toVersionId: (await versionsOf(INTENT)).at(-1)!.id,
      publishedId: current!.id,
    });
    expect((await errorOf(rollback, 409)).error).toBe('publish_gate');
    expect((await detailOf(INTENT)).published!.id).toBe(current!.id);
    await t.runJobs();
    expect(published).toEqual([]);

    gate.passAgain();
    t.clock.advance({ minutes: 1 });
    expect((await publish(INTENT, GLOBAL)).published).toMatchObject({ versionNo: 4 });
  });
});

describe('范围：写入只收全局与店铺（协调者 2026-12-11）', () => {
  const INTENT: Intent = 'invoice_receipt';

  it('平台范围 400；店铺写「适用与不适用」、五段正文或正反例 400；全局写覆盖 400；店铺不存在 404', async () => {
    const put = (body: Record<string, unknown>) =>
      supervisor.put(`${PATH}/${INTENT}/draft`, { draftVersion: null, ...body });
    expect(
      (
        await errorOf(
          await put({ scope: { platform: 'amazon', storeId: null }, overrides: { tone: '简短' } }),
          400,
        )
      ).message,
    ).toBe(instructionMessages.platformScope);
    expect(
      (
        await errorOf(
          await put({ scope: storeScope(DIRECT), sections: { steps: '先查订单' } }),
          400,
        )
      ).message,
    ).toBe(instructionMessages.globalOnly);
    expect(
      (await errorOf(await put({ scope: storeScope(DIRECT), examples: [] }), 400)).message,
    ).toBe(instructionMessages.globalOnly);
    // 覆盖只认四段：多给「适用与不适用」不静默丢掉
    expect(
      (await put({ scope: storeScope(DIRECT), overrides: { applicability: '本店铺不适用' } }))
        .status,
    ).toBe(400);
    expect(
      (await errorOf(await put({ scope: GLOBAL, overrides: { tone: '简短' } }), 400)).message,
    ).toBe(instructionMessages.storeOnlyOverrides);
    expect(
      (await errorOf(await put({ scope: storeScope(DIRECT), overrides: { tone: '   ' } }), 400))
        .message,
    ).toBe(instructionMessages.emptyOverride);
    expect(
      (
        await put({
          scope: { platform: null, storeId: '00000000-0000-4000-8000-000000000000' },
          overrides: { tone: '简短' },
        })
      ).status,
    ).toBe(404);
    // 正反例：正例要判到本意图，各最多 2 条
    const positive = (text: string) => ({
      kind: 'positive',
      text,
      intent: INTENT,
      note: null,
      ticketNumber: null,
    });
    const tooMany = await put({
      scope: GLOBAL,
      examples: [
        positive('Can I get an invoice?'),
        positive('VAT invoice please'),
        positive('Receipt?'),
      ],
    });
    expect((await errorOf(tooMany, 400)).message).toBe('正例最多 2 条');
    const wrongIntent = await put({
      scope: GLOBAL,
      examples: [{ ...positive('Where is my order?'), intent: 'order_status' }],
    });
    expect((await errorOf(wrongIntent, 400)).message).toBe('正例要判到本意图「发票与收据」');
    // 发布与回滚同样不收平台范围
    const platformPublish = await supervisor.post(`${PATH}/${INTENT}/publish`, {
      scope: { platform: 'amazon', storeId: null },
      draftId: '00000000-0000-4000-8000-000000000000',
      draftVersion: 1,
    });
    expect((await errorOf(platformPublish, 400)).message).toBe(instructionMessages.platformScope);
    // 什么都没写进去
    expect(await versionsOf(INTENT)).toEqual([]);
    expect(await versionsOf(INTENT, DIRECT.id)).toEqual([]);
  });
});

describe('店铺覆盖：按段补充（协调者 2026-12-11 ③）与 P18「覆盖项」', () => {
  const INTENT: Intent = 'order_status';
  const GLOBAL_SCHEMES = '轨迹正常的说明当前节点与预计送达；超过承诺送达日的转「未收到」流程。';
  const DIRECT_SCHEMES = '本店铺走 FBA：预计送达以亚马逊订单页为准，不另报日期。';
  const DIRECT_TONE = '回复控制在 3 句以内。';

  it('新建覆盖时为空、全局那段作参照；发布同样过门、发事件（带店铺）、记审计；覆盖段数进 P18 店铺表', async () => {
    await saveDraft(INTENT, GLOBAL, { sections: { schemes: GLOBAL_SCHEMES } });
    t.clock.advance({ minutes: 1 });
    const globalV1 = await publish(INTENT, GLOBAL);

    const fresh = await detailOf(INTENT, DIRECT.id);
    expect(fresh).toMatchObject({
      storeId: DIRECT.id,
      storeName: 'Forcome Direct',
      published: null,
      draft: null,
      overrides: { steps: null, schemes: null, versions: null, tone: null },
      initial: false,
    });
    // 编辑框上方灰字的参照：全局在用的那一版
    expect(fresh.sections.schemes).toBe(GLOBAL_SCHEMES);

    const drafted = await saveDraft(INTENT, storeScope(DIRECT), {
      overrides: { schemes: DIRECT_SCHEMES, tone: DIRECT_TONE },
    });
    expect(drafted.draft).toMatchObject({ versionNo: 1 });
    expect(drafted.overrides).toEqual({
      steps: null,
      schemes: DIRECT_SCHEMES,
      versions: null,
      tone: DIRECT_TONE,
    });
    // 全局的版本号不受店铺影响（按「意图 × 范围」各自编号）
    expect((await detailOf(INTENT)).published!.versionNo).toBe(globalV1.published!.versionNo);

    gate.failWith(1);
    expect(
      (await errorOf(await publishRequest(INTENT, storeScope(DIRECT), drafted.draft), 409)).error,
    ).toBe('publish_gate');
    gate.passAgain();
    t.clock.advance({ minutes: 1 });
    const storeV1 = await publish(INTENT, storeScope(DIRECT));
    expect(storeV1.published).toMatchObject({ versionNo: 1, status: 'published' });
    expect(gate.checked.at(-1)).toMatchObject({ scope: storeScope(DIRECT), rollback: false });

    const [audit] = (await t.auditRecords({ action: 'setting.instruction_publish' })).filter(
      (a) => a.objectId === storeV1.published!.id,
    );
    expect(audit).toMatchObject({
      objectLabel: '处理规则 · 处理说明 · 订单查询（Forcome Direct）',
      storeId: DIRECT.id,
      before: expect.objectContaining({
        overrides: { steps: null, schemes: null, versions: null, tone: null },
      }) as unknown,
      after: expect.objectContaining({
        overrides: expect.objectContaining({ schemes: DIRECT_SCHEMES }) as unknown,
      }) as unknown,
    });
    await t.runJobs();
    expect(published.at(-1)).toMatchObject({
      intent: INTENT,
      storeId: DIRECT.id,
      versionNo: 1,
      previousVersionId: null,
    });

    const admin = await t.loginAs('管理员');
    const overridesOf = async () =>
      channelSettingsSchema
        .parse(await (await admin.get('/api/channel/settings')).json())
        .stores.find((s) => s.id === DIRECT.id)!.overrides;
    expect((await overridesOf()).find((o) => o.kind === 'instructions')).toEqual({
      kind: 'instructions',
      count: 2,
    });
    // 删掉一段覆盖再发布：按段计
    await saveDraft(INTENT, storeScope(DIRECT), { overrides: { tone: null } });
    t.clock.advance({ minutes: 1 });
    await publish(INTENT, storeScope(DIRECT));
    expect((await overridesOf()).find((o) => o.kind === 'instructions')).toEqual({
      kind: 'instructions',
      count: 1,
    });
    // 「处理说明」排在覆盖项的第一个（storeOverrideKinds）
    expect((await overridesOf())[0]!.kind).toBe('instructions');
    expect((await versionsOf(INTENT, DIRECT.id)).map((v) => [v.versionNo, v.status])).toEqual([
      [2, 'published'],
      [1, 'superseded'],
    ]);
  });
});

describe('取值：这次计算开始时生效的版本，版本 id 进调用记录的清单（规格 4.0、4.4，合并期待办 43）', () => {
  it('来信在发布前到达、发布后才计算（如补跑）：用新发布的版本，清单记新版本 id 与计算开始的时刻；分诊只用全局，起草按店铺拼「本店铺（店铺名）的口径」', async () => {
    const INTENT: Intent = 'order_status';
    // 前面装示例数据时的来信也走过流水线：只看这一封的调用
    await t.runtime.db.delete(modelCall);
    const globalBefore = await detailOf(INTENT);
    const directNow = await detailOf(INTENT, DIRECT.id);
    const at = new Date(t.clock.now().getTime() + 10 * 60_000);
    t.clock.set(at);
    t.clients.fake(gmailClient).deliver({
      to: DIRECT.mailbox,
      from: { name: 'Hannah Fischer', address: 'hannah.fischer@marketplace.amazon.com' },
      subject: 'Question about my order',
      text: 'Hi, when will my order ship? I placed it two days ago.',
      at,
      messageId: '<hannah.fischer-1@buyer.example>',
    });
    // 到达之后、流水线跑之前（像上线补跑、恢复补跑）主管发布了全局的修正：计算开始时它已生效，这封来信用它
    await saveDraft(INTENT, GLOBAL, { sections: { schemes: '到达之后才发布的写法' } });
    t.clock.set(new Date(at.getTime() + 60_000));
    const later = await publish(INTENT, GLOBAL);
    t.clock.set(new Date(at.getTime() + 2 * 60_000));
    await t.runJobs();
    const computeAt = t.clock.now();

    const calls = await t.runtime.db.select().from(modelCall);
    const triageCall = calls.find((c) => c.use === 'triage');
    const draftCall = calls.find((c) => c.use === 'draft');
    expect(triageCall, '没有分诊调用').toBeDefined();
    expect(draftCall, '没有起草调用').toBeDefined();
    const entry = (detail: InstructionDetail, scope: string) => ({
      intent: INTENT,
      scope,
      versionId: detail.published!.id,
      versionNo: detail.published!.versionNo,
    });
    // 清单的 at 是这次运行的计算开始时刻（不是来信到达的时刻）
    const { rows: runs } = await t.runtime.db.execute<{ compute_started_at: Date }>(
      sql`SELECT compute_started_at FROM ai.pipeline_run WHERE id = ${triageCall!.pipelineRunId}`,
    );
    expect(new Date(runs[0]!.compute_started_at).toISOString()).toBe(computeAt.toISOString());
    const triageManifest = (triageCall!.manifest as { instructions: Record<string, unknown> })
      .instructions;
    expect(triageManifest.at).toBe(computeAt.toISOString());
    expect(triageManifest.versions).toEqual(expect.arrayContaining([entry(later, 'global')]));
    expect(triageManifest.versions).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ versionId: globalBefore.published!.id })]),
    );
    // 分诊不带店铺的覆盖；没发布过的意图记为代码初稿
    expect(JSON.stringify(triageManifest.versions)).not.toContain('store:');
    expect(triageManifest.initial).toEqual(expect.arrayContaining(['not_received']));
    const draftManifest = (draftCall!.manifest as { instructions: Record<string, unknown> })
      .instructions;
    expect(draftManifest.at).toBe(computeAt.toISOString());
    expect(draftManifest.versions).toEqual(
      expect.arrayContaining([entry(later, 'global'), entry(directNow, `store:${DIRECT.id}`)]),
    );

    // 起草的意图层：新发布的全局正文，再接本店铺的口径
    const draftRequest = fake.calls.find((c) => c.tool?.name === 'submit_drafts');
    const prompt = draftRequest!.messages.map((m) => m.content).join('\n');
    expect(prompt).toContain(
      `何时给哪种方案：到达之后才发布的写法\n本店铺（Forcome Direct）的口径，与上文冲突时以此为准：${directNow.overrides!.schemes}`,
    );
    expect(prompt).not.toContain(globalBefore.sections.schemes);
  });
});

describe('每周修改建议（R-KB-05，K21 右栏）', () => {
  const COM_LETTERS = [
    { buyer: 'Grace Lee', text: 'Hello, when will my order ship? It has been a few days.' },
    { buyer: 'Tom Becker', text: 'Where is my parcel? The tracking page shows nothing yet.' },
    { buyer: 'Ana Ortiz', text: 'Hi, when will the filter I ordered ship out?' },
  ];
  const numbers: string[] = [];

  async function letterOf(buyer: string) {
    const rfc = `<${buyer.toLowerCase().replace(/\W+/g, '.')}-1@buyer.example>`;
    const { rows } = await t.runtime.db.execute<{ message_id: string; number: string }>(sql`
      SELECT m.id AS message_id, k.number
        FROM channel.message m
        JOIN ticket.ticket_message tm ON tm.channel_message_id = m.id
        JOIN ticket.ticket k ON k.id = tm.ticket_id
       WHERE m.rfc_message_id = ${rfc} AND m.direction = 'inbound'`);
    expect(rows, `${buyer} 的来信没有归到工单`).toHaveLength(1);
    return { messageId: rows[0]!.message_id, number: rows[0]!.number };
  }

  async function deliverAndCorrect(index: number, at: Date) {
    const { buyer, text } = COM_LETTERS[index]!;
    t.clock.set(at);
    t.clients.fake(gmailClient).deliver({
      to: COM.mailbox,
      from: { name: buyer, address: `${buyer.toLowerCase().replace(/\W+/g, '.')}@buyer.example` },
      subject: 'Question about my order',
      text,
      at,
      messageId: `<${buyer.toLowerCase().replace(/\W+/g, '.')}-1@buyer.example>`,
    });
    t.clock.set(new Date(at.getTime() + 2 * 60_000));
    await t.runJobs({ allowFailures: true });
    const letter = await letterOf(buyer);
    // 模型判成「订单查询」，坐席改成「未收到」
    const res = await (
      await t.loginAs({ member: 'zhoumin' })
    ).post(`/api/inbox/tickets/${letter.number}/intent`, {
      messageId: letter.messageId,
      intent: 'not_received',
    });
    expect(res.status, await res.clone().text()).toBe(200);
    numbers.push(letter.number);
  }

  async function suggestionsOf(intent: Intent) {
    const res = await supervisor.get(`${PATH}/${intent}/suggestions`);
    expect(res.status, await res.clone().text()).toBe(200);
    return instructionSuggestionsResponseSchema.parse(await res.json()).suggestions;
  }

  it('每周一按上周的材料起草；模型给的工单号由代码核对，编造的丢掉；按周幂等', async () => {
    await deliverAndCorrect(0, new Date('2026-09-11T10:00:00+08:00'));
    await deliverAndCorrect(1, new Date('2026-09-11T10:30:00+08:00'));
    const [grace, tom] = numbers;
    let asked: string | null = null;
    fake.respondWith((request) => {
      if (request.tool?.name !== 'submit_instruction_suggestions') return undefined;
      asked = request.messages.map((m) => m.content).join('\n');
      const intent = /^意图：(.+?)（/m.exec(request.messages[0]!.content)?.[1];
      if (intent !== '订单查询') return { output: { suggestions: [] } };
      return {
        output: {
          suggestions: [
            {
              section: 'applicability',
              category: 'intent_correction',
              change: '补一句：问「何时发货」且已过承诺日的，归「未收到」',
              revisedText:
                '适用：已下单问物流进度。\n补一句：问「何时发货」且已过承诺日的，归「未收到」。',
              tickets: [grace, 'T-99999', grace],
            },
            {
              section: 'tone',
              category: 'tone',
              change: '语气更简短',
              revisedText: '回复控制在 3 句以内。',
              tickets: ['T-88888'],
            },
            {
              section: 'steps',
              category: 'fact',
              change: '先查轨迹再回复',
              revisedText: '先查轨迹，再按节点说明。',
              tickets: [tom],
            },
            {
              section: 'versions',
              category: 'action',
              change: '3 版按是否已发货区分',
              revisedText: '已发货与未发货各一版。',
              tickets: [tom],
            },
          ].slice(0, 3),
        },
      };
    });

    t.clock.set('2026-09-14T09:30:00+08:00');
    supervisor = await t.loginAs({ member: 'zhoumin' });
    await t.enqueue(knowledgeWeeklyJob, {});
    await t.runJobs();

    // 材料是不可信段：来信原文只在 untrusted_json 里
    expect(asked).toContain('<material>');
    const suggestions = await suggestionsOf('order_status');
    expect(suggestions).toMatchObject({
      intent: 'order_status',
      generatedAt: new Date('2026-09-14T09:30:00+08:00').toISOString(),
      basis: { modified: 0, rejected: 0, corrected: 2 },
    });
    expect(suggestions!.items.map((s) => [s.section, s.category, s.tickets, s.status])).toEqual([
      ['applicability', 'intent_correction', [grace], 'pending'],
      ['steps', 'fact', [tom], 'pending'],
    ]);
    // 「未收到」也有材料（被改成它的），这一周同样起草了一批（这里模型没给建议）
    expect(await suggestionsOf('not_received')).toMatchObject({ items: [] });
    expect(await suggestionsOf('product_issue')).toBeNull();

    // 同一周再跑：不再起草
    const suggestCalls = () =>
      fake.calls.filter((c) => c.tool?.name === 'submit_instruction_suggestions').length;
    const before = suggestCalls();
    await t.enqueue(knowledgeWeeklyJob, {});
    await t.runJobs();
    expect(suggestCalls()).toBe(before);
  });

  it('采纳写进全局草稿（照常过门发布），忽略只记处置，都记审计；这一段已被改过、或已处置过 409', async () => {
    const [applicability, steps] = (await suggestionsOf('order_status'))!.items;
    // 别人先改了「处理步骤」：这一条不能采纳
    await saveDraft('order_status', GLOBAL, { sections: { steps: '先看轨迹最后一次扫描' } });
    const changed = await supervisor.post(
      `/api/settings/rules/instruction-suggestions/${steps!.id}/adopt`,
    );
    expect((await errorOf(changed, 409)).message).toBe(
      instructionSuggestionMessages.sectionChanged,
    );

    const adopted = await supervisor.post(
      `/api/settings/rules/instruction-suggestions/${applicability!.id}/adopt`,
    );
    expect(adopted.status, await adopted.clone().text()).toBe(200);
    const after = instructionSuggestionsResponseSchema.parse(await adopted.json()).suggestions!;
    expect(after.items[0]).toMatchObject({ status: 'adopted', decidedBy: '周敏' });
    const detail = await detailOf('order_status');
    expect(detail.sections.applicability).toBe(applicability!.revisedText);
    expect(detail.sections.steps).toBe('先看轨迹最后一次扫描');
    const [adoptAudit] = await t.auditRecords({ action: 'setting.instruction_suggestion_adopt' });
    expect(adoptAudit).toMatchObject({
      objectId: applicability!.id,
      objectLabel: '处理规则 · 处理说明 · 订单查询 · 修改建议',
      after: expect.objectContaining({
        status: 'adopted',
        draftNo: detail.draft!.versionNo,
      }) as unknown,
    });
    expect(
      (
        await supervisor.post(
          `/api/settings/rules/instruction-suggestions/${applicability!.id}/adopt`,
        )
      ).status,
    ).toBe(409);

    const ignored = await supervisor.post(
      `/api/settings/rules/instruction-suggestions/${steps!.id}/ignore`,
    );
    expect(ignored.status).toBe(200);
    expect(
      instructionSuggestionsResponseSchema.parse(await ignored.json()).suggestions!.items[1],
    ).toMatchObject({ status: 'ignored', decidedBy: '周敏' });
    expect(await t.auditRecords({ action: 'setting.instruction_suggestion_ignore' })).toEqual([
      expect.objectContaining({ objectId: steps!.id }),
    ]);
    expect(
      (await agent.post(`/api/settings/rules/instruction-suggestions/${steps!.id}/ignore`)).status,
    ).toBe(403);

    // 采纳进的草稿照常过发布门
    gate.failWith(1);
    expect((await publishRequest('order_status', GLOBAL, detail.draft)).status).toBe(409);
    gate.passAgain();
    t.clock.advance({ minutes: 1 });
    const live = await publish('order_status', GLOBAL);
    expect(live.sections.applicability).toBe(applicability!.revisedText);
  });

  it('开发接口按「到此刻的 7 天」排一次（e2e 用）：Fake 照材料写，引用的工单是真实的', async () => {
    await deliverAndCorrect(2, new Date('2026-09-22T10:00:00+08:00'));
    const ana = numbers.at(-1)!;
    t.clock.set('2026-09-22T11:00:00+08:00');
    supervisor = await t.loginAs({ member: 'zhoumin' });
    const res = await supervisor.post('/api/dev/instruction-suggestions');
    expect(res.status, await res.clone().text()).toBe(202);
    const body = (await res.json()) as { week: string; intents: string[] };
    expect(body.week).toBe('2026-09-21');
    expect(body.intents.sort()).toEqual(['not_received', 'order_status']);
    await t.runJobs();
    const suggestions = await suggestionsOf('order_status');
    expect(suggestions).toMatchObject({ basis: { modified: 0, rejected: 0, corrected: 1 } });
    expect(suggestions!.items).toEqual([
      expect.objectContaining({
        section: 'applicability',
        category: 'intent_correction',
        tickets: [ana],
        change:
          '补一句：像「Hi, when will the filter I ordered ship」这样的来信，归「未收到与异常」',
        status: 'pending',
      }),
    ]);
  });
});
