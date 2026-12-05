import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { pages } from '@/lib/pages';
import { PAGE_DESCRIPTION, PAGE_TITLE } from './p19-copy';

/* P19 页头与设置菜单里的页面名与原型画板 SettingsRules 逐字一致（CLAUDE.md「文案逐字照原型」） */

const SETTINGS_RULES = readFileSync(
  new URL('../../../../../design/SettingsRules.dc.html', import.meta.url),
  'utf8',
);

function expectText(text: string) {
  expect(text, '要核对的文案为空').toBeTruthy();
  expect(SETTINGS_RULES.includes(`>${text}<`), `原型里没有「${text}」`).toBe(true);
}

describe('P19 处理规则（待办 05 的页头框架）', () => {
  it('标题、说明与菜单项名', () => {
    expectText(PAGE_TITLE);
    expectText(PAGE_DESCRIPTION);
    expectText(pages.settingsRules.label);
  });
});
