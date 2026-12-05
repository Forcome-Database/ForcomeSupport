import type { NavBadgeCounts, NavSection } from '@forcome/contracts';
import { queryOptions } from '@tanstack/react-query';
import { api } from './api';

/*
 * 导航角标（PRD 4.1 角标表，待办 05 搭架子）：接口按角色与顶栏店铺范围返回当前成员导航上有角标的入口各自的数，为 0 的不显示。
 * 各入口的计数由收件箱、审批、售后那几片挂到后端（挂上之前为 0，第一期没有角标）；数随处理变化，每分钟在后台重取一次，
 * 切换顶栏店铺范围时按新范围取。
 */

const BADGE_REFRESH_MS = 60_000;

export const NAV_BADGES_QUERY_KEY = ['nav-badges'] as const;

export function navBadgesQuery(store: string | undefined) {
  return queryOptions({
    queryKey: [...NAV_BADGES_QUERY_KEY, store ?? null],
    queryFn: () => api.navBadges(store),
    refetchInterval: BADGE_REFRESH_MS,
  });
}

/** 要显示的角标：只留大于 0 的 */
export function shownBadges(
  badges: NavBadgeCounts['badges'] | undefined,
): Partial<Record<NavSection, number>> {
  return Object.fromEntries(
    (badges ?? []).filter((badge) => badge.count > 0).map((badge) => [badge.section, badge.count]),
  );
}
