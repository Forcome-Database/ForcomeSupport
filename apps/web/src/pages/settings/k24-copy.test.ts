import { readFileSync } from 'node:fs';
import {
  ALL_PLATFORMS_LABEL,
  ALL_STORES_LABEL,
  replyLanguageChineseNames,
  templateMessages,
  templatePurposeLabels,
  templateVariables,
} from '@forcome/contracts';
import { describe, expect, it } from 'vitest';
import { pages } from '@/lib/pages';
import { CREATE, DRAWER, FOOTNOTE, PAGE_DESCRIPTION, PAGE_TITLE, TABLE } from './k24-copy';

/*
 * 设置 · 模板（K24）的界面文案与原型 StatesAdmin K24 逐字一致（CLAUDE.md「文案逐字照原型」，合并期待办 12）。
 * 画面文字不带 PRD 规则号（docs/agents/prototype.md）：表下注与报错去掉「（R-SL-05）」「（R-SD-06）」后核对。
 * 原型没画的（保存结果、离开确认、空表、P18 点进来的店铺筛选）不在这里核对。
 */

const STATES_ADMIN = readFileSync(
  new URL('../../../../../design/StatesAdmin.dc.html', import.meta.url),
  'utf8',
);
const WITHOUT_RULE_CODES = STATES_ADMIN.replace(/（R-[A-Z]{2}-\d{2}）/g, '');

function expectText(html: string, text: string) {
  expect(text, '要核对的文案为空').toBeTruthy();
  expect(html.includes(`>${text}<`), `原型里没有「${text}」`).toBe(true);
}

describe('K24 模板页', () => {
  it('页头、「新建模板」、菜单项名', () => {
    expectText(STATES_ADMIN, PAGE_TITLE);
    expectText(STATES_ADMIN, PAGE_DESCRIPTION);
    expect(STATES_ADMIN.includes(CREATE)).toBe(true);
    expectText(STATES_ADMIN, pages.settingsTemplates.label);
  });

  it('表头、行尾「编辑」与各列的写法（用途、语言、渠道、适用店铺）', () => {
    for (const column of Object.values(TABLE.columns)) expectText(STATES_ADMIN, column);
    expectText(STATES_ADMIN, TABLE.edit);
    for (const label of Object.values(templatePurposeLabels)) expectText(STATES_ADMIN, label);
    for (const label of Object.values(replyLanguageChineseNames)) expectText(STATES_ADMIN, label);
    expectText(STATES_ADMIN, ALL_PLATFORMS_LABEL);
    expectText(STATES_ADMIN, ALL_STORES_LABEL);
    expectText(STATES_ADMIN, 'Forcome Direct、forcome.mx');
  });

  it('表下注（去掉规则号）', () => {
    expect(STATES_ADMIN.includes(FOOTNOTE)).toBe(false);
    expectText(WITHOUT_RULE_CODES, FOOTNOTE);
  });

  it('抽屉：标题、说明、字段名、插入变量与插入链接、置灰的悬停与说明、按钮', () => {
    expectText(STATES_ADMIN, DRAWER.editTitle('进展回复 · 英语'));
    expectText(STATES_ADMIN, DRAWER.description);
    for (const label of Object.values(DRAWER.labels)) expectText(STATES_ADMIN, label);
    expectText(STATES_ADMIN, DRAWER.variables);
    for (const variable of templateVariables) expectText(STATES_ADMIN, variable);
    expect(STATES_ADMIN.includes(`${DRAWER.insertLink}</div>`)).toBe(true);
    expect(STATES_ADMIN.includes(`title="${DRAWER.plainTextReason}"`)).toBe(true);
    expectText(STATES_ADMIN, DRAWER.plainTextNote);
    expectText(STATES_ADMIN, DRAWER.cancel);
    expectText(STATES_ADMIN, DRAWER.save);
  });

  it('保存检查的报错「进展回复不得含具体时刻：「by Friday」」（去掉规则号）', () => {
    expect(WITHOUT_RULE_CODES.includes(`${templateMessages.progressTime('by Friday')}<`)).toBe(
      true,
    );
  });
});
