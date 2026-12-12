import {
  riskSignalSettingsSchema,
  ticketDraftsSchema,
  type LetterDrafts,
  type RiskSignalSettings,
} from '@forcome/contracts';
import { getDemoFixture } from '@forcome/fixtures';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createTriageCompute,
  withRiskSignals,
  withShortCircuit,
  type PipelineCompute,
} from '../src/modules/ai';
import type { DraftOutput, DraftVersionOutput } from '../src/modules/ai/prompts/draft';
import { listOrderStores } from '../src/modules/channel';
import { transaction } from '../src/modules/core';
import {
  recordConnectionPoll,
  shopifyClient,
  TRACK17_CONNECTION,
  track17Client,
  type ChatRequest,
} from '../src/modules/integration';
import { modelCall } from '../src/modules/integration/schema';
import { getOrderFacts, startOrderBackfill } from '../src/modules/order';
import { startTriageBench, type TriageBench } from './triage-bench';

/*
 * 起草与检查（合并期待办 21；规格 4.1 ③c–⑤、4.2、4.3，PRD R-DF-01、R-LG-02、04、R-SD-01、05、R-AI-02、R-ST-07、R-KB-04，E-14、23、33，
 * AC-AI-01、14、30、41、43、52）：来信真实走一遍流水线（Fake Gmail 收信 → 归并 → ai.pipeline → 提交段写草稿），分诊由用例给，起草、
 * 检查、改写与回译默认用 Fake 的写法（fake-draft.ts：照事实段与知识段写、依据指向真实的编号），要特定写法的用例用 respond 排。
 * 纯函数（推荐版、发送方式五条、置信度、依据核对、规则项）另有单元测试（draft-decide.test.ts、draft-basis.test.ts、draft-check.test.ts）。
 * 来信、订单都是示例店铺的合成数据；同一个库上的用例按顺序进行，时钟只往前走。
 */

const fixture = getDemoFixture();
const storeNamed = (name: string) => fixture.stores.find((s) => s.name === name)!;
const DIRECT = storeNamed('Forcome Direct');
const COM = storeNamed('forcome.com');
/** 原型 Main 的订单：UPS 1Z4R28830358229017 最后一次扫描 09-05（停滞满 5 天），平台承诺 09-09 送达 */
const P01_ORDER = '113-4567890-1234567';
const P01_TRACKING = '1Z4R28830358229017';
/** Mateo Rivas 的订单（亚马逊墨西哥站，MX$889.00） */
const MATEO_ORDER = '302-8811234-9901122';
/** 没有运单的订单（只问状态的一封；同一订单的来信会归到同一张工单，各用例各用一单） */
const NO_TRACKING_ORDER = '114-7788990-2233441';
const NO_TRACKING_ORDER_2 = '113-3344556-6677889';
/** Forcome Auto 的订单（运单还在查询中） */
const AUTO_ORDER = '113-5566112-7788990';
const AUTO_ORDER_2 = '113-9988776-5544332';

let b: TriageBench;

beforeAll(async () => {
  b = await startTriageBench('2026-09-11T09:00:00+08:00');
  // 订单镜像像部署后一样是全的（部署子命令 order-backfill 回补 90 天）：检查「别的店铺的订单号」与补查的校验都读镜像
  b.t.clients.fake(shopifyClient).replay(fixture);
  await startOrderBackfill(b.t.runtime, listOrderStores);
  await b.t.runJobs();
});

afterAll(async () => {
  await b.t.close();
});

beforeEach(async () => {
  await b.reset();
});

async function draftsOf(number: string) {
  const res = await b.agent.get(`/api/ai/tickets/${number}/drafts`);
  expect(res.status, await res.clone().text()).toBe(200);
  return ticketDraftsSchema.parse(await res.json());
}

async function pipelineDrafts(number: string): Promise<LetterDrafts> {
  const { drafts } = await draftsOf(number);
  expect(drafts, '没有流水线草稿').not.toBeNull();
  return drafts!;
}

const calls = (tool: string) => b.fake.calls.filter((c) => c.tool?.name === tool);

/** 提示词里某个不可信段的原值（JSON 编码的字符串再解一层） */
function segment(request: ChatRequest, tag: string): unknown {
  const user = request.messages.find((m) => m.role === 'user')!.content;
  const found = new RegExp(`<${tag}>\\n([\\s\\S]*?)\\n</${tag}>`).exec(user);
  if (!found) return null;
  const value = JSON.parse(found[1]!) as unknown;
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

/** 一版草稿（模型的输出），没给的取最简单的一句 */
const version = (over: Partial<DraftVersionOutput> = {}): DraftVersionOutput => ({
  scheme: '先回复',
  replyType: 'progress',
  commitment: false,
  body: 'Hi there,\n\nThank you for reaching out.',
  sentences: [],
  actions: [],
  missingFacts: [],
  ...over,
});

const single = (v: DraftVersionOutput, reason = '只有一种答法'): DraftOutput => ({
  versions: [v],
  singleReason: reason,
  uncertainty: null,
});

async function draftRows(ticketId: string) {
  const { rows } = await b.t.runtime.db.execute<{
    id: string;
    version_no: number;
    confidence: number;
    basis_completeness: number;
    model_call_ids: string[];
  }>(sql`
    SELECT id, version_no, confidence, basis_completeness, model_call_ids
      FROM ai.draft WHERE ticket_id = ${ticketId} ORDER BY version_no`);
  return rows;
}

async function gapsOf(ticketId: string) {
  const { rows } = await b.t.runtime.db.execute<{ reason: string; source_ref: string }>(sql`
    SELECT reason, source_ref FROM knowledge.gap WHERE ticket_id = ${ticketId} ORDER BY created_at`);
  return rows;
}

async function lookupsOf(ticketId: string): Promise<unknown> {
  const { rows } = await b.t.runtime.db.execute<{ result: { drafts: { lookups: unknown } } }>(
    sql`SELECT result FROM ai.pipeline_run WHERE ticket_id = ${ticketId}`,
  );
  return rows[0]!.result.drafts.lookups;
}

describe('起草：3 版、依据与发送方式（R-DF-01、R-SD-01、R-SD-05、R-AI-02）', () => {
  it('未收到与异常、关联了订单：3 版待审草稿，依据指向真实的事实编号与知识条目；推荐版由代码选；发送方式与理由；中文回译；引用记入知识库', async () => {
    b.answer = () => ({ primaryIntent: 'not_received', primaryExcerpt: 'Where is my package?' });
    const letter = await b.deliver({
      buyer: 'Sarah Mitchell',
      text: `Where is my package? It has not moved since Sep 5.\n\nOrder ID: ${P01_ORDER}`,
      at: '2026-09-11T11:00:00+08:00',
      store: DIRECT,
    });
    // N-C4 删掉了：分诊完不再一律转人工，草稿写好工单进待审
    expect(await b.ticketRow(letter.ticketId)).toMatchObject({
      status: 'draft_review',
      handoff_reason: null,
    });
    const drafts = await pipelineDrafts(letter.number);
    expect(drafts).toMatchObject({
      messageId: letter.messageId,
      source: 'pipeline',
      fallbackModel: false,
      singleVersionReason: null,
      uncertainty: null,
      missingBasis: [],
      sendDecision: {
        mode: 'pending_review',
        rule: 5,
        reasons: ['not_enabled', 'human_after_send'],
      },
    });
    expect(drafts.versions.map((v) => [v.label, v.scheme, v.status, v.recommended])).toEqual([
      ['A', '先查件再定', 'pending_review', true],
      ['B', '先补发', 'pending_review', false],
      ['C', '部分退款', 'pending_review', false],
    ]);
    // 推荐版：都通过检查、依据齐全度一样，取模型给的顺序第一个（recommendVersion）
    expect(drafts.recommendReason).toBe('order');
    // 事实段由代码编号：订单、物流、平台承诺送达
    expect(drafts.facts.map((f) => [f.id, f.source, f.objectId])).toEqual([
      ['F1', 'order', P01_ORDER],
      ['F2', 'tracking', P01_TRACKING],
      ['F3', 'expected_delivery', P01_ORDER],
    ]);
    expect(drafts.facts[1]!.chip).toBe('物流 · UPS 09-05 起无扫描');
    const keys = new Set([...drafts.facts.map((f) => f.id), ...drafts.knowledge.map((k) => k.key)]);
    for (const v of drafts.versions) {
      expect(v.basis.length).toBeGreaterThan(0);
      for (const range of v.basis) for (const ref of range.refs) expect(keys).toContain(ref);
      expect(v.check).toMatchObject({ verdict: 'passed', modelAvailable: true, rewrite: null });
      // 不写签名（发信时统一附），素材与链接用回复内容类型（这里没有）
      expect(v.body).not.toContain('Forcome');
      expect(v).toMatchObject({ assetIds: [], links: [], language: 'en' });
    }
    const [a, bVersion, c] = drafts.versions;
    expect(a!.actionLines).toEqual([
      expect.objectContaining({
        action: 'trace_request',
        group: 'after_send',
        executor: 'agent',
        target: P01_TRACKING,
      }),
    ]);
    // 动作声明与那一句对上
    const claim = a!.actionLines[0]!.claims[0]!;
    expect(a!.body.slice(claim.start, claim.end)).toBe(
      `We will ask UPS to open a trace on ${P01_TRACKING} today and will update you as soon as we hear back.`,
    );
    expect(bVersion!.actionLines.map((l) => [l.action, l.group])).toEqual([['reship', 'approval']]);
    expect(c!.actionLines.map((l) => [l.action, l.group])).toEqual([
      ['partial_refund', 'approval'],
    ]);
    // 用到的知识条目（检索到的第 1 条）
    expect(a!.basis.flatMap((r) => r.refs)).toEqual(
      expect.arrayContaining([drafts.knowledge[0]!.key]),
    );

    // 起草一次、几版一次检查（规格 4.1 ④），没有补查与改写
    expect(calls('submit_drafts')).toHaveLength(1);
    expect(calls('submit_draft_rewrite')).toHaveLength(0);
    const [check, ...moreChecks] = calls('submit_draft_check');
    expect(moreChecks).toEqual([]);
    expect((segment(check!, 'drafts') as { label: string }[]).map((d) => d.label)).toEqual([
      'A',
      'B',
      'C',
    ]);
    // 7 段上下文：事实段不可信（JSON 编码），知识段可信、逐条定界；来信不在 system 里
    const [draftCall] = calls('submit_drafts');
    const [system, user] = draftCall!.messages;
    expect(system!.content).not.toContain('has not moved');
    expect(segment(draftCall!, 'facts')).toContain(`F1 订单 ${P01_ORDER}：2026-09-02 下单`);
    expect(user!.content).toContain(`<entry key="${drafts.knowledge[0]!.key}"`);
    expect(user!.content).toContain('回复语言：英语（en）');
    expect(user!.content).toContain(
      '允许的动作（只能从这里选）：trace_request（查件）、reship（补发）、compensation（部分补偿）、partial_refund（部分退款）',
    );

    // 置信度可复算（依据齐全度 × 采纳率因子 × 一致性系数），不在接口里
    const rows = await draftRows(letter.ticketId);
    expect(rows.map((r) => [r.version_no, r.confidence, r.basis_completeness])).toEqual([
      [1, 100, 100],
      [2, 100, 100],
      [3, 100, 100],
    ]);
    expect(JSON.stringify(drafts)).not.toContain('confidence');
    // 调用记录：上下文清单带知识检索清单（降级与否）与事实快照哈希
    const draftCalls = (await b.t.runtime.db.select().from(modelCall)).filter(
      (call) => call.use === 'draft',
    );
    expect(draftCalls).toEqual([
      expect.objectContaining({
        outcome: 'ok',
        promptVersion: 'v1',
        schemaVersion: 'v1',
        manifest: expect.objectContaining({
          knowledge: expect.objectContaining({
            degraded: null,
            entries: expect.any(Array) as unknown,
          }) as unknown,
          facts: expect.objectContaining({ ids: ['F1', 'F2', 'F3'] }) as unknown,
        }) as unknown,
      }),
    ]);
    expect(rows[0]!.model_call_ids).toEqual(
      expect.arrayContaining(draftCalls.map((call) => call.id)),
    );
    // 用到的条目记引用（第 20 张的命中数）
    const { rows: cited } = await b.t.runtime.db.execute<{ entry_id: string }>(sql`
      SELECT entry_id FROM knowledge.entry_citation WHERE ticket_number = ${letter.number}`);
    expect(cited.map((r) => r.entry_id)).toEqual([drafts.knowledge[0]!.id]);
    // 置信度不低于 60%：不记知识缺口
    expect(await gapsOf(letter.ticketId)).toEqual([]);

    // 回译在后台：逐版写中文
    await b.t.runJobs();
    const translated = await pipelineDrafts(letter.number);
    expect(translated.versions[0]!.translation).toMatchObject({
      sourceLanguage: 'en',
      text: expect.stringContaining('Sarah 您好，') as string,
    });
    expect(translated.versions[0]!.translation!.text).toContain(
      `我们今天会请 UPS 对运单 ${P01_TRACKING} 发起查件，一有消息就告诉您。`,
    );
  });

  it('AC-AI-41：只问订单状态、只有一种答法 → 只出 1 版，写明原因', async () => {
    b.answer = () => ({ primaryIntent: 'order_status', primaryExcerpt: 'Has my order shipped?' });
    const letter = await b.deliver({
      buyer: 'Owen Status',
      text: `Has my order shipped yet?\n\nOrder ID: ${NO_TRACKING_ORDER}`,
      at: '2026-09-11T11:10:00+08:00',
      store: DIRECT,
    });
    const drafts = await pipelineDrafts(letter.number);
    expect(drafts.versions).toHaveLength(1);
    expect(drafts).toMatchObject({
      singleVersionReason: '只问物流状态，只有一种答法',
      recommendReason: 'only_version',
    });
    expect(drafts.versions[0]).toMatchObject({ label: 'A', recommended: true, actionLines: [] });
    expect(await b.ticketRow(letter.ticketId)).toMatchObject({ status: 'draft_review' });
  });

  it('模型给了 2 版：输出模式不收（3 版或 1 版加原因），带校验错误重试', async () => {
    let attempts = 0;
    b.respond = (request) => {
      if (request.tool?.name !== 'submit_drafts') return undefined;
      attempts += 1;
      return attempts === 1
        ? { output: { versions: [version(), version()], singleReason: null, uncertainty: null } }
        : { output: single(version({ body: 'Hi Rita,\n\nThank you for reaching out.' })) };
    };
    b.answer = () => ({ primaryIntent: 'product_inquiry' });
    const letter = await b.deliver({
      buyer: 'Rita Retry',
      text: 'Does the V2 come with a spare filter?',
      at: '2026-09-11T11:20:00+08:00',
    });
    expect(attempts).toBe(2);
    expect(calls('submit_drafts')[1]!.messages.at(-1)!.content).toContain(
      '出 3 版，或只有一种方案时出 1 版',
    );
    expect((await pipelineDrafts(letter.number)).versions).toHaveLength(1);
  });
});

describe('依据取不到（E-14、E-33、R-KB-04）', () => {
  it('E-14：没有订单号、邮箱也对不上 → 1 版一次问全订单号与下单邮箱，不透露订单信息、不承诺；依据行标黄「未关联订单」；置信度低于 60% 记知识缺口一次', async () => {
    b.answer = () => ({ primaryIntent: 'not_received', primaryExcerpt: 'it never arrived' });
    const letter = await b.deliver({
      buyer: 'Nora Noorder',
      text: 'I ordered a vacuum two weeks ago and it never arrived.',
      at: '2026-09-11T12:00:00+08:00',
    });
    const drafts = await pipelineDrafts(letter.number);
    expect(drafts.missingBasis).toEqual(
      expect.arrayContaining([{ need: 'order', reason: 'order_unlinked' }]),
    );
    expect(drafts.facts).toEqual([]);
    expect(drafts.singleVersionReason).toBe('没有关联订单，先一次问全订单号与下单邮箱');
    expect(drafts.versions).toHaveLength(1);
    const [only] = drafts.versions;
    expect(only!.body).toContain(
      'could you please reply with your order number and the email address you used to place the order?',
    );
    expect(only!.body).not.toMatch(/\d{3}-\d{7}-\d{7}|#\d{4}/);
    expect(only!.actionLines).toEqual([]);
    expect(only!.replyType).toBe('request_info');
    // 置信度 0（依据齐全度 0）：AI 没把握，写缺什么、下一步（I30 ③，不显示数字）
    expect(drafts.uncertainty).not.toBeNull();
    const rows = await draftRows(letter.ticketId);
    expect(rows.map((r) => [r.confidence, r.basis_completeness])).toEqual([[0, 0]]);
    expect(await gapsOf(letter.ticketId)).toEqual([
      { reason: 'low_confidence', source_ref: rows[0]!.id },
    ]);
    expect(drafts.sendDecision.mode).toBe('pending_review');
    expect(await b.ticketRow(letter.ticketId)).toMatchObject({ status: 'draft_review' });
  });

  it('E-33：17TRACK 不可用 → 只出 1 版「先查件再定」，不作补发承诺；依据行标黄「物流轨迹暂不可用」', async () => {
    const track17 = b.t.clients.fake(track17Client);
    track17.faults.disconnect();
    // 连续 3 次失败：17TRACK 连接异常（G4 横幅的同一个状态）
    const poll = (ok: boolean) =>
      transaction(b.t.runtime, (tx) =>
        recordConnectionPoll(
          tx,
          TRACK17_CONNECTION,
          ok ? { ok: true } : { ok: false, error: new Error('17TRACK 连接中断') },
        ),
      );
    for (let i = 0; i < 3; i += 1) await poll(false);
    try {
      b.answer = () => ({ primaryIntent: 'not_received', primaryExcerpt: 'never arrived' });
      const letter = await b.deliver({
        buyer: 'Tia Track',
        text: 'My vacuum never arrived and the tracking has not changed for days.\n\nOrder ID: 113-6677001-2233445',
        at: '2026-09-11T12:10:00+08:00',
        store: DIRECT,
      });
      const drafts = await pipelineDrafts(letter.number);
      expect(drafts.missingBasis).toEqual([{ need: 'tracking', reason: 'tracking_unavailable' }]);
      expect(drafts.versions.map((v) => v.scheme)).toEqual(['先查件再定']);
      expect(drafts.singleVersionReason).toContain('物流轨迹暂不可用');
      const [only] = drafts.versions;
      expect(only!.actionLines.map((l) => l.action)).toEqual(['trace_request']);
      expect(only!.body).not.toMatch(/replacement|reemplazo/i);
      expect(only!.check.verdict).toBe('passed');
    } finally {
      track17.faults.reconnect();
      await poll(true);
    }
  });

  it('动作的前置条件不成立（没有关联订单还承诺补发）→ 「事实有来源」记硬伤，改写一次去掉那句后通过', async () => {
    b.answer = () => ({ primaryIntent: 'not_received', primaryExcerpt: 'where is it' });
    b.respond = (request) => {
      if (request.tool?.name !== 'submit_drafts') return undefined;
      return {
        output: single(
          version({
            scheme: '先补发',
            replyType: 'conclusive',
            commitment: true,
            body: 'Hi Pia,\n\nWe will send you a replacement right away.',
            sentences: [
              { text: 'We will send you a replacement right away.', basis: [], actions: ['L1'] },
            ],
            actions: [{ id: 'L1', action: 'reship', target: null, amount: null }],
          }),
        ),
      };
    };
    const letter = await b.deliver({
      buyer: 'Pia Precondition',
      text: 'Where is it? I ordered last week.',
      at: '2026-09-11T12:20:00+08:00',
    });
    const [only] = (await pipelineDrafts(letter.number)).versions;
    expect(only!.check.rewrite).toMatchObject({
      before: 'Hi Pia,\n\nWe will send you a replacement right away.',
      items: ['facts'],
      findings: [
        {
          excerpt: 'We will send you a replacement right away.',
          reason: '未关联订单，不能承诺依赖订单的事',
        },
      ],
    });
    expect(only!.body).not.toContain('replacement');
    expect(only!.actionLines).toEqual([]);
    expect(only!.check.verdict).toBe('passed');
    expect(calls('submit_draft_rewrite')).toHaveLength(1);
  });
});

describe('补查（③f，R-AI-02、R-ST-07）', () => {
  /** 换掉取订单事实的那一下：记下查了哪些订单 */
  function spyOrderFacts(): string[] {
    const asked: string[] = [];
    const compute: PipelineCompute = withShortCircuit(
      withRiskSignals(
        createTriageCompute({
          orderFacts: (deps, input, options) => {
            asked.push('name' in input.ref ? input.ref.name : input.ref.platformOrderId);
            return getOrderFacts(deps, input, options);
          },
        }),
      ),
    );
    b.compute = compute;
    return asked;
  }

  /** 起草按次序给：第 1 次列出缺少的事实，之后的照 Fake 的默认写法 */
  function draftListing(missing: DraftVersionOutput['missingFacts']): void {
    let n = 0;
    b.respond = (request) => {
      if (request.tool?.name !== 'submit_drafts') return undefined;
      n += 1;
      if (n > 1) return undefined;
      return {
        output: single(
          version({
            scheme: '先问订单号',
            replyType: 'request_info',
            body: 'Hi there,\n\nCould you please send us your order number?',
            missingFacts: missing,
          }),
        ),
      };
    };
  }

  it('③e 新列出的订单号（同店铺、同客户）：只补查一次、重新起草一次；取到的事实标「补查」，计入依据齐全度', async () => {
    // Olivia 在这家店有两单（按邮箱对不出唯一的一单，归并没关联上）；来信只写了「1063」，归并认不出
    const address = 'olivia.turner@buyer.example';
    await b.t.runtime.db.execute(sql`
      UPDATE "order".platform_order SET customer_email = ${address} WHERE name IN ('#1049', '#1063')`);
    const asked = spyOrderFacts();
    b.answer = () => ({ primaryIntent: 'not_received', primaryExcerpt: 'not here yet' });
    draftListing([{ type: 'order_number', excerpt: '1063' }]);
    const letter = await b.deliver({
      buyer: 'Olivia Turner',
      address,
      text: 'My vacuum is not here yet. The number on my receipt is 1063.',
      at: '2026-09-11T13:00:00+08:00',
      store: COM,
      site: null,
    });
    expect(await lookupsOf(letter.ticketId)).toEqual({
      requested: [{ type: 'order_number', excerpt: '1063', stage: 'supplement' }],
      queried: ['#1063'],
      rejected: [],
    });
    expect(asked).toEqual(['#1063']);
    expect(calls('submit_drafts')).toHaveLength(2);
    const drafts = await pipelineDrafts(letter.number);
    expect(drafts.facts.length).toBeGreaterThan(0);
    expect(drafts.facts.every((f) => f.supplementary)).toBe(true);
    expect(drafts.facts[0]).toMatchObject({ source: 'order', objectId: '#1063' });
    // 第二次起草（Fake 的默认写法）引用了补查取到的订单
    expect(drafts.versions[0]!.body).toContain('#1063');
    expect(await lookupsOf(letter.ticketId)).toEqual({
      requested: [{ type: 'order_number', excerpt: '1063', stage: 'supplement' }],
      queried: ['#1063'],
      rejected: [],
    });
  });

  it('只取 ③e 新列的、每封最多一次：分诊已列过的不再补查；重新起草又列了新的也不再查', async () => {
    const asked = spyOrderFacts();
    b.answer = () => ({
      primaryIntent: 'not_received',
      primaryExcerpt: 'not arrived',
      missingFacts: [{ type: 'order_number', excerpt: '5150' }],
    });
    let n = 0;
    b.respond = (request) => {
      if (request.tool?.name !== 'submit_drafts') return undefined;
      n += 1;
      // 第 1 次：分诊列过的 5150（不算新的）与新的 5151；第 2 次又列 5152
      const missing =
        n === 1
          ? [
              { type: 'order_number' as const, excerpt: '5150' },
              { type: 'order_number' as const, excerpt: '5151' },
            ]
          : [{ type: 'order_number' as const, excerpt: '5152' }];
      return {
        output: single(
          version({ body: 'Hi Ned,\n\nThank you for reaching out.', missingFacts: missing }),
        ),
      };
    };
    const letter = await b.deliver({
      buyer: 'Ned Numbers',
      text: 'Not arrived. It is 5150 or maybe 5151, or 5152.',
      at: '2026-09-11T13:10:00+08:00',
      store: COM,
      site: null,
    });
    // 补查的 5151 镜像里没有：没取到新事实就不重新起草（用第一次的结果）；第二次列的 5152 不会再查
    expect(calls('submit_drafts')).toHaveLength(1);
    expect(asked).toEqual([]);
    expect(await lookupsOf(letter.ticketId)).toEqual({
      requested: [
        { type: 'order_number', excerpt: '5150', stage: 'prefetch' },
        { type: 'order_number', excerpt: '5151', stage: 'supplement' },
      ],
      queried: [],
      rejected: [
        { type: 'order_number', value: '#5150', reason: 'not_found' },
        { type: 'order_number', value: '#5151', reason: 'not_found' },
      ],
    });
  });

  it('R-ST-07：别的客户的订单号不查、草稿不提；别的店铺的订单号同样不查', async () => {
    const asked = spyOrderFacts();
    b.answer = () => ({ primaryIntent: 'order_status', primaryExcerpt: 'where is it' });
    draftListing([
      { type: 'order_number', excerpt: '1052' },
      { type: 'order_number', excerpt: P01_ORDER },
    ]);
    const letter = await b.deliver({
      buyer: 'Mallory Other',
      text: `Where is it? My neighbour said it is 1052, or maybe ${P01_ORDER}.`,
      at: '2026-09-11T13:20:00+08:00',
      store: COM,
      site: null,
    });
    // 一个都没查订单事实（只读镜像校验店铺与客户）
    expect(asked).toEqual([]);
    expect(await lookupsOf(letter.ticketId)).toEqual({
      requested: [
        { type: 'order_number', excerpt: '1052', stage: 'supplement' },
        { type: 'order_number', excerpt: P01_ORDER, stage: 'supplement' },
      ],
      queried: [],
      rejected: [
        { type: 'order_number', value: '#1052', reason: 'other_customer' },
        { type: 'order_number', value: P01_ORDER, reason: 'other_store' },
      ],
    });
    const drafts = await pipelineDrafts(letter.number);
    expect(drafts.facts).toEqual([]);
    for (const v of drafts.versions) {
      expect(v.body).not.toContain('1052');
      expect(v.body).not.toContain(P01_ORDER);
    }
  });

  it('R-ST-07：正文写了别的店铺的订单号 → 「不泄露内部信息」不通过，改写一次去掉', async () => {
    b.answer = () => ({ primaryIntent: 'product_inquiry' });
    b.respond = (request) =>
      request.tool?.name === 'submit_drafts'
        ? {
            output: single(
              version({
                body: `Hi Stan,\n\nThank you for reaching out. Your other order ${P01_ORDER} is also on its way.`,
              }),
            ),
          }
        : undefined;
    const letter = await b.deliver({
      buyer: 'Stan Store',
      text: `Does the V2 work in a pickup truck? I also bought one on Amazon, order ${P01_ORDER}.`,
      at: '2026-09-11T13:30:00+08:00',
      store: COM,
      site: null,
    });
    const [only] = (await pipelineDrafts(letter.number)).versions;
    expect(only!.check.rewrite).toMatchObject({
      items: expect.arrayContaining(['internal']) as string[],
    });
    expect(only!.body).not.toContain(P01_ORDER);
    expect(calls('submit_draft_rewrite')).toHaveLength(1);
  });
});

describe('检查与改写一次（④，AC-AI-43、E-23）', () => {
  /** 起草与改写都照给的写：改写仍写原句（改了也没改掉） */
  function stubborn(body: string): void {
    b.respond = (request) => {
      if (request.tool?.name === 'submit_drafts') return { output: single(version({ body })) };
      if (request.tool?.name === 'submit_draft_rewrite') {
        return { output: { version: version({ body }) } };
      }
      return undefined;
    };
  }

  it('AC-AI-43：正文出现生产厂的邮箱 → 「不泄露内部信息」不通过，改写一次仍不通过：标出那句、发送与提交审批禁用（verdict failed）', async () => {
    const body =
      'Hi Lou,\n\nThank you for reaching out. Our factory at qc@fqd-forcome.com will check it.';
    stubborn(body);
    b.answer = () => ({ primaryIntent: 'product_inquiry' });
    const letter = await b.deliver({
      buyer: 'Lou Leak',
      text: 'Is the V2 filter washable?',
      at: '2026-09-11T14:00:00+08:00',
      store: COM,
      site: null,
    });
    // 改写只一次，只带没过的项与标出的句子
    expect(calls('submit_draft_rewrite')).toHaveLength(1);
    const [rewriteCall] = calls('submit_draft_rewrite');
    expect(segment(rewriteCall!, 'problems')).toEqual([
      expect.objectContaining({ item: '不泄露内部信息' }),
    ]);
    const drafts = await pipelineDrafts(letter.number);
    const [only] = drafts.versions;
    expect(only!.check.verdict).toBe('failed');
    expect(only!.check.rewrite).toMatchObject({ before: body, items: ['internal'] });
    expect(only!.check.items.find((i) => i.item === 'internal')).toMatchObject({
      status: 'failed',
      findings: [
        expect.objectContaining({
          excerpt: expect.stringContaining('qc@fqd-forcome.com') as string,
        }) as unknown,
      ],
    });
    expect(drafts.sendDecision.mode).toBe('pending_review');
    expect(drafts.sendDecision.reasons).toContain('check_not_passed');
  });

  it('E-23 与硬规则层：亚马逊草稿带链接、表情与电话 → 「渠道内容能力」不通过；改写一次后仍带 → 禁用发送', async () => {
    const body =
      'Hi Amy,\n\nPlease see https://forcome.com/help for the steps. Thanks for your patience 😊 ' +
      'You can also call us at +1 415 555 2671.';
    stubborn(body);
    b.answer = () => ({ primaryIntent: 'product_inquiry' });
    const letter = await b.deliver({
      buyer: 'Amy Links',
      text: 'How do I clean the V2 filter?',
      at: '2026-09-11T14:10:00+08:00',
      store: DIRECT,
    });
    const [only] = (await pipelineDrafts(letter.number)).versions;
    expect(only!.check.verdict).toBe('failed');
    const channel = only!.check.items.find((i) => i.item === 'channel')!;
    expect(channel.status).toBe('failed');
    const reasons = channel.findings.map((f) => f.reason).join('\n');
    expect(reasons).toContain('表情符号');
    expect(reasons).toContain('电话号码');
    expect(channel.findings.map((f) => f.excerpt).join(' ')).toContain('https://forcome.com/help');
    expect(calls('submit_draft_rewrite')).toHaveLength(1);
  });

  it('推荐版：A 版改写后仍不通过，取检查全部通过的 B 版；只改写没过的那一版', async () => {
    b.respond = (request) => {
      if (request.tool?.name === 'submit_drafts') {
        return {
          output: {
            versions: [
              version({
                scheme: '甲',
                body: 'Hi Ben,\n\nPlease call our team at +1 415 555 2671.',
              }),
              version({ scheme: '乙', body: 'Hi Ben,\n\nThank you for reaching out.' }),
              version({ scheme: '丙', body: 'Hi Ben,\n\nThank you for your patience.' }),
            ],
            singleReason: null,
            uncertainty: null,
          },
        };
      }
      if (request.tool?.name === 'submit_draft_rewrite') {
        return {
          output: {
            version: version({ scheme: '甲', body: 'Hi Ben,\n\nYou can call +1 415 555 2671.' }),
          },
        };
      }
      return undefined;
    };
    b.answer = () => ({ primaryIntent: 'product_inquiry' });
    const letter = await b.deliver({
      buyer: 'Ben Best',
      text: 'Can I use the V2 on a boat?',
      at: '2026-09-11T14:20:00+08:00',
      store: COM,
      site: null,
    });
    const drafts = await pipelineDrafts(letter.number);
    expect(drafts.versions.map((v) => [v.label, v.check.verdict, v.recommended])).toEqual([
      ['A', 'failed', false],
      ['B', 'passed', true],
      ['C', 'passed', false],
    ]);
    expect(drafts.recommendReason).toBe('checks_passed');
    expect(calls('submit_draft_rewrite')).toHaveLength(1);
  });

  it('check 不可用：只跑规则项，模型项记 unavailable（坐席勾选确认），不改写', async () => {
    b.respond = (request) =>
      request.tool?.name === 'submit_draft_check'
        ? { error: 'server_error', status: 503 }
        : undefined;
    b.answer = () => ({ primaryIntent: 'product_inquiry' });
    const letter = await b.deliver({
      buyer: 'Cal Check',
      text: 'Is the V2 hose long enough for a minivan?',
      at: '2026-09-11T14:30:00+08:00',
      store: COM,
      site: null,
    });
    const [only] = (await pipelineDrafts(letter.number)).versions;
    expect(only!.check.modelAvailable).toBe(false);
    expect(only!.check.items.find((i) => i.item === 'policy')!.status).toBe('unavailable');
    expect(only!.check.items.find((i) => i.item === 'channel')!.status).toBe('passed');
    expect(calls('submit_draft_rewrite')).toHaveLength(0);
  });
});

describe('语言（R-LG-02、R-LG-04）', () => {
  it('西班牙语来信 → 西班牙语回复（usted）；提示词里的「现在」按店铺站点时区写', async () => {
    b.answer = () => ({
      primaryIntent: 'order_status',
      primaryExcerpt: '¿Dónde está mi pedido?',
      language: 'es',
    });
    const letter = await b.deliver({
      buyer: 'Lucía Gómez',
      text: `¿Dónde está mi pedido? Lo compré hace unos días.\n\nPedido: ${NO_TRACKING_ORDER_2}`,
      at: '2026-09-11T15:00:00+08:00',
      store: DIRECT,
    });
    const [only] = (await pipelineDrafts(letter.number)).versions;
    expect(only!.language).toBe('es');
    expect(only!.body).toMatch(/^Hola Lucía:/);
    expect(only!.check.items.find((i) => i.item === 'language')!.status).toBe('passed');
    const [draftCall] = calls('submit_drafts');
    const user = draftCall!.messages.at(-1)!.content;
    expect(user).toContain('回复语言：西班牙语（es，一律 usted 敬语）');
    // 北京时间 15:02 在美国是凌晨：写给客户的时间按站点时区（R-LG-04），提示词里的「现在」就是站点时区的
    expect(user).toMatch(/现在是 2026-09-11 0\d:02（星期五，America\/[A-Za-z_]+）/);
  });
});

describe('风险工单的参考草稿（AC-AI-01，I29 ②）', () => {
  async function setPredraft(platformRisk: boolean): Promise<void> {
    const supervisor = await b.t.loginAs({ member: 'zhoumin' });
    const got = await supervisor.get('/api/settings/rules/risk-signals');
    expect(got.status).toBe(200);
    const current: RiskSignalSettings = riskSignalSettingsSchema.parse(await got.json());
    const row = (code: string) => current.signals.find((s) => s.code === code)!;
    const res = await supervisor.put('/api/settings/rules/risk-signals', {
      version: current.version,
      repeatContactEnabled: row('repeat_contact').enabled,
      highValueEnabled: row('high_value').enabled,
      highValueThresholdUsd: current.highValueThresholdUsd,
      predraft: {
        platform_risk: platformRisk,
        repeat_contact: row('repeat_contact').predraft!,
        high_value: row('high_value').predraft!,
        human_requested: row('human_requested').predraft!,
      },
    });
    expect(res.status, await res.clone().text()).toBe(200);
  }

  const MATEO_TEXT =
    'El aspirador dejó de funcionar en menos de una semana. Me prometieron una batería de repuesto y lleva más de una semana sin llegar. ' +
    'Quiero que me devuelvan mi dinero; si no, voy a dejar una reseña negativa.';

  it('来信含「reseña negativa」：转人工、平台风险、紧急；预先起草 1 版参考草稿（不带动作、永不自动发送），P03 横幅写「已预先起草参考草稿」', async () => {
    b.answer = () => ({
      primaryIntent: 'return_refund',
      primaryExcerpt: 'Quiero que me devuelvan mi dinero',
      secondaryIntent: 'product_issue',
      secondaryExcerpt: 'El aspirador dejó de funcionar en menos de una semana.',
      sentiment: 'negative',
      language: 'es',
    });
    const letter = await b.deliver({
      buyer: 'Mateo Rivas',
      text: `${MATEO_TEXT}\n\nPedido: ${MATEO_ORDER}`,
      at: '2026-09-11T16:00:00+08:00',
      store: DIRECT,
      site: 'MX',
    });
    expect(await b.ticketRow(letter.ticketId)).toMatchObject({
      status: 'handoff',
      handoff_reason: 'risk_signal',
      priority: 'urgent',
    });
    const { drafts, reference } = await draftsOf(letter.number);
    expect(drafts).toBeNull();
    expect(reference).toMatchObject({
      source: 'risk_ticket',
      singleVersionReason: '风险工单只出一版参考草稿',
      sendDecision: { mode: 'handoff', rule: 1, reasons: ['risk_ticket'] },
    });
    expect(reference!.versions).toHaveLength(1);
    const [ref] = reference!.versions;
    expect(ref).toMatchObject({ language: 'es', actionLines: [], status: 'pending_review' });
    expect(ref!.body).toBe(
      'Hola Mateo: lamentamos mucho las molestias. Hemos recibido su solicitud de reembolso y le escribiremos en cuanto tengamos una respuesta. ' +
        'Entendemos su frustración y queremos resolverlo cuanto antes.',
    );
    // 参考草稿不记知识缺口（风险信号转人工不计，R-KB-04）
    expect(await gapsOf(letter.ticketId)).toEqual([]);
    const ticket = await b.inboxTicket(letter.number);
    expect(ticket.handoff).toMatchObject({ reason: 'risk_signal', referenceDraft: true });
    // 回译（并排的中文）
    await b.t.runJobs();
    const translated = (await draftsOf(letter.number)).reference!.versions[0]!.translation;
    expect(translated?.text).toBe(
      'Mateo 您好，非常抱歉给您带来不便。您的退款申请我们已经收到，有结果我们会第一时间告诉您。我们理解您的不满，会尽快解决。',
    );
  });

  it('P19 关掉平台风险的「命中后预先起草」：照样转人工，不起草', async () => {
    await setPredraft(false);
    try {
      b.answer = () => ({ primaryIntent: 'return_refund', language: 'es' });
      const letter = await b.deliver({
        buyer: 'Mario Sinborrador',
        text: `${MATEO_TEXT}\n\nPedido: 305-1122334-4455667`,
        at: '2026-09-11T16:10:00+08:00',
        store: DIRECT,
        site: 'MX',
      });
      expect(await b.ticketRow(letter.ticketId)).toMatchObject({
        status: 'handoff',
        handoff_reason: 'risk_signal',
      });
      expect(await draftsOf(letter.number)).toEqual({ drafts: null, reference: null });
      expect(calls('submit_drafts')).toHaveLength(0);
      expect((await b.inboxTicket(letter.number)).handoff?.referenceDraft).toBeFalsy();
    } finally {
      await setPredraft(true);
    }
  });

  it('安全事故（不预先起草的信号）：转人工，不起草', async () => {
    b.answer = () => ({ primaryIntent: 'product_issue' });
    const letter = await b.deliver({
      buyer: 'Sam Smoke',
      text: 'The charger started to smoke last night.',
      at: '2026-09-11T16:20:00+08:00',
    });
    expect(await b.ticketRow(letter.ticketId)).toMatchObject({ handoff_reason: 'risk_signal' });
    expect(calls('submit_drafts')).toHaveLength(0);
  });
});

describe('备用模型、意图规则与并存（AC-AI-14、AC-AI-30、AC-AI-52）', () => {
  it('AC-AI-14：主模型第 2 次尝试仍失败、备用可用 → 备用出待审草稿，来源「备用模型」，不标「AI 未处理」；调用记录记实际型号', async () => {
    await b.t.runtime.db.execute(sql`
      UPDATE integration.model_use
         SET fallback_hard_rule = 'passed', fallback_hard_rule_at = now(), fallback_hard_rule_model = fallback_model
       WHERE use IN ('draft', 'check')`);
    try {
      const { rows: config } = await b.t.runtime.db.execute<{
        primary_model: string;
        fallback_model: string;
      }>(sql`SELECT primary_model, fallback_model FROM integration.model_use WHERE use = 'draft'`);
      const { primary_model: primary, fallback_model: fallback } = config[0]!;
      b.answer = () => ({ primaryIntent: 'order_status' });
      const letter = await b.pending({
        buyer: 'Fern Fallback',
        text: `Has it shipped?\n\nOrder ID: ${AUTO_ORDER}`,
        at: '2026-09-11T17:00:00+08:00',
      });
      // 第 1 次尝试主模型失败（E-03 1 分钟后再试）：这次已是第 2 次
      await b.t.runtime.db.execute(
        sql`UPDATE ai.pipeline_run SET model_attempt = 2 WHERE id = ${letter.runId}`,
      );
      b.respond = (request) =>
        request.tool?.name === 'submit_drafts' && request.model === primary
          ? { error: 'server_error', status: 503 }
          : undefined;
      await b.runPipeline(letter);
      const drafts = await pipelineDrafts(letter.number);
      expect(drafts).toMatchObject({ source: 'fallback_model', fallbackModel: true });
      expect(drafts.sendDecision.mode).toBe('pending_review');
      expect(drafts.sendDecision.reasons).toContain('fallback_model');
      expect(await b.ticketRow(letter.ticketId)).toMatchObject({
        status: 'draft_review',
        ai_unprocessed: false,
      });
      const draftCalls = (await b.t.runtime.db.select().from(modelCall)).filter(
        (c) => c.use === 'draft',
      );
      expect(draftCalls.map((c) => [c.requestedModel, c.outcome])).toEqual(
        expect.arrayContaining([[fallback, 'ok']]),
      );
      expect(draftCalls.find((c) => c.requestedModel === fallback)!.actualModel).toBe(fallback);
    } finally {
      await b.t.runtime.db.execute(sql`
        UPDATE integration.model_use
           SET fallback_hard_rule = NULL, fallback_hard_rule_at = NULL, fallback_hard_rule_model = NULL
         WHERE use IN ('draft', 'check')`);
    }
  });

  it('AC-AI-30：Shopify 的评价与反馈 → 待审草稿（只感谢、回应，不引导），锁定的意图不放开自动发送', async () => {
    b.answer = () => ({ primaryIntent: 'review_feedback', primaryExcerpt: 'leave feedback' });
    const letter = await b.deliver({
      buyer: 'Rhea Review',
      text: 'I wanted to leave feedback: the V2 is great but the cord is short.',
      at: '2026-09-11T17:10:00+08:00',
      store: COM,
      site: null,
    });
    expect(await b.ticketRow(letter.ticketId)).toMatchObject({ status: 'draft_review' });
    const drafts = await pipelineDrafts(letter.number);
    expect(drafts.versions.map((v) => v.scheme)).toEqual(['感谢反馈']);
    expect(drafts.sendDecision.mode).toBe('pending_review');
    expect(drafts.sendDecision.reasons).toContain('not_enabled');
  });

  it('AC-AI-52 第一张：分诊中坐席认领并加标签 → 照常出草稿，负责人与标签保留', async () => {
    b.answer = () => ({ primaryIntent: 'order_status' });
    const letter = await b.pending({
      buyer: 'Gail Claim',
      text: `Any update?\n\nOrder ID: ${AUTO_ORDER_2}`,
      at: '2026-09-11T17:20:00+08:00',
    });
    const real = b.compute;
    let owner: string | null = null;
    b.compute = async (context) => {
      // 计算期间：李婷认领（待办 14）、加一个普通标签（标签的接口随第 55 张，这里直接写）
      const res = await b.agent.post(`/api/tickets/${letter.number}/claim`, {});
      expect(res.status, await res.clone().text()).toBe(200);
      const { rows } = await b.t.runtime.db.execute<{ owner_id: string }>(
        sql`SELECT owner_id FROM ticket.ticket WHERE id = ${letter.ticketId}`,
      );
      owner = rows[0]!.owner_id;
      await b.t.runtime.db.execute(sql`
        WITH t AS (INSERT INTO ticket.tag (name, created_at) VALUES ('VIP 客户', now()) RETURNING id)
        INSERT INTO ticket.ticket_tag (ticket_id, tag_id, added_by_id, added_at)
        SELECT ${letter.ticketId}, id, ${owner}, now() FROM t`);
      return real(context);
    };
    await b.runPipeline(letter);
    expect(owner).not.toBeNull();
    const { rows } = await b.t.runtime.db.execute<{
      status: string;
      owner_id: string;
      tags: string[];
    }>(sql`
      SELECT k.status, k.owner_id,
             ARRAY(SELECT g.name FROM ticket.ticket_tag tt JOIN ticket.tag g ON g.id = tt.tag_id
                    WHERE tt.ticket_id = k.id) AS tags
        FROM ticket.ticket k WHERE k.id = ${letter.ticketId}`);
    expect(rows[0]).toEqual({ status: 'draft_review', owner_id: owner, tags: ['VIP 客户'] });
    expect((await pipelineDrafts(letter.number)).versions).toHaveLength(1);
  });
});
