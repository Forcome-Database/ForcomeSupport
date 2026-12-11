import { siteTimeZones } from '@forcome/contracts';
import { describe, expect, it } from 'vitest';
import type { TriageOutput } from './prompts/triage';
import { triageSchemaV1 } from './prompts/triage';
import { assessRiskSignals, DEFAULT_RISK_SIGNAL_CONFIG, type RiskInputs } from './risk-signals';
import {
  applyLogistics,
  decideTriage,
  dueDateOf,
  triageNote,
  type LogisticsFacts,
  type TriageDecision,
  type TriageLetter,
} from './triage-decide';

/*
 * ③b 代码判定（合并期待办 18）：AC-AI-30、33、34、50，E-33，③b 一致性系数的两种条件，片段核对，截止日期按来信到达时刻与店铺时区。
 * 都是纯函数，不碰库与模型（第 44 张回归直接调）。
 */

const output = (over: Partial<TriageOutput> = {}): TriageOutput => ({
  primaryIntent: 'not_received',
  primaryExcerpt: '',
  secondaryIntent: 'none',
  secondaryExcerpt: '',
  certainty: 'certain',
  reason: '',
  sentiment: 'neutral',
  language: 'en',
  deadline: { kind: 'none', excerpt: '', date: null, weekday: null, days: null },
  riskSignals: [],
  missingFacts: [],
  customerMaterials: [],
  reportsNotReceived: false,
  ...over,
});

const letter = (over: Partial<TriageLetter> = {}): TriageLetter => ({
  subject: "Tracking hasn't updated since Sep 5",
  body: 'Is the package lost? I need it before my road trip next Tuesday.',
  // 北京时间 09-10 16:00，美国东部 09-10 04:00（星期四）
  receivedAt: new Date('2026-09-10T08:00:00Z'),
  channel: 'amazon',
  timeZone: siteTimeZones.US,
  ...over,
});

const risk = (over: Partial<RiskInputs> = {}) =>
  assessRiskSignals({
    body: '',
    repeatContactCount: 0,
    orderAmountUsd: null,
    lifetimeSpendUsd: null,
    spendUnavailable: false,
    config: DEFAULT_RISK_SIGNAL_CONFIG,
    keywordListVersion: 'test',
    ...over,
  });

const english = { language: 'en', confident: true };

/** 照流水线的用法判一封：代码风险信号按来信正文与给的快照算 */
function decide(
  out: Partial<TriageOutput> = {},
  mail: Partial<TriageLetter> = {},
  inputs: Partial<RiskInputs> = {},
  language: { language: string | null; confident: boolean } = english,
): TriageDecision {
  const l = letter(mail);
  return decideTriage(output(out), l, { risk: risk({ body: l.body, ...inputs }), language });
}

describe('截止日期与紧急度（AC-AI-34、PRD 7.4）', () => {
  const nextTuesday = {
    kind: 'weekday',
    excerpt: 'before my road trip next Tuesday',
    date: null,
    weekday: 'tuesday',
    days: null,
  } as const;

  it('「before my road trip next Tuesday」→ 紧急度高、工单优先级高，写截止日期与原文', () => {
    const decision = decide({ deadline: nextTuesday });
    expect(decision).toMatchObject({
      urgency: 'high',
      dueDate: '2026-09-15',
      dueExcerpt: 'before my road trip next Tuesday',
      handoff: null,
    });
    expect(decision.risk.priority).toBe('high');
  });

  it('只写「urgent」没有日期 → 紧急度中、优先级普通', () => {
    const decision = decide(
      { deadline: { ...nextTuesday, kind: 'urgent_no_date', excerpt: 'urgent', weekday: null } },
      { body: 'This is urgent, where is it?' },
    );
    expect(decision).toMatchObject({ urgency: 'medium', dueDate: null, dueExcerpt: 'urgent' });
    expect(decision.risk.priority).toBe('normal');
  });

  it('写明的期限在 7 天以外 → 紧急度中、优先级普通；没写期限 → 低', () => {
    const decision = decide(
      { deadline: { ...nextTuesday, kind: 'date', excerpt: 'by October 1st', date: '2026-10-01' } },
      { body: 'I need it by October 1st.' },
    );
    expect(decision).toMatchObject({ urgency: 'medium', dueDate: '2026-10-01' });
    expect(decision.risk.priority).toBe('normal');
    expect(decide()).toMatchObject({ urgency: 'low', dueDate: null, dueExcerpt: null });
  });

  it('7 个自然日是界：第 7 天高、第 8 天中', () => {
    const due = (date: string) =>
      decide(
        { deadline: { ...nextTuesday, kind: 'date', excerpt: 'I need it by then', date } },
        { body: 'I need it by then.' },
      ).urgency;
    expect(due('2026-09-17')).toBe('high');
    expect(due('2026-09-18')).toBe('medium');
  });

  it('期限的片段在来信里对不上：不作紧急度的依据', () => {
    const decision = decide({ deadline: { ...nextTuesday, excerpt: 'I must have it by Tuesday' } });
    expect(decision).toMatchObject({ urgency: 'low', dueDate: null, dueExcerpt: null });
    expect(decision.risk.priority).toBe('normal');
  });

  it('情绪不影响优先级', () => {
    expect(decide({ sentiment: 'negative' }).risk.priority).toBe('normal');
  });

  it('相对日期按来信到达时刻与店铺时区换算：北京时间已是星期五，店铺那边还是星期四', () => {
    // 北京时间 09-11 08:00 = 美国东部 09-10 20:00（星期四）：「tomorrow」是 09-11，「Friday」也是 09-11
    const receivedAt = new Date('2026-09-11T00:00:00Z');
    const mail = { receivedAt, body: 'I need it by Friday. Tomorrow at the latest.' };
    const friday = { ...nextTuesday, excerpt: 'by Friday', weekday: 'friday' } as const;
    const tomorrow = {
      ...nextTuesday,
      kind: 'in_days',
      excerpt: 'Tomorrow',
      weekday: null,
      days: 1,
    } as const;
    expect(decide({ deadline: friday }, mail).dueDate).toBe('2026-09-11');
    expect(decide({ deadline: tomorrow }, mail).dueDate).toBe('2026-09-11');
    // 同一时刻按北京时间算会差一天
    expect(decide({ deadline: friday }, { ...mail, timeZone: 'Asia/Shanghai' }).dueDate).toBe(
      '2026-09-18',
    );
  });

  it('星期几取来信之后的第一个；来信当天的星期几取下一周；早于来信的日期不作依据', () => {
    const on = (weekday: 'thursday' | 'friday' | 'wednesday') =>
      dueDateOf({ kind: 'weekday', excerpt: '', date: null, weekday, days: null }, '2026-09-10');
    expect(on('friday')).toBe('2026-09-11');
    expect(on('wednesday')).toBe('2026-09-16');
    expect(on('thursday')).toBe('2026-09-17');
    expect(
      dueDateOf(
        { kind: 'date', excerpt: '', date: '2026-09-05', weekday: null, days: null },
        '2026-09-10',
      ),
    ).toBeNull();
  });
});

describe('风险信号：代码与模型取并集，片段核对', () => {
  it('关键词与模型都命中 → 一条，来源为两者，片段用关键词的', () => {
    const body = 'If you do not answer I will leave a negative review.';
    const decision = decide(
      {
        riskSignals: [
          { signal: 'platform_risk', topic: '差评威胁', excerpt: 'leave a negative review' },
        ],
      },
      { body },
    );
    expect(decision.risk.hits).toHaveLength(1);
    expect(decision.risk.hits[0]).toMatchObject({ code: 'platform_risk', source: 'both' });
    expect(decision.handoff).toEqual({ reason: 'risk_signal', note: null });
    expect(decision.risk.priority).toBe('urgent');
  });

  it('只有模型命中（要求真人）→ 转人工，带来信里的原文，来源为模型', () => {
    const decision = decide(
      {
        riskSignals: [
          { signal: 'human_requested', topic: null, excerpt: 'somebody who can actually think' },
        ],
      },
      { body: 'Let me talk to somebody who can actually think.' },
    );
    expect(decision.risk.hits).toEqual([
      { code: 'human_requested', excerpt: 'somebody who can actually think', source: 'model' },
    ]);
    expect(decision.handoff?.reason).toBe('risk_signal');
    expect(decision.risk.priority).toBe('high');
  });

  it('片段在来信里对不上：仍按命中转人工，不带编出来的原文', () => {
    const decision = decide({
      riskSignals: [{ signal: 'human_requested', topic: null, excerpt: 'get me your manager' }],
    });
    expect(decision.risk.hits).toEqual([{ code: 'human_requested', excerpt: '', source: 'model' }]);
    expect(decision.handoff?.reason).toBe('risk_signal');
  });

  it('模型重复报同一个信号：只留一条，片段对得上的优先', () => {
    const decision = decide({
      riskSignals: [
        { signal: 'human_requested', topic: null, excerpt: 'not in the letter' },
        { signal: 'human_requested', topic: null, excerpt: 'Is the package lost' },
      ],
    });
    expect(decision.risk.hits).toEqual([
      { code: 'human_requested', excerpt: 'Is the package lost', source: 'model' },
    ]);
  });

  it('重复联系 1 次的升一级在并集之上：模型判的高 → 紧急；没有信号时普通 → 高', () => {
    const human = {
      riskSignals: [{ signal: 'human_requested', topic: null, excerpt: '' }],
    } satisfies Partial<TriageOutput>;
    expect(decide(human, {}, { repeatContactCount: 1 }).risk.priority).toBe('urgent');
    expect(decide({}, {}, { repeatContactCount: 1 }).risk.priority).toBe('high');
  });
});

describe('语言（规格 4.1 ③b、R-LG-02）', () => {
  it('检测库把握高的为准，与模型不一致记代码改判', () => {
    const decision = decide({ language: 'es' });
    expect(decision.language).toBe('en');
    expect(decision.overrides).toEqual(['language']);
  });

  it('检测库没把握时用模型的；模型判出英西以外的 → 按无法处理的内容转人工', () => {
    const unsure = { language: 'es', confident: false };
    expect(decide({ language: 'es' }, {}, {}, unsure)).toMatchObject({
      language: 'es',
      overrides: [],
      handoff: null,
    });
    const french = decide({ language: 'fr' }, {}, {}, unsure);
    expect(french.handoff?.reason).toBe('risk_signal');
    expect(french.risk.hits).toEqual([
      {
        code: 'unprocessable',
        excerpt: '',
        source: 'model',
        detail: 'unsupported_language',
        language: 'fr',
      },
    ]);
  });
});

describe('一致性系数（R-SD-05，规格 4.1 ③b；Testing「AI 流水线」）', () => {
  it('意图判断与关键词规则冲突 × 0.8：带意图标注的词命中，主意图与次意图都不是它', () => {
    const mail = { body: 'I want a refund.' };
    expect(decide({ primaryIntent: 'order_status' }, mail)).toMatchObject({
      conflict: true,
      consistency: 0.8,
    });
    // 主意图或次意图就是它：不算冲突
    expect(decide({ primaryIntent: 'return_refund' }, mail).consistency).toBe(1);
    expect(
      decide({ primaryIntent: 'order_status', secondaryIntent: 'return_refund' }, mail).consistency,
    ).toBe(1);
  });

  it('模型给「不确定」× 0.8；两种都有 × 0.64', () => {
    expect(decide({ certainty: 'uncertain' })).toMatchObject({ certain: false, consistency: 0.8 });
    expect(
      decide(
        { primaryIntent: 'order_status', certainty: 'uncertain' },
        { body: 'I want a refund.' },
      ).consistency,
    ).toBe(0.64);
    expect(decide().consistency).toBe(1);
  });
});

describe('转人工的原因（R-AI-03、AC-AI-30、50）', () => {
  it('AC-AI-30：亚马逊的评价与反馈 → 意图规则为转人工；Shopify 与直邮的不因意图规则转人工', () => {
    const feedback = { primaryIntent: 'review_feedback' } as const;
    expect(decide(feedback).handoff).toEqual({
      reason: 'intent_rule',
      note: '评价与反馈（亚马逊）',
    });
    expect(decide(feedback, { channel: 'shopify' }).handoff).toBeNull();
    expect(decide(feedback, { channel: 'email' }).handoff).toBeNull();
  });

  it('AC-AI-50：主意图修改订单、次意图评价与反馈（亚马逊）→ 整封转人工', () => {
    const both = { primaryIntent: 'order_change', secondaryIntent: 'review_feedback' } as const;
    expect(decide(both).handoff).toEqual({ reason: 'intent_rule', note: '评价与反馈（亚马逊）' });
    expect(decide(both, { channel: 'shopify' }).handoff).toBeNull();
  });

  it('12 个意图都不适用 → 无法识别意图；不确定但有主意图的不因此转人工', () => {
    expect(decide({ primaryIntent: 'none', secondaryIntent: 'review_feedback' })).toMatchObject({
      intent: null,
      secondaryIntent: null,
      handoff: { reason: 'intent_unknown', note: null },
    });
    expect(decide({ certainty: 'uncertain' }).handoff).toBeNull();
  });

  it('风险信号在最前：同时是亚马逊评价与反馈的写风险信号', () => {
    expect(
      decide({
        primaryIntent: 'review_feedback',
        riskSignals: [{ signal: 'human_requested', topic: null, excerpt: '' }],
      }).handoff?.reason,
    ).toBe('risk_signal');
  });

  it('次意图与主意图相同的不算次意图；意图片段对不上的不带', () => {
    expect(
      decide({
        primaryExcerpt: 'Is the package lost?',
        secondaryIntent: 'not_received',
        secondaryExcerpt: 'Is the package lost?',
      }),
    ).toMatchObject({ intentExcerpt: 'Is the package lost?', secondaryIntent: null });
    expect(decide({ primaryExcerpt: 'My parcel is gone' }).intentExcerpt).toBeNull();
  });
});

describe('缺少的事实', () => {
  it('片段对不上的保留类型、不带片段；补充材料去重', () => {
    expect(
      decide(
        {
          missingFacts: [
            { type: 'order_number', excerpt: '113-2233445-6677889' },
            { type: 'tracking_number', excerpt: '1Z 999' },
          ],
          customerMaterials: ['photo', 'photo'],
        },
        { body: 'My order is 113-2233445-6677889.' },
      ),
    ).toMatchObject({
      missingFacts: [
        { type: 'order_number', excerpt: '113-2233445-6677889' },
        { type: 'tracking_number', excerpt: null },
      ],
      customerMaterials: ['photo'],
    });
  });
});

describe('物流改判（AC-AI-33、PRD 7.3、E-33）', () => {
  const asOf = '2026-09-10T08:00:00Z';
  const parcel = (lastAt: string | null, deliveredAt: string | null = null) =>
    ({
      number: '1Z0001',
      carrier: 'UPS',
      state: 'available',
      queriedAt: asOf,
      stage: null,
      deliveredAt,
      events: lastAt
        ? [{ id: 'e1', at: lastAt, description: '', location: null, stage: null }]
        : [],
      carrierEstimate: null,
    }) as const;
  const facts = (
    tracking: LogisticsFacts['tracking'],
    expected: { platform?: string; carrier?: string } = {},
  ): LogisticsFacts => ({
    asOf,
    tracking,
    expectedDelivery: {
      platform: expected.platform ? { by: expected.platform } : null,
      carrier: expected.carrier
        ? { number: '1Z0001', from: null, to: expected.carrier }
        : null,
    },
  });
  const orderStatus = (over: Partial<TriageOutput> = {}) =>
    decide({ primaryIntent: 'order_status', ...over });

  it('订单查询、轨迹停滞满 5 天 → 改判为未收到与异常，记「代码改判」', () => {
    const decision = applyLogistics(orderStatus(), facts([parcel('2026-09-05T02:00:00Z')]));
    expect(decision.intent).toBe('not_received');
    expect(decision.overrides).toEqual(['stalled']);
    expect(triageNote(decision)).toBe(
      '未收到与异常 · 中性 · 紧急度低 · 代码改判：物流停滞满 5 天',
    );
  });

  it('不到 5 天（北京时间的业务日）不改判；还没有任何轨迹的不改判', () => {
    expect(applyLogistics(orderStatus(), facts([parcel('2026-09-05T20:00:00Z')]))).toMatchObject({
      intent: 'order_status',
      overrides: [],
      incomplete: false,
    });
    expect(applyLogistics(orderStatus(), facts([parcel(null)])).intent).toBe('order_status');
  });

  it('停滞按来信到达时刻（asOf）算，不按处理时刻', () => {
    // 事实截到 09-10：最后一次轨迹 09-08，处理时哪怕已是 09-20 也不算停滞
    expect(applyLogistics(orderStatus(), facts([parcel('2026-09-08T02:00:00Z')])).intent).toBe(
      'order_status',
    );
  });

  it('超过预计送达还没签收 → 改判（平台承诺优先于承运商预计）', () => {
    const moving = [parcel('2026-09-09T02:00:00Z')];
    expect(
      applyLogistics(orderStatus(), facts(moving, { platform: '2026-09-09T06:00:00Z' })).overrides,
    ).toEqual(['overdue']);
    expect(
      applyLogistics(orderStatus(), facts(moving, { carrier: '2026-09-08T06:00:00Z' })).overrides,
    ).toEqual(['overdue']);
    expect(
      applyLogistics(
        orderStatus(),
        facts(moving, { platform: '2026-09-12T06:00:00Z', carrier: '2026-09-08T06:00:00Z' }),
      ).overrides,
    ).toEqual([]);
  });

  it('显示签收但客户说没收到 → 改判；只是签收了、客户没说没收到不改判', () => {
    const delivered = facts([parcel('2026-09-03T02:00:00Z', '2026-09-03T02:00:00Z')], {
      platform: '2026-09-02T06:00:00Z',
    });
    expect(applyLogistics(orderStatus({ reportsNotReceived: true }), delivered).overrides).toEqual([
      'delivered_not_received',
    ]);
    expect(applyLogistics(orderStatus(), delivered).intent).toBe('order_status');
  });

  it('只单向：主意图为未收到与异常的轨迹正常也不改回，别的意图不改', () => {
    const fine = facts([parcel('2026-09-09T02:00:00Z')]);
    expect(applyLogistics(decide(), fine).intent).toBe('not_received');
    expect(
      applyLogistics(
        decide({ primaryIntent: 'order_change' }),
        facts([parcel('2026-09-01T02:00:00Z')]),
      ).intent,
    ).toBe('order_change');
  });

  it('次意图就是未收到与异常的：改判后不重复写', () => {
    expect(
      applyLogistics(
        orderStatus({ secondaryIntent: 'not_received' }),
        facts([parcel('2026-09-01T02:00:00Z')]),
      ),
    ).toMatchObject({ intent: 'not_received', secondaryIntent: null });
  });

  it('E-33：17TRACK 不可用（或没关联订单、事实取不到）→ 不按停滞改判，按信息不全处理', () => {
    const down = {
      number: '1Z0001',
      carrier: 'UPS',
      state: 'unavailable',
      reason: 'connection_abnormal',
      lastQueriedAt: '2026-09-01T00:00:00Z',
    } as const;
    for (const given of [facts([down], { platform: '2026-09-01T00:00:00Z' }), null]) {
      const decision = applyLogistics(orderStatus(), given);
      expect(decision).toMatchObject({ intent: 'order_status', overrides: [], incomplete: true });
      expect(triageNote(decision)).toBe(
        '订单查询 · 中性 · 紧急度低 · 物流轨迹取不到，信息不全',
      );
    }
  });

  it('几个单号：有一个停滞就改判；取到的都正常、另一个取不到 → 信息不全', () => {
    const querying = { number: '1Z0002', carrier: null, state: 'querying' } as const;
    expect(
      applyLogistics(
        orderStatus(),
        facts([querying, parcel('2026-09-01T02:00:00Z')]),
      ).overrides,
    ).toEqual(['stalled']);
    expect(
      applyLogistics(orderStatus(), facts([querying, parcel('2026-09-09T02:00:00Z')])),
    ).toMatchObject({ intent: 'order_status', incomplete: true });
  });
});

describe('输出模式（封闭枚举）', () => {
  it('类别一律封闭枚举：自己编的意图、情绪、信号、缺少的事实都校验不过', () => {
    const parse = (over: Record<string, unknown>) =>
      triageSchemaV1.schema.safeParse({ ...output(), ...over }).success;
    expect(parse({})).toBe(true);
    expect(parse({ primaryIntent: '催单' })).toBe(false);
    expect(parse({ sentiment: 'furious' })).toBe(false);
    expect(parse({ riskSignals: [{ signal: 'vip', topic: null, excerpt: '' }] })).toBe(false);
    expect(
      parse({ riskSignals: [{ signal: 'platform_risk', topic: '媒体曝光', excerpt: '' }] }),
    ).toBe(false);
    expect(parse({ missingFacts: [{ type: 'birthday', excerpt: '' }] })).toBe(false);
    expect(parse({ customerMaterials: ['audio'] })).toBe(false);
    expect(parse({ deadline: { ...output().deadline, kind: 'soon' } })).toBe(false);
  });
});
