import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MODEL_CARD, PAGE_DESCRIPTION, PAGE_TITLE, PENDING_CARDS, REFRESH } from './p26-copy';

/*
 * P26 的界面文案与原型逐字一致（CLAUDE.md「文案逐字照原型」）：直接读原型生成物——画板 SettingsHealth。
 * 示例数据：摘要 summarize 10:05 起熔断、已切到 gemini-3.5-flash、10:35 试探；排队等 AI 的来信 1 封、最早 10:17。
 * 本张只核对页头、模型熔断卡与另外三块卡的卡头；三块卡的内容与页底一行由第 60 张实现（占位「本卡由待办 60 实现」不在原型里）。
 * 「备用不可用 · 排队重试」原型与 PRD 都没写，不在这里核对，见 p26-copy.ts 的注释。
 */

const read = (path: string) =>
  readFileSync(new URL(`../../../../../${path}`, import.meta.url), 'utf8');
const P26 = read('design/SettingsHealth.dc.html');

function expectIn(html: string, text: string | null | undefined) {
  expect(text, '要核对的文案为空').toBeTruthy();
  expect(html.includes(text ?? ''), `原型里没有「${text}」`).toBe(true);
}

/** 原型里有这段界面文字，且是一个元素的完整文本 */
function expectText(html: string, text: string) {
  expectIn(html, `>${text}<`);
}

describe('P26 系统状态', () => {
  it('页头、刷新与三块卡的卡头标题', () => {
    expectText(P26, PAGE_TITLE);
    expectText(P26, PAGE_DESCRIPTION);
    expectText(P26, REFRESH);
    for (const title of Object.values(PENDING_CARDS)) expectText(P26, title);
  });

  it('模型熔断卡：卡头、列名、熔断行与「排队等 AI 的来信」', () => {
    expectText(P26, MODEL_CARD.title);
    expectText(P26, MODEL_CARD.sub);
    expectText(P26, MODEL_CARD.toSettings);
    for (const column of Object.values(MODEL_CARD.columns)) expectText(P26, column);
    expectText(P26, MODEL_CARD.normal);
    expectText(P26, MODEL_CARD.open('10:05'));
    expectText(P26, MODEL_CARD.probe(MODEL_CARD.toFallback('gemini-3.5-flash'), '10:35'));
    expectText(P26, MODEL_CARD.backlog(1, '10:17'));
    expectIn(P26, `title="${MODEL_CARD.backlogTip}"`);
  });

  it('备用留空的写法照 PRD（原型本例没有这一行）', () => {
    const prd = read('design/spec/prd_c.md');
    expectIn(prd, `「${MODEL_CARD.noFallback}」`);
  });
});
