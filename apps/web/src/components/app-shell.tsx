import {
  densities,
  densityLabels,
  navSections,
  roleNames,
  type CurrentMember,
  type Density,
} from '@forcome/contracts';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowRight, History, Menu } from 'lucide-react';
import type { ReactNode } from 'react';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuHint,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { avatarText } from '@/lib/avatar';
import { useLiveUpdates } from '@/lib/live-updates';
import { navBadgesQuery, shownBadges } from '@/lib/nav-badges';
import { pages, sectionPaths } from '@/lib/pages';
import { useSendOutcomeToasts } from '@/lib/send-outcome-watch';
import { LOGOUT_PATH, useSaveDensity } from '@/lib/session';
import { useTopbarScope } from '@/lib/topbar-store';
import { Brand } from './brand';
import { ChannelAlertBanner } from './channel-alert-banner';
import { GlobalSearch } from './global-search';
import { NotificationBell } from './notification-bell';
import { StoreScopeSwitcher } from './store-scope-switcher';

/**
 * 登录后的外壳（原型 app() 与 _topbar()，PRD 4.1）：56px 白色顶栏 + 浅灰内容区。
 * 顶栏：品牌标 · 分段导航（按角色，/api/me 的 nav；有数的入口带角标）· 右侧店铺范围（G10 ⑥）、全局搜索（G10 ⑦，Ctrl K）、
 * 密度按钮、站内通知铃铛（G10）、当前成员（头像菜单）。顶栏下方：渠道连接异常时的全站红色横幅（G4，待办 09）。
 * 登录期间连着实时推送（待办 18）：数据变化时对应的页面在后台重新拉取。自己这次提交、还没结果的回复离开页面后出了发送失败、
 * 结果不明、未发出时弹浮层（I5，待办 11，lib/send-outcome-watch.ts）。
 */
export function AppShell({ member, children }: { member: CurrentMember; children: ReactNode }) {
  useLiveUpdates();
  useSendOutcomeToasts(member.id);
  return (
    <div className="flex h-screen flex-col overflow-hidden bg-background">
      <header className="flex h-14 shrink-0 items-center gap-4 border-b bg-card px-4">
        <Brand />
        <SegmentedNav member={member} />
        <div className="ml-auto flex items-center gap-2">
          <StoreScopeSwitcher />
          <GlobalSearch />
          <DensityButton density={member.density} />
          <NotificationBell member={member} />
          <UserMenu member={member} />
        </div>
      </header>
      <ChannelAlertBanner member={member} />
      <main className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</main>
    </div>
  );
}

/**
 * 分段导航（原型 _segnav）：浅灰轨道，当前项白底、描边、主色字。设计规范的组件对照写的是 Tabs / ToggleGroup，
 * 这里有意用 <nav> + 链接：顶栏入口是页面跳转，Tabs / ToggleGroup 会给读屏器错误的 tab / radio 角色（ADR 0007 修订）。
 * 角标（PRD 4.1）：入口名后 11 / 600 主色字、浅主色底、6 圆角的数，为 0 不显示，按顶栏店铺范围算
 */
function SegmentedNav({ member }: { member: CurrentMember }) {
  const items = navSections.filter((section) => member.nav.includes(section.key));
  const { store } = useTopbarScope();
  const badges = shownBadges(useQuery(navBadgesQuery(store)).data);
  return (
    <nav
      aria-label="导航"
      className="flex shrink-0 items-center gap-0.5 rounded-md bg-secondary p-0.75"
    >
      {items.map((section) => (
        <Link
          key={section.key}
          to={sectionPaths[section.key]}
          // 当前项由 Link 标上 data-status="active" 与 aria-current="page"（地址以该入口的路径开头即算当前）
          className="flex items-center gap-1.5 rounded-md px-3 py-1.25 text-13 font-medium whitespace-nowrap text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring data-[status=active]:border data-[status=active]:border-border data-[status=active]:bg-card data-[status=active]:py-1 data-[status=active]:font-semibold data-[status=active]:text-primary-text data-[status=active]:shadow-xs"
        >
          {section.label}
          {badges[section.key] !== undefined && (
            <span
              data-testid={`nav-badge-${section.key}`}
              className="rounded-sm bg-primary-soft px-1.25 text-11 leading-4 font-semibold text-primary-text"
            >
              {badges[section.key]}
            </span>
          )}
        </Link>
      ))}
    </nav>
  );
}

function nextDensity(density: Density): Density {
  return densities[(densities.indexOf(density) + 1) % densities.length] ?? 'comfortable';
}

/** 顶栏「密度」按钮（G9，图标三条横线）：在舒适与紧凑之间切换，按成员保存在服务端 */
function DensityButton({ density }: { density: Density }) {
  const save = useSaveDensity();
  const next = nextDensity(density);
  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label={`密度：${densityLabels[density]}，切换为${densityLabels[next]}`}
      onClick={() => save.mutate(next)}
    >
      <Menu />
    </Button>
  );
}

/** 当前成员与头像菜单（原型 avatar_menu，设计规范「头像菜单（G10）」）：审计日志 · 密度 · 退出登录 */
function UserMenu({ member }: { member: CurrentMember }) {
  const saveDensity = useSaveDensity();
  const roles = roleNames(member.roles);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="flex shrink-0 items-center gap-2 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Avatar>
            <AvatarFallback>{avatarText(member.name)}</AvatarFallback>
          </Avatar>
          <span className="flex flex-col leading-tight">
            <span className="text-13 font-semibold whitespace-nowrap text-foreground">
              {member.name}
            </span>
            <span className="text-11 whitespace-nowrap text-subtle-foreground">{roles}</span>
          </span>
        </button>
      </DropdownMenuTrigger>
      {/* 原型：菜单顶边在顶栏下方 6px（top 62）、右边距视口 12px。姓名与菜单项用正文字号随密度，说明两档都是 11 */}
      <DropdownMenuContent className="w-62" sideOffset={19} alignOffset={-4}>
        <div className="flex items-center gap-2.5 px-2.5 pt-2 pb-2.5">
          <Avatar size="lg">
            <AvatarFallback>{avatarText(member.name)}</AvatarFallback>
          </Avatar>
          <div className="flex min-w-0 flex-col gap-px">
            <div className="text-body font-semibold whitespace-nowrap text-foreground">
              {member.name}
            </div>
            <div className="truncate text-11 text-subtle-foreground">
              {roles} · {member.dept}
            </div>
          </div>
        </div>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link to={pages.audit.path}>
            <History />
            审计日志
            <DropdownMenuHint>所有角色可见</DropdownMenuHint>
          </Link>
        </DropdownMenuItem>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <Menu />
            密度
            <DropdownMenuHint>{densityLabels[member.density]} ›</DropdownMenuHint>
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <DropdownMenuRadioGroup
              value={member.density}
              onValueChange={(value) => saveDensity.mutate(value as Density)}
            >
              {densities.map((density) => (
                <DropdownMenuRadioItem key={density} value={density}>
                  {densityLabels[density]}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSeparator />
        {/* 先导航到退出登录页再结束会话：有未保存修改的页面先弹 G8，「继续编辑」就不退出 */}
        <DropdownMenuItem asChild>
          <Link to={LOGOUT_PATH}>
            <ArrowRight />
            退出登录
          </Link>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
