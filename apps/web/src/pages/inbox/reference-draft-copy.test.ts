import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { languageWords } from './letter-translation';
import { REFERENCE_DRAFT } from './reference-draft-copy';
import { TRANSLATION_STAMP } from './translation-copy';

/*
 * 风险工单参考草稿的文案与原型逐字一致（CLAUDE.md「文案逐字照原型」；合并期待办 21）：画板 TicketEscalated（P03 横幅右侧
 * 「查看参考草稿」）与 StatesInboxAI I29 ②（就地展开的只读参考草稿卡）。
 */

const read = (path: string) =>
  readFileSync(new URL(`../../../../../${path}`, import.meta.url), 'utf8');
const ESCALATED = read('design/TicketEscalated.dc.html');
const STATES = read('design/StatesInboxAI.dc.html');

function expectText(html: string, text: string) {
  expect(text, '要核对的文案为空').toBeTruthy();
  expect(html.includes(`>${text}<`), `原型里没有「${text}」`).toBe(true);
}

describe('风险工单的参考草稿', () => {
  it('横幅右侧：收起时「查看参考草稿」（P03），展开后「收起参考草稿」（I29 ②）', () => {
    expectText(ESCALATED, REFERENCE_DRAFT.view);
    expectText(STATES, REFERENCE_DRAFT.hide);
  });

  it('卡头：「风险工单 · 仅供参考」、✦「参考草稿」与「09-10 11:16 生成 · 依据 …」', () => {
    expectText(STATES, REFERENCE_DRAFT.badge);
    // ✦ 由 AiBadge 画在标记前
    expectText(STATES, `✦ ${REFERENCE_DRAFT.ai}`);
    expectText(
      STATES,
      REFERENCE_DRAFT.meta('09-10 11:16', '依据 来信、售后单 S-20260903-0012 与 2 条知识'),
    );
  });

  it('草稿的中文译文栏：「· 11:16 生成 · 依据西班牙语」（来信的译文栏写「依据西班牙语原文」）', () => {
    expectText(STATES, TRANSLATION_STAMP.label);
    expectText(STATES, `· ${TRANSLATION_STAMP.draftMeta('11:16', languageWords('es'))}`);
  });

  it('卡底：「采用到回复框」「收起」与只读说明', () => {
    expectText(STATES, REFERENCE_DRAFT.adopt);
    expectText(STATES, REFERENCE_DRAFT.close);
    expectText(STATES, REFERENCE_DRAFT.footnote);
  });
});
