import { and, eq, getTableColumns, isNull, sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import type { AnyPgColumn, PgTable, PgUpdateSetSource } from 'drizzle-orm/pg-core';
import { toMilliseconds, type Duration } from './clock';
import { transaction, type Runtime, type Tx } from './runtime';

/*
 * 判死与抢占的公共写法（规格 1.8 表头「判死」、1.2「抢占与排执行任务同一事务」N-S9、S-7，ADR 0008 第四批修订第五轮）：
 * - 判死只看对象自己，不读 pg-boss 的任务表：对象停在中间态，有下次尝试时刻的（发信记录、审批项的 next_attempt_at，运行记录的下次重试
 *   时刻）过了它加宽限才算死；没有的，最近一次活动（last_activity_at）超过时限才算死。isStale 与 staleCondition 是同一条规则的
 *   两份实现（TS 与 SQL），claim.int.test.ts 用同一张用例表逐条对照；
 * - 判死之后条件更新抢占：WHERE 带读到的值（id、状态、last_activity_at 或 next_attempt_at），第二个抢占者影响 0 行（claimRow）；
 * - 抢到后排执行任务与这次条件更新在同一事务里提交，不会「抢到了、任务没排上」（claimEach）；执行任务开头照样先核状态、先对账，
 *   偶尔多排一条无害。
 * 时间一律用扫描时刻（tx.now、运行时时钟，$now），不用数据库的 now()。
 */

/** 判死的时限：只看对象自己的两个时刻 */
export interface StaleAfter {
  /** 有下次尝试时刻的：过了它这么久仍停在原状态才算死（流水线 waiting_model 2 分钟、发信排队 1 分钟、审批项等重试 2 分钟） */
  readonly pastNextAttempt: Duration;
  /** 没有下次尝试时刻的：最近一次活动之后这么久没动静才算死（流水线 running 15 分钟、发信发送中与审批执行中 10 分钟） */
  readonly sinceLastActivity: Duration;
}

/** 判死要读的对象自己的两个时刻 */
export interface Liveness {
  /** 下次尝试时刻；没有（不在等重试）为空 */
  readonly nextAttemptAt?: Date | null;
  readonly lastActivityAt: Date;
}

/**
 * 对象是否已死（纯函数）：有下次尝试时刻的，此刻超过「下次尝试时刻 + 宽限」；没有的，此刻超过「最近一次活动 + 时限」。
 * 恰好在边界上的不算死（「超过」）
 */
export function isStale(subject: Liveness, rule: StaleAfter, now: Date): boolean {
  const [since, limit] = subject.nextAttemptAt
    ? [subject.nextAttemptAt, rule.pastNextAttempt]
    : [subject.lastActivityAt, rule.sinceLastActivity];
  return now.getTime() > since.getTime() + toMilliseconds(limit);
}

/** staleCondition 的列：可以是表的列，也可以是算出来的表达式（例：审批单取各项等重试的最早 next_attempt_at） */
export interface LivenessColumns {
  readonly nextAttemptAt?: SQLWrapper;
  readonly lastActivityAt: SQLWrapper;
}

function timestamp(now: Date): SQL {
  return sql`${now.toISOString()}::timestamptz`;
}

function plus(column: SQLWrapper, duration: Duration): SQL {
  return sql`(${column} + make_interval(secs => ${toMilliseconds(duration) / 1000}::double precision))`;
}

/** 同一条判死规则的 SQL 片段：扫描取候选时放进 WHERE，now 传扫描时刻（$now） */
export function staleCondition(columns: LivenessColumns, rule: StaleAfter, now: Date): SQL {
  const idle = sql`${plus(columns.lastActivityAt, rule.sinceLastActivity)} < ${timestamp(now)}`;
  if (!columns.nextAttemptAt) return sql`(${idle})`;
  const next = columns.nextAttemptAt;
  return sql`(CASE WHEN ${next} IS NOT NULL THEN ${plus(next, rule.pastNextAttempt)} < ${timestamp(now)} ELSE ${idle} END)`;
}

/**
 * 条件更新抢占：UPDATE 表 SET … WHERE 每一列 = 读到的值（时间按毫秒比——写入一律用 tx.now；null 用 IS NULL）RETURNING。
 * 抢到返回 true；别的扫描、执行任务或人已经改了它（第二个抢占者）影响 0 行，返回 false。抢到后在同一个 tx 里排任务
 */
export async function claimRow<T extends PgTable>(
  tx: Tx,
  table: T,
  seen: Partial<T['$inferSelect']>,
  set: PgUpdateSetSource<T>,
): Promise<boolean> {
  const columns = getTableColumns(table) as Record<string, AnyPgColumn>;
  const conditions = Object.entries(seen).map(([key, value]) => {
    const column = columns[key];
    if (!column) throw new Error(`表上没有列 ${key}`);
    if (value === null || value === undefined) return isNull(column);
    if (value instanceof Date) {
      return sql`date_trunc('milliseconds', ${column}) = ${timestamp(value)}`;
    }
    return eq(column, value);
  });
  if (conditions.length === 0) throw new Error('抢占的条件更新要带读到的值');
  const rows = await tx.db
    .update(table)
    .set(set)
    .where(and(...conditions))
    .returning({ claimed: sql<number>`1` });
  return rows.length > 0;
}

/** claimEach 的结果 */
export interface ClaimReport {
  /** 抢到并排好了后续的 */
  readonly claimed: number;
  /** 没抢到的（别人先改了） */
  readonly lost: number;
}

/**
 * 扫描的抢占骨架：每个候选一个事务——先 claim（条件更新，带读到的值），抢到才在同一事务里 then（排执行任务等）；then 抛错连抢占
 * 一起回滚。一个候选出错不挡后面的：记日志、接着做，最后统一抛错（扫描不重试，下一轮再扫；失败任务另有自检告警）
 */
export async function claimEach<R>(
  runtime: Runtime,
  rows: readonly R[],
  claim: (tx: Tx, row: R) => Promise<boolean>,
  then: (tx: Tx, row: R) => Promise<unknown>,
): Promise<ClaimReport> {
  let claimed = 0;
  let lost = 0;
  const errors: unknown[] = [];
  for (const row of rows) {
    try {
      const won = await transaction(runtime, async (tx) => {
        if (!(await claim(tx, row))) return false;
        await then(tx, row);
        return true;
      });
      if (won) claimed += 1;
      else lost += 1;
    } catch (error) {
      runtime.logger.error({ err: error }, '抢占后续出错，这一条已回滚');
      errors.push(error);
    }
  }
  if (errors.length > 0) {
    throw new AggregateError(errors, `抢占出错 ${errors.length} 条（抢到 ${claimed} 条）`);
  }
  return { claimed, lost };
}
