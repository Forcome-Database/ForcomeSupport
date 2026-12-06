import { Link } from '@tanstack/react-router';
import {
  FileText,
  Link2,
  Lock,
  RefreshCw,
  Shield,
  Sparkles,
  Store,
  Users,
  type LucideIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { useCurrentMember } from '@/lib/current-member';
import { canOpenPage } from '@/lib/pages';
import { lockedOwnerNames, settingsMenu, type SettingsMenuItem } from '@/lib/settings-menu';
import { A11Y, MENU_NOTE, MENU_TITLE } from './p18-copy';

/*
 * 设置页外壳（原型 build_settings.spage() 与 as_common.settings_menu()，PRD 4.1）：
 * 左侧设置菜单（宽 208 的白色浮动面板），每项一个独立页面，点击即切换（导航语义，用链接，同顶栏分段导航，ADR 0007 修订）；
 * 菜单项按原型 SETTINGS_MENU 的顺序，只列已经做出来的页面（lib/settings-menu.ts）；当前角色无权的项灰字、右侧锁标，
 * 点了显示 G2；底部注「带锁的项由〈角色〉维护」（待办 05 换掉第一阶段的「只开放这两项设置」）。
 * 右侧内容区：页头（标题、说明与右侧操作）+ 页面内容，内边距 16 / 24、区块间距 16，超出时滚动；
 * footer 是固定在内容区底部、不随内容滚动的吸底保存栏（原型 spage() 的 bar，P20 起用，K6）。
 */

const ICONS: Record<SettingsMenuItem['icon'], LucideIcon> = {
  store: Store,
  link: Link2,
  shield: Shield,
  users: Users,
  spark: Sparkles,
  refresh: RefreshCw,
  file: FileText,
};

export function SettingsLayout({ children, footer }: { children: ReactNode; footer?: ReactNode }) {
  const member = useCurrentMember();
  const owners = lockedOwnerNames(member);
  return (
    <div className="flex min-h-0 flex-1">
      <nav
        aria-label={A11Y.settingsNav}
        className="mt-2.5 mb-3 ml-3.5 flex w-52 shrink-0 flex-col gap-0.5 overflow-hidden rounded-xl border bg-card px-2.5 py-3.5 shadow-xs"
      >
        <div className="px-2.5 pb-2.5 text-16 font-bold text-foreground">{MENU_TITLE}</div>
        {settingsMenu.map(({ page, icon }) => {
          const Icon = ICONS[icon];
          const allowed = canOpenPage(member, page);
          return (
            <Link
              key={page.path}
              to={page.path}
              data-locked={allowed ? undefined : true}
              className={cn(
                'group flex h-8.5 items-center justify-between gap-2 rounded-sm px-2.5 text-13 font-medium whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-ring data-[status=active]:bg-primary-soft data-[status=active]:font-bold data-[status=active]:text-primary-text',
                allowed ? 'text-ink-2' : 'text-subtle-foreground',
              )}
            >
              <span className="flex items-center gap-2.25">
                <Icon
                  className={cn(
                    'size-4 group-data-[status=active]:text-primary',
                    allowed ? 'text-muted-foreground' : 'text-subtle-foreground',
                  )}
                />
                {page.label}
              </span>
              {!allowed && <Lock className="size-3.25 text-subtle-foreground" />}
            </Link>
          );
        })}
        {owners && (
          <div className="mt-auto border-t p-2.5 text-11 leading-normal text-subtle-foreground">
            {MENU_NOTE(owners)}
          </div>
        )}
      </nav>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 py-4">
          {children}
        </div>
        {footer}
      </div>
    </div>
  );
}

/** 设置页的页头：20 / 700 标题（字距 -0.01em）、13 次要色说明，右侧操作与说明底边对齐 */
export function SettingsHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description: string;
  actions?: ReactNode;
}) {
  return (
    <div className="flex items-end justify-between gap-4">
      <div className="flex flex-col gap-1">
        <h1 className="text-20 font-bold tracking-[-0.01em] text-foreground">{title}</h1>
        <p className="text-13 leading-normal text-muted-foreground">{description}</p>
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </div>
  );
}
