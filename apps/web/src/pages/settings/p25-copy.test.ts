import { readFileSync } from 'node:fs';
import { modelThinkingLabels, modelThinkings, type ModelUseRow } from '@forcome/contracts';
import { describe, expect, it } from 'vitest';
import { applyModelEdit, changeLines, editOf } from './model-edits';
import {
  BANNER,
  CALL_RECORDS,
  DRAWER,
  LEAVE,
  NOTES,
  PAGE_DESCRIPTION,
  PAGE_TITLE,
  SAVE_BAR,
  TABLE,
  thinkingWords,
} from './p25-copy';

/*
 * P25、K28 的界面文案与原型逐字一致（CLAUDE.md「文案逐字照原型」）：直接读原型生成物——画板 SettingsModels、
 * 状态板 StatesAdminAI 的 K28（v2.60 三段思考）、全局状态 GlobalStates（G8）。原型改了而代码没跟上、或反过来，都会失败。
 * 示例数据：摘要 summarize 主模型 10:05 起熔断（5 分钟内超时 6 次，10:35 试探），已切到备用 gemini-3.5-flash，备用实际 gemini-3.6-flash；
 * triage、draft、check 的备用硬规则层 09-08 已过；K28 打开的是草稿 draft。
 * 原型没画的（主备都不可用时的横幅、数值范围报错、K28 二次确认、G7 的套用）不在这里核对，见各自的注释。
 */

const read = (path: string) =>
  readFileSync(new URL(`../../../../../${path}`, import.meta.url), 'utf8');
const P25 = read('design/SettingsModels.dc.html');
const STATES_AI = read('design/StatesAdminAI.dc.html');
const GLOBAL_STATES = read('design/GlobalStates.dc.html');

function expectIn(html: string, text: string | null | undefined) {
  expect(text, '要核对的文案为空').toBeTruthy();
  expect(html.includes(text ?? ''), `原型里没有「${text}」`).toBe(true);
}

/** 原型里有这段界面文字，且是一个元素的完整文本 */
function expectText(html: string, text: string) {
  expectIn(html, `>${text}<`);
}

describe('P25 页头、熔断横幅与表下说明', () => {
  it('页头与「查看调用记录」', () => {
    expectText(P25, PAGE_TITLE);
    expectText(P25, PAGE_DESCRIPTION);
    expectText(P25, CALL_RECORDS);
  });

  it('熔断横幅：标题、说明与「查看失败记录」', () => {
    expectText(P25, BANNER.fallbackTitle('summarize', '10:05', 'gemini-3.5-flash'));
    expectText(P25, BANNER.fallbackDescription('summarize', '5 分钟内超时 6 次', '10:35'));
    expectText(P25, BANNER.failedRecords);
  });

  it('表下三条说明与吸底保存栏', () => {
    expectText(P25, NOTES.timeouts);
    expectText(P25, NOTES.failures);
    expectText(P25, NOTES.intents);
    expectText(P25, SAVE_BAR.clean);
    expectText(P25, SAVE_BAR.note);
    expectText(P25, SAVE_BAR.discard);
    expectText(P25, SAVE_BAR.save);
  });
});

describe('P25 用途表', () => {
  it('小标题、个数、右侧注与列名', () => {
    expectText(P25, TABLE.label);
    expectText(P25, TABLE.count(11));
    expectText(P25, TABLE.note);
    for (const column of Object.values(TABLE.columns)) expectText(P25, column);
  });

  it('单元格的写法：时限、失败率、成本、思考与「界面固定关」、编辑', () => {
    expectText(P25, TABLE.seconds(120));
    expectText(P25, TABLE.percent(0.081));
    expectText(P25, TABLE.percent(0));
    expectText(P25, TABLE.cost('1.84'));
    expectText(P25, thinkingWords('default'));
    expectText(P25, thinkingWords('off'));
    expectText(P25, thinkingWords(null));
    expectText(P25, TABLE.uiFixedOff);
    expectText(P25, TABLE.noFallback);
    expectText(P25, TABLE.edit);
  });

  it('熔断行：主模型旁「熔断」，状态「已切到备用 · 10:05」与「正常」', () => {
    expectText(P25, TABLE.breaker);
    expectText(P25, TABLE.status.fallback('10:05'));
    expectText(P25, TABLE.status.normal);
  });

  it('实际型号：「实际 xxx」与悬停说明（不涉及意图的用途）', () => {
    expectText(P25, TABLE.actual('gemini-3.6-flash'));
    expectIn(
      P25,
      `title="${TABLE.driftTip('10:05', 'gemini-3.6-flash', TABLE.driftEffect.other)}"`,
    );
  });

  it('硬规则层：「硬规则层已过 · 09-08」与悬停说明', () => {
    expectText(P25, TABLE.hardRulePassed('09-08'));
    expectIn(P25, `title="${TABLE.hardRuleTip}"`);
  });
});

describe('K28 模型编辑抽屉（草稿 draft）', () => {
  it('标题、说明、字段名与提示', () => {
    expectText(STATES_AI, DRAWER.title('draft'));
    expectText(STATES_AI, DRAWER.description);
    for (const label of Object.values(DRAWER.labels)) expectText(STATES_AI, label);
    expectText(STATES_AI, DRAWER.fallbackHint);
    expectText(STATES_AI, DRAWER.thinkingHint);
    expectText(STATES_AI, DRAWER.maxOutputTokensHint(8000));
    expectText(STATES_AI, DRAWER.timeoutHint);
    expectText(STATES_AI, DRAWER.promptHint);
    expectText(STATES_AI, DRAWER.intentNote('draft'));
  });

  it('思考三段「模型默认 · 关 · 开」、后缀与按钮', () => {
    for (const value of modelThinkings) expectText(STATES_AI, modelThinkingLabels[value]);
    expectText(STATES_AI, DRAWER.tokens);
    expectText(STATES_AI, DRAWER.seconds);
    expectText(STATES_AI, DRAWER.cancel);
    expectText(STATES_AI, DRAWER.confirm);
  });

  it('确定后进保存栏的修改摘要：字段名同审计，「草稿 draft 思考（后台）：关 → 开」', () => {
    const draft: ModelUseRow = {
      use: 'draft',
      version: 1,
      primaryModel: 'deepseek-v4.1-flash',
      fallbackModel: 'gemini-3.5-flash',
      thinking: 'off',
      maxOutputTokens: 4000,
      timeoutSeconds: 120,
      promptVersion: 'v9',
      schemaVersion: 'v4',
      fallbackHardRule: null,
      drift: { primary: null, fallback: null },
      status: { kind: 'normal' },
      breaker: null,
      last24h: { calls: 86, failureRate: 0.012, costUsd: '1.84' },
    };
    const edits = applyModelEdit(new Map(), draft, {
      ...editOf(draft),
      thinking: 'on',
      maxOutputTokens: 8000,
    });
    expect(changeLines(edits, [draft])).toEqual([
      '草稿 draft 思考（后台）：关 → 开',
      '草稿 draft 输出上限：4,000 → 8,000',
    ]);
    expectText(P25, SAVE_BAR.clean);
  });

  it('离开本页的写法同 G8', () => {
    expectIn(GLOBAL_STATES, LEAVE.page(3).replace('「模型」', '「规则与阈值」'));
  });
});
