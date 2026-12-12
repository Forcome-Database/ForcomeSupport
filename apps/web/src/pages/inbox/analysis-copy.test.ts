import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ANALYSIS, ROW, SEND_REASON } from './analysis-copy';
import {
  EMILY_CORRECTED,
  MATEO_ANALYSIS,
  OLIVIA_ANALYSIS,
  SARAH_ANALYSIS,
} from './analysis-fixtures';
import {
  analysisCollapsed,
  analysisMeta,
  intentValue,
  languageValue,
  riskValues,
  secondaryValue,
  urgencyValue,
} from './analysis-words';

/*
 * 「✦ AI 分析」卡、I26 ③ 改意图下拉与队列行的文案与原型逐字一致（CLAUDE.md「文案逐字照原型」；合并期待办 18）：直接读原型生成物
 * Main（P01，卡展开）、TicketEmail（P02）与 TicketEscalated（P03，卡折叠）、StatesInboxAI（I26 ③）、StatesInbox（I4 ①）。
 * 用示例数据算出的写法（analysis-words.ts）也按原型核对。原型没画的几句（「不确定」、转人工的其余原因）不在这里核对。
 */

const read = (path: string) =>
  readFileSync(new URL(`../../../../../${path}`, import.meta.url), 'utf8');
const MAIN = read('design/Main.dc.html');
const EMAIL = read('design/TicketEmail.dc.html');
const ESCALATED = read('design/TicketEscalated.dc.html');
const STATES_INBOX = read('design/StatesInbox.dc.html');
const STATES_INBOX_AI = read('design/StatesInboxAI.dc.html');
const DATA = read('design/spec/data.py');

/** 原型里有这段界面文字，且是一个元素的完整文本（或紧跟在图标之后） */
function expectText(html: string, text: string) {
  expect(text, '要核对的文案为空').toBeTruthy();
  expect(html.includes(`>${text}<`), `原型里没有「${text}」`).toBe(true);
}

describe('P01 右栏 · ✦ AI 分析（Main，展开）', () => {
  it('标题、标题右侧与各行的标签', () => {
    expectText(MAIN, ANALYSIS.title);
    expectText(MAIN, analysisMeta(SARAH_ANALYSIS));
    for (const label of Object.values(ANALYSIS.rows)) expectText(MAIN, label);
  });

  it('意图「未收到与异常」带「改」与原文；次意图「无」；情绪 · 语言「负面 · 英语」', () => {
    const intent = intentValue(SARAH_ANALYSIS);
    expectText(MAIN, intent.text);
    expectText(MAIN, ANALYSIS.change);
    expectText(MAIN, intent.sub!);
    expectText(MAIN, secondaryValue(SARAH_ANALYSIS).text);
    expectText(MAIN, '负面');
    expectText(MAIN, languageValue(SARAH_ANALYSIS)!);
  });

  it('风险信号「未命中 · 关键词规则与模型」；紧急度「高 · 09-15（周二）前」与原文', () => {
    const [risk] = riskValues(SARAH_ANALYSIS);
    expect(MAIN).toContain(
      `>${risk!.text}<span style="font-weight: 400; color: #656e82;">${risk!.suffix}</span>`,
    );
    const urgency = urgencyValue(SARAH_ANALYSIS);
    expectText(MAIN, urgency.text);
    expectText(MAIN, urgency.sub!);
  });

  it('分隔线下「发送方式 · …」', () => {
    expectText(MAIN, ANALYSIS.sendMode('待审草稿'));
  });
});

describe('P02、P03 右栏 · ✦ AI 分析默认折叠（TicketEmail、TicketEscalated）', () => {
  it('标题行的摘要', () => {
    expectText(EMAIL, analysisCollapsed(OLIVIA_ANALYSIS));
    expectText(ESCALATED, analysisCollapsed(MATEO_ANALYSIS));
  });

  it('P03 展开后的写法照示例数据（data.AI_ANALYSIS）：次意图带原文、风险信号与原文及来源、「发送方式 · 转人工」与原因（含预先起草的参考草稿，第 21 张）', () => {
    expect(DATA).toContain(`'secondary': '${secondaryValue(MATEO_ANALYSIS).text}'`);
    const [risk] = riskValues(MATEO_ANALYSIS);
    expect(DATA).toContain(
      `'risk': ('${risk!.text}', 'dejar una reseña negativa', '关键词规则与模型 · 11:15')`,
    );
    expect(risk!.sub).toBe('「dejar una reseña negativa」· 关键词规则与模型 · 11:15');
    expect(DATA).toContain(
      `'send': ('${ANALYSIS.handoff}', '${SEND_REASON.risk('平台风险', true)}')`,
    );
  });
});

describe('I26 ③ 改意图（StatesInboxAI）', () => {
  it('下拉的表头与「模型判定」；改过之后的「李婷 09:58 改 · 原判 购买咨询」与标题右侧「09-10 11:49 · 依据来信」', () => {
    expectText(STATES_INBOX_AI, ANALYSIS.menuTitle);
    expectText(STATES_INBOX_AI, ANALYSIS.modelPick);
    expectText(STATES_INBOX_AI, intentValue(EMILY_CORRECTED).note!);
    expectText(STATES_INBOX_AI, analysisMeta(EMILY_CORRECTED));
  });
});

describe('队列行第三行（Main、StatesInbox I4 ①）', () => {
  it('「负面」「AI 未处理」「分诊中 · 16:25 重试」', () => {
    expectText(MAIN, ROW.negative);
    expectText(STATES_INBOX, ROW.aiUnprocessed);
    expectText(STATES_INBOX, ROW.retrying('16:25'));
  });
});
