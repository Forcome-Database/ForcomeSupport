import { BUSINESS_TIME_ZONE } from '@forcome/calendar';
import { z } from 'zod';
import { defineJob, type JobDefinition, type JobQueueSettings } from './jobs';
import type { BusinessDateCadence } from './periodic';

/*
 * 队列策略的预设（规格 1.2「队列策略」S-10、1.4「扫描任务」，ADR 0008 第四批修订）。业务队列一律用这几个函数（与 events.ts 的
 * subscribe）生成，种类写在定义上（JobDefinition.kind），test/jobs.test.ts 按种类逐条核对单例方式、重试与死信：
 *
 * | 种类 | 预设 | 策略 | singletonKey | 重试 |
 * |---|---|---|---|---|
 * | scan 扫描（每分钟、每 5 分钟） | defineScan | stately | 不带 | 不重试，下一轮再扫 |
 * | periodic 周期任务（每小时及更低频） | definePeriodicJob | stately | 不带 | 3 次，间隔 30 分钟 |
 * | object 单张对象的执行、流水线 | defineObjectJob | singleton | 对象 id（按载荷自动带） | 各自定 |
 * | subscription 订阅队列 | subscribe（events.ts） | standard | 不带 | 默认 5 次退避，用尽进死信 |
 *
 * pg-boss 12 的 singleton、stately 都允许「一条待执行 + 一条执行中」并存，执行完再发同键任务照样会建，所以「同一对象只处理一次」
 * 一律靠数据库唯一约束与条件更新（claim.ts），singletonKey 只作减负。
 * 扫描与周期任务不带 singletonKey、同一任务名共用一个槽：stately 的唯一索引（job_i3：队列名 + 状态 + 键，只到 active）与取任务时
 * 跳过已有 active 的键，使同一任务同一时刻最多一条在跑（第五轮核实 pg-boss 12.36.0）。这条保证的三个前提由这里的预设守住：
 * ① 不按日期加 singletonKey（tx.enqueue 对这两种拒绝带键）；② expireInSeconds 覆盖正常最长时长，长任务加 heartbeatSeconds = 60；
 * ③ 处理者每做完一个子项看一次 context.signal（periodic.ts 的 handleByBusinessDate）。
 */

/** 扫描与周期任务的时区 */
export const SCHEDULE_TIME_ZONE = BUSINESS_TIME_ZONE;

/** 周期任务失败后的重试：3 次，间隔 30 分钟（规格 1.4 S-02） */
export const PERIODIC_RETRY = { retryLimit: 3, retryDelay: 30 * 60 } as const;

/** 长任务的心跳（规格 1.4 ②）：worker 每 30 秒报一次，进程崩溃约 1 分钟就判失败转重试 */
export const LONG_TASK_HEARTBEAT_SECONDS = 60;

/** pg-boss 默认的过期时间（15 分钟）：周期任务给了更长的就算长任务 */
export const DEFAULT_EXPIRE_SECONDS = 15 * 60;

const schedulePayload = z.object({});
export type SchedulePayload = z.infer<typeof schedulePayload>;

const SCAN_CRON = /^(\*|\*\/\d+) \* \* \* \*$/;
const PERIODIC_CRON = /^\d+ \S+ \S+ \S+ \S+$/;

export interface ScanOptions {
  /** 一轮最长跑多久，默认 15 分钟 */
  readonly expireInSeconds?: number;
  /** 每个 worker 同时处理几个（同一扫描同一时刻本来只有一条在跑，一般不用） */
  readonly concurrency?: number;
}

/**
 * 扫描（规格 1.4：每分钟或每 5 分钟）：stately、不带 singletonKey、不重试（下一轮再扫），时区上海，worker 启动时也排一次。
 * 处理者按扫描时刻（运行时时钟）取候选，SQL 里一律用这个时刻（$now），不用数据库的 now()
 */
export function defineScan(
  name: string,
  cron: string,
  options: ScanOptions = {},
): JobDefinition<SchedulePayload> {
  if (!SCAN_CRON.test(cron)) {
    throw new Error(`扫描的周期是每分钟或每 N 分钟（如 * * * * *、*/5 * * * *）：${name} ${cron}`);
  }
  const job = defineJob(
    name,
    schedulePayload,
    {
      policy: 'stately',
      retryLimit: 0,
      ...(options.expireInSeconds ? { expireInSeconds: options.expireInSeconds } : {}),
    },
    { cron, tz: SCHEDULE_TIME_ZONE, runAtStartup: true },
    options.concurrency,
  );
  return { ...job, kind: 'scan' };
}

export interface PeriodicJobOptions {
  /** cron 表达式（上海时区），每小时及更低频：分钟一位必须是定值 */
  readonly cron: string;
  /**
   * 正常最长时长（秒）。不填为 pg-boss 默认的 15 分钟；给了更长的（知识周任务 2 小时，月末批次与调用记录清理 1 小时）就是长任务，
   * 自动加 heartbeatSeconds = 60
   */
  readonly expireInSeconds?: number;
  /** 按业务日期幂等的（抽检、知识周任务、月末批次）：一期多长、本期怎么取、回看几期；按当前状态算的不填 */
  readonly businessDate?: BusinessDateCadence;
}

/** 周期任务的定义：带回看规则（自检据此找过了回看窗口仍没做完的期） */
export interface PeriodicJobDefinition extends JobDefinition<SchedulePayload> {
  readonly kind: 'periodic';
  readonly businessDate?: BusinessDateCadence;
}

/**
 * 周期任务（规格 1.4：每小时及更低频）：stately、不带 singletonKey、失败重试 3 次间隔 30 分钟，时区上海。
 * 启动时不排：停机期间错过的时点由 pg-boss 的 missed: 'once' 补排一次，启动就跑会把每天 09:30 的抽检提前到启动那一刻。
 * 按业务日期幂等的用 periodic.ts 的 handleByBusinessDate 绑处理者
 */
export function definePeriodicJob(
  name: string,
  options: PeriodicJobOptions,
): PeriodicJobDefinition {
  if (!PERIODIC_CRON.test(options.cron)) {
    throw new Error(`周期任务每小时及更低频，cron 的分钟一位要是定值：${name} ${options.cron}`);
  }
  if (options.businessDate) validateCadence(name, options.businessDate);
  const long =
    options.expireInSeconds !== undefined && options.expireInSeconds > DEFAULT_EXPIRE_SECONDS;
  const queue: JobQueueSettings = {
    policy: 'stately',
    ...PERIODIC_RETRY,
    ...(options.expireInSeconds ? { expireInSeconds: options.expireInSeconds } : {}),
    ...(long ? { heartbeatSeconds: LONG_TASK_HEARTBEAT_SECONDS } : {}),
  };
  const job = defineJob(name, schedulePayload, queue, {
    cron: options.cron,
    tz: SCHEDULE_TIME_ZONE,
  });
  return {
    ...job,
    kind: 'periodic',
    ...(options.businessDate ? { businessDate: options.businessDate } : {}),
  };
}

function validateCadence(name: string, cadence: BusinessDateCadence): void {
  if (!Number.isInteger(cadence.offset) || cadence.offset < 0) {
    throw new Error(`业务日期的 offset 必须是非负整数：${name}`);
  }
  if (!Number.isInteger(cadence.lookback) || cadence.lookback < 0) {
    throw new Error(`回看窗口必须是非负整数：${name}`);
  }
}

/** 单张对象的执行可调的重试、过期与并发；策略固定 singleton */
export type ObjectJobSettings = Omit<JobQueueSettings, 'policy' | 'deadLetter'> & {
  /** 每个 worker 同时处理几个（跨对象并行，同一对象由 singleton 串行） */
  readonly concurrency?: number;
};

/**
 * 单张对象的执行与流水线（规格 1.2 S-10：approval.execute、channel.send_outbound、按工单的 ai.pipeline）：singleton 策略，
 * singletonKey = 对象 id——同一对象同时只有一条在跑、后来的排队，不同对象并行。tx.enqueue 按 singletonKeyOf(载荷) 自动带键，
 * 调用方不能另给。抢占后在同一事务里排它（claim.ts）
 */
export function defineObjectJob<T extends object>(
  name: string,
  payload: z.ZodType<T>,
  singletonKeyOf: (payload: T) => string,
  settings: ObjectJobSettings = {},
): JobDefinition<T> & { readonly kind: 'object' } {
  const { concurrency, ...queue } = settings;
  const job = defineJob(name, payload, { ...queue, policy: 'singleton' }, undefined, concurrency);
  return { ...job, kind: 'object', singletonKeyOf };
}
