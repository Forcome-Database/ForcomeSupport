import type { CurrentMember } from '@forcome/contracts';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useSyncExternalStore } from 'react';
import type { FilterOption } from '@/components/filter-chip';
import { storeOptionsQuery } from './channel';
import { useCurrentMember } from './current-member';

/*
 * 顶栏店铺范围（PRD 4.1、R-ST-06，GlobalStates G10 ⑥，待办 05）：「全部店铺」或本人数据范围内的一个店铺。
 * 按成员记在本机浏览器（localStorage，读写失败时退回「全部店铺」，不影响使用），刷新后保持；换了成员各记各的。
 * 选中后工单、售后、审批、报表都只看该店铺：页面里的店铺筛选初始值跟随它、选项只剩顶栏范围内的（可再收窄，不能放宽），
 * 角标与全局搜索按它收窄（接口参数 store）。范围外的店铺（成员的店铺范围被收窄、店铺已删除）当作「全部店铺」，不发给接口。
 */

const STORAGE_KEY = (memberId: string) => `forcome.topbar-store.${memberId}`;

const listeners = new Set<() => void>();

function read(memberId: string): string | null {
  try {
    return window.localStorage.getItem(STORAGE_KEY(memberId));
  } catch {
    return null;
  }
}

/** 本机存不了时这次会话里记在内存 */
const memory = new Map<string, string | null>();

function write(memberId: string, storeId: string | null) {
  try {
    if (storeId) window.localStorage.setItem(STORAGE_KEY(memberId), storeId);
    else window.localStorage.removeItem(STORAGE_KEY(memberId));
    memory.delete(memberId);
  } catch {
    // 本机存不了：这次会话里照样生效，刷新后回到「全部店铺」
    memory.set(memberId, storeId);
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  // 别的标签页改了也跟着变
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}

/** 这个店铺在不在成员的数据范围内 */
export function inMemberScope(member: Pick<CurrentMember, 'stores'>, storeId: string): boolean {
  return member.stores.all || member.stores.storeIds.includes(storeId);
}

/**
 * 顶栏选中的店铺：没选（全部店铺）、不在成员数据范围内、或已知的店铺选项里没有它时为 undefined。
 * options 是 /api/channel/store-options（成员范围内的店铺）；还没取到时只按成员范围判断
 */
export function topbarStoreOf(
  member: Pick<CurrentMember, 'stores'>,
  saved: string | null,
  options: readonly { id: string }[] | undefined,
): string | undefined {
  if (!saved || !inMemberScope(member, saved)) return undefined;
  if (options && !options.some((option) => option.id === saved)) return undefined;
  return saved;
}

/** 当前成员的顶栏店铺范围（选中的店铺 ID 或 undefined）与切换 */
export function useTopbarStore(
  member: Pick<CurrentMember, 'id' | 'stores'>,
  options: readonly { id: string }[] | undefined,
): { store: string | undefined; setStore: (storeId: string | undefined) => void } {
  const saved = useSyncExternalStore(subscribe, () =>
    memory.has(member.id) ? (memory.get(member.id) ?? null) : read(member.id),
  );
  const setStore = useCallback(
    (storeId: string | undefined) => write(member.id, storeId ?? null),
    [member.id],
  );
  return { store: topbarStoreOf(member, saved, options), setStore };
}

/** 外壳里的页面取当前成员的顶栏店铺范围（店铺选项随店铺保存失效） */
export function useTopbarScope() {
  const member = useCurrentMember();
  const options = useQuery(storeOptionsQuery).data;
  return useTopbarStore(member, options);
}

/**
 * 页面里店铺筛选的实际取值（R-ST-06「初始值跟随顶栏、可再收窄」）：顶栏选了店铺时只能是它——地址栏写了别的店铺也按顶栏的
 * （顶栏范围外的不显示）；顶栏是全部店铺时照地址栏
 */
export function effectiveStore(
  pageStore: string | undefined,
  topbarStore: string | undefined,
): string | undefined {
  return topbarStore ?? pageStore;
}

/** 页面店铺筛选的选项：顶栏选了店铺时只剩它 */
export function storeFilterOptions(
  options: readonly FilterOption[],
  topbarStore: string | undefined,
): FilterOption[] {
  return topbarStore ? options.filter((option) => option.value === topbarStore) : [...options];
}
