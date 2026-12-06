import {
  definePeriodicJob,
  recordAudit,
  systemActor,
  transaction,
  type DbExecutor,
  type Logger,
  type Runtime,
  type Tx,
} from '../core';
import type { IntegrationClients } from './clients';
import {
  connectionHealthOf,
  recordConnectionPoll,
  recordConnectionQuota,
  type ConnectionPoll,
} from './connection-health';
import { ClientNotConfiguredError, ExternalServiceError } from './faults';
import { track17Client, type Track17Quota, type TrackInfo } from './track17';

/*
 * 17TRACK 的周期轮询（规格 3.2 `integration.tracking_poll`，第 17 张）：每 4 小时一轮——
 * ① 兜底补注册：待注册超过 10 分钟还没注册上的单号（注册任务丢了，或注册时 17TRACK 不可用），每批 40 个；
 * ② 在途的单号（已注册、没签收、注册不满 60 天）每批 40 个取轨迹，经 order.recordTrackingEvents 写入（运单表归 order，
 *    integration 不依赖 order：经组装根注入的 TrackingStore）；
 * ③ 查一次额度：没有在途运单时它就是这一轮的周期调用（规格 3.2「没有在途运单时查一次额度」），有在途的顺带记下本月已用额度
 *    （协调者 2026-12-06 定 Q1「每次轮询顺带记本月已用额度」；P18 卡「本月额度 3,100 / 10,000」，P26 配额随第 60 张）。
 * 兼作 17TRACK 的连接状态（规格 3.2、6.2「连接状态」第五轮）：这一轮全部调用成功记一次成功、任何一次失败记一次失败（connection_health，
 * 连续 3 次失败为连接异常、超过 5 小时没成功为同步延迟、一次成功清零）；连续第 3 次失败与其后第一次成功同一事务发
 * integration.connection_changed（org 按 11.4 选人通知：「17TRACK 已恢复 · 已重新连接，补查 N 个单号」，N 为恢复那一轮查了轨迹的单号数），
 * 记审计「17TRACK · 连接异常 / 恢复连接」。
 * 17TRACK 没配置（真实现缺 TRACK17_API_KEY）时不调用、不记连接状态：P18 显示「未连接」，不按异常报警。
 * 按需的注册与查询（来信关联订单、工单打开订单卡）不计入连接状态。
 */

/** 每 4 小时一轮（PRD 6.9「17TRACK 每 4 小时一轮」） */
export const trackingPollJob = definePeriodicJob('integration.tracking_poll', {
  cron: '0 */4 * * *',
});

/** 17TRACK 的连接（不分店铺，规格 3.2 记一行） */
export const TRACK17_CONNECTION = { platform: 'track17', storeId: null } as const;

/** 17TRACK 一次请求最多 40 个单号（v2.4 文档） */
const BATCH = 40;

/**
 * 运单表的读写（order 实现，组装根注入；规格 3.4 recordTrackingEvents）
 */
export interface TrackingStore {
  /** 这一轮要做的：待注册超过 10 分钟的单号与在途的单号 */
  due(
    db: DbExecutor,
    now: Date,
  ): Promise<{ readonly pending: readonly string[]; readonly inTransit: readonly string[] }>;
  /** 注册结果写回 */
  markRegistered(
    tx: Tx,
    numbers: readonly string[],
    rejected: readonly { readonly number: string; readonly reason: string }[],
  ): Promise<void>;
  /** 取回的轨迹写入（order.recordTrackingEvents）；返回更新了几个单号 */
  record(tx: Tx, infos: readonly TrackInfo[]): Promise<number>;
}

function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** 17TRACK 连接异常与恢复的审计（K7 的 P27 写法「17TRACK · 恢复连接」「状态：连接异常 → 已连接（补查 12 个单号）」） */
async function auditTrack17Connection(
  tx: Tx,
  change: 'abnormal' | 'recovered',
  before: {
    readonly lastSuccessAt: Date | null;
    readonly consecutiveFailures: number;
    readonly failingSince: Date | null;
  } | null,
  queried: number,
): Promise<void> {
  const last = before?.lastSuccessAt?.toISOString() ?? null;
  const object = { objectType: 'channel', objectId: 'track17', objectLabel: '17TRACK' } as const;
  if (change === 'abnormal') {
    await recordAudit(tx, systemActor, {
      action: 'channel.disconnected',
      ...object,
      before: {
        channel: 'track17',
        status: 'connected',
        lastSuccessAt: last,
        backfilled: null,
        trigger: null,
      },
      after: {
        channel: 'track17',
        status: 'error',
        lastSuccessAt: last,
        backfilled: null,
        trigger: { kind: 'failures', count: 3 },
      },
    });
    return;
  }
  await recordAudit(tx, systemActor, {
    action: 'channel.recovered',
    ...object,
    before: {
      channel: 'track17',
      status: 'error',
      lastSuccessAt: last,
      backfilled: null,
      trigger: null,
    },
    after: {
      channel: 'track17',
      status: 'connected',
      lastSuccessAt: tx.now.toISOString(),
      // 补查：恢复那一轮查了轨迹的单号数，时间为中断起止
      backfilled:
        queried > 0
          ? {
              count: queried,
              from: (before?.failingSince ?? tx.now).toISOString(),
              to: tx.now.toISOString(),
            }
          : null,
      trigger: { kind: 'retry_succeeded', attempt: (before?.consecutiveFailures ?? 0) + 1 },
    },
  });
}

/** 一轮的结果（测试断言） */
export interface TrackingPollResult {
  readonly poll: 'ok' | 'failed' | 'not_configured';
  /** 补注册了几个 */
  readonly registered: number;
  /** 查了轨迹的单号数 */
  readonly queried: number;
  readonly quota: Track17Quota | null;
}

/** 跑一轮 17TRACK 轮询 */
export async function pollTracking(
  runtime: Runtime,
  clients: IntegrationClients,
  store: TrackingStore,
  logger: Logger,
): Promise<TrackingPollResult> {
  const client = clients.global(track17Client);
  const due = await store.due(runtime.db, runtime.clock.now());
  let registered = 0;
  let queried = 0;
  let quota: Track17Quota | null = null;
  let poll: ConnectionPoll;
  try {
    const numbers = [...due.inTransit];
    for (const batch of chunks(due.pending, BATCH)) {
      const { rejected } = await client.register(batch.map((number) => ({ number })));
      await transaction(runtime, (tx) => store.markRegistered(tx, batch, rejected));
      const refused = new Set(rejected.map((r) => r.number));
      const accepted = batch.filter((number) => !refused.has(number));
      registered += accepted.length;
      numbers.push(...accepted);
    }
    for (const batch of chunks(numbers, BATCH)) {
      const infos = await client.trackInfo(batch);
      await transaction(runtime, (tx) => store.record(tx, infos));
      queried += batch.length;
    }
    quota = await client.quota();
    poll = { ok: true, count: queried };
  } catch (error) {
    if (error instanceof ClientNotConfiguredError) {
      logger.info({ err: error }, '17TRACK 没有配置，跳过这一轮轮询');
      return { poll: 'not_configured', registered, queried, quota: null };
    }
    if (!(error instanceof ExternalServiceError)) throw error;
    logger.warn({ err: error }, '17TRACK 轮询失败');
    poll = { ok: false, error };
  }

  await transaction(runtime, async (tx) => {
    const before = await connectionHealthOf(tx.db, TRACK17_CONNECTION);
    const change = await recordConnectionPoll(tx, TRACK17_CONNECTION, poll);
    if (quota) await recordConnectionQuota(tx, TRACK17_CONNECTION, quota);
    if (change) await auditTrack17Connection(tx, change, before, queried);
  });
  return { poll: poll.ok ? 'ok' : 'failed', registered, queried, quota };
}

/**
 * P18 17TRACK 卡的「测试连接」（K20）：查一次额度看接口可不可访问，返回额度（成功浮层「17TRACK：接口可访问 · 本月额度 3,100 / 10,000」），
 * 访问不了为 null。同其他渠道的测试连接，不改连接状态——连接状态只由 integration.tracking_poll 的周期调用记
 */
export async function testTrack17Connection(
  clients: IntegrationClients,
  logger: Logger,
): Promise<Track17Quota | null> {
  try {
    return await clients.global(track17Client).quota();
  } catch (error) {
    if (!(error instanceof ExternalServiceError) && !(error instanceof ClientNotConfiguredError)) {
      throw error;
    }
    logger.warn({ err: error }, '测试连接：17TRACK 无法访问');
    return null;
  }
}
