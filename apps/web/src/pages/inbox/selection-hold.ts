import { useQueryClient, type QueryKey } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';

/*
 * 自己的操作不跳（合并期待办 14，协调者定 B；规则写在 inbox-search.ts 的 nextSelection 旁）：
 * 用户在中栏这张工单上标记解决、标记无需回复、改派、转客服主管时，提交前「留住」这张；队列刷新后它不在当前分段里了，
 * nextSelection 也不改选第一行，中栏留在这张显示新状态，直到用户自己切走（撤销窗口过去也不放）。
 * 什么时候放：
 * - 用户切到别的工单（地址栏选中的不是它了）；
 * - 操作失败（被拒的按外部变化：别人先改了它，照跳）；
 * - 操作完成、重新拉取之后的队列里还有它（这次没离开，或撤销、新来信让它回到了分段）：以后再离开就是外部变化，照跳。
 */

/** 因用户自己的操作留在中栏的工单 */
export interface Held {
  number: string;
  /** 操作完成后重新拉取到的队列的时刻（TanStack Query 的 dataUpdatedAt）；还在提交为空 */
  since: number | null;
}

/** 交给工单操作的留住与放开（useTicketOps、useMarkNoReply） */
export interface SelectionHold {
  begin(number: string): void;
  /** 操作结束：成功的要在重新拉取工单这一组之后调用 */
  end(number: string, ok: boolean): void;
}

/** 在留住这张的情况下做一次操作（重试也走这里）；没有 hold（P05）就直接做 */
export async function holding<T>(
  hold: SelectionHold | undefined,
  number: string,
  work: () => Promise<T>,
): Promise<T> {
  hold?.begin(number);
  let ok = false;
  try {
    const result = await work();
    ok = true;
    return result;
  } finally {
    hold?.end(number, ok);
  }
}

/**
 * 队列刷新时还留不留
 * @param selected 地址栏里选中的工单号
 * @param numbers 这一次队列的工单号
 * @param listAt 这一次队列取到的时刻（dataUpdatedAt）
 */
export function heldAfter(
  held: Held | null,
  selected: string | undefined,
  numbers: readonly string[],
  listAt: number,
): Held | null {
  if (!held || held.number !== selected) return null;
  if (held.since !== null && listAt >= held.since && numbers.includes(held.number)) return null;
  return held;
}

/** 收件箱页面用：留着的工单、更新它（队列刷新时按 heldAfter）与交给操作的 hold */
export function useSelectionHold(queueKey: QueryKey) {
  const queryClient = useQueryClient();
  const [held, setHeld] = useState<Held | null>(null);
  // 操作结束时按当时的队列条件取重新拉取后的时刻
  const key = useRef(queueKey);
  useEffect(() => {
    key.current = queueKey;
  });
  const hold = useMemo<SelectionHold>(
    () => ({
      begin: (number) => setHeld({ number, since: null }),
      end: (number, ok) => {
        const since = queryClient.getQueryState(key.current)?.dataUpdatedAt ?? 0;
        setHeld((current) => {
          if (current?.number !== number) return current;
          return ok ? { number, since } : null;
        });
      },
    }),
    [queryClient],
  );
  return { held, setHeld, hold };
}
