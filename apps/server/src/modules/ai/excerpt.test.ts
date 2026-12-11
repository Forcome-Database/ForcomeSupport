import { describe, expect, it } from 'vitest';
import { locateExcerpt } from './excerpt';

/** 模型给的原文片段在来信里核对（合并期待办 18，协调者把关：规范化空白与大小写后匹配） */
const LETTER = `Is the package lost?
I need it before my road trip
next Tuesday. I’m José — “please” help!`;

describe('核对原文片段', () => {
  it('对得上的返回来信里的写法：大小写、重音、弯引号、换行都不影响', () => {
    expect(locateExcerpt(LETTER, 'is the package lost')).toBe('Is the package lost');
    expect(locateExcerpt(LETTER, 'BEFORE my road trip next   tuesday')).toBe(
      'before my road trip next Tuesday',
    );
    expect(locateExcerpt(LETTER, "I'm Jose - \"please\" help")).toBe('I’m José — “please” help');
  });

  it('首尾加的引号、省略号不算', () => {
    expect(locateExcerpt(LETTER, '"…before my road trip next Tuesday..."')).toBe(
      'before my road trip next Tuesday',
    );
  });

  it('编出来的、改写过的、翻译过的：对不上为 null', () => {
    expect(locateExcerpt(LETTER, 'by next Friday')).toBeNull();
    expect(locateExcerpt(LETTER, 'Is my package lost')).toBeNull();
    expect(locateExcerpt(LETTER, '包裹丢了吗')).toBeNull();
  });

  it('空的、太短的、切在词中间的不算', () => {
    expect(locateExcerpt(LETTER, '')).toBeNull();
    expect(locateExcerpt(LETTER, '…')).toBeNull();
    expect(locateExcerpt(LETTER, 'is')).toBeNull();
    expect(locateExcerpt(LETTER, 'he package los')).toBeNull();
  });
});
