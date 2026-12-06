import type { ModelBreakerState, ModelCallOutcome, ModelUse } from '@forcome/contracts';
import { and, eq, gte, inArray, lte, or, sql } from 'drizzle-orm';
import type { DbExecutor } from '../core';
import { modelBreaker, modelBreakerChange, modelCall } from './schema';

/*
 * 熔断（规格 4.6，口径 #19；ADR 0012 修订第 6 片落地）：按「用途 × 模型」，状态存 integration.model_breaker，api 与 worker 共用。
 * - 最近 5 分钟的熔断样本里失败 ≥ 5 次且失败率 ≥ 50% → 打开（条件更新 WHERE state = 'closed'，并发时只有一个改得动）；
 * - 打开 30 分钟后到点，第一个要用它的调用条件更新抢到半开、去试探：成功关闭，失败重新打开 30 分钟；试探调用超过时限 + 1 分钟没回写
 *   （进程死了）的可以再抢；
 * - 超时、5xx、网络错误、429、finish_reason=length、校验重试后仍不合格计失败；请求错误（其余 4xx）与调用方停止不进样本。
 * 起点数值待真实环境回放一天的调用量校准（待办 07「起点数值的校准」），终值写回规格与 ADR 0012。
 */

export const MODEL_BREAKER_WINDOW_MS = 5 * 60_000;
export const MODEL_BREAKER_MIN_FAILURES = 5;
export const MODEL_BREAKER_FAILURE_RATE = 0.5;
export const MODEL_BREAKER_OPEN_MS = 30 * 60_000;
/** 试探调用没回写多久后可以再抢：调用时限之外再宽限 1 分钟 */
export const MODEL_PROBE_GRACE_MS = 60_000;

/** 计熔断失败的结果 */
export const BREAKER_FAILURES: readonly ModelCallOutcome[] = [
  'timeout',
  'server_error',
  'network',
  'rate_limited',
  'length',
  'invalid_output',
];

export function countsAsBreakerFailure(outcome: ModelCallOutcome): boolean {
  return BREAKER_FAILURES.includes(outcome);
}

export interface BreakerRow {
  readonly state: ModelBreakerState;
  readonly openedAt: Date | null;
  readonly probeAt: Date | null;
  readonly probeStartedAt: Date | null;
  readonly openReason: {
    failures: number;
    total: number;
    byOutcome: Record<string, number>;
  } | null;
}

const CLOSED: BreakerRow = {
  state: 'closed',
  openedAt: null,
  probeAt: null,
  probeStartedAt: null,
  openReason: null,
};

/** 读几个「用途 × 模型」的熔断状态（没有行即关闭） */
export async function breakerStates(
  db: DbExecutor,
  keys: readonly { use: ModelUse; model: string }[],
): Promise<Map<string, BreakerRow>> {
  const result = new Map<string, BreakerRow>();
  if (keys.length === 0) return result;
  const rows = await db
    .select()
    .from(modelBreaker)
    .where(
      or(...keys.map((k) => and(eq(modelBreaker.use, k.use), eq(modelBreaker.model, k.model)))),
    );
  for (const key of keys) {
    const row = rows.find((r) => r.use === key.use && r.model === key.model);
    result.set(breakerKey(key.use, key.model), row ?? CLOSED);
  }
  return result;
}

export function breakerKey(use: ModelUse, model: string): string {
  return `${use}\u0000${model}`;
}

/**
 * 这个「用途 × 模型」现在能不能打：关闭能打；打开且到了试探时刻、或半开但试探已超时的，条件更新抢到半开就由这次调用去试探。
 * 返回 null 表示不能打（打开中、别人正在试探）
 */
export async function claimBreaker(
  db: DbExecutor,
  use: ModelUse,
  model: string,
  now: Date,
  timeoutMs: number,
): Promise<{ probe: boolean } | null> {
  const [row] = await db
    .select()
    .from(modelBreaker)
    .where(and(eq(modelBreaker.use, use), eq(modelBreaker.model, model)));
  if (!row || row.state === 'closed') return { probe: false };
  const staleProbe = new Date(now.getTime() - timeoutMs - MODEL_PROBE_GRACE_MS);
  const claimed = await db
    .update(modelBreaker)
    .set({ state: 'half_open', probeStartedAt: now, updatedAt: now })
    .where(
      and(
        eq(modelBreaker.id, row.id),
        or(
          and(eq(modelBreaker.state, 'open'), lte(modelBreaker.probeAt, now)),
          and(eq(modelBreaker.state, 'half_open'), lte(modelBreaker.probeStartedAt, staleProbe)),
        ),
      ),
    )
    .returning({ id: modelBreaker.id });
  if (claimed.length === 0) return null;
  if (row.state === 'open') {
    await db
      .insert(modelBreakerChange)
      .values({ use, model, fromState: 'open', toState: 'half_open', at: now });
  }
  return { probe: true };
}

async function ensureRow(db: DbExecutor, use: ModelUse, model: string, now: Date): Promise<void> {
  await db
    .insert(modelBreaker)
    .values({ use, model, state: 'closed', updatedAt: now })
    .onConflictDoNothing();
}

/**
 * 记一个熔断样本之后的状态变化（样本已随调用记录写进 model_call）：试探的结果关闭或重新打开；关闭状态下的失败按最近 5 分钟的样本
 * 判要不要打开。返回变成了什么状态（没变为 null）
 */
export async function recordBreakerSample(
  db: DbExecutor,
  sample: { use: ModelUse; model: string; failed: boolean; probe: boolean },
  now: Date,
): Promise<ModelBreakerState | null> {
  const { use, model } = sample;
  const where = and(eq(modelBreaker.use, use), eq(modelBreaker.model, model));
  if (sample.probe) {
    const next: ModelBreakerState = sample.failed ? 'open' : 'closed';
    const updated = await db
      .update(modelBreaker)
      .set(
        sample.failed
          ? {
              state: 'open',
              openedAt: now,
              probeAt: new Date(now.getTime() + MODEL_BREAKER_OPEN_MS),
              probeStartedAt: null,
              updatedAt: now,
            }
          : { state: 'closed', probeStartedAt: null, updatedAt: now },
      )
      .where(and(where, eq(modelBreaker.state, 'half_open')))
      .returning({ id: modelBreaker.id });
    if (updated.length === 0) return null;
    await db
      .insert(modelBreakerChange)
      .values({ use, model, fromState: 'half_open', toState: next, at: now });
    return next;
  }
  if (!sample.failed) return null;
  const since = new Date(now.getTime() - MODEL_BREAKER_WINDOW_MS);
  const rows = await db
    .select({ outcome: modelCall.outcome, n: sql<number>`count(*)`.mapWith(Number) })
    .from(modelCall)
    .where(
      and(
        eq(modelCall.use, use),
        eq(modelCall.requestedModel, model),
        eq(modelCall.breakerSample, true),
        gte(modelCall.startedAt, since),
        lte(modelCall.startedAt, now),
      ),
    )
    .groupBy(modelCall.outcome);
  const total = rows.reduce((sum, r) => sum + r.n, 0);
  const byOutcome: Record<string, number> = {};
  let failures = 0;
  for (const r of rows) {
    if (!countsAsBreakerFailure(r.outcome)) continue;
    failures += r.n;
    byOutcome[r.outcome] = r.n;
  }
  if (failures < MODEL_BREAKER_MIN_FAILURES || failures / total < MODEL_BREAKER_FAILURE_RATE) {
    return null;
  }
  await ensureRow(db, use, model, now);
  const opened = await db
    .update(modelBreaker)
    .set({
      state: 'open',
      openedAt: now,
      probeAt: new Date(now.getTime() + MODEL_BREAKER_OPEN_MS),
      probeStartedAt: null,
      openReason: { failures, total, byOutcome },
      updatedAt: now,
    })
    .where(and(where, eq(modelBreaker.state, 'closed')))
    .returning({ id: modelBreaker.id });
  if (opened.length === 0) return null;
  await db
    .insert(modelBreakerChange)
    .values({ use, model, fromState: 'closed', toState: 'open', at: now });
  return 'open';
}

/** 近 24 小时各「用途 × 模型」熔断打开的次数（P26「近 24h 切换」） */
export async function breakerOpenCounts(
  db: DbExecutor,
  uses: readonly ModelUse[],
  now: Date,
): Promise<Map<string, number>> {
  const since = new Date(now.getTime() - 24 * 3_600_000);
  const rows = await db
    .select({
      use: modelBreakerChange.use,
      model: modelBreakerChange.model,
      n: sql<number>`count(*)`.mapWith(Number),
    })
    .from(modelBreakerChange)
    .where(
      and(
        inArray(modelBreakerChange.use, [...uses]),
        eq(modelBreakerChange.toState, 'open'),
        eq(modelBreakerChange.fromState, 'closed'),
        gte(modelBreakerChange.at, since),
        lte(modelBreakerChange.at, now),
      ),
    )
    .groupBy(modelBreakerChange.use, modelBreakerChange.model);
  return new Map(rows.map((r) => [breakerKey(r.use, r.model), r.n]));
}
