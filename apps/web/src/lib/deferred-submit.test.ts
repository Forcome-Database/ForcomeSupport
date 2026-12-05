import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './api';
import {
  createDeferredQueue,
  DEFERRED_STORAGE_KEY,
  type DeferredQueue,
  type DeferredRequest,
  type SubmitAttempt,
  type SubmitOutcome,
} from './deferred-submit';

/*
 * 不留痕迹的撤销窗口：应用级待提交队列（规格 1.3、Testing「撤销窗口（不留痕迹，1.3）」，合并期待办 04）。
 * 假时钟（vi 的假定时器）+ 假 fetch + 假 localStorage + 假 pagehide：操作用真实的 api.assignStore 发请求，核对请求体里的
 * request_id、成员 id 与 keepalive。
 */

const MAIL = '01a1d6a0-0000-7000-8000-000000000001';
const STORE = '01a1d6a0-0000-7000-8000-0000000000aa';
const ZHOU_MIN = '01a1d6a0-0000-7000-8000-0000000000b1';
const WANG_LEI = '01a1d6a0-0000-7000-8000-0000000000b2';
const OPERATION = 'channel.assign_store';
const WINDOW_MS = 5_000;

interface Call {
  readonly url: string;
  readonly body: { storeId: string; requestId: string; memberId: string };
  readonly keepalive: boolean;
}

/** 假 fetch：记下每次请求；respond 决定怎么回（默认 200 已归入） */
function fakeFetch() {
  const calls: Call[] = [];
  let respond: (call: Call) => Promise<Response> = () =>
    Promise.resolve(
      new Response(JSON.stringify({ id: MAIL, store: { id: STORE, name: 'forcome.mx' } }), {
        status: 200,
      }),
    );
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    const call: Call = {
      url,
      body: JSON.parse(init?.body as string) as Call['body'],
      keepalive: init?.keepalive === true,
    };
    calls.push(call);
    return respond(call);
  });
  return {
    calls,
    respondWith(next: (call: Call) => Promise<Response>) {
      respond = next;
    },
  };
}

/** 假 localStorage（同一个对象给「下次打开」的新队列用，像同一个浏览器） */
function fakeStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
    stored: (): DeferredRequest[] =>
      JSON.parse(map.get(DEFERRED_STORAGE_KEY) ?? '[]') as DeferredRequest[],
  };
}

type Settled = { outcome: SubmitOutcome; attempt: SubmitAttempt; requestId: string };

/** 一个页面的队列：登记「指定店铺」（经真实的 api.assignStore 发） */
function openPage(storage: ReturnType<typeof fakeStorage>) {
  const page = new EventTarget();
  let id = 0;
  const queue = createDeferredQueue({
    storage,
    newRequestId: () => `01a1d6a0-0000-7000-8000-${String(++id).padStart(12, '0')}`,
    pageEvents: page,
  });
  const settled: Settled[] = [];
  queue.register<{ mailId: string; storeId: string }>({
    name: OPERATION,
    send: (request, keepalive) =>
      api.assignStore(
        request.params.mailId,
        {
          storeId: request.params.storeId,
          requestId: request.requestId,
          memberId: request.memberId,
        },
        { keepalive },
      ),
    settled: (request, outcome, attempt) =>
      settled.push({ outcome, attempt, requestId: request.requestId }),
  });
  return { page, queue, settled, pagehide: () => page.dispatchEvent(new Event('pagehide')) };
}

function assign(queue: DeferredQueue, memberId = ZHOU_MIN) {
  return queue.schedule(OPERATION, MAIL, { mailId: MAIL, storeId: STORE }, memberId, WINDOW_MS)!;
}

/** 让已经结束的 Promise 链跑完（假定时器下不推时间） */
const flushPromises = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('到点提交', () => {
  it('应用内切页后到点照常提交：计时在模块级队列上，不随页面组件卸载；请求体带 request_id 与点下时的成员 id', async () => {
    const http = fakeFetch();
    const storage = fakeStorage();
    const { queue, settled } = openPage(storage);
    // P04 的队列组件订阅着；切到别的页面时退订（组件卸载）
    const unsubscribe = queue.subscribe(() => undefined);
    const request = assign(queue);
    expect(queue.pendingKeys(OPERATION)).toEqual(new Set([MAIL]));
    unsubscribe();

    await vi.advanceTimersByTimeAsync(WINDOW_MS - 1);
    expect(http.calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(http.calls).toEqual([
      {
        url: `/api/channel/unassigned-mail/${MAIL}/store`,
        body: { storeId: STORE, requestId: request.requestId, memberId: ZHOU_MIN },
        keepalive: false,
      },
    ]);
    await flushPromises();
    expect(settled.map((s) => [s.outcome.kind, s.attempt])).toEqual([['submitted', 'first']]);
    expect(queue.pendingKeys(OPERATION)).toEqual(new Set());
    // 收到成功的响应后，存的这一项删掉
    expect(storage.stored()).toEqual([]);
  });

  it('窗口内点「撤销」才算撤销：什么都不提交，也不存', async () => {
    const http = fakeFetch();
    const storage = fakeStorage();
    const { queue } = openPage(storage);
    assign(queue);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(queue.undo(OPERATION, MAIL)).toBe(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(http.calls).toEqual([]);
    expect(storage.stored()).toEqual([]);
    expect(queue.pendingKeys(OPERATION)).toEqual(new Set());
  });

  it('主动退出登录前：还在等的立即提交，等到结果', async () => {
    const http = fakeFetch();
    const { queue, settled } = openPage(fakeStorage());
    assign(queue);
    await queue.flush();
    expect(http.calls.map((c) => c.keepalive)).toEqual([false]);
    expect(settled.map((s) => s.outcome.kind)).toEqual(['submitted']);
    await vi.advanceTimersByTimeAsync(WINDOW_MS);
    expect(http.calls).toHaveLength(1);
  });
});

describe('离开页面按提交处理（pagehide + keepalive）', () => {
  it('pagehide 时立即发出（keepalive）、只发一次：之后到点、再来一次 pagehide 都不再发', async () => {
    const http = fakeFetch();
    // 页面已卸载：keepalive 请求的响应收不到
    http.respondWith(() => new Promise<Response>(() => undefined));
    const storage = fakeStorage();
    const { queue, pagehide } = openPage(storage);
    const request = assign(queue);
    await vi.advanceTimersByTimeAsync(1_000);

    pagehide();
    expect(http.calls).toEqual([
      {
        url: `/api/channel/unassigned-mail/${MAIL}/store`,
        body: { storeId: STORE, requestId: request.requestId, memberId: ZHOU_MIN },
        keepalive: true,
      },
    ]);
    // 发出前写进 localStorage（收不到响应，留着下次打开补交）
    expect(storage.stored()).toEqual([request]);

    await vi.advanceTimersByTimeAsync(WINDOW_MS * 2);
    pagehide();
    await flushPromises();
    expect(http.calls).toHaveLength(1);
  });

  it('残留项下次打开时用同一个 request_id 重发（服务端返回第一次的结果或此时补交），收到结果后删掉；别的成员的残留项丢弃', async () => {
    const storage = fakeStorage();
    const http = fakeFetch();
    http.respondWith(() => new Promise<Response>(() => undefined));
    const before = openPage(storage);
    const mine = assign(before.queue);
    const theirs = before.queue.schedule(
      OPERATION,
      'other-mail',
      { mailId: '01a1d6a0-0000-7000-8000-000000000002', storeId: STORE },
      WANG_LEI,
      WINDOW_MS,
    )!;
    before.pagehide();
    expect(storage.stored().map((r) => r.requestId)).toEqual([mine.requestId, theirs.requestId]);

    // 下次打开（新页面、新队列，同一个 localStorage），周敏登录
    const next = fakeFetch();
    const after = openPage(storage);
    await after.queue.resume(ZHOU_MIN);
    expect(next.calls).toEqual([
      {
        url: `/api/channel/unassigned-mail/${MAIL}/store`,
        body: { storeId: STORE, requestId: mine.requestId, memberId: ZHOU_MIN },
        keepalive: false,
      },
    ]);
    expect(after.settled.map((s) => [s.outcome.kind, s.attempt, s.requestId])).toEqual([
      ['submitted', 'resume', mine.requestId],
    ]);
    expect(storage.stored()).toEqual([]);
  });

  it('补交时已被别人处理（409）：明确拒绝，删掉、不重试', async () => {
    const storage = fakeStorage();
    const http = fakeFetch();
    http.respondWith(() => new Promise<Response>(() => undefined));
    const before = openPage(storage);
    assign(before.queue);
    before.pagehide();

    const next = fakeFetch();
    next.respondWith(() =>
      Promise.resolve(
        new Response(JSON.stringify({ error: 'not_in_queue', message: '已归入 forcome.mx' }), {
          status: 409,
        }),
      ),
    );
    const after = openPage(storage);
    await after.queue.resume(ZHOU_MIN);
    expect(after.settled.map((s) => s.outcome.kind)).toEqual(['refused']);
    expect(storage.stored()).toEqual([]);
  });
});

describe('失败明确提示、可重试', () => {
  it('断网：结果为可重试的失败，对象回到原处、存的这一项留着；「重试」带同一个 request_id，成功后删掉', async () => {
    const http = fakeFetch();
    http.respondWith(() => Promise.reject(new TypeError('Failed to fetch')));
    const storage = fakeStorage();
    const { queue, settled } = openPage(storage);
    const request = assign(queue);
    await vi.advanceTimersByTimeAsync(WINDOW_MS);
    await flushPromises();

    const [first] = settled;
    expect(first?.outcome.kind).toBe('failed');
    expect(queue.pendingKeys(OPERATION)).toEqual(new Set());
    expect(storage.stored()).toEqual([request]);

    http.respondWith(() =>
      Promise.resolve(
        new Response(JSON.stringify({ id: MAIL, store: { id: STORE, name: 'forcome.mx' } }), {
          status: 200,
        }),
      ),
    );
    if (first?.outcome.kind !== 'failed') throw new Error('应当是可重试的失败');
    const retried = await first.outcome.retry();
    expect(retried.kind).toBe('submitted');
    expect(http.calls.map((c) => c.body.requestId)).toEqual([request.requestId, request.requestId]);
    expect(settled.map((s) => [s.outcome.kind, s.attempt])).toEqual([
      ['failed', 'first'],
      ['submitted', 'retry'],
    ]);
    expect(storage.stored()).toEqual([]);
  });

  it('服务器出错（5xx）同样可重试；登录的成员已更换（403 member_mismatch）是明确拒绝、不给重试', async () => {
    const http = fakeFetch();
    http.respondWith(() =>
      Promise.resolve(
        new Response(JSON.stringify({ error: 'internal', message: '服务器内部错误' }), {
          status: 500,
        }),
      ),
    );
    const storage = fakeStorage();
    const { queue, settled } = openPage(storage);
    assign(queue);
    await vi.advanceTimersByTimeAsync(WINDOW_MS);
    await flushPromises();
    expect(settled.map((s) => s.outcome.kind)).toEqual(['failed']);

    http.respondWith(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            error: 'member_mismatch',
            message: '登录的成员已更换，这项操作没有提交',
          }),
          { status: 403 },
        ),
      ),
    );
    const failed = settled[0]!.outcome;
    if (failed.kind !== 'failed') throw new Error('应当是可重试的失败');
    const retried = await failed.retry();
    expect(retried).toMatchObject({
      kind: 'refused',
      error: { status: 403, code: 'member_mismatch' },
    });
    expect(storage.stored()).toEqual([]);
  });

  it('离开页面时失败等重试的项也用 keepalive 发出', async () => {
    const http = fakeFetch();
    http.respondWith(() => Promise.reject(new TypeError('Failed to fetch')));
    const { queue, pagehide } = openPage(fakeStorage());
    assign(queue);
    await vi.advanceTimersByTimeAsync(WINDOW_MS);
    await flushPromises();
    pagehide();
    expect(http.calls.map((c) => c.keepalive)).toEqual([false, true]);
  });
});
