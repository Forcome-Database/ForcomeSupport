import { notificationOpenSearchSchema, type NotificationOpenSearch } from '@forcome/contracts';

/*
 * 钉钉工作通知卡片的「打开」（/open，GlobalStates G10 ⑩，合并期规格 2.6，待办 05）：只有一条时免登进入该对象，几条合成一条时
 * 进主应用并自动展开铃铛面板。落点的解析在 lib/notifications.ts 的 notificationOpenTarget，路由在 router.tsx。
 * - 没登录时（钉钉内免登、扫码、开发登录都要先离开 /open）记下要打开的对象，登录后进「/」时取走，回到 /open 再解析；
 *   记在本标签页（sessionStorage，读写失败时记在内存），取走一次即清掉；
 * - 展开铃铛面板的请求：铃铛还没挂上时先记着，挂上后取走；已挂上的经订阅立即收到。
 */

const PENDING_OPEN_KEY = 'forcome.pending-open';

/** 本标签页存不了时记在内存 */
let pendingInMemory: string | null = null;

function sessionStore(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/** 没登录时点了「打开」：记下要打开的对象（登录后进「/」时 takePendingOpen 取走） */
export function rememberPendingOpen(search: NotificationOpenSearch): void {
  const text = JSON.stringify(search);
  try {
    const store = sessionStore();
    if (!store) throw new Error('没有 sessionStorage');
    store.setItem(PENDING_OPEN_KEY, text);
    pendingInMemory = null;
  } catch {
    pendingInMemory = text;
  }
}

/** 取走登录前要打开的对象（只取一次）；没有为 null */
export function takePendingOpen(): NotificationOpenSearch | null {
  let text = pendingInMemory;
  pendingInMemory = null;
  try {
    const store = sessionStore();
    text = store?.getItem(PENDING_OPEN_KEY) ?? text;
    store?.removeItem(PENDING_OPEN_KEY);
  } catch {
    // 存不了的时候只有内存里的
  }
  if (!text) return null;
  try {
    return notificationOpenSearchSchema.parse(JSON.parse(text));
  } catch {
    return null;
  }
}

let panelRequested = false;
const panelListeners = new Set<() => void>();

/** 请铃铛展开通知面板（合成的一条「打开」、对象打不开时） */
export function requestNotificationPanel(): void {
  panelRequested = true;
  for (const listener of panelListeners) listener();
}

/** 取走展开面板的请求（只取一次） */
export function takeNotificationPanelRequest(): boolean {
  const requested = panelRequested;
  panelRequested = false;
  return requested;
}

/** 铃铛订阅展开面板的请求，返回取消订阅 */
export function onNotificationPanelRequest(listener: () => void): () => void {
  panelListeners.add(listener);
  return () => panelListeners.delete(listener);
}
