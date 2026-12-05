import { sql } from 'drizzle-orm';
import type { Runtime } from '../src/modules/core';
import { transactionHooks, type TransactionHooks, type Tx } from '../src/modules/core/runtime';

/*
 * 两事务屏障（规格 Testing「接缝与替身」两事务交错 S-20，合并期待办 03）：两个连接各开一个事务，在指定点停住，按给定顺序提交。
 * 手动时钟加串行的 t.runJobs 只能顺序执行，测不出交错；5.3 竞争表、确认与降回、流水线提交段与新来信等并发测试都用它。
 *
 * 用法：两方各是一个异步函数，里面照常调用业务函数或 core 的 transaction()（不用改被测代码）。屏障经 core 事务的测试接缝
 * （runtime.ts 的 transactionHooks，生产不设）认出每一方开的事务：
 * 1. 先跑第一方，直到它的第 n 个事务（pauseAt，默认第 1 个）走到提交前停住，或这一方已经跑完；
 * 2. 再跑第二方，直到它同样停在提交前、被锁住（在等别的事务的行锁或咨询锁，pg_blocking_pids 判断），或已经跑完；
 * 3. 按 commitOrder 依次放行：先放行的提交并跑完，再跑 between（两次提交之间从外面看一眼），再放行另一方。
 * 第二方被第一方的锁挡住时只能第一方先提交；这时要求先提交第二方会报错（交错不成立），两方仍各自跑完、连接不悬着。
 */

export type Side = 'first' | 'second';

export interface InterleaveOptions {
  /** 提交顺序，默认先第一方后第二方 */
  readonly commitOrder?: readonly [Side, Side];
  /** 各方停在它开的第几个事务的提交前（从 1 数），默认第 1 个；之前之后的事务照常提交 */
  readonly pauseAt?: Partial<Record<Side, number>>;
  /** 先放行的一方跑完之后、放行另一方之前调用（从外面看第一次提交的效果） */
  readonly between?: () => Promise<void>;
  /** 等一方停住或被锁住的上限，默认 10 秒 */
  readonly timeoutMs?: number;
}

export interface Interleaving<A, B> {
  readonly first: PromiseSettledResult<A>;
  readonly second: PromiseSettledResult<B>;
  /** 第二方停住时是在等锁（没走到提交前）：条件更新的第二个抢占者就是这样，等第一方提交后影响 0 行 */
  readonly secondBlocked: boolean;
}

interface SideRun<T> {
  readonly result: Promise<PromiseSettledResult<T>>;
  readonly settled: () => boolean;
  readonly paused: () => boolean;
  /** 这一方当前事务的后端进程号（判断是否在等锁） */
  readonly pid: () => number | null;
  release(): void;
}

function startSide<T>(fn: () => Promise<T>, pauseAt: number): SideRun<T> {
  let opened = 0;
  let pid: number | null = null;
  let pausedTx: Tx | null = null;
  let paused = false;
  let released = false;
  let settled = false;
  let open: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => (open = resolve));
  const hooks: TransactionHooks = {
    async afterBegin(tx) {
      opened += 1;
      const { rows } = await tx.db.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
      pid = rows[0]?.pid ?? null;
      if (opened === pauseAt) pausedTx = tx;
    },
    async beforeCommit(tx) {
      if (tx !== pausedTx || released) return;
      paused = true;
      await gate;
    },
  };
  const result = transactionHooks
    .run(hooks, fn)
    .then(
      (value): PromiseSettledResult<T> => ({ status: 'fulfilled', value }),
      (reason: unknown): PromiseSettledResult<T> => ({ status: 'rejected', reason }),
    )
    .finally(() => {
      settled = true;
    });
  return {
    result,
    settled: () => settled,
    paused: () => paused && !released,
    pid: () => pid,
    release() {
      released = true;
      open();
    },
  };
}

async function isBlocked(runtime: Runtime, pid: number | null): Promise<boolean> {
  if (pid === null) return false;
  const { rows } = await runtime.db.execute<{ n: number }>(
    sql`SELECT cardinality(pg_blocking_pids(${pid}::int))::int AS n`,
  );
  return (rows[0]?.n ?? 0) > 0;
}

/** 等这一方停在提交前、跑完，或（允许时）被锁住；返回是否被锁住 */
async function settleOrPause(
  runtime: Runtime,
  side: SideRun<unknown>,
  name: Side,
  options: { allowBlocked: boolean; timeoutMs: number },
): Promise<boolean> {
  const deadline = Date.now() + options.timeoutMs;
  for (;;) {
    if (side.settled() || side.paused()) return false;
    if (options.allowBlocked && (await isBlocked(runtime, side.pid()))) return true;
    if (Date.now() > deadline) {
      throw new Error(
        `两事务屏障：${name === 'first' ? '第一方' : '第二方'}没有停在提交前，也没有跑完`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** 让两方的事务交错执行：见本文件开头 */
export async function interleave<A, B>(
  runtime: Runtime,
  sides: { readonly first: () => Promise<A>; readonly second: () => Promise<B> },
  options: InterleaveOptions = {},
): Promise<Interleaving<A, B>> {
  const [leader] = options.commitOrder ?? ['first', 'second'];
  const timeoutMs = options.timeoutMs ?? 10_000;
  const first = startSide(sides.first, options.pauseAt?.first ?? 1);
  let second: SideRun<B> | null = null;
  const releaseAll = async () => {
    first.release();
    second?.release();
    await Promise.all([first.result, second?.result]);
  };
  try {
    // 第一方在等锁说明被别的连接挡住（测试自己的写法问题），不算停住
    await settleOrPause(runtime, first, 'first', { allowBlocked: false, timeoutMs });
    second = startSide(sides.second, options.pauseAt?.second ?? 1);
    const secondBlocked = await settleOrPause(runtime, second, 'second', {
      allowBlocked: true,
      timeoutMs,
    });
    if (leader === 'second' && secondBlocked) {
      throw new Error('两事务屏障：第二方在等第一方的锁，不能先提交第二方（交错不成立）');
    }
    const [lead, follow] = leader === 'first' ? [first, second] : [second, first];
    lead.release();
    await lead.result;
    await options.between?.();
    follow.release();
    return { first: await first.result, second: await second.result, secondBlocked };
  } catch (error) {
    await releaseAll();
    throw error;
  }
}
