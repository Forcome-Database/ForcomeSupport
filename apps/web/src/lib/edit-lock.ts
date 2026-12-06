import {
  EDIT_LOCK_HEARTBEAT_MS,
  EDIT_LOCK_IDLE_MS,
  type EditLock,
  type EditLockState,
  type ReplyComposer,
} from '@forcome/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { api } from './api';
import { replyComposerQuery } from './inbox';

/*
 * 回复框的编辑锁（R-TK-06、E-12，合并期待办 10；ADR 0006、0008「锁按最后一次用户操作判超时」）：
 * - 用户在回复框里的操作（输入、点发送）记下操作时刻；自己没持锁时立即加锁（别人持着 409：刷新回复框，转只读出 I6 横幅）。
 *   只是打开、自动选中工单不加锁。
 * - 持锁期间每 30 秒心跳，带上距最后一次操作的毫秒数（服务端把操作时刻推到「此刻 − 时长」，只进不退）：心跳只证明在线，
 *   一直不操作满 5 分钟锁就释放；返回的锁不再是自己的（已超时、被客服主管强制接手）时回复框随之更新。
 * - 离开这张工单（切换、离开页面、关页面）时释放自己的锁；写的内容在本机草稿里（G8）。
 */

export interface EditLockControl {
  /** 自己正持锁 */
  readonly mine: boolean;
  /** 一次用户操作：记下时刻，没持锁时加锁 */
  readonly touch: () => void;
  /** 重新拉取回复框（刷新、被拒之后） */
  readonly refresh: () => Promise<void>;
}

export function useEditLock(
  number: string,
  editLock: EditLock | null,
  memberId: string,
): EditLockControl {
  const queryClient = useQueryClient();
  const queryKey = useMemo(() => replyComposerQuery(number).queryKey, [number]);
  const mine = editLock?.holder.id === memberId;
  const mineRef = useRef(mine);
  useEffect(() => {
    mineRef.current = mine;
  }, [mine]);
  /** 这次打开以来最后一次用户操作（毫秒）；还没操作过为 null（心跳报满 5 分钟，服务端只进不退，不会因此提前释放） */
  const lastActivity = useRef<number | null>(null);
  const acquiring = useRef(false);

  const refresh = useCallback(
    () => queryClient.invalidateQueries({ queryKey }),
    [queryClient, queryKey],
  );

  const apply = useCallback(
    (state: EditLockState) => {
      mineRef.current = state.editLock?.holder.id === memberId;
      queryClient.setQueryData<ReplyComposer>(queryKey, (old) =>
        old ? { ...old, editLock: state.editLock, now: state.now } : old,
      );
    },
    [queryClient, queryKey, memberId],
  );

  const touch = useCallback(() => {
    lastActivity.current = Date.now();
    if (mineRef.current || acquiring.current) return;
    acquiring.current = true;
    api
      .acquireEditLock(number)
      .then(apply, () => refresh())
      .finally(() => {
        acquiring.current = false;
      });
  }, [number, apply, refresh]);

  // 心跳：只在自己持锁时
  useEffect(() => {
    if (!mine) return;
    const timer = setInterval(() => {
      const last = lastActivity.current;
      const idleMs = last === null ? EDIT_LOCK_IDLE_MS : Math.max(0, Date.now() - last);
      api.heartbeatEditLock(number, idleMs).then(apply, () => undefined);
    }, EDIT_LOCK_HEARTBEAT_MS);
    return () => clearInterval(timer);
  }, [mine, number, apply]);

  // 离开时释放（关页面用 keepalive 送达）
  useEffect(() => {
    const release = () => {
      if (!mineRef.current) return;
      mineRef.current = false;
      api.releaseEditLock(number, { keepalive: true }).catch(() => undefined);
    };
    window.addEventListener('pagehide', release);
    return () => {
      window.removeEventListener('pagehide', release);
      release();
    };
  }, [number]);

  return { mine, touch, refresh };
}
