import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SCOPE_COPY, SEARCH_COPY } from './topbar-copy';

/*
 * 顶栏店铺范围与全局搜索的文案与原型 G10 ⑥⑦ 逐字一致（CLAUDE.md「文案逐字照原型」）：直接读状态板 GlobalStates 的生成物
 */

const GLOBAL_STATES = readFileSync(
  new URL('../../../../design/GlobalStates.dc.html', import.meta.url),
  'utf8',
);

function expectIn(text: string) {
  expect(text, '要核对的文案为空').toBeTruthy();
  expect(GLOBAL_STATES.includes(text), `原型里没有「${text}」`).toBe(true);
}

describe('G10 ⑥ 顶栏店铺范围', () => {
  it('「店铺：全部店铺」与下拉第一项', () => {
    expectIn(
      `>${SCOPE_COPY.label}：<span style="font-weight: 600; color: #0f1320;">${SCOPE_COPY.all}<`,
    );
    expectIn(`>${SCOPE_COPY.all}<`);
  });
});

describe('G10 ⑦ 全局搜索', () => {
  it('占位文字、组头、「查看全部」与底部说明', () => {
    expectIn(`>${SEARCH_COPY.placeholder}<`);
    expectIn(`>${SEARCH_COPY.groupHead('工单号', 2)}<`);
    expectIn(`>${SEARCH_COPY.viewAll}<`);
    expectIn(`>${SEARCH_COPY.footer}<`);
  });
});
