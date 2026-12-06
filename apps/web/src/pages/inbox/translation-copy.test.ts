import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { languageWords } from './letter-translation';
import { LETTER_VIEW_LABELS, TRANSLATION_STAMP } from './translation-copy';

/*
 * 来信卡「并排 / 原文 / 译文」切换与 ✦ 中文译文栏的文案与原型逐字一致（CLAUDE.md「文案逐字照原型」）：
 * 画板 Main（P01，英语来信默认原文）与 TicketEscalated（P03，Mateo Rivas 的西班牙语来信默认并排，「11:15 生成 · 依据西班牙语原文」）。
 */

const read = (path: string) =>
  readFileSync(new URL(`../../../../../${path}`, import.meta.url), 'utf8');
const MAIN = read('design/Main.dc.html');
const ESCALATED = read('design/TicketEscalated.dc.html');

function expectText(html: string, text: string) {
  expect(text, '要核对的文案为空').toBeTruthy();
  expect(html.includes(`>${text}<`), `原型里没有「${text}」`).toBe(true);
}

describe('来信卡的译文切换', () => {
  it('三段「并排 · 原文 · 译文」', () => {
    for (const label of Object.values(LETTER_VIEW_LABELS)) {
      expectText(MAIN, label);
      expectText(ESCALATED, label);
    }
  });

  it('✦ 标注：「中文译文」与「· 11:15 生成 · 依据西班牙语原文」（语言名由浏览器的语言名表给出）', () => {
    expectText(ESCALATED, TRANSLATION_STAMP.label);
    expectText(ESCALATED, `· ${TRANSLATION_STAMP.meta('11:15', languageWords('es'))}`);
  });

  it('语言名：es → 西班牙语，en → 英语；没判出来或认不出为空', () => {
    expect(languageWords('es')).toBe('西班牙语');
    expect(languageWords('en')).toBe('英语');
    expect(languageWords(null)).toBe('');
    expect(languageWords('zz')).toBe('');
  });
});
