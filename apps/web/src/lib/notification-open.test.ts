import { describe, expect, it, vi } from 'vitest';
import {
  onNotificationPanelRequest,
  rememberPendingOpen,
  requestNotificationPanel,
  takeNotificationPanelRequest,
  takePendingOpen,
} from './notification-open';

/* 钉钉卡片「打开」（/open，G10 ⑩）：没登录时记下要打开的对象，登录后回到它；合成的一条进主应用后展开铃铛面板 */

describe('没登录时点了「打开」', () => {
  it('记下要打开的对象，登录后取走一次', () => {
    expect(takePendingOpen()).toBeNull();
    rememberPendingOpen({ type: 'channel_disconnected', objectType: 'channel', objectId: 'gmail' });
    expect(takePendingOpen()).toEqual({
      type: 'channel_disconnected',
      objectType: 'channel',
      objectId: 'gmail',
    });
    expect(takePendingOpen()).toBeNull();
  });

  it('只展开铃铛面板的也记下', () => {
    rememberPendingOpen({ panel: 'notifications' });
    expect(takePendingOpen()).toEqual({ panel: 'notifications' });
  });
});

describe('展开铃铛面板的请求', () => {
  it('铃铛还没挂上时先记着，挂上后取走；已挂上的立即收到', () => {
    expect(takeNotificationPanelRequest()).toBe(false);
    requestNotificationPanel();
    expect(takeNotificationPanelRequest()).toBe(true);
    expect(takeNotificationPanelRequest()).toBe(false);

    const listener = vi.fn();
    const off = onNotificationPanelRequest(listener);
    requestNotificationPanel();
    expect(listener).toHaveBeenCalledTimes(1);
    off();
    expect(takeNotificationPanelRequest()).toBe(true);
  });
});
