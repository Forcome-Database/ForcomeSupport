import type { InboxHandoff } from '@forcome/contracts';
import { describe, expect, it } from 'vitest';
import {
  EMILY_CORRECTED,
  MATEO_ANALYSIS,
  MATEO_HANDOFF,
  OLIVIA_ANALYSIS,
  SARAH_ANALYSIS,
} from './analysis-fixtures';
import {
  analysisCollapsed,
  analysisMeta,
  analysisOpenByDefault,
  intentValue,
  languageValue,
  riskValues,
  secondaryValue,
  sendModeWords,
  urgencyValue,
} from './analysis-words';

/*
 * 「✦ AI 分析」卡的写法（R-AI-02；原型 Main、TicketEmail、TicketEscalated、StatesInboxAI I26 ③ 的示例数据，合并期待办 18）。
 * 文案与原型逐字一致另由 analysis-copy.test.ts 核对。
 */

describe('AI 分析卡的标题行', () => {
  it('展开时写「生成时刻 · 依据」：取到过订单事实的写「依据来信与订单」，只依据来信的写「依据来信」', () => {
    expect(analysisMeta(SARAH_ANALYSIS)).toBe('09-10 16:00 · 依据来信与订单');
    expect(analysisMeta(EMILY_CORRECTED)).toBe('09-10 11:49 · 依据来信');
  });

  it('折叠时写「情绪 · 风险 · 时刻」（P02「中性 · 未命中风险 · 09-11 09:12」、P03「负面 · 平台风险 · 09-10 11:15」）', () => {
    expect(analysisCollapsed(OLIVIA_ANALYSIS)).toBe('中性 · 未命中风险 · 09-11 09:12');
    expect(analysisCollapsed(MATEO_ANALYSIS)).toBe('负面 · 平台风险 · 09-10 11:15');
  });

  it('P01 默认展开；P02（Shopify、邮件）与 P03（转人工）默认折叠', () => {
    expect(analysisOpenByDefault('amazon', 'draft_review')).toBe(true);
    expect(analysisOpenByDefault('amazon', 'awaiting_customer')).toBe(true);
    expect(analysisOpenByDefault('shopify', 'draft_review')).toBe(false);
    expect(analysisOpenByDefault('email', 'draft_review')).toBe(false);
    expect(analysisOpenByDefault('amazon', 'handoff')).toBe(false);
  });
});

describe('AI 分析卡的几行（原型 Main、TicketEscalated 的示例）', () => {
  it('意图带依据的原文；12 个都不适用写「不确定」', () => {
    expect(intentValue(SARAH_ANALYSIS)).toEqual({
      text: '未收到与异常',
      sub: '「Is the package lost?」',
    });
    expect(
      intentValue({ ...SARAH_ANALYSIS, intent: null, modelIntent: null, intentExcerpt: null }),
    ).toEqual({ text: '不确定' });
  });

  it('改过意图（I26 ③）：值是改后的，下一行「李婷 09:58 改 · 原判 购买咨询」，原文照写；不在同一天的带日期', () => {
    expect(intentValue(EMILY_CORRECTED)).toEqual({
      text: '产品咨询',
      note: '李婷 09:58 改 · 原判 购买咨询',
      sub: '「Does the V2 fit a Tesla Model Y 12V socket?」',
    });
    expect(
      intentValue({
        ...EMILY_CORRECTED,
        correction: { by: '李婷', at: '2026-09-11T10:02:00+08:00' },
      }).note,
    ).toBe('李婷 09-11 10:02 改 · 原判 购买咨询');
  });

  it('次意图：没有写灰字「无」；有的写「未收到与异常 ·「lleva más de una semana sin llegar」」', () => {
    expect(secondaryValue(SARAH_ANALYSIS)).toEqual({ text: '无', tone: 'muted' });
    expect(secondaryValue(MATEO_ANALYSIS)).toEqual({
      text: '未收到与异常 ·「lleva más de una semana sin llegar」',
    });
  });

  it('情绪 · 语言的语言半边「· 英语」「· 西班牙语」；没判出语言不写', () => {
    expect(languageValue(SARAH_ANALYSIS)).toBe('· 英语');
    expect(languageValue(MATEO_ANALYSIS)).toBe('· 西班牙语');
    expect(languageValue({ ...SARAH_ANALYSIS, language: null })).toBeNull();
  });

  it('风险信号：没命中「未命中 · 关键词规则与模型」（灰）；命中的写信号与类别，下一行原文、来源与时刻（红）', () => {
    expect(riskValues(SARAH_ANALYSIS)).toEqual([
      { text: '未命中', suffix: ' · 关键词规则与模型', tone: 'muted' },
    ]);
    expect(riskValues(MATEO_ANALYSIS)).toEqual([
      {
        text: '平台风险 · 差评威胁',
        sub: '「dejar una reseña negativa」· 关键词规则与模型 · 11:15',
        tone: 'danger',
      },
    ]);
  });

  it('风险信号由模型判、片段对不上原文的（不显示编出来的原文）：只写来源与时刻；代码按数判的只写时刻', () => {
    expect(
      riskValues({
        ...SARAH_ANALYSIS,
        riskSignals: [
          { code: 'human_requested', excerpt: '', source: 'model' },
          { code: 'high_value', excerpt: '', source: 'code' },
        ],
      }),
    ).toEqual([
      { text: '要求真人', sub: '模型 · 16:00', tone: 'danger' },
      { text: '高价值', sub: '16:00', tone: 'danger' },
    ]);
  });

  it('紧急度：写明期限的「高 · 09-15（周二）前」+ 原文；没写期限「低 · 没写期限」（灰）；只写 urgent 的「中 · 没写期限」+ 原文', () => {
    expect(urgencyValue(SARAH_ANALYSIS)).toEqual({
      text: '高 · 09-15（周二）前',
      sub: '「before my road trip next Tuesday」',
    });
    expect(urgencyValue(OLIVIA_ANALYSIS)).toEqual({ text: '低 · 没写期限', tone: 'muted' });
    expect(urgencyValue({ ...OLIVIA_ANALYSIS, urgency: 'medium', dueExcerpt: 'urgent' })).toEqual({
      text: '中 · 没写期限',
      sub: '「urgent」',
    });
  });
});

describe('发送方式一段（本张只有转人工；N-C4 过渡）', () => {
  const handoff = (patch: Partial<InboxHandoff>): InboxHandoff => ({
    ...MATEO_HANDOFF,
    signals: [],
    ...patch,
  });

  it('不是转人工的不写（待审草稿、自动发送的理由随第 21 张）', () => {
    expect(sendModeWords('draft_review', null)).toBeNull();
    expect(sendModeWords('awaiting_customer', null)).toBeNull();
  });

  it('风险信号：「命中平台风险（硬规则）。」（原型 TicketEscalated 的前半句；参考草稿那半句随第 21 张）', () => {
    expect(sendModeWords('handoff', MATEO_HANDOFF)).toEqual({
      title: '发送方式 · 转人工',
      reason: '命中平台风险（硬规则）。',
    });
  });

  it('意图规则、无法识别意图、AI 已分诊（N-C4 过渡，原因写分诊结果）', () => {
    expect(
      sendModeWords('handoff', handoff({ reason: 'intent_rule', note: '评价与反馈（亚马逊）' }))
        ?.reason,
    ).toBe('「评价与反馈」在亚马逊按意图规则转人工。');
    expect(sendModeWords('handoff', handoff({ reason: 'intent_unknown' }))?.reason).toBe(
      '12 个意图都不适用，按规则转人工。',
    );
    expect(
      sendModeWords(
        'handoff',
        handoff({
          reason: 'triage_result',
          note: '未收到与异常 · 中性 · 紧急度低 · 代码改判：物流停滞满 5 天',
        }),
      )?.reason,
    ).toBe(
      'AI 已分诊（未收到与异常 · 中性 · 紧急度低 · 代码改判：物流停滞满 5 天）；起草接上之前一律转人工。',
    );
  });
});
