import type { ModelCallTier } from '@forcome/contracts';
import pThrottle from 'p-throttle';
import type { ModelRateSettings } from '../core';

/*
 * 模型渠道的限速（规格 4.6，协调者 2026-12-05 定；ADR 0012 修订第 6 片落地）：每个渠道（模型）每分钟一个总额（起点 120），
 * 按进程分份额——界面一档在 api（默认 1/4），后台与批量在 worker（默认 3/4），worker 份额里回放评测与批量嵌入最多再占一半。
 * 两个进程的份额加起来不超过总额（loadConfig 启动时校验），所以两个进程各自满额跑也不会超过渠道总额。不依赖网关的响应头
 * （ADR 0012 修订 2026-12-04）。进程内令牌桶用 p-throttle 的严格算法；多 worker 时改成库里的共享令牌桶。
 */

export type ModelRateProcess = 'api' | 'worker';

export interface ModelRateLimiter {
  /** 等到这个模型有额度（批量档另过批量的桶） */
  acquire(model: string, tier: ModelCallTier): Promise<void>;
}

/** 不限速（测试与脚本） */
export const unlimitedModelRate: ModelRateLimiter = { acquire: () => Promise.resolve() };

/** 本进程每个渠道每分钟的额度与其中批量的额度（至少 1 次） */
export function modelRateBudget(
  settings: ModelRateSettings,
  process: ModelRateProcess,
): { readonly perMinute: number; readonly batchPerMinute: number } {
  const share = process === 'api' ? settings.apiShare : settings.workerShare;
  const perMinute = Math.max(1, Math.floor(settings.perMinute * share));
  const batchPerMinute = Math.max(1, Math.floor(perMinute * settings.batchShare));
  return { perMinute, batchPerMinute };
}

export function createModelRateLimiter(
  settings: ModelRateSettings,
  process: ModelRateProcess,
): ModelRateLimiter {
  const budget = modelRateBudget(settings, process);
  const buckets = new Map<string, () => unknown>();
  const bucket = (key: string, limit: number): (() => unknown) => {
    const existing = buckets.get(key);
    if (existing) return existing;
    const gate = pThrottle({ limit, interval: 60_000, strict: true })(() => undefined);
    buckets.set(key, gate);
    return gate;
  };
  return {
    async acquire(model, tier) {
      if (tier === 'batch') await bucket(`batch:${model}`, budget.batchPerMinute)();
      await bucket(`all:${model}`, budget.perMinute)();
    },
  };
}
