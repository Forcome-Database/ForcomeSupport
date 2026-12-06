import { and, asc, eq, inArray } from 'drizzle-orm';
import {
  defineScan,
  recordAudit,
  systemActor,
  transaction,
  type Logger,
  type Runtime,
  type Tx,
} from '../core';
import { settleAttempt, type ActionStoreSource } from './actions';
import {
  cancelAmazon,
  createOutbound,
  fulfillmentOutcome,
  judgeFeed,
  refundAmazon,
} from './adapters';
import type { IntegrationClients } from './clients';
import { connectionHealthOf, recordConnectionPoll, type ConnectionPoll } from './connection-health';
import { ClientNotConfiguredError, ExternalServiceError } from './faults';
import { jijiaClient } from './jijia';
import { actionAttempt } from './schema';
import { amazonFeedsClient } from './sp-api-feeds';

/*
 * 异步回执的轮询（规格 3.2 任务、1.8「意图记录 · pending（异步回执）」的正常推进；待办 23）：
 * - integration.jijia_poll（每 5 分钟）：等回执的补单（create_outbound，pending）按参考号 FS-ref 每批 100 个查配货单，有结论的
 *   settleAttempt（同一事务发 integration.action_settled）。兼作积加的连接状态（规格 3.2、6.2「连接状态」第五轮）：这一轮的
 *   周期调用成功或失败记进 connection_health——没有待查回执时也按更新日期调一次配货单列表（每页 1 条），用的是与业务同一个接口；
 *   连续 3 次失败为连接异常（同一事务发 integration.connection_changed，org 选人通知），记审计「积加 ERP · 连接异常 / 恢复连接」。
 *   积加没配置（真实现缺 JIJIA_*）时不调用、不记连接状态：P18 显示「未连接」，不按异常报警。
 * - integration.feeds_poll（每 5 分钟）：等回执的亚马逊退款、取消按 feedId 查处理报告（judgeFeed）。取消的报告说不清（FATAL）或失败时
 *   再看订单本身：已取消即成功。Feeds 的调用失败不计入连接状态（写动作自身的失败，PRD E-01 v2.55），留到下一轮。
 * 超上限仍无回执的（Feeds 12 小时、积加 24 小时）转结果不明在 approval.time_limits（第 26 张），这里不管。
 */

/** 积加补单的回执轮询（兼作积加的连接状态） */
export const jijiaPollJob = defineScan('integration.jijia_poll', '*/5 * * * *');

/** SP-API Feeds 处理报告的轮询 */
export const feedsPollJob = defineScan('integration.feeds_poll', '*/5 * * * *');

/** 积加配货单列表一次最多按几个参考号查（文档 sourceCode 数组上限） */
const JIJIA_BATCH = 100;

/** 一轮最多处理多少条等回执的记录（剩下的下一轮接着来） */
const POLL_LIMIT = 500;

/** 积加的连接（不分店铺，规格 3.2 记一行） */
export const JIJIA_CONNECTION = { platform: 'jijia', storeId: null } as const;

/** 北京时间的日期 yyyy-MM-dd */
function beijingDate(at: Date): string {
  return new Date(at.getTime() + 8 * 3_600_000).toISOString().slice(0, 10);
}

function referenceOf(receipt: Record<string, unknown> | null): string | null {
  return typeof receipt?.reference === 'string' ? receipt.reference : null;
}

/** 积加连接异常与恢复的审计（K7 的 P27 写法「积加 ERP · 恢复连接」） */
async function auditJijiaConnection(
  tx: Tx,
  change: 'abnormal' | 'recovered',
  lastSuccessAt: Date | null,
): Promise<void> {
  const last = lastSuccessAt?.toISOString() ?? null;
  const object = { objectType: 'channel', objectId: 'jijia', objectLabel: '积加 ERP' } as const;
  if (change === 'abnormal') {
    await recordAudit(tx, systemActor, {
      action: 'channel.disconnected',
      ...object,
      before: {
        channel: 'jijia',
        status: 'connected',
        lastSuccessAt: last,
        backfilled: null,
        trigger: null,
      },
      after: {
        channel: 'jijia',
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
      channel: 'jijia',
      status: 'error',
      lastSuccessAt: last,
      backfilled: null,
      trigger: null,
    },
    after: {
      channel: 'jijia',
      status: 'connected',
      lastSuccessAt: tx.now.toISOString(),
      backfilled: null,
      trigger: null,
    },
  });
}

/** 跑一轮积加轮询；返回补写了几条与这一轮的调用结果（测试断言） */
export async function pollJijia(
  runtime: Runtime,
  clients: IntegrationClients,
  logger: Logger,
): Promise<{ readonly settled: number; readonly poll: 'ok' | 'failed' | 'not_configured' }> {
  const client = clients.global(jijiaClient);
  const pending = await runtime.db
    .select({ id: actionAttempt.id, receipt: actionAttempt.receipt })
    .from(actionAttempt)
    .where(and(eq(actionAttempt.action, createOutbound.name), eq(actionAttempt.status, 'pending')))
    .orderBy(asc(actionAttempt.submittedAt))
    .limit(POLL_LIMIT);
  const waiting = pending.flatMap((row) => {
    const reference = referenceOf(row.receipt ?? null);
    return reference ? [{ id: row.id, reference }] : [];
  });

  let settled = 0;
  let poll: ConnectionPoll;
  try {
    if (waiting.length === 0) {
      // 没有待查回执：按更新日期调一次配货单列表增量（只要 1 条），作这一轮的周期调用
      await client.listFulfillmentOrders({
        updatedSince: beijingDate(runtime.clock.now()),
        page: 1,
        pageSize: 1,
      });
    }
    for (let start = 0; start < waiting.length; start += JIJIA_BATCH) {
      const batch = waiting.slice(start, start + JIJIA_BATCH);
      const { rows } = await client.listFulfillmentOrders({
        sourceCodes: batch.map((w) => w.reference),
        pageSize: JIJIA_BATCH,
      });
      for (const item of batch) {
        const row = rows.find((r) => r.sourceOrderNo === item.reference);
        const outcome = row ? fulfillmentOutcome(row, item.reference) : null;
        if (!outcome) continue;
        const done = await transaction(runtime, (tx) => settleAttempt(tx, item.id, outcome));
        if (done) settled += 1;
      }
    }
    // 恢复通知里的「排队的 N 个动作」归审批（第 26 张恢复执行时给出），这里不带数
    poll = { ok: true };
  } catch (error) {
    if (error instanceof ClientNotConfiguredError) {
      logger.info({ err: error }, '积加没有配置，跳过这一轮轮询');
      return { settled, poll: 'not_configured' };
    }
    if (!(error instanceof ExternalServiceError)) throw error;
    logger.warn({ err: error }, '积加轮询失败');
    poll = { ok: false, error };
  }

  await transaction(runtime, async (tx) => {
    const before = await connectionHealthOf(tx.db, JIJIA_CONNECTION);
    const change = await recordConnectionPoll(tx, JIJIA_CONNECTION, poll);
    if (change) await auditJijiaConnection(tx, change, before?.lastSuccessAt ?? null);
  });
  return { settled, poll: poll.ok ? 'ok' : 'failed' };
}

/**
 * P18 积加 ERP 卡（与易仓海外仓卡，经积加）的「测试连接」（K20）：调一次配货单列表（只要 1 条）看接口可不可访问。
 * 同其他渠道的测试连接，不改连接状态——连接状态只由 integration.jijia_poll 的周期调用记
 */
export async function testJijiaConnection(
  clients: IntegrationClients,
  now: Date,
  logger: Logger,
): Promise<boolean> {
  try {
    await clients.global(jijiaClient).listFulfillmentOrders({
      updatedSince: beijingDate(now),
      page: 1,
      pageSize: 1,
    });
    return true;
  } catch (error) {
    if (!(error instanceof ExternalServiceError) && !(error instanceof ClientNotConfiguredError)) {
      throw error;
    }
    logger.warn({ err: error }, '测试连接：积加 ERP 无法访问');
    return false;
  }
}

/** 跑一轮 Feeds 轮询；返回补写了几条 */
export async function pollFeeds(
  runtime: Runtime,
  clients: IntegrationClients,
  stores: ActionStoreSource,
  logger: Logger,
): Promise<{ readonly settled: number }> {
  const pending = await runtime.db
    .select({
      id: actionAttempt.id,
      action: actionAttempt.action,
      storeId: actionAttempt.storeId,
      request: actionAttempt.request,
      receipt: actionAttempt.receipt,
    })
    .from(actionAttempt)
    .where(
      and(
        inArray(actionAttempt.action, [refundAmazon.name, cancelAmazon.name]),
        eq(actionAttempt.status, 'pending'),
      ),
    )
    .orderBy(asc(actionAttempt.submittedAt))
    .limit(POLL_LIMIT);

  let settled = 0;
  for (const row of pending) {
    const feedId = typeof row.receipt?.feedId === 'string' ? row.receipt.feedId : null;
    if (!feedId || !row.storeId) continue;
    try {
      const store = await stores(runtime.db, row.storeId);
      if (!store) continue;
      const client = clients.forStore(amazonFeedsClient, store);
      let verdict = await judgeFeed(client, await client.getFeed(feedId));
      if (verdict.status === 'processing') continue;
      if (row.action === cancelAmazon.name && verdict.status !== 'succeeded') {
        // 取消看效果本身：报告说不清或说失败，而订单其实已取消的，按成功
        const orderId = cancelAmazon.input.parse(row.request).orderId;
        const order = await client.order(orderId);
        if (order?.status === 'CANCELLED') {
          verdict = { status: 'succeeded', receipt: { feedId, orderStatus: order.status } };
        }
      }
      const result = verdict;
      const done = await transaction(runtime, (tx) => settleAttempt(tx, row.id, result));
      if (done) settled += 1;
    } catch (error) {
      if (!(error instanceof ExternalServiceError)) throw error;
      // 留到下一轮；Feeds 的失败不计入连接状态
      logger.warn({ err: error, attemptId: row.id }, 'Feeds 回执轮询失败，下一轮再查');
    }
  }
  return { settled };
}
