import { addDays, businessDate } from '@forcome/calendar';
import { and, asc, eq, gte, lte, min, ne } from 'drizzle-orm';
import { alertClip, type AlertFinding } from './alerts';
import { handleJob, type AnyJobDefinition, type JobContext, type JobHandler } from './jobs';
import type { PeriodicJobDefinition, SchedulePayload } from './queues';
import { transaction, type Runtime } from './runtime';
import { periodicRun, type PeriodicRunStatus } from './schema';
import type { SelfCheckProbe } from './self-check';

/*
 * 周期任务按业务日期幂等（规格 1.4 N-S10、S-6，1.8「周期任务运行记录 · running、failed」，ADR 0008 第四批修订第五轮）：
 * cron 任务的载荷是 {}，单例键挂不上，由处理者算出业务日期，以「任务名 + 业务日期」写一行 core.periodic_run。
 * - 只有 done 直接跳过；看到 running 就续跑（同一任务同一时刻只有一条在跑由 stately 保证，见 queues.ts，所以 running 只可能是
 *   上一个持有者已死——任务过期或心跳丢失 pg-boss 才会再派）；failed 同样续跑。不设「运行中超时」；
 * - 每次运行先按日期先后补回看窗口内没做完的期（running、failed，或按周期该有却没有记录的），再做本期；
 * - 一期失败置 failed、接着做后面的期，最后统一抛错交给 pg-boss 按 30 分钟重试（协调者 2026-12-05）。前提是各期互不依赖：
 *   runPeriod(某期) 只处理属于这一期的数据（例：月末批次只取该月的明细，不取「到该月为止全部未结的」），跳过失败的一期才不会把
 *   它的数据算进后一期；
 * - 首次部署不回补：只补「这个任务最早一条记录之后」该有却没有记录的期，一条记录都没有时只做本期（否则上线当天抽检会补挑上线前
 *   7 天、批次补生成上线前 3 个月；协调者 2026-12-05）；
 * - 窗口内有 failed 的期、过了回看窗口仍没做完的期，由自检（periodicRunProbe）报出来。
 */

/** 一期多长 */
export type PeriodUnit = 'day' | 'week' | 'month';

/** 按业务日期幂等的周期任务怎么取期（definePeriodicJob 的 businessDate） */
export interface BusinessDateCadence {
  /** 一期多长：天、周（周一起）、月（1 日起） */
  readonly unit: PeriodUnit;
  /** 本期 = 运行时刻（北京时间）所在那一期往前数几期：抽检取前一天为 1，知识周任务取本周为 0，月末批次取上月为 1 */
  readonly offset: number;
  /** 回看窗口：本期之前再看几期（抽检 7 天、知识周任务 4 周、月末批次 3 个月） */
  readonly lookback: number;
}

const UNIT_WORDS: Record<PeriodUnit, string> = { day: '天', week: '周', month: '个月' };

/** 某个日期所在那一期的第一天 */
export function periodStart(date: string, unit: PeriodUnit): string {
  if (unit === 'day') return addDays(date, 0);
  if (unit === 'week') {
    const day = new Date(`${date}T00:00:00Z`).getUTCDay();
    return addDays(date, -((day + 6) % 7));
  }
  return `${date.slice(0, 7)}-01`;
}

/** 一期的第一天往前（n < 0）或往后挪 n 期 */
export function shiftPeriod(start: string, unit: PeriodUnit, n: number): string {
  if (unit === 'day') return addDays(start, n);
  if (unit === 'week') return addDays(start, 7 * n);
  const months = Number(start.slice(0, 4)) * 12 + Number(start.slice(5, 7)) - 1 + n;
  const year = Math.floor(months / 12);
  const month = (months % 12) + 1;
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01`;
}

/** 运行时刻的本期与回看窗口的起点（窗口 = [起点, 本期)） */
export function periodWindow(
  now: Date,
  cadence: BusinessDateCadence,
): { readonly current: string; readonly windowStart: string } {
  const current = shiftPeriod(
    periodStart(businessDate(now), cadence.unit),
    cadence.unit,
    -cadence.offset,
  );
  return { current, windowStart: shiftPeriod(current, cadence.unit, -cadence.lookback) };
}

/** [from, to) 之间各期的第一天，按先后 */
function periodsBetween(from: string, to: string, unit: PeriodUnit): string[] {
  const periods: string[] = [];
  for (let period = from; period < to; period = shiftPeriod(period, unit, 1)) {
    periods.push(period);
  }
  return periods;
}

/** 做一期：只处理属于这一期的数据，按子项幂等续跑；每做完一个子项看一次 context.signal，触发了就返回（不算做完） */
export type RunPeriod = (businessDate: string, context: JobContext) => Promise<void>;

/** 一次运行的结果（日志与测试用） */
export interface PeriodicRunReport {
  /** 这次做完的期（按先后） */
  readonly done: readonly string[];
  readonly failed: readonly string[];
  /** context.signal 触发、停手时正在做或还没做的那一期 */
  readonly stoppedAt?: string;
}

/** 失败的错误写进运行记录的长度上限 */
const ERROR_MAX = 2_000;

function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.length > ERROR_MAX ? `${text.slice(0, ERROR_MAX - 1)}…` : text;
}

/** 这次要做的期：窗口内不是 done 的（最早一条记录之前没记录的不补），再加上没做完的本期 */
async function duePeriods(
  runtime: Runtime,
  name: string,
  cadence: BusinessDateCadence,
  now: Date,
): Promise<string[]> {
  const { current, windowStart } = periodWindow(now, cadence);
  const rows = await runtime.db
    .select({ businessDate: periodicRun.businessDate, status: periodicRun.status })
    .from(periodicRun)
    .where(
      and(
        eq(periodicRun.jobName, name),
        gte(periodicRun.businessDate, windowStart),
        lte(periodicRun.businessDate, current),
      ),
    );
  const statusOf = new Map(rows.map((row) => [row.businessDate, row.status]));
  const [first] = await runtime.db
    .select({ date: min(periodicRun.businessDate) })
    .from(periodicRun)
    .where(eq(periodicRun.jobName, name));
  const firstRecorded = first?.date ?? null;
  const due = periodsBetween(windowStart, current, cadence.unit).filter((period) => {
    const status = statusOf.get(period);
    if (status === 'done') return false;
    // 按周期该有却没有记录的：只补最早一条记录之后的（首次部署不回补）
    if (status === undefined) return firstRecorded !== null && period > firstRecorded;
    return true;
  });
  if (statusOf.get(current) !== 'done') due.push(current);
  return due;
}

/** 开始（或续跑）一期：已是 done 的（并发的另一次刚做完）返回 false */
async function markRunning(runtime: Runtime, name: string, period: string): Promise<boolean> {
  return transaction(runtime, async (tx) => {
    const rows = await tx.db
      .insert(periodicRun)
      .values({ jobName: name, businessDate: period, status: 'running', startedAt: tx.now })
      .onConflictDoUpdate({
        target: [periodicRun.jobName, periodicRun.businessDate],
        set: { status: 'running', startedAt: tx.now, finishedAt: null, error: null },
        setWhere: ne(periodicRun.status, 'done'),
      })
      .returning({ status: periodicRun.status });
    return rows.length > 0;
  });
}

async function markFinished(
  runtime: Runtime,
  name: string,
  period: string,
  status: Exclude<PeriodicRunStatus, 'running'>,
  error?: string,
): Promise<void> {
  await transaction(runtime, async (tx) => {
    await tx.db
      .update(periodicRun)
      .set(
        status === 'done'
          ? { status, finishedAt: tx.now, error: null }
          : { status, finishedAt: null, error: error ?? null },
      )
      .where(and(eq(periodicRun.jobName, name), eq(periodicRun.businessDate, period)));
  });
}

/**
 * 按业务日期跑一次周期任务（handleByBusinessDate 的处理者本体，测试也可直接调）：先补回看窗口内没做完的期，再做本期；
 * 一期失败置 failed、接着做后面的，最后统一抛错；context.signal 触发就停手返回，正在做的那一期留在 running（下一次续跑）
 */
export async function runByBusinessDate(
  job: PeriodicJobDefinition,
  runPeriod: RunPeriod,
  context: JobContext,
): Promise<PeriodicRunReport> {
  const cadence = job.businessDate;
  if (!cadence) throw new Error(`周期任务没有设业务日期：${job.name}`);
  const { runtime, logger, signal } = context;
  const due = await duePeriods(runtime, job.name, cadence, runtime.clock.now());
  const done: string[] = [];
  const failed: { period: string; error: unknown }[] = [];
  for (const period of due) {
    if (signal.aborted) {
      return { done, failed: failed.map((f) => f.period), stoppedAt: period };
    }
    if (!(await markRunning(runtime, job.name, period))) continue;
    try {
      await runPeriod(period, context);
    } catch (error) {
      logger.error({ err: error, businessDate: period }, '周期任务这一期失败');
      await markFinished(runtime, job.name, period, 'failed', errorText(error));
      failed.push({ period, error });
      continue;
    }
    // 子项之间停手了：这一期没做完，留在 running，下一次（重试或下一个周期）续跑
    if (signal.aborted) {
      return { done, failed: failed.map((f) => f.period), stoppedAt: period };
    }
    await markFinished(runtime, job.name, period, 'done');
    done.push(period);
  }
  if (failed.length > 0) {
    throw new AggregateError(
      failed.map((f) => f.error),
      `周期任务 ${job.name} 有 ${failed.length} 期失败：${failed.map((f) => f.period).join('、')}`,
    );
  }
  return { done, failed: [] };
}

/**
 * 按业务日期幂等的周期任务的处理者（definePeriodicJob 带 businessDate 的）：见本文件开头。runPeriod 只处理属于这一期的数据、
 * 各期互不依赖，按自己的子项幂等续跑（回归按样例、清理按批、抽检按「意图 + 日期」、知识周任务按簇，月末批次另有「生产厂 + 月份」
 * 唯一约束），每做完一个子项看一次 context.signal——任务过期或 worker 停止时触发，pg-boss 判过期只改任务状态、停不了还在跑的 JS，
 * 不停手的话重试就会与它重叠
 */
export function handleByBusinessDate(
  job: PeriodicJobDefinition,
  runPeriod: RunPeriod,
): JobHandler<SchedulePayload> {
  if (!job.businessDate) throw new Error(`周期任务没有设业务日期：${job.name}`);
  return handleJob(job, async (_payload, context) => {
    const report = await runByBusinessDate(job, runPeriod, context);
    if (report.done.length > 0 || report.stoppedAt) context.logger.info(report, '周期任务已运行');
  });
}

/**
 * 自检「周期任务」（规格 1.4、1.8，协调者 2026-12-05）：按业务日期幂等的周期任务
 * ① 回看窗口内有 failed 的期：立即报出来，带错误（重试与下一次运行还会续跑，但要有人知道它在失败）；
 * ② 过了回看窗口仍没做完的期（running、failed，或最早一条记录之后该有却没有记录的）：不会再自动补，写运维告警，直到那一期做完。
 * 每个任务一条（键 periodic_run:任务名），列出日期
 */
export function periodicRunProbe(jobs: readonly AnyJobDefinition[]): SelfCheckProbe {
  const periodic = jobs.filter(
    (job): job is PeriodicJobDefinition =>
      job.kind === 'periodic' && (job as PeriodicJobDefinition).businessDate !== undefined,
  );
  return {
    name: '周期任务',
    async check({ db, now }) {
      const findings: AlertFinding[] = [];
      for (const job of periodic) {
        const cadence = job.businessDate!;
        const { current, windowStart } = periodWindow(now, cadence);
        const rows = await db
          .select({
            businessDate: periodicRun.businessDate,
            status: periodicRun.status,
            error: periodicRun.error,
          })
          .from(periodicRun)
          .where(and(eq(periodicRun.jobName, job.name), lte(periodicRun.businessDate, current)))
          .orderBy(asc(periodicRun.businessDate));
        if (rows.length === 0) continue;
        const firstRecorded = rows[0]!.businessDate;
        const byDate = new Map(rows.map((row) => [row.businessDate, row]));
        const failing = rows.filter(
          (row) => row.status === 'failed' && row.businessDate >= windowStart,
        );
        const stale = periodsBetween(firstRecorded, windowStart, cadence.unit).filter(
          (period) => byDate.get(period)?.status !== 'done',
        );
        const problems: string[] = [];
        if (failing.length > 0) {
          const last = failing[failing.length - 1]!;
          problems.push(
            `业务日期 ${failing.map((row) => row.businessDate).join('、')} 失败${
              last.error ? `（${alertClip(last.error)}）` : ''
            }，重试与下一次运行会续跑`,
          );
        }
        if (stale.length > 0) {
          problems.push(
            `业务日期 ${stale.join('、')} 过了回看窗口（${cadence.lookback} ${UNIT_WORDS[cadence.unit]}）仍没做完，不会再自动补`,
          );
        }
        if (problems.length === 0) continue;
        findings.push({
          key: `periodic_run:${job.name}`,
          subject: `周期任务 ${job.name}`,
          problem: problems.join('；'),
        });
      }
      return findings;
    },
  };
}
