import {
  CONNECTION_FAILURE_LIMIT,
  connectionPlatforms,
  SYNC_DELAY_MS,
  syncConnectionStatus,
  type ConnectionPlatform,
  type ConnectionStatus,
} from '@forcome/contracts';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { defineEvent, type DbExecutor, type Tx } from '../core';
import { connectionHealth } from './schema';

/*
 * 积加与 17TRACK 的连接状态（规格 3.2 connection_health / connectionStatus / connection_changed、6.2「连接状态」第五轮，
 * PRD 6.9、E-01；ADR 0009 修订第 7 片落地）。
 * - 只看该数据源自己已有的周期调用，不设探测任务：积加的 integration.jijia_poll（第 23 张）、17TRACK 的 integration.tracking_poll
 *   （第 17 张）每一轮调 recordConnectionPoll 记一次成功或失败；写动作（积加补单）自身的失败不记；
 * - 连续 3 次失败为连接异常，超过 6.9 的延迟阈值（积加 10 分钟、17TRACK 5 小时）为延迟，一次成功清零；
 * - 连续第 3 次失败与其后第一次成功在同一事务发 integration.connection_changed：org 按 11.4 选人通知（管理员、客服主管；
 *   异常另发钉钉），approval 用它加速 E-01 排队项的恢复（第 26 张；保证靠 approval.time_limits 每分钟按 connectionStatus 判）。
 * 亚马逊、Shopify 的连接状态不在这里：沿用第一期订单同步的健康（order.orderConnectionStatus），通知也沿用订单同步在同一事务里
 * 直接调 org 的写法（规格 3.2 第五轮，协调者 2026-12-05 答 Q1）。
 */

/** 统一的连接状态（规格 3.2）：正常、延迟、连接异常。没接通过（从没成功也没连续失败 3 次）的算正常——E-01 只在连接异常时排队 */
export const connectionLevels = ['ok', 'delayed', 'abnormal'] as const;
export type ConnectionLevel = (typeof connectionLevels)[number];

/** 渠道卡的四态换成统一的连接状态 */
export function connectionLevelOf(status: ConnectionStatus): ConnectionLevel {
  switch (status) {
    case 'error':
      return 'abnormal';
    case 'delayed':
      return 'delayed';
    case 'connected':
    case 'not_connected':
      return 'ok';
  }
}

/**
 * 领域事件「连接异常 / 恢复」（规格 3.2）：只有积加与 17TRACK。since 为这一串连续失败的第 1 次（横幅与通知的时刻）；
 * count 是恢复时补做了多少——积加为排队后按顺序执行的动作数、17TRACK 为补查的单号数，由生产者给（第 17、23 张），没有为 null
 */
export const connectionChangedEvent = defineEvent(
  'integration.connection_changed',
  z.object({
    platform: z.enum(connectionPlatforms),
    storeId: z.uuid().nullable(),
    change: z.enum(['abnormal', 'recovered']),
    since: z.iso.datetime().nullable(),
    count: z.number().int().nonnegative().nullable(),
  }),
);
export type ConnectionChanged = z.infer<typeof connectionChangedEvent.payload>;

const DELAY_MS: Record<ConnectionPlatform, number> = {
  jijia: SYNC_DELAY_MS.jijia,
  track17: SYNC_DELAY_MS.track17,
};

/** 一个连接：积加按店铺，17TRACK 不分店铺（storeId 为 null） */
export interface ConnectionKey {
  readonly platform: ConnectionPlatform;
  readonly storeId: string | null;
}

/** 一轮周期调用的结果：成功（恢复时可带补做了多少），或失败 */
export type ConnectionPoll =
  { readonly ok: true; readonly count?: number } | { readonly ok: false; readonly error: unknown };

function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.length > 500 ? `${text.slice(0, 500)}…` : text;
}

function whereKey(key: ConnectionKey) {
  return and(
    eq(connectionHealth.platform, key.platform),
    key.storeId === null
      ? isNull(connectionHealth.storeId)
      : eq(connectionHealth.storeId, key.storeId),
  );
}

/**
 * 记一轮周期调用（在生产者的事务里）：失败加 1，连续第 3 次时发 connection_changed（abnormal）；成功清零，之前是连接异常的发
 * connection_changed（recovered）。返回这一轮让状态变成了什么（没变为 null）
 */
export async function recordConnectionPoll(
  tx: Tx,
  key: ConnectionKey,
  poll: ConnectionPoll,
): Promise<'abnormal' | 'recovered' | null> {
  if (!poll.ok) {
    const [row] = await tx.db
      .insert(connectionHealth)
      .values({
        platform: key.platform,
        storeId: key.storeId,
        consecutiveFailures: 1,
        failingSince: tx.now,
        lastError: errorText(poll.error),
        createdAt: tx.now,
        updatedAt: tx.now,
      })
      .onConflictDoUpdate({
        target: [connectionHealth.platform, connectionHealth.storeId],
        set: {
          consecutiveFailures: sql`${connectionHealth.consecutiveFailures} + 1`,
          failingSince: sql`coalesce(${connectionHealth.failingSince}, excluded.failing_since)`,
          lastError: sql`excluded.last_error`,
          updatedAt: sql`excluded.updated_at`,
        },
      })
      .returning({
        failures: connectionHealth.consecutiveFailures,
        failingSince: connectionHealth.failingSince,
      });
    if (row?.failures !== CONNECTION_FAILURE_LIMIT) return null;
    await tx.publish(connectionChangedEvent, {
      platform: key.platform,
      storeId: key.storeId,
      change: 'abnormal',
      since: (row.failingSince ?? tx.now).toISOString(),
      count: null,
    });
    return 'abnormal';
  }

  const [before] = await tx.db
    .select({ failures: connectionHealth.consecutiveFailures })
    .from(connectionHealth)
    .where(whereKey(key))
    .for('update');
  const success = {
    lastSuccessAt: tx.now,
    consecutiveFailures: 0,
    failingSince: null,
    lastError: null,
    updatedAt: tx.now,
  };
  await tx.db
    .insert(connectionHealth)
    .values({ platform: key.platform, storeId: key.storeId, createdAt: tx.now, ...success })
    .onConflictDoUpdate({
      target: [connectionHealth.platform, connectionHealth.storeId],
      set: success,
    });
  if (!before || before.failures < CONNECTION_FAILURE_LIMIT) return null;
  await tx.publish(connectionChangedEvent, {
    platform: key.platform,
    storeId: key.storeId,
    change: 'recovered',
    since: null,
    count: poll.count ?? null,
  });
  return 'recovered';
}

/**
 * 记下这一轮顺带读到的额度（只有 17TRACK，第 17 张：tracking_poll 每轮查一次；在 recordConnectionPoll 之后、同一事务里调，行已存在）
 */
export async function recordConnectionQuota(
  tx: Tx,
  key: ConnectionKey,
  quota: { readonly total: number; readonly used: number },
): Promise<void> {
  await tx.db
    .update(connectionHealth)
    .set({
      quota: { total: quota.total, used: quota.used, checkedAt: tx.now.toISOString() },
      updatedAt: tx.now,
    })
    .where(whereKey(key));
}

/**
 * 一个连接的同步记录（P18 卡片「10:05 起连续 3 次」用 failingSince；17TRACK 卡「本月额度 3,100 / 10,000」用 quota）；还没记过为 null
 */
export async function connectionHealthOf(db: DbExecutor, key: ConnectionKey) {
  const [row] = await db
    .select({
      lastSuccessAt: connectionHealth.lastSuccessAt,
      consecutiveFailures: connectionHealth.consecutiveFailures,
      failingSince: connectionHealth.failingSince,
      lastError: connectionHealth.lastError,
      quota: connectionHealth.quota,
    })
    .from(connectionHealth)
    .where(whereKey(key));
  return row ?? null;
}

/**
 * 积加、17TRACK 的连接状态（规格 3.2 connectionStatus）：approval 执行前与 approval.time_limits 判断 E-01 排队的项能不能继续用它
 * （第 26 张）。亚马逊、Shopify 问 order.orderConnectionStatus
 */
export async function connectionStatus(
  db: DbExecutor,
  key: ConnectionKey,
  now: Date,
): Promise<ConnectionLevel> {
  const health = await connectionHealthOf(db, key);
  if (!health) return 'ok';
  return connectionLevelOf(syncConnectionStatus(health, DELAY_MS[key.platform], now));
}
