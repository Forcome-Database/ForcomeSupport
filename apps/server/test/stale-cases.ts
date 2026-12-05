import type { StaleAfter } from '../src/modules/core';

/*
 * 判死的用例表（规格 1.8「判死」，协调者 2026-12-05：isStale 与 staleCondition 用同一张表对照）：
 * core/claim.test.ts 核对 isStale 的期望结果，core/claim.int.test.ts 把每一行放进库里用 staleCondition 算、与 isStale 逐条比。
 * 时限取发信记录那一行：排队过了下次尝试时刻 1 分钟、发送中最近一次活动超过 10 分钟
 */

export const STALE_RULE: StaleAfter = {
  pastNextAttempt: { minutes: 1 },
  sinceLastActivity: { minutes: 10 },
};

/** 扫描时刻 */
export const STALE_NOW = new Date('2026-09-11T02:20:00.000Z');

const ago = (ms: number) => new Date(STALE_NOW.getTime() - ms);
const MINUTE = 60_000;

export interface StaleCase {
  readonly name: string;
  readonly nextAttemptAt: Date | null;
  readonly lastActivityAt: Date;
  readonly stale: boolean;
}

export const STALE_CASES: readonly StaleCase[] = [
  {
    name: '没有下次尝试时刻、最近活动刚好 10 分钟前（边界上不算死）',
    nextAttemptAt: null,
    lastActivityAt: ago(10 * MINUTE),
    stale: false,
  },
  {
    name: '没有下次尝试时刻、最近活动 10 分钟零 1 毫秒前',
    nextAttemptAt: null,
    lastActivityAt: ago(10 * MINUTE + 1),
    stale: true,
  },
  {
    name: '没有下次尝试时刻、最近活动 9 分钟前',
    nextAttemptAt: null,
    lastActivityAt: ago(9 * MINUTE),
    stale: false,
  },
  {
    name: '下次尝试时刻刚好 1 分钟前（边界上不算死）',
    nextAttemptAt: ago(MINUTE),
    lastActivityAt: ago(60 * MINUTE),
    stale: false,
  },
  {
    name: '下次尝试时刻 1 分钟零 1 毫秒前',
    nextAttemptAt: ago(MINUTE + 1),
    lastActivityAt: ago(0),
    stale: true,
  },
  {
    name: '下次尝试时刻还没到：最近活动再久也不算死（等重试的不看最近活动）',
    nextAttemptAt: ago(-5 * MINUTE),
    lastActivityAt: ago(24 * 60 * MINUTE),
    stale: false,
  },
  {
    name: '下次尝试时刻已过 30 秒、在宽限内',
    nextAttemptAt: ago(30_000),
    lastActivityAt: ago(30 * MINUTE),
    stale: false,
  },
  {
    name: '最近活动在将来（时钟回拨、写入用了晚一点的时刻）不算死',
    nextAttemptAt: null,
    lastActivityAt: ago(-MINUTE),
    stale: false,
  },
];
