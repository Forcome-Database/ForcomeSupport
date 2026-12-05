import { ApiRequestError, NetworkError } from './api';

/*
 * 不留痕迹的撤销窗口（规格 1.3「撤销窗口的两种做法」不留痕迹一类，ADR 0007「第 3 片落地」修订；合并期待办 04）：应用级的待提交队列。
 * 点下可撤销的操作后，待提交项（操作、参数、request_id、点下时的成员 id、到点时刻）挂在这个模块级队列上，不挂在页面组件上：
 * - 应用内切页不打断计时，到点照常提交；撤销浮层（G5）由调用方按队列的状态弹出，换页后仍在。窗口内点「撤销」才算撤销。
 * - 离开页面按提交处理：关标签、刷新、跳到站外时（pagehide）把还没发出的每一项立即用 fetch keepalive 发出（只发一次），不等倒计时；
 *   不用 beforeunload 拦截离开。主动「退出登录」前先把队列立即提交完（flush）再退出。
 * - 送达不明的补交：每一项发出前写进 localStorage，收到成功或明确拒绝的响应后删掉。keepalive 请求的响应页面已收不到，下次打开系统
 *   时（resume）同一成员名下的残留项用同一个 request_id 重发——已处理的服务端返回第一次的结果，没送到的此时补交；不同成员的丢弃。
 * - 失败明确提示、可重试：断网、超时、5xx 时调用方给失败浮层，「重试」带同一个 request_id；服务端明确拒绝的（400、403、404、409）
 *   与会话已失效（401）不给重试。
 * 服务端按 (操作, request_id) 幂等、核对请求里的成员与会话（403 member_mismatch）。各操作在这里登记怎么发、结果怎么提示。
 */

/** 一项待提交的请求（存进 localStorage 的样子，参数要能存成 JSON） */
export interface DeferredRequest<P = unknown> {
  /** 操作名（同服务端的幂等键，例：channel.assign_store） */
  readonly operation: string;
  /** 同一操作里对象的键（例：来信 id）：同一对象同时只排一项 */
  readonly key: string;
  readonly params: P;
  readonly requestId: string;
  /** 点下时的成员 id（服务端与会话的成员比对） */
  readonly memberId: string;
  /** 到点时刻（毫秒） */
  readonly dueAt: number;
}

/** 一次提交的结果 */
export type SubmitOutcome =
  | { readonly kind: 'submitted'; readonly value: unknown }
  /** 服务端明确拒绝（400、403、404、409）：不给重试 */
  | { readonly kind: 'refused'; readonly error: ApiRequestError }
  /** 会话已失效（401）：提交不了 */
  | { readonly kind: 'unauthenticated'; readonly error: ApiRequestError }
  /**
   * 断网、超时、5xx：可以用同一个 request_id 重试；retry 返回重试的结果（也照常走 settled，attempt 为 retry）
   */
  | {
      readonly kind: 'failed';
      readonly error: unknown;
      readonly retry: () => Promise<SubmitOutcome>;
    };

/** 这次提交是怎么来的：到点或离开页面（first）、下次打开补交的残留项（resume）、失败浮层的重试（retry） */
export type SubmitAttempt = 'first' | 'resume' | 'retry';

/** 一种可延后提交的操作 */
export interface DeferredOperation<P> {
  readonly name: string;
  /** 发请求；keepalive 为 true 时是离开页面时发的（页面可能已收不到响应） */
  send(request: DeferredRequest<P>, keepalive: boolean): Promise<unknown>;
  /** 结果（含补交的残留项、重试）：调用方据此刷新数据、给失败浮层 */
  settled?(request: DeferredRequest<P>, outcome: SubmitOutcome, attempt: SubmitAttempt): void;
}

/** 队列用到的外部（测试换成假的） */
export interface DeferredQueueDeps {
  /** 存发出后还没收到明确结果的项；读写出错（隐私模式等）时当作没有 */
  readonly storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
  /** 新的 request_id */
  readonly newRequestId: () => string;
  /** 监听 pagehide 的对象（浏览器里是 window）；没有时不监听 */
  readonly pageEvents: Pick<EventTarget, 'addEventListener'> | null;
}

/** localStorage 的键 */
export const DEFERRED_STORAGE_KEY = 'forcome.deferred-submits';

type ItemState = 'waiting' | 'sending' | 'failed';

interface Item {
  readonly request: DeferredRequest;
  state: ItemState;
  timer: ReturnType<typeof setTimeout> | null;
}

const itemKey = (operation: string, key: string) => `${operation} ${key}`;

/** 明确拒绝或会话失效：响应已到、结果确定，不重试 */
function classify(error: unknown): 'refused' | 'unauthenticated' | 'failed' {
  if (!(error instanceof ApiRequestError) || error instanceof NetworkError) return 'failed';
  if (error.status === 401) return 'unauthenticated';
  if (error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429) {
    return 'refused';
  }
  return 'failed';
}

export function createDeferredQueue(deps: DeferredQueueDeps) {
  const operations = new Map<string, DeferredOperation<unknown>>();
  const items = new Map<string, Item>();
  const listeners = new Set<() => void>();
  let version = 0;

  function changed(): void {
    version += 1;
    for (const listener of listeners) listener();
  }

  function readStored(): DeferredRequest[] {
    try {
      const raw = deps.storage?.getItem(DEFERRED_STORAGE_KEY);
      const parsed: unknown = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? (parsed as DeferredRequest[]) : [];
    } catch {
      return [];
    }
  }

  function writeStored(requests: readonly DeferredRequest[]): void {
    try {
      if (requests.length === 0) deps.storage?.removeItem(DEFERRED_STORAGE_KEY);
      else deps.storage?.setItem(DEFERRED_STORAGE_KEY, JSON.stringify(requests));
    } catch {
      // 存不了（隐私模式、配额满）：照常提交，只是离开页面后没法补交
    }
  }

  function remember(request: DeferredRequest): void {
    const stored = readStored().filter((r) => r.requestId !== request.requestId);
    writeStored([...stored, request]);
  }

  function forget(requestId: string): void {
    const stored = readStored();
    if (stored.some((r) => r.requestId === requestId)) {
      writeStored(stored.filter((r) => r.requestId !== requestId));
    }
  }

  function operationOf(name: string): DeferredOperation<unknown> {
    const operation = operations.get(name);
    if (!operation) throw new Error(`没有登记的延后提交操作：${name}`);
    return operation;
  }

  /**
   * 发出一项（发出前写进 localStorage）；收到成功或明确拒绝后删掉，失败的留着（重试或下次打开补交）。
   * item 为空时是补交的残留项（不在这一页的队列里）
   */
  async function submit(
    request: DeferredRequest,
    keepalive: boolean,
    item: Item | null,
    attempt: SubmitAttempt,
  ): Promise<SubmitOutcome> {
    const operation = operationOf(request.operation);
    remember(request);
    if (item) {
      item.state = 'sending';
      changed();
    }
    let outcome: SubmitOutcome;
    try {
      const value = await operation.send(request, keepalive);
      outcome = { kind: 'submitted', value };
    } catch (error) {
      const kind = classify(error);
      outcome =
        kind === 'failed'
          ? {
              kind,
              error,
              retry: () => submit(request, false, item ? reinstate(item) : null, 'retry'),
            }
          : { kind, error: error as ApiRequestError };
    }
    if (outcome.kind === 'failed') {
      if (item) {
        item.state = 'failed';
        changed();
      }
    } else {
      forget(request.requestId);
      if (item) {
        items.delete(itemKey(request.operation, request.key));
        changed();
      }
    }
    operation.settled?.(request, outcome, attempt);
    return outcome;
  }

  /** 重试时把失败的项放回队列（重试期间对象同样算在提交中） */
  function reinstate(item: Item): Item {
    items.set(itemKey(item.request.operation, item.request.key), item);
    return item;
  }

  function fire(item: Item, keepalive: boolean): Promise<SubmitOutcome> {
    if (item.timer) clearTimeout(item.timer);
    item.timer = null;
    return submit(item.request, keepalive, item, 'first');
  }

  /** 离开页面：还没发出的（等着的、失败等重试的）立即用 keepalive 发出；已在发的不再发 */
  function leave(): void {
    for (const item of [...items.values()]) {
      if (item.state === 'sending') continue;
      void fire(item, true);
    }
  }

  deps.pageEvents?.addEventListener('pagehide', leave);

  return {
    /** 登记一种操作（各页面模块加载时登记；补交残留项前要已登记） */
    register<P>(operation: DeferredOperation<P>): void {
      operations.set(operation.name, operation);
    },

    /**
     * 排一项：delayMs 后提交（窗口内可撤销）。同一对象已在队列里（等着、在发或失败等重试）时不再排，返回 null
     */
    schedule<P>(
      operation: string,
      key: string,
      params: P,
      memberId: string,
      delayMs: number,
    ): DeferredRequest<P> | null {
      operationOf(operation);
      if (items.has(itemKey(operation, key))) return null;
      const request: DeferredRequest<P> = {
        operation,
        key,
        params,
        requestId: deps.newRequestId(),
        memberId,
        dueAt: Date.now() + delayMs,
      };
      const item: Item = { request, state: 'waiting', timer: null };
      item.timer = setTimeout(() => void fire(item, false), delayMs);
      items.set(itemKey(operation, key), item);
      changed();
      return request;
    },

    /** 窗口内撤销：还没发出的拿掉、什么都不提交，返回 true；已在发或已发完的撤销不了，返回 false */
    undo(operation: string, key: string): boolean {
      const item = items.get(itemKey(operation, key));
      if (!item || item.state !== 'waiting') return false;
      if (item.timer) clearTimeout(item.timer);
      items.delete(itemKey(operation, key));
      changed();
      return true;
    },

    /** 某操作在队列里（等着或在发）的对象：页面据此不显示这些行；失败等重试的不算（对象回到原处） */
    pendingKeys(operation: string): ReadonlySet<string> {
      return new Set(
        [...items.values()]
          .filter((i) => i.request.operation === operation && i.state !== 'failed')
          .map((i) => i.request.key),
      );
    },

    /** 订阅队列的变化（useSyncExternalStore 用，可以不带对象单独传），返回取消订阅 */
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    /** 队列变化的版本号（useSyncExternalStore 的快照判断用） */
    version: (): number => version,

    /** 主动退出登录前：还在等的立即提交，等它们都有结果再退出 */
    async flush(): Promise<void> {
      await Promise.all(
        [...items.values()].filter((i) => i.state === 'waiting').map((i) => fire(i, false)),
      );
    },

    /** 离开页面（pagehide 时自动调用；测试也可以直接调） */
    leave,

    /**
     * 打开系统、知道当前成员后：localStorage 里同一成员名下的残留项用同一个 request_id 重发（服务端返回第一次的结果或此时补交），
     * 不同成员的丢弃；还没登记的操作留到登记后再补
     */
    async resume(memberId: string): Promise<void> {
      const stored = readStored();
      const inFlight = new Set([...items.values()].map((i) => i.request.requestId));
      const mine = stored.filter((r) => r.memberId === memberId && operations.has(r.operation));
      writeStored(stored.filter((r) => r.memberId === memberId));
      await Promise.all(
        mine.filter((r) => !inFlight.has(r.requestId)).map((r) => submit(r, false, null, 'resume')),
      );
    },
  };
}

export type DeferredQueue = ReturnType<typeof createDeferredQueue>;

function browserStorage(): DeferredQueueDeps['storage'] {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/** 应用的队列（模块级，挂在 window 的 pagehide 上） */
export const deferredSubmits: DeferredQueue = createDeferredQueue({
  storage: browserStorage(),
  newRequestId: () => crypto.randomUUID(),
  pageEvents: typeof window === 'undefined' ? null : window,
});
