import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { pages } from '@/lib/pages';
import { linkMessages } from '@forcome/contracts';
import { CHANNEL_CONTENT, PAGE_DESCRIPTION, PAGE_TITLE, RULE_TABS, WHITELIST } from './p19-copy';

/* P19 页头与设置菜单里的页面名与原型画板 SettingsRules 逐字一致（CLAUDE.md「文案逐字照原型」） */

const SETTINGS_RULES = readFileSync(
  new URL('../../../../../design/SettingsRules.dc.html', import.meta.url),
  'utf8',
);

const STATES_ADMIN = readFileSync(
  new URL('../../../../../design/StatesAdmin.dc.html', import.meta.url),
  'utf8',
);

function expectText(text: string, html = SETTINGS_RULES) {
  expect(text, '要核对的文案为空').toBeTruthy();
  expect(html.includes(`>${text}<`), `原型里没有「${text}」`).toBe(true);
}

describe('P19 处理规则（待办 05 的页头框架）', () => {
  it('标题、说明与菜单项名', () => {
    expectText(PAGE_TITLE);
    expectText(PAGE_DESCRIPTION);
    expectText(pages.settingsRules.label);
  });
});

describe('P19 的页签与 K16 渠道内容能力（合并期待办 12）', () => {
  it('五个页签名', () => {
    for (const { label } of RULE_TABS) expectText(label);
  });

  it('渠道表：标题、说明、表头与两行', () => {
    expectText(CHANNEL_CONTENT.title, STATES_ADMIN);
    expectText(CHANNEL_CONTENT.description, STATES_ADMIN);
    for (const column of Object.values(CHANNEL_CONTENT.columns)) expectText(column, STATES_ADMIN);
    for (const row of CHANNEL_CONTENT.rows) {
      for (const text of [row.badge, row.note, row.image, row.link, row.draft]) {
        expectText(text, STATES_ADMIN);
      }
    }
  });

  it('链接白名单：标题、计数说明、添加域名行与两种行内报错', () => {
    expectText(WHITELIST.title, STATES_ADMIN);
    expectText(WHITELIST.count(5), STATES_ADMIN);
    expect(STATES_ADMIN.includes(`${WHITELIST.add}</div>`)).toBe(true);
    expectText(WHITELIST.confirm, STATES_ADMIN);
    expectText(WHITELIST.cancel, STATES_ADMIN);
    expect(STATES_ADMIN.includes(`${linkMessages.domainOnly}<`)).toBe(true);
    expect(STATES_ADMIN.includes(`${linkMessages.duplicate('ups.com')}<`)).toBe(true);
  });
});
