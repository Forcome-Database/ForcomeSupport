import type { RiskSignalSettings } from '@forcome/contracts';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RISK, RISK_CONFIRM, RULE_TABS } from './p19-copy';
import { parseThreshold, riskChangeLines, riskFormOf, riskUpdateOf } from './risk-signal-edits';

const STATES_ADMIN = readFileSync(
  new URL('../../../../../design/StatesAdmin.dc.html', import.meta.url),
  'utf8',
);

const SETTINGS: RiskSignalSettings = {
  version: 3,
  now: '2026-10-12T01:00:00.000Z',
  highValueThresholdUsd: 300,
  highValueAmounts30d: [386, 350, 120, 0],
  signals: [
    {
      code: 'safety_incident',
      priority: 'urgent',
      locked: true,
      enabled: true,
      predraft: null,
      keywords: [],
      handoffs30d: null,
    },
    {
      code: 'platform_risk',
      priority: 'urgent',
      locked: true,
      enabled: true,
      predraft: true,
      keywords: [],
      handoffs30d: null,
    },
    {
      code: 'injection_suspected',
      priority: 'high',
      locked: true,
      enabled: true,
      predraft: null,
      keywords: [],
      handoffs30d: null,
    },
    {
      code: 'repeat_contact',
      priority: 'urgent',
      locked: false,
      enabled: true,
      predraft: true,
      keywords: null,
      handoffs30d: 23,
    },
    {
      code: 'high_value',
      priority: 'high',
      locked: false,
      enabled: true,
      predraft: false,
      keywords: null,
      handoffs30d: 14,
    },
    {
      code: 'human_requested',
      priority: 'high',
      locked: true,
      enabled: true,
      predraft: true,
      keywords: [],
      handoffs30d: null,
    },
    {
      code: 'unprocessable_content',
      priority: 'normal',
      locked: true,
      enabled: true,
      predraft: null,
      keywords: null,
      handoffs30d: null,
    },
  ],
};

describe('K15 的编辑', () => {
  it('读到的 → 表单；没改时没有修改项；改了按 K15 的顺序写「字段：前 → 后」', () => {
    const saved = riskFormOf(SETTINGS);
    expect(saved).toEqual({
      repeatContactEnabled: true,
      highValueEnabled: true,
      highValueThresholdUsd: 300,
      predraft: {
        platform_risk: true,
        repeat_contact: true,
        high_value: false,
        human_requested: true,
      },
    });
    expect(riskChangeLines(saved, saved)).toEqual([]);
    const form = {
      ...saved,
      highValueEnabled: false,
      highValueThresholdUsd: 400,
      predraft: { ...saved.predraft, human_requested: false, platform_risk: false },
    };
    expect(riskChangeLines(saved, form)).toEqual([
      '平台风险 · 命中后预先起草：开 → 关',
      '高价值：开 → 关',
      '高价值阈值：$300 → $400',
      '要求真人 · 命中后预先起草：开 → 关',
    ]);
    expect(riskUpdateOf(form, SETTINGS.version)).toEqual({ version: 3, ...form });
  });

  it('阈值：1–100000 的整数', () => {
    expect(['300', ' 450 ', '0', '100001', '12.5', '', 'abc'].map(parseThreshold)).toEqual([
      300,
      450,
      null,
      null,
      null,
      null,
      null,
    ]);
  });

  it('二次确认：关闭影响、改阈值按近 30 天的金额数出约多或约少几封', () => {
    expect(RISK_CONFIRM.closeRepeat.body(23)).toBe(
      '关闭后，重复联系 2 次的来信不再转人工，可能自动发送；近 30 天约少转人工 23 封。修改记入审计日志，保存后生效。',
    );
    const { threshold } = RISK_CONFIRM;
    expect(threshold.body(360, SETTINGS.highValueAmounts30d, 300)).toBe(
      '高价值阈值改为 $360，近 30 天约少转人工 1 封。超过 $300 的审批项仍一律走主管审批，不随这里变。修改记入审计日志，保存后生效。',
    );
    expect(threshold.body(100, SETTINGS.highValueAmounts30d, 300)).toContain(
      '近 30 天约多转人工 1 封',
    );
    expect(threshold.body(320, SETTINGS.highValueAmounts30d, 300)).toContain(
      '近 30 天转人工的来信数不变',
    );
  });
});

describe('K15 文案与原型 StatesAdmin K15 逐字一致', () => {
  const expectText = (text: string) =>
    expect(STATES_ADMIN.includes(`>${text}<`), `原型里没有「${text}」`).toBe(true);

  it('页签、说明、图例、开关两侧的字与关闭影响', () => {
    for (const tab of RULE_TABS) expectText(tab.label);
    expectText(RISK.count(7));
    expectText(RISK.legendLocked);
    expectText(RISK.legendConfirm);
    for (const text of Object.values(RISK.descriptions)) {
      if (text !== RISK.descriptions.high_value) expectText(text);
    }
    expectText(RISK.highValueBefore);
    expectText(RISK.highValueAfter);
    expectText(RISK.offImpact(23));
    expectText(RISK.offImpact(14));
    expectText(RISK.keywords(18));
    expectText(RISK.judging);
    expectText(RISK.readOnly);
    expectText(RISK.predraft);
    expectText(RISK.noDraft);
    expectText(RISK.locked);
  });

  it('关闭「高价值」的二次确认照补充小样', () => {
    expectText(RISK_CONFIRM.closeHighValue.title);
    expectText(RISK_CONFIRM.closeHighValue.body(300, 14));
    expectText(RISK_CONFIRM.cancel);
    expectText(RISK_CONFIRM.closeHighValue.confirm);
  });
});
