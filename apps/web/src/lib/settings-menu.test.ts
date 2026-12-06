import { CALL_RECORDS_PAGE_PATH } from '@forcome/contracts';
import { describe, expect, it } from 'vitest';
import { pages } from './pages';
import { firstSettingsPage, lockedOwnerNames, settingsMenu } from './settings-menu';

describe('设置菜单（原型 SETTINGS_MENU，PRD 4.1）', () => {
  it('按原型的顺序只列已做出来的页面：渠道与店铺 · 动作映射 · 处理规则 · 团队与权限 · 模型 · 系统状态 · 模板', () => {
    expect(settingsMenu.map((item) => item.page.label)).toEqual([
      '渠道与店铺',
      '动作映射',
      '处理规则',
      '团队与权限',
      '模型',
      '系统状态',
      '模板',
    ]);
  });

  it('K26 的地址（contracts 的 callRecordsHref）落在 P26 上', () => {
    expect(CALL_RECORDS_PAGE_PATH).toBe(pages.settingsHealth.path);
  });

  it('点「设置」落到有权限的第一项：管理员 P18，客服主管 P19（不显示 G2）；都不能打开的为 null', () => {
    expect(firstSettingsPage({ roles: ['admin'] })).toBe(pages.settingsChannels);
    expect(firstSettingsPage({ roles: ['supervisor'] })).toBe(pages.settingsRules);
    expect(firstSettingsPage({ roles: ['supervisor', 'admin'] })).toBe(pages.settingsChannels);
    expect(firstSettingsPage({ roles: ['agent'] })).toBeNull();
  });

  it('底注写带锁的项由谁维护：管理员看到「客服主管」，客服主管看到「管理员」，兼两种角色没有锁', () => {
    expect(lockedOwnerNames({ roles: ['admin'] })).toBe('客服主管');
    expect(lockedOwnerNames({ roles: ['supervisor'] })).toBe('管理员');
    expect(lockedOwnerNames({ roles: ['supervisor', 'admin'] })).toBeNull();
  });
});
