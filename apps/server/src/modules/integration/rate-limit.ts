import { setTimeout as sleep } from 'node:timers/promises';
import type { Clock } from '../core';
import { currentCallContext } from './call-records';
import { RateLimitWaitError } from './faults';

/*
 * 适配器的本地限速（待办 23，协调者过审第 5 条）：按「店铺 × 接口」一个令牌桶（每秒恢复 rate 个、最多攒 burst 个），
 * 调用前先取令牌；桶空了排队（先来先得，按预约：令牌可以记成负数，第 n 个排队的等 n / rate 秒），不把对方的 429 当常态。
 * 要等的时长超过调用方给的上限（统一动作的 callTimeout）时不排队、不发请求，抛 RateLimitWaitError（统一动作记 failed_retryable）。
 * 只在本进程内共享：写动作与轮询都在 worker 里（一个进程），api 进程只有「测试连接」与只读查询偶尔用。
 *
 * 各接口的用量计划取对方文档（积加：仓库类每秒 2 次、补单与配货单列表每秒 1 次；17TRACK 每秒 3 次；SP-API createFeed
 * 0.0083/秒、突发 15，其余 Feeds 接口照官方模型文件）。订单同步沿用 SpApiQuota（待办 12，带优先级），这里不重复。
 * 等待用注入的 wait（测试里推进手动时钟），时间按注入的时钟算。没用现成的限流库：p-throttle 只按固定窗口、没有「预计要等多久」
 * 可以和调用时限比，SpApiQuota 是订单同步专用的优先级队列；这里要的只是「预约 + 等不及就放弃」，几十行自己写。
 */

/** 一个接口的用量计划：每秒恢复几个令牌、桶里最多几个（突发） */
export interface RatePlan {
  readonly rate: number;
  readonly burst: number;
}

interface Bucket {
  /** 可以是负数：已被排队的调用预约掉 */
  tokens: number;
  /** 上次补令牌的时刻（毫秒） */
  last: number;
}

export class RateLimiter {
  readonly #system: string;
  readonly #clock: Clock;
  readonly #wait: (ms: number) => Promise<void>;
  readonly #buckets = new Map<string, Bucket>();

  constructor(
    system: string,
    clock: Clock,
    wait: (ms: number) => Promise<void> = (ms) => sleep(ms),
  ) {
    this.#system = system;
    this.#clock = clock;
    this.#wait = wait;
  }

  #bucket(key: string, plan: RatePlan): Bucket {
    let bucket = this.#buckets.get(key);
    if (!bucket) {
      bucket = { tokens: plan.burst, last: this.#clock.now().getTime() };
      this.#buckets.set(key, bucket);
    }
    const now = this.#clock.now().getTime();
    const elapsed = Math.max(0, now - bucket.last) / 1000;
    bucket.tokens = Math.min(plan.burst, bucket.tokens + elapsed * plan.rate);
    bucket.last = now;
    return bucket;
  }

  /**
   * 取一个令牌：有就立即返回；没有就预约并等到轮到（先来先得）。要等的超过 maxWaitMs 时撤回预约，抛 RateLimitWaitError。
   * scope 是店铺（全局客户端传系统名），operation 是接口名
   */
  async acquire(
    scope: string,
    operation: string,
    plan: RatePlan,
    maxWaitMs: number,
  ): Promise<void> {
    const bucket = this.#bucket(`${scope} × ${operation}`, plan);
    bucket.tokens -= 1;
    if (bucket.tokens >= 0) return;
    const waitMs = Math.ceil((-bucket.tokens / plan.rate) * 1000);
    if (waitMs > maxWaitMs) {
      bucket.tokens += 1;
      throw new RateLimitWaitError(this.#system, operation, waitMs);
    }
    await this.#wait(waitMs);
  }

  /** 桶里此刻有几个令牌（排错与测试用；负数为已被预约） */
  available(scope: string, operation: string, plan: RatePlan): number {
    return this.#bucket(`${scope} × ${operation}`, plan).tokens;
  }
}

/** 不在统一动作里（轮询、测试连接）调用时，本地限速最多排队多久 */
export const DEFAULT_LIMIT_WAIT_MS = 60_000;

/** 按时钟分开：测试里各自的手动时钟互不影响；同一进程的真实现共用一个时钟，也就共用一组桶 */
const shared = new WeakMap<Clock, Map<string, RateLimiter>>();

/**
 * 本进程共用的限速器（按外部系统一个）：店铺级的真实现按店铺每次新建，令牌桶要跨实例共享
 */
export function sharedRateLimiter(system: string, clock: Clock): RateLimiter {
  let bySystem = shared.get(clock);
  if (!bySystem) {
    bySystem = new Map();
    shared.set(clock, bySystem);
  }
  let limiter = bySystem.get(system);
  if (!limiter) {
    limiter = new RateLimiter(system, clock);
    bySystem.set(system, limiter);
  }
  return limiter;
}

/** 调用前取令牌：等待上限取调用上下文里统一动作的 callTimeout，不在统一动作里为 DEFAULT_LIMIT_WAIT_MS */
export function takeToken(
  limiter: RateLimiter,
  scope: string,
  operation: string,
  plan: RatePlan,
): Promise<void> {
  return limiter.acquire(
    scope,
    operation,
    plan,
    currentCallContext()?.callTimeoutMs ?? DEFAULT_LIMIT_WAIT_MS,
  );
}
