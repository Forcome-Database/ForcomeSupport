import { useEffect, useState } from 'react';

/*
 * 等数据的计时（设计规范第 9 节、各页的加载状态板：P17 K3、收件箱 I1）：超过 300ms 才显示骨架（快的不闪），超过 10 秒转加载失败。
 * key 变了（换了条件、重试）从 0 算起。原在报表页（待办 24），收件箱（待办 06）起共用。
 */

export const SKELETON_AFTER_MS = 300;
export const FAIL_AFTER_MS = 10_000;

export function useWaiting(waiting: boolean, key: string): { slow: boolean; failed: boolean } {
  const [elapsed, setElapsed] = useState({ key, ms: 0 });
  useEffect(() => {
    if (!waiting) return;
    const timers = [SKELETON_AFTER_MS, FAIL_AFTER_MS].map((ms) =>
      setTimeout(() => setElapsed({ key, ms }), ms),
    );
    return () => timers.forEach(clearTimeout);
  }, [waiting, key]);
  const ms = waiting && elapsed.key === key ? elapsed.ms : 0;
  return { slow: ms >= SKELETON_AFTER_MS, failed: ms >= FAIL_AFTER_MS };
}
