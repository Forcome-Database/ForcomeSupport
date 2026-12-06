import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { sql } from 'drizzle-orm';
import { fromDrizzle, type JobOptions, type PgBoss } from 'pg-boss';
import { systemClock, type Clock } from './clock';
import { closeDatabase, createDatabase, type Database, type DbTransaction } from './db';
import type { EventDefinition, EventRegistry } from './events';
import {
  createJobQueue,
  EVENT_ENVELOPE_KEY,
  mayBeDeduplicated,
  type JobDefinition,
  type JobQueueRole,
} from './jobs';
import type { Logger } from './logger';

/** 加锁顺序不对时怎么办（规格 1.2 C-02，locks.ts）：开发与测试环境当场抛错，生产只记错误日志 */
export type LockOrderViolation = 'throw' | 'log';

/** 进程级依赖：数据库、任务队列、时钟与事件注册表。由入口组装，测试里换成测试库与手动时钟 */
export interface Runtime {
  readonly db: Database;
  readonly boss: PgBoss;
  readonly clock: Clock;
  /**
   * 「事件 → 订阅队列」注册表（规格 1.2，组装根 jobs.ts 的 eventRegistry）：tx.publish 按它扇出。
   * 由入口传给 startRuntime（必填），不会因为哪个进程漏传而把事件静默丢掉
   */
  readonly events: EventRegistry;
  /** 进程的日志（没有订阅方的事件、生产环境的加锁顺序问题记在这里） */
  readonly logger: Logger;
  /** 加锁顺序不对时：throw（默认，开发与测试）或 log（生产） */
  readonly lockOrderViolation: LockOrderViolation;
  /**
   * 历史邮件回放（待办 26）：流水线照常跑、「当前时间」注入为邮件时间，但提醒与通知关闭（规格「历史导入与切换」）。
   * 回放的入口用 replay: true 组装运行时；不填为实时
   */
  readonly replay?: boolean;
  /** 来信附件的存放目录（绝对路径，配置 ATTACHMENT_DIR；channel 的附件存储用，待办 09） */
  readonly attachmentDir: string;
}

/** 一个业务事务：所有写入、审计与发出的任务同时提交或同时回滚 */
export interface Tx {
  readonly db: DbTransaction;
  /** 本事务的「当前时间」：事务开始时从时钟取一次，事务内所有写入共用；SQL 里的时间一律用它（$now），不用数据库的 now() */
  readonly now: Date;
  /** 是否在历史回放里（Runtime.replay）：站内通知的写入据此不产生通知，要另发提醒的调用方也据此跳过 */
  readonly replay: boolean;
  /**
   * 在本事务内插入后台任务（发件箱），返回任务 ID。
   * 有意去重（singletonKey、singletonSeconds，或队列策略不是 standard）且已有同类任务时返回 null；
   * 其余情况插不进去一律报错，不静默丢事件。单张对象的执行（defineObjectJob）按载荷自动带 singletonKey，
   * 扫描与周期任务不能带 singletonKey（规格 1.4 前提 ①）
   */
  enqueue<T extends object>(
    job: JobDefinition<T>,
    payload: T,
    options?: JobOptions,
  ): Promise<string | null>;
  /**
   * 发布领域事件（规格 1.2）：按运行时的注册表对每个订阅队列各插一条任务，与本事务一起提交；没有订阅方只记日志。
   * 每条任务另带信封（事件 id、发生时刻，处理者经 JobContext.event 读），业务载荷不用管
   */
  publish<T extends object>(event: EventDefinition<T>, payload: T): Promise<void>;
}

/** 事件信封：同一次发布扇出到各订阅队列的任务带同一个 id */
export interface EventEnvelope {
  readonly id: string;
  /** 发布所在事务的「当前时间」（tx.now） */
  readonly occurredAt: string;
}

/**
 * 事务的测试接缝（两事务屏障，apps/server/test/tx-barrier.ts）：测试在某个异步上下文里设了钩子，这个上下文里开的事务在开始后、
 * 提交前各调一次，借此停住事务、按给定顺序提交。生产不设（getStore 为空），不从 core/index.ts 导出
 */
export interface TransactionHooks {
  afterBegin?(tx: Tx): Promise<void>;
  beforeCommit?(tx: Tx): Promise<void>;
}
export const transactionHooks = new AsyncLocalStorage<TransactionHooks>();

/** 事务内部的状态（加锁顺序登记等，locks.ts 用），不放在 Tx 接口上 */
export interface TxState {
  readonly runtime: Runtime;
  /** 本事务已锁的对象：种类 → 已锁的 id */
  readonly locked: Map<string, Set<string>>;
}
const txStates = new WeakMap<Tx, TxState>();

/** 取事务内部的状态（只给 core 内部用） */
export function txState(tx: Tx): TxState {
  const state = txStates.get(tx);
  if (!state) throw new Error('不是 core 的 transaction() 开的事务');
  return state;
}

export async function transaction<T>(runtime: Runtime, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const hooks = transactionHooks.getStore();
  return runtime.db.transaction(async (db) => {
    const send = async (name: string, data: object, options: JobOptions | undefined) =>
      runtime.boss.send(name, data, { ...options, db: fromDrizzle(db, sql) });
    const tx: Tx = {
      db,
      now: runtime.clock.now(),
      replay: runtime.replay === true,
      async enqueue(job, payload, options) {
        const data = job.payload.parse(payload);
        if ((job.kind === 'scan' || job.kind === 'periodic') && options?.singletonKey) {
          throw new Error(`扫描与周期任务不带 singletonKey（同一任务名共用一个槽）：${job.name}`);
        }
        if (job.kind === 'object' && options?.singletonKey !== undefined) {
          throw new Error(`单张对象的执行按载荷自动带 singletonKey，不能另给：${job.name}`);
        }
        const key = job.singletonKeyOf?.(data);
        const id = await send(
          job.name,
          data,
          key === undefined ? options : { ...options, singletonKey: key },
        );
        if (id === null && !mayBeDeduplicated(job, { ...options, singletonKey: key })) {
          throw new Error(`任务未插入：${job.name}`);
        }
        return id;
      },
      async publish(event, payload) {
        const data = event.payload.parse(payload);
        const subscriptions = runtime.events.subscriptionsOf(event);
        if (subscriptions.length === 0) {
          runtime.logger.debug({ event: event.name }, '事件没有订阅方');
          return;
        }
        const envelope: EventEnvelope = { id: randomUUID(), occurredAt: tx.now.toISOString() };
        for (const subscription of subscriptions) {
          // 订阅队列是 standard 策略、不带 singletonKey：插不进去一律报错
          const id = await send(
            subscription.name,
            { ...data, [EVENT_ENVELOPE_KEY]: envelope },
            undefined,
          );
          if (id === null)
            throw new Error(`事件未送达订阅队列：${event.name} → ${subscription.name}`);
        }
      },
    };
    txStates.set(tx, { runtime, locked: new Map() });
    if (hooks?.afterBegin) await hooks.afterBegin(tx);
    const result = await fn(tx);
    if (hooks?.beforeCommit) await hooks.beforeCommit(tx);
    return result;
  });
}

/**
 * 事务级咨询锁（pg_advisory_xact_lock）：同一个键的事务排队执行，提交或回滚时自动释放。
 * 「先查再写」要互斥时用它（店铺配置的查重、同一客户或同一封邮件的归并），键写成「模块.用途:对象」。
 */
export async function advisoryLock(tx: Tx, key: string): Promise<void> {
  await tx.db.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${key}))`);
}

export interface RuntimeOptions {
  role: JobQueueRole;
  logger: Logger;
  /** 组装根的事件注册表（apps/server/src/jobs.ts 的 eventRegistry）；不发布事件的进程与测试传 NO_SUBSCRIPTIONS */
  events: EventRegistry;
  /** 默认系统时钟；测试与回放传手动时钟 */
  clock?: Clock;
  /** 数据库连接池上限；不填用 createDatabase 的默认值 */
  poolMax?: number;
  /** 历史邮件回放的运行时（待办 26）：提醒与通知关闭 */
  replay?: boolean;
  /** 加锁顺序不对时怎么办，默认 throw；生产环境传 log（lockOrderViolationFor） */
  lockOrderViolation?: LockOrderViolation;
  /** 来信附件的存放目录（AppConfig.attachmentDir）；收信的进程（api、worker、历史回放）必传，不填为当前目录下的 data/attachments */
  attachmentDir?: string;
}

export interface RunningRuntime {
  readonly runtime: Runtime;
  /** 停止任务队列（graceful 时等正在处理的任务结束）并关闭数据库连接 */
  readonly stop: (options?: { graceful?: boolean; timeoutMs?: number }) => Promise<void>;
}

/** 按进程角色组装并启动运行时：数据库连接池 + pg-boss（api、worker、migrate 与测试共用） */
export async function startRuntime(
  databaseUrl: string,
  options: RuntimeOptions,
): Promise<RunningRuntime> {
  const db = createDatabase(databaseUrl, {
    max: options.poolMax,
    applicationName: `forcome-${options.role}`,
  });
  const boss = createJobQueue(databaseUrl, { role: options.role, logger: options.logger });
  try {
    await boss.start();
  } catch (error) {
    await closeDatabase(db);
    throw error;
  }
  return {
    runtime: {
      db,
      boss,
      clock: options.clock ?? systemClock,
      events: options.events,
      logger: options.logger,
      lockOrderViolation: options.lockOrderViolation ?? 'throw',
      replay: options.replay === true,
      attachmentDir: resolve(options.attachmentDir ?? 'data/attachments'),
    },
    async stop({ graceful = true, timeoutMs } = {}) {
      try {
        await boss.stop({ graceful, close: true, ...(timeoutMs ? { timeout: timeoutMs } : {}) });
      } finally {
        await closeDatabase(db);
      }
    },
  };
}
