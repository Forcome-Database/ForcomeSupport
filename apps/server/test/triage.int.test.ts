import type { Intent } from '@forcome/contracts';
import { getDemoFixture } from '@forcome/fixtures';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { track17Client } from '../src/modules/integration';
import { modelCall } from '../src/modules/integration/schema';
import { iso, plus, startTriageBench, type TriageBench } from './triage-bench';

/*
 * 分诊（合并期待办 18；规格 4.1 ③a ③b，PRD R-AI-02、R-AI-03、E-33，AC-AI-30、33、34、50）：来信真实走一遍流水线（Fake Gmail 收信 →
 * 归并 → ai.pipeline → 提交段），模型用 Fake 给分诊结果，断言工单、来信上的分析与收件箱的接口。③b 的纯函数另有单元测试
 * （triage-decide.test.ts）；这里测取数、落库与接缝。模型不可用与恢复补跑见 ai-recovery.int.test.ts。
 * 来信与订单都是示例店铺的合成数据；同一个库上的用例按顺序进行，时钟只往前走。
 */

const fixture = getDemoFixture();
const storeNamed = (name: string) => fixture.stores.find((s) => s.name === name)!;
const DIRECT = storeNamed('Forcome Direct');
const COM = storeNamed('forcome.com');
/** 原型 Main 的订单：UPS 最后一次扫描 09-05，平台承诺 09-09 送达（Fake 17TRACK 与 Fake SP-API 回放示例数据） */
const P01_ORDER = '113-4567890-1234567';

let b: TriageBench;

beforeAll(async () => {
  b = await startTriageBench('2026-09-11T09:00:00+08:00');
});

afterAll(async () => {
  await b.t.close();
});

beforeEach(async () => {
  await b.reset();
});

const changeIntent = (number: string, messageId: string, intent: Intent) =>
  b.agent.post(`/api/inbox/tickets/${number}/intent`, { messageId, intent });

describe('分诊：上下文、调用与落库（规格 4.1 ③a，R-AI-02）', () => {
  it('首封来信（还没有摘要）：来信只在 user 消息的 untrusted_json 段；结果写在来信上，接着起草成待审草稿，收件箱能看到', async () => {
    b.answer = () => ({
      primaryIntent: 'not_received',
      primaryExcerpt: 'Is the package lost?',
      sentiment: 'negative',
      deadline: {
        kind: 'weekday',
        excerpt: 'before my road trip next Tuesday',
        date: null,
        weekday: 'tuesday',
        days: null,
      },
    });
    const letter = await b.deliver({
      buyer: 'Sarah Triage',
      text:
        'It keeps showing Louisville. Is the package lost? I need it before my road trip next Tuesday.\n\n' +
        'On Mon, Sep 7, 2026 at 9:00 AM Forcome wrote:\n> Is the old quote lost?',
      at: '2026-09-11T09:30:00+08:00',
    });
    expect(await b.ticketRow(letter.ticketId)).toMatchObject({
      status: 'draft_review',
      handoff_reason: null,
      handoff_note: null,
      ai_unprocessed: false,
      // AC-AI-34：未命中风险信号、期限在 7 天内：紧急度高、优先级高
      urgency: 'high',
      due_date: '2026-09-15',
      priority: 'high',
    });
    const [request, ...more] = b.triageCalls();
    expect(more).toEqual([]);
    const [system, user] = request!.messages;
    expect(system!.role).toBe('system');
    expect(system!.content).not.toContain('keeps showing Louisville');
    expect(system!.content).not.toContain('2026-09');
    // 来信整个 JSON 编码；引用的旧邮件剥掉；此刻的时间在来信之后
    expect(user!.content).toContain(
      '主题：Question about my order\\n\\nIt keeps showing Louisville.',
    );
    expect(user!.content).not.toContain('old quote');
    expect(user!.content.lastIndexOf('2026-09-10 21:32')).toBeGreaterThan(
      user!.content.indexOf('</letter>'),
    );
    const calls = await b.t.runtime.db.select().from(modelCall);
    expect(calls.filter((c) => c.use === 'triage')).toEqual([
      expect.objectContaining({
        promptVersion: 'v1',
        schemaVersion: 'v1',
        outcome: 'ok',
        flags: [],
      }),
    ]);

    const { analysis, handoff } = await b.inboxTicket(letter.number);
    expect(analysis).toEqual({
      messageId: letter.messageId,
      at: iso('2026-09-11T09:32:00+08:00'),
      // 工单没有关联订单，只依据来信
      basis: ['letter'],
      intent: 'not_received',
      modelIntent: 'not_received',
      correction: null,
      intentExcerpt: 'Is the package lost?',
      secondaryIntent: null,
      secondaryExcerpt: null,
      sentiment: 'negative',
      language: 'en',
      riskSignals: [],
      urgency: 'high',
      dueDate: '2026-09-15',
      dueExcerpt: 'before my road trip next Tuesday',
    });
    expect(handoff).toBeNull();
    expect(await b.queueItem(letter.number)).toMatchObject({
      intent: 'not_received',
      sentiment: 'negative',
      aiUnprocessed: false,
      aiRetryAt: null,
    });
  });

  it('同一店铺的两封来信，系统提示逐字相同（前缀缓存）', async () => {
    for (const [i, buyer] of ['Prefix One', 'Prefix Two'].entries()) {
      await b.deliver({
        buyer,
        text: `Does the V2 fit car ${i}?`,
        at: plus('2026-09-11T09:40:00+08:00', i * 3),
      });
    }
    const systems = b.triageCalls().map((c) => c.messages[0]!.content);
    expect(systems).toHaveLength(2);
    expect(systems[0]).toBe(systems[1]);
  });

  it('模型给的不合格（闭集外的意图）：带校验错误重试 1 次', async () => {
    let first = true;
    b.answer = () => {
      const primaryIntent = first ? ('物流催促' as Intent) : 'order_status';
      first = false;
      return { primaryIntent };
    };
    const letter = await b.deliver({
      buyer: 'Vera Invalid',
      text: 'Has my order shipped yet?',
      at: '2026-09-11T09:50:00+08:00',
    });
    expect(b.triageCalls()).toHaveLength(2);
    expect((await b.inboxTicket(letter.number)).analysis?.intent).toBe('order_status');
  });
});

describe('转人工的原因（R-AI-03、I29）', () => {
  it('AC-AI-30：评价与反馈，亚马逊来信按意图规则转人工，Shopify 的不因它转人工（照常起草，见 ai-draft.int.test.ts）', async () => {
    b.answer = () => ({ primaryIntent: 'review_feedback', primaryExcerpt: 'leave feedback' });
    const amazon = await b.deliver({
      buyer: 'Amy Review',
      text: 'Where can I leave feedback about the vacuum?',
      at: '2026-09-11T10:00:00+08:00',
    });
    expect(await b.ticketRow(amazon.ticketId)).toMatchObject({
      handoff_reason: 'intent_rule',
      handoff_note: '评价与反馈（亚马逊）',
    });
    expect((await b.inboxTicket(amazon.number)).handoff).toMatchObject({
      reason: 'intent_rule',
      note: '评价与反馈（亚马逊）',
    });
    const shopify = await b.deliver({
      buyer: 'Sho Review',
      text: 'Where can I leave feedback about the vacuum?',
      at: '2026-09-11T10:05:00+08:00',
      store: COM,
      site: null,
    });
    expect(await b.ticketRow(shopify.ticketId)).toMatchObject({
      status: 'draft_review',
      handoff_reason: null,
    });
  });

  it('AC-AI-50：主意图改地址、次意图评价与反馈的亚马逊来信，整封按意图规则转人工', async () => {
    b.answer = () => ({
      primaryIntent: 'order_change',
      primaryExcerpt: 'change my address',
      secondaryIntent: 'review_feedback',
      secondaryExcerpt: 'leave feedback',
    });
    const letter = await b.deliver({
      buyer: 'Fay Both',
      text: 'Please change my address. Also where do I leave feedback?',
      at: '2026-09-11T10:10:00+08:00',
    });
    expect(await b.ticketRow(letter.ticketId)).toMatchObject({
      handoff_reason: 'intent_rule',
      handoff_note: '评价与反馈（亚马逊）',
    });
    expect((await b.inboxTicket(letter.number)).analysis).toMatchObject({
      intent: 'order_change',
      secondaryIntent: 'review_feedback',
    });
  });

  it('12 个意图都不适用：无法识别意图', async () => {
    b.answer = () => ({ primaryIntent: 'none' });
    const letter = await b.deliver({
      buyer: 'Una Known',
      text: 'Blue horses run at noon over the hills.',
      at: '2026-09-11T10:15:00+08:00',
    });
    expect(await b.ticketRow(letter.ticketId)).toMatchObject({ handoff_reason: 'intent_unknown' });
    expect((await b.inboxTicket(letter.number)).analysis?.intent).toBeNull();
  });

  it('模型判定的风险信号（关键词没命中）：要求真人 → 风险信号转人工，横幅带原文片段、来源写模型', async () => {
    b.answer = () => ({
      primaryIntent: 'product_issue',
      riskSignals: [
        { signal: 'human_requested', topic: null, excerpt: 'have somebody from your team ring me' },
      ],
    });
    const letter = await b.deliver({
      buyer: 'Hank Human',
      text: 'The hose is loose. Please have somebody from your team ring me.',
      at: '2026-09-11T10:20:00+08:00',
    });
    expect(await b.ticketRow(letter.ticketId)).toMatchObject({ handoff_reason: 'risk_signal' });
    expect((await b.inboxTicket(letter.number)).handoff).toMatchObject({
      reason: 'risk_signal',
      signals: [
        {
          code: 'human_requested',
          excerpt: 'have somebody from your team ring me',
          source: 'model',
        },
      ],
    });
  });

  it('模型编的片段（来信里没有）：照样转人工，但哪里都不给出这段原文', async () => {
    b.answer = () => ({
      primaryIntent: 'product_issue',
      riskSignals: [{ signal: 'platform_risk', topic: '律师', excerpt: 'I will sue your company' }],
    });
    const letter = await b.deliver({
      buyer: 'Mia Made',
      text: 'The hose is loose, what can I do?',
      at: '2026-09-11T10:25:00+08:00',
    });
    expect(await b.ticketRow(letter.ticketId)).toMatchObject({ handoff_reason: 'risk_signal' });
    const ticket = await b.inboxTicket(letter.number);
    expect(ticket.handoff?.signals).toEqual([
      expect.objectContaining({ code: 'platform_risk', source: 'model', excerpt: '' }),
    ]);
    expect(JSON.stringify(ticket)).not.toContain('sue your company');
  });

  it('关键词已命中的来信照样分诊：意图与情绪记在来信上，风险信号取并集', async () => {
    b.answer = () => ({
      primaryIntent: 'product_issue',
      sentiment: 'negative',
      riskSignals: [{ signal: 'safety_incident', topic: null, excerpt: 'started to smoke' }],
    });
    const letter = await b.deliver({
      buyer: 'Kim Smoke',
      text: 'The charger started to smoke last night.',
      at: '2026-09-11T10:30:00+08:00',
    });
    expect(await b.ticketRow(letter.ticketId)).toMatchObject({
      handoff_reason: 'risk_signal',
      priority: 'urgent',
    });
    const { analysis } = await b.inboxTicket(letter.number);
    expect(analysis).toMatchObject({ intent: 'product_issue', sentiment: 'negative' });
    expect(analysis!.riskSignals.map((s) => s.code)).toEqual(['safety_incident']);
  });
});

describe('物流改判（AC-AI-33、E-33）', () => {
  it('E-33：17TRACK 不可用，不按停滞改判，按信息不全记；恢复后的下一封照常改判为未收到与异常，调用记录写「代码改判」', async () => {
    const track17 = b.t.clients.fake(track17Client);
    b.answer = () => ({ primaryIntent: 'order_status', primaryExcerpt: 'Where is my package?' });
    track17.faults.disconnect();
    const first = await b.deliver({
      buyer: 'Sarah Mitchell',
      text: `Where is my package?\n\nOrder ID: ${P01_ORDER}`,
      at: '2026-09-11T11:00:00+08:00',
      store: DIRECT,
    });
    expect((await b.inboxTicket(first.number)).analysis).toMatchObject({ intent: 'order_status' });
    // 信息不全记在草稿的缺依据上（N-C4 的转人工说明随第 21 张删掉）
    const [run] = await b.runsOf(first.ticketId);
    expect(run!.result).toMatchObject({
      kind: 'reply',
      drafts: { missingBasis: [{ need: 'tracking', reason: 'tracking_querying' }] },
    });
    const flagsOf = async () =>
      (await b.t.runtime.db.select().from(modelCall))
        .filter((c) => c.use === 'triage')
        .map((c) => c.flags);
    expect(await flagsOf()).toEqual([[]]);

    track17.faults.reconnect();
    const second = await b.deliver({
      buyer: 'Sarah Mitchell',
      n: 2,
      text: `Where is my package?\n\nOrder ID: ${P01_ORDER}`,
      at: '2026-09-11T11:30:00+08:00',
      store: DIRECT,
    });
    expect(second.ticketId).toBe(first.ticketId);
    expect((await b.inboxTicket(second.number)).analysis).toMatchObject({
      intent: 'not_received',
      basis: ['letter', 'order'],
    });
    expect((await flagsOf()).sort()).toEqual([[], ['code_override']]);
  });
});

/** 改过意图：谁改的、何时改的（坐席的名字随夹具，这里只断言有） */
const ANY_TEXT: unknown = expect.any(String);
const CORRECTED: unknown = expect.objectContaining({ by: ANY_TEXT, at: ANY_TEXT });

describe('改意图（I26 ③，R-AI-02）', () => {
  it('改了之后队列与 AI 分析按新值，模型原值保留，记审计；改回模型的值就不算改过', async () => {
    b.answer = () => ({ primaryIntent: 'order_status' });
    const letter = await b.deliver({
      buyer: 'Cora Change',
      text: 'Any news on the vacuum?',
      at: '2026-09-11T12:00:00+08:00',
    });
    const res = await changeIntent(letter.number, letter.messageId, 'not_received');
    expect(res.status, await res.clone().text()).toBe(200);
    expect((await b.inboxTicket(letter.number)).analysis).toMatchObject({
      intent: 'not_received',
      modelIntent: 'order_status',
      correction: CORRECTED,
    });
    expect((await b.queueItem(letter.number))?.intent).toBe('not_received');
    const audits = (await b.t.auditRecords({ action: 'ticket.change_intent' })).filter(
      (a) => a.objectId === letter.ticketId,
    );
    expect(audits).toEqual([
      expect.objectContaining({
        before: { intent: 'order_status' },
        after: { intent: 'not_received' },
      }),
    ]);
    expect((await changeIntent(letter.number, letter.messageId, 'order_status')).status).toBe(200);
    expect((await b.inboxTicket(letter.number)).analysis).toMatchObject({
      intent: 'order_status',
      correction: null,
    });
  });

  it('客户又来信之后改旧的那封：409；不在 12 个里的：400；别的店铺的工单照店铺范围拦下', async () => {
    const first = await b.letterOf('Cora Change');
    await b.deliver({
      buyer: 'Cora Change',
      n: 2,
      text: 'Hello again, any news?',
      at: '2026-09-11T12:10:00+08:00',
    });
    const stale = await changeIntent(first.number, first.messageId, 'not_received');
    expect(stale.status).toBe(409);
    const second = await b.letterOf('Cora Change', 2);
    expect((await changeIntent(second.number, second.messageId, 'nonsense' as Intent)).status).toBe(
      400,
    );
    const memberId = await b.t.addMember({
      name: '只管 forcome.com 的坐席',
      dept: 'FSH / 客服部',
      roles: ['agent'],
      allStores: false,
      storeIds: [COM.id],
    });
    const outsider = await b.t.loginAs({ memberId });
    const refused = await outsider.post(`/api/inbox/tickets/${second.number}/intent`, {
      messageId: second.messageId,
      intent: 'not_received',
    });
    expect([403, 404]).toContain(refused.status);
    expect((await b.inboxTicket(second.number)).analysis?.intent).not.toBe('not_received');
  });

  it('同一封来信再分析一次（恢复补跑）：坐席改过的意图不被盖掉，模型这次给的另记', async () => {
    // 第一次判不出意图（转人工 · 无法识别意图），坐席改成未收到与异常；恢复补跑只对转人工的工单
    b.answer = () => ({ primaryIntent: 'none', primaryExcerpt: '' });
    const letter = await b.deliver({
      buyer: 'Kay Keep',
      text: 'Any news on the vacuum?',
      at: '2026-09-11T12:30:00+08:00',
    });
    await changeIntent(letter.number, letter.messageId, 'not_received');
    b.answer = () => ({ primaryIntent: 'product_inquiry' });
    await b.rerun(letter);
    expect((await b.inboxTicket(letter.number)).analysis).toMatchObject({
      intent: 'not_received',
      modelIntent: 'product_inquiry',
      correction: CORRECTED,
    });
  });
});

describe('站点时区（来信到达时刻）', () => {
  it('同一时刻在北京与美国东部不是同一天：「tomorrow」按店铺站点的日期算', async () => {
    // 北京 09-12 10:00 = 纽约 09-11 22:00
    b.answer = () => ({
      primaryIntent: 'order_status',
      deadline: { kind: 'in_days', excerpt: 'tomorrow', date: null, weekday: null, days: 1 },
    });
    const letter = await b.deliver({
      buyer: 'Tom Zone',
      text: 'I need it tomorrow.',
      at: '2026-09-12T10:00:00+08:00',
    });
    expect((await b.ticketRow(letter.ticketId)).due_date).toBe('2026-09-12');
  });
});
