import { AsyncLocalStorage } from 'node:async_hooks';
import type { CallOutcome } from '@forcome/contracts';
import { inArray, lt } from 'drizzle-orm';
import type { Logger, Runtime } from '../core';
import { callRecord } from './schema';

/*
 * 外部调用记录（规格 integration「每次外部调用写一条调用记录」、ADR 0009，待办 09）：出站 HTTP 客户端工厂每次调用后交给
 * CallRecorder 一条记录。api 与 worker 用 databaseCallRecorder 写进 integration.call_record；写失败只记日志——
 * 调用记录是排错用的，不能因为它让外部调用本身失败。测试经 IntegrationClients 的选项换成内存里的记录器。
 */

export interface CallRecordEntry {
  readonly system: string;
  readonly operation: string;
  readonly storeId: string | null;
  readonly startedAt: Date;
  readonly durationMs: number;
  /** 成功 / 接口返回错误 / 超时 / 网络错误 / 写操作守卫拦下、没有发出（第 7 片） */
  readonly outcome: CallOutcome;
  readonly status: number | null;
  /** 方法与地址；查询参数里像凭证的值换成 *** */
  readonly request: string;
  /** 响应体的前一段或错误说明 */
  readonly response: string | null;
  /** 店铺邮箱的调用（Gmail、IMAP、SMTP）：哪个邮箱（小写，K26 按它筛，第 09 张）；别的不给 */
  readonly mailbox?: string | null;
  /** 统一动作里发的调用：意图记录的幂等键、工单、审批项（规格 3.2，第 7 片）；别处的调用为空 */
  readonly idempotencyKey?: string | null;
  readonly ticketId?: string | null;
  readonly approvalItemId?: string | null;
}

/**
 * 调用上下文（第 7 片）：统一动作执行适配器时放进 AsyncLocalStorage，适配器里经出站 HTTP 工厂发的每次调用都带上，
 * 写进调用记录的 idempotency_key、ticket_id、approval_item_id——P26 的 K26 按它们把一次写动作的几次调用串起来
 */
export interface CallContext {
  /** 只读动作（runner.query）没有意图记录，为 null */
  readonly idempotencyKey: string | null;
  readonly ticketId: string | null;
  readonly approvalItemId: string | null;
  /**
   * 调用方这一次最多等多久（统一动作的 callTimeout，毫秒；待办 23）：适配器的本地限速排队要等的超过它就不发请求、
   * 以可重试的错误结束（rate-limit.ts）。不在统一动作里（轮询、测试连接）没有，取适配器的默认值
   */
  readonly callTimeoutMs?: number;
}

const callContextStorage = new AsyncLocalStorage<CallContext>();

/** 在调用上下文里执行（统一动作调适配器时用） */
export function withCallContext<T>(context: CallContext, run: () => Promise<T>): Promise<T> {
  return callContextStorage.run(context, run);
}

/** 当前的调用上下文；不在统一动作里为 undefined */
export function currentCallContext(): CallContext | undefined {
  return callContextStorage.getStore();
}

export interface CallRecorder {
  record(entry: CallRecordEntry): Promise<void>;
}

/** 不记（单元测试、没有数据库的脚本） */
export const noCallRecords: CallRecorder = { record: () => Promise.resolve() };

/** 摘要最多留这么长 */
const SUMMARY_LENGTH = 500;

export function summarize(text: string | null): string | null {
  if (text === null) return null;
  return text.length > SUMMARY_LENGTH ? `${text.slice(0, SUMMARY_LENGTH)}…` : text;
}

/** 写进 integration.call_record（api、worker 用） */
export function databaseCallRecorder(runtime: Runtime, logger: Logger): CallRecorder {
  return {
    async record(entry) {
      try {
        await runtime.db.insert(callRecord).values({
          ...entry,
          mailbox: entry.mailbox?.toLowerCase() ?? null,
          durationMs: Math.round(entry.durationMs),
        });
      } catch (error) {
        logger.warn(
          { err: error, system: entry.system, operation: entry.operation },
          '写调用记录失败',
        );
      }
    },
  };
}

/** 调用记录保留 90 天（规格 1.6、3.2） */
export const CALL_RECORD_RETENTION_DAYS = 90;
/** 清理每批删这么多行（一批一个语句，不长时间占锁） */
export const CALL_RECORD_PURGE_BATCH = 5_000;

/**
 * 删掉 90 天前的调用记录（integration.purge_call_records，每天 03:30）：每批 5,000 行，删到没有为止；signal 触发（任务过期、
 * worker 停止）时停在两批之间，剩下的下一次接着删。返回删了几行
 */
export async function purgeCallRecords(
  runtime: Runtime,
  now: Date,
  options: { readonly batchSize?: number; readonly signal?: AbortSignal } = {},
): Promise<number> {
  const cutoff = new Date(now.getTime() - CALL_RECORD_RETENTION_DAYS * 86_400_000);
  const batchSize = options.batchSize ?? CALL_RECORD_PURGE_BATCH;
  let purged = 0;
  for (;;) {
    if (options.signal?.aborted) return purged;
    const batch = runtime.db
      .select({ id: callRecord.id })
      .from(callRecord)
      .where(lt(callRecord.startedAt, cutoff))
      .limit(batchSize);
    const deleted = await runtime.db
      .delete(callRecord)
      .where(inArray(callRecord.id, batch))
      .returning({ id: callRecord.id });
    purged += deleted.length;
    if (deleted.length < batchSize) return purged;
  }
}
