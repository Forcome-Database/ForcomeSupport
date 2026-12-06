import { readFileSync } from 'node:fs';
import {
  ACTION_MAPPING_DEFAULTS,
  ACTION_UNSUPPORTED_REASON,
  actionExecutorLabel,
  actionPlatforms,
  actionRiskLevelLabels,
  unifiedActionLabels,
  unifiedActions,
} from '@forcome/contracts';
import { describe, expect, it } from 'vitest';
import { pages } from '@/lib/pages';
import { CELL_MENU, EXPLAIN, PAGE_DESCRIPTION, PAGE_TITLE, SAVE_BAR, TABLE } from './p22-copy';

/* P22 的文案与原型画板 SettingsActions、StatesAdmin K7 小样逐字一致（CLAUDE.md「文案逐字照原型」） */

const read = (name: string) =>
  readFileSync(new URL(`../../../../../design/${name}.dc.html`, import.meta.url), 'utf8');
const SETTINGS_ACTIONS = read('SettingsActions');
const STATES_ADMIN = read('StatesAdmin');

function expectIn(html: string, board: string, text: string) {
  expect(text, '要核对的文案为空').toBeTruthy();
  expect(html.includes(`>${text}<`), `${board} 里没有「${text}」`).toBe(true);
}
const expectText = (text: string) => expectIn(SETTINGS_ACTIONS, 'SettingsActions', text);

describe('P22 动作映射（原型 SettingsActions）', () => {
  it('页头、菜单项名与说明卡四项', () => {
    expectText(PAGE_TITLE);
    expectText(pages.settingsActions.label);
    expectText(PAGE_DESCRIPTION);
    for (const item of Object.values(EXPLAIN)) {
      expectText(item.title);
      expectText(item.description);
    }
    expectText(EXPLAIN.unsupported.hint);
  });

  it('表头一行与五列', () => {
    expectText(TABLE.label);
    expectText(TABLE.count);
    expectText(TABLE.yicang);
    for (const column of Object.values(TABLE.columns)) expectText(column);
  });

  it('十行：统一动作、风险等级、两类店铺的默认执行方式与「执行方式」列', () => {
    for (const action of unifiedActions) {
      expectText(unifiedActionLabels[action]);
      const defaults = ACTION_MAPPING_DEFAULTS[action];
      expectText(defaults.execution);
      for (const platform of actionPlatforms) {
        const executor = defaults[platform];
        if (executor === 'unsupported') continue;
        expectText(actionExecutorLabel(action, platform, executor));
      }
    }
    for (const label of Object.values(actionRiskLevelLabels)) expectText(label);
    expectText(TABLE.unsupported);
    expect(SETTINGS_ACTIONS).toContain(`title="${ACTION_UNSUPPORTED_REASON}"`);
  });

  it('吸底保存栏（没有修改时）', () => {
    expectText(SAVE_BAR.clean);
    expectText(SAVE_BAR.note);
  });
});

describe('K7 小样：连接异常标签与改一格的下拉', () => {
  it('「连接异常」、下拉上方写哪一格、下方写选人工操作清单的后果', () => {
    expect(STATES_ADMIN).toContain(`${TABLE.abnormal}</div>`);
    expectIn(STATES_ADMIN, 'StatesAdmin', CELL_MENU.title('退款', '亚马逊店铺'));
    expectIn(STATES_ADMIN, 'StatesAdmin', CELL_MENU.note);
  });
});
