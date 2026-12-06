import { describe, expect, it } from 'vitest';
import { RateLimitWaitError } from './faults';
import { RateLimiter } from './rate-limit';

/* 适配器的本地限速（待办 23，协调者过审第 5 条）：「店铺 × 接口」令牌桶，超了排队，等不及以可重试的错误结束、不发请求 */

function manualClock(iso: string) {
  let now = new Date(iso).getTime();
  return {
    now: () => new Date(now),
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('RateLimiter', () => {
  it('突发额度内立即放行；用完后按 rate 排队，先来先得', async () => {
    const clock = manualClock('2026-12-05T02:00:00Z');
    const waits: number[] = [];
    const limiter = new RateLimiter('jijia', clock, (ms) => {
      waits.push(ms);
      clock.advance(ms);
      return Promise.resolve();
    });
    const plan = { rate: 1, burst: 1 };
    await limiter.acquire('jijia', 'mfnOrder.create', plan, 30_000);
    expect(waits).toEqual([]);
    // 第二个要等 1 秒（预约后桶里是 -1）
    await limiter.acquire('jijia', 'mfnOrder.create', plan, 30_000);
    expect(waits).toEqual([1000]);
  });

  it('按「店铺 × 接口」分桶：别的店铺、别的接口不受影响', async () => {
    const clock = manualClock('2026-12-05T02:00:00Z');
    const waits: number[] = [];
    const limiter = new RateLimiter('sp_api', clock, (ms) => {
      waits.push(ms);
      return Promise.resolve();
    });
    const plan = { rate: 0.0083, burst: 1 };
    await limiter.acquire('store-a', 'createFeed', plan, 60_000);
    await limiter.acquire('store-b', 'createFeed', plan, 60_000);
    await limiter.acquire('store-a', 'getFeed', plan, 60_000);
    expect(waits).toEqual([]);
  });

  it('要等的超过调用时限：不排队、不占令牌，抛可重试的 RateLimitWaitError', async () => {
    const clock = manualClock('2026-12-05T02:00:00Z');
    const limiter = new RateLimiter('sp_api', clock, () => Promise.resolve());
    const plan = { rate: 0.0083, burst: 1 };
    await limiter.acquire('store-a', 'createFeed', plan, 60_000);
    const error = await limiter
      .acquire('store-a', 'createFeed', plan, 60_000)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RateLimitWaitError);
    expect((error as RateLimitWaitError).retryable).toBe(true);
    expect((error as RateLimitWaitError).waitMs).toBeGreaterThan(60_000);
    // 预约已撤回：桶还是 0，不是 -1
    expect(limiter.available('store-a', 'createFeed', plan)).toBeCloseTo(0, 3);
    // 过了恢复时间就能取到
    clock.advance(121_000);
    await expect(limiter.acquire('store-a', 'createFeed', plan, 60_000)).resolves.toBeUndefined();
  });
});
