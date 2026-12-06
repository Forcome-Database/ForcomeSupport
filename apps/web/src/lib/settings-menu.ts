import { roleNames, type CurrentMember, type Role } from '@forcome/contracts';
import { canOpenPage, pages, type PageDefinition } from './pages';

/*
 * 设置左侧菜单（原型 as_common.SETTINGS_MENU 与 settings_menu()，PRD 4.1）：每项一个独立页面，按原型的顺序；当前角色无权的项
 * 带锁标（点了显示 G2），底部注「带锁的项由〈维护的角色〉维护」。原型 11 项，这里只列已经做出来的页面（协调者 2026-12-05：
 * 渠道与店铺 P18、处理规则 P19、团队与权限 P20；动作映射 P22 由待办 23 加上，合并期待办 07 加模型 P25、系统状态 P26），其余随各自的待办
 * 加进来（待办 61 核对 11 项与原型一致）；合并期待办 12 加模板（K24）。
 */

export interface SettingsMenuItem {
  readonly page: PageDefinition;
  /** 原型的图标名（store、shield、users …），设置菜单按它取图标 */
  readonly icon: 'store' | 'link' | 'shield' | 'users' | 'spark' | 'refresh' | 'file';
  /** 维护这一项的角色（原型 SETTINGS_MENU 的第三列） */
  readonly owner: Role;
}

export const settingsMenu: readonly SettingsMenuItem[] = [
  { page: pages.settingsChannels, icon: 'store', owner: 'admin' },
  { page: pages.settingsActions, icon: 'link', owner: 'admin' },
  { page: pages.settingsRules, icon: 'shield', owner: 'supervisor' },
  { page: pages.settingsTeam, icon: 'users', owner: 'admin' },
  { page: pages.settingsModels, icon: 'spark', owner: 'admin' },
  { page: pages.settingsHealth, icon: 'refresh', owner: 'admin' },
  { page: pages.settingsTemplates, icon: 'file', owner: 'supervisor' },
];

/** 点「设置」落到的页面：菜单里有权限的第一项（客服主管为 P19，不显示 G2）；一项都没有为 null */
export function firstSettingsPage(member: Pick<CurrentMember, 'roles'>): PageDefinition | null {
  return settingsMenu.find((item) => canOpenPage(member, item.page))?.page ?? null;
}

/** 菜单底注里写的维护角色：带锁的项由谁维护（按菜单顺序去重）；没有带锁的项为 null（兼有两种角色时） */
export function lockedOwnerNames(member: Pick<CurrentMember, 'roles'>): string | null {
  const owners = [
    ...new Set(
      settingsMenu.filter((item) => !canOpenPage(member, item.page)).map((item) => item.owner),
    ),
  ];
  return owners.length > 0 ? roleNames(owners) : null;
}
