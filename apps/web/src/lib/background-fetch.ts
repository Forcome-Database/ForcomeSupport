import { hashKey, type Query, type QueryClient, type QueryKey } from '@tanstack/react-query';
import { ApiRequestError } from './api';

/*
 * 推送触发的重新拉取是后台请求（不续期会话，ADR 0010 修订「7 天无操作过期」，待办 18）：失效前把正在显示的查询登记下来，
 * 查询的 queryFn 取数时用 isBackgroundFetch 认出它、带上后台请求头。推送本身在 lib/live-updates.ts。
 */

/** 推送触发、还没取的重新拉取（查询的 hash） */
const backgroundFetches = new Set<string>();

/** 这一次取数是不是推送触发的重新拉取（取一次就用掉）；queryFn 里调用 */
export function isBackgroundFetch(queryKey: QueryKey): boolean {
  return backgroundFetches.delete(hashKey(queryKey));
}

/**
 * 停在确定的错误上：从没取到过数据，接口回了 403（范围外、没有权限）或 404（不存在）。这样的查询推送到了也不重新拉取——
 * React Query 重新拉取没有数据的查询时回到「加载中」，页面会闪回骨架、正开着的浮层与悬停提示随之消失（G7「联系管理员」），
 * 而结果几乎总是一样。刚被开通的，切回窗口或重新打开时照常重取。401、408、429、5xx 与断网是暂时的，照旧跟着推送重取
 */
function isSettledError({ state: { data, error } }: Query): boolean {
  return (
    data === undefined &&
    error instanceof ApiRequestError &&
    (error.status === 403 || error.status === 404)
  );
}

/**
 * 让某类缓存失效并在后台重新拉取：正在显示的查询登记为后台请求后再失效（失效会立即重新拉取它们）；没在显示的只标为过期，
 * 下次显示时由人的操作取，照常续期。停在 403、404 上的不动（isSettledError）
 */
export function invalidateInBackground(
  queryClient: QueryClient,
  queryKey: QueryKey,
): Promise<void> {
  const predicate = (query: Query) => !isSettledError(query);
  for (const query of queryClient
    .getQueryCache()
    .findAll({ queryKey, type: 'active', predicate })) {
    backgroundFetches.add(query.queryHash);
  }
  return queryClient.invalidateQueries({ queryKey, predicate });
}
