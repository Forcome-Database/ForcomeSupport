import { BACKGROUND_REQUEST_HEADER } from '@forcome/contracts';
import { focusManager, QueryClient, QueryObserver } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiRequestError, NetworkError } from './api';
import { invalidateInBackground, isBackgroundFetch } from './background-fetch';
import { LIVE_COALESCE_MS, liveInvalidator } from './live-updates';
import { createQueryClient } from './session';
import { ticketDetailQuery } from './tickets';

/*
 * 推送触发的重新拉取是后台请求（ADR 0010 修订「7 天无操作过期」，待办 18）：正在显示的查询失效后重新拉取时，queryFn 认得出
 * 这一次是后台的；没在显示的只标为过期，下次显示时是人的操作。
 */

function recordingQuery(client: QueryClient, key: readonly unknown[]) {
  const calls: boolean[] = [];
  const options = {
    queryKey: key,
    queryFn: ({ queryKey }: { queryKey: readonly unknown[] }) => {
      calls.push(isBackgroundFetch(queryKey));
      return Promise.resolve(calls.length);
    },
  };
  return { calls, options };
}

describe('推送触发的重新拉取', () => {
  it('正在显示的查询：失效后立即重新拉取，这一次是后台请求；之后的再取照常是人的操作', async () => {
    const client = new QueryClient();
    const { calls, options } = recordingQuery(client, ['tickets', 'list', { page: 1 }]);
    const observer = new QueryObserver(client, options);
    const unsubscribe = observer.subscribe(() => undefined);
    await client.fetchQuery({ ...options, staleTime: Infinity });
    expect(calls).toEqual([false]);

    await invalidateInBackground(client, ['tickets']);
    expect(calls).toEqual([false, true]);

    await client.refetchQueries({ queryKey: ['tickets'] });
    expect(calls).toEqual([false, true, false]);
    unsubscribe();
  });

  it('没在显示的查询：只标为过期、不重新拉取，下次显示时由人的操作取', async () => {
    const client = new QueryClient();
    const { calls, options } = recordingQuery(client, ['tickets', 'detail', 'T-20260910-0001']);
    await client.fetchQuery(options);
    await invalidateInBackground(client, ['tickets']);
    expect(calls).toEqual([false]);
    expect(client.getQueryState(options.queryKey)?.isInvalidated).toBe(true);
    await client.fetchQuery(options);
    expect(calls).toEqual([false, false]);
  });
});

/** 显示着一个取数失败的页面；返回取了几次与页面看到过的状态 */
async function showFailing(client: QueryClient, error: Error) {
  const seen: string[] = [];
  let fetched = 0;
  const observer = new QueryObserver(client, {
    queryKey: ['tickets', 'detail', 'T-20260910-0001'],
    queryFn: ({ queryKey }) => {
      fetched += 1;
      isBackgroundFetch(queryKey);
      return Promise.reject(error);
    },
    retry: false,
  });
  const unsubscribe = observer.subscribe((result) => seen.push(result.status));
  await vi.waitFor(() => expect(observer.getCurrentResult().status).toBe('error'));
  seen.length = 0;
  return { seen, fetchCount: () => fetched, unsubscribe };
}

describe('停在取数失败的页面上时推送到了', () => {
  it.each([403, 404])(
    '%i（范围外、找不到）是确定的结果：不重新拉取，页面不闪回骨架',
    async (status) => {
      const client = new QueryClient();
      const page = await showFailing(client, new ApiRequestError(status, 'x', 'x'));
      await invalidateInBackground(client, ['tickets']);
      expect(page.fetchCount()).toBe(1);
      expect(page.seen).toEqual([]);
      // 没有留下「后台请求」的登记：之后人的操作再取时照常续期会话
      expect(isBackgroundFetch(['tickets', 'detail', 'T-20260910-0001'])).toBe(false);
      page.unsubscribe();
    },
  );

  it.each([
    ['401 登录过期', new ApiRequestError(401, 'session_expired', 'x')],
    ['408 超时', new ApiRequestError(408, 'x', 'x')],
    ['429 请求太多', new ApiRequestError(429, 'x', 'x')],
    ['500 服务器出错', new ApiRequestError(500, 'x', 'x')],
    ['断网', new NetworkError('网络不可用')],
  ])('%s 是暂时的：照旧重新拉取', async (_, error) => {
    const client = new QueryClient();
    const page = await showFailing(client, error);
    await invalidateInBackground(client, ['tickets']);
    expect(page.fetchCount()).toBe(2);
    page.unsubscribe();
  });

  it('取到过数据的：之后取成 404 也照旧重新拉取（画面上是上次的数据，不会闪）', async () => {
    const client = new QueryClient();
    const key = ['tickets', 'detail', 'T-20260910-0001'];
    let fetched = 0;
    const observer = new QueryObserver(client, {
      queryKey: key,
      queryFn: () => {
        fetched += 1;
        return fetched === 1
          ? Promise.resolve('data')
          : Promise.reject(new ApiRequestError(404, 'x', 'x'));
      },
      retry: false,
    });
    const unsubscribe = observer.subscribe(() => undefined);
    await vi.waitFor(() => expect(observer.getCurrentResult().data).toBe('data'));
    await invalidateInBackground(client, ['tickets']);
    await invalidateInBackground(client, ['tickets']);
    expect(fetched).toBe(3);
    unsubscribe();
  });

  describe('切回窗口', () => {
    afterEach(() => {
      focusManager.setFocused(undefined);
      vi.unstubAllGlobals();
    });

    it('工单详情停在 403 上：切回来照旧重新拉取（管理员刚开通店铺的，不用手动刷新），算人的操作', async () => {
      const requests: Headers[] = [];
      vi.stubGlobal('fetch', (_url: string, init?: RequestInit) => {
        requests.push(new Headers(init?.headers));
        const body = { error: 'forbidden', message: 'x', store: { name: 'forcome.mx' } };
        return Promise.resolve(new Response(JSON.stringify(body), { status: 403 }));
      });
      // 应用自己的查询缓存与详情查询：没有别的设置把切回窗口的重取关掉
      const client = createQueryClient();
      client.mount();
      const observer = new QueryObserver(client, ticketDetailQuery('T-20260910-0001'));
      const unsubscribe = observer.subscribe(() => undefined);
      await vi.waitFor(() => expect(observer.getCurrentResult().status).toBe('error'));
      await invalidateInBackground(client, ['tickets']);
      expect(requests).toHaveLength(1);

      focusManager.setFocused(false);
      focusManager.setFocused(true);
      await vi.waitFor(() => expect(requests).toHaveLength(2));
      expect(requests[1]!.has(BACKGROUND_REQUEST_HEADER)).toBe(false);
      unsubscribe();
      client.unmount();
    });
  });
});

describe('一阵推送合成一次', () => {
  it('同一类变化在合并窗口内只失效一次；resync 让全部缓存失效', async () => {
    vi.useFakeTimers();
    try {
      const client = new QueryClient();
      const spy = vi.spyOn(client, 'invalidateQueries');
      const invalidator = liveInvalidator(client);
      for (let i = 0; i < 5; i += 1) invalidator.apply('tickets');
      expect(spy).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(LIVE_COALESCE_MS);
      expect(spy.mock.calls.map(([filters]) => filters?.queryKey)).toEqual([['tickets']]);
      invalidator.apply('resync');
      await vi.advanceTimersByTimeAsync(LIVE_COALESCE_MS);
      expect(spy.mock.calls.slice(1).map(([filters]) => filters?.queryKey)).toEqual([
        ['tickets'],
        ['unassigned-mail'],
        ['notifications'],
        ['knowledge'],
      ]);
      // 停掉后还没到点的不再失效
      invalidator.apply('tickets');
      invalidator.stop();
      await vi.advanceTimersByTimeAsync(LIVE_COALESCE_MS);
      expect(spy).toHaveBeenCalledTimes(5);
    } finally {
      vi.useRealTimers();
    }
  });
});
