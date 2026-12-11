import { describe, expect, it } from 'vitest';
import { createJobHandlers, eventRegistry, jobDefinitions, WORKER_POOL_MAX } from '../src/jobs';
import { PIPELINE_CONCURRENCY, pipelineBackfillJob, pipelineJob } from '../src/modules/ai';
import {
  DEAD_LETTER_QUEUE,
  LONG_TASK_HEARTBEAT_SECONDS,
  ManualClock,
  PERIODIC_RETRY,
  SCHEDULE_TIME_ZONE,
  silentLogger,
  type AnyJobDefinition,
  type BusinessDateCadence,
  type PeriodicJobDefinition,
  type Runtime,
} from '../src/modules/core';
import { IntegrationClients } from '../src/modules/integration';

/*
 * 后台任务总表（apps/server/src/jobs.ts）与规格的对照（规格 1.2「事件扇出」「队列策略」、1.4「扫描任务」；合并期待办 03）。
 * 各待办接上订阅或队列时，把下面「还没接上」名单里对应的行划掉；第 61 张要求两份名单都为空
 */

const handlers = createJobHandlers({
  runtime: { clock: new ManualClock('2026-09-11T02:20:00Z') } as unknown as Runtime,
  logger: silentLogger,
  config: { appEnv: 'test', devLoginEnabled: false },
  clients: new IntegrationClients({ appEnv: 'test' }),
});

/**
 * 「事件 → 订阅模块」清单：照规格各模块的「事件」一项（3.1–3.11 的订阅），第一期的单订阅事件照搬（1.2）。
 * 没有订阅方的事件（ai.draft_ready、ai.auto_sent、approval.submitted、approval.execution_failed、aftersales.confirmed、
 * aftersales.completed）不列
 */
const SPEC_SUBSCRIPTIONS: Readonly<Record<string, readonly string[]>> = {
  'channel.inbound_received': ['ticket'],
  'channel.outbound_synced': ['ticket'],
  'org.member_disabled': ['aftersales', 'ai'],
  'integration.action_settled': ['approval', 'aftersales'],
  'integration.model_drift_detected': ['ai'],
  'integration.model_availability_changed': ['ai'],
  'integration.connection_changed': ['org', 'approval'],
  'order.tracking_updated': ['ticket'],
  'channel.outbound_sent': ['ticket', 'ai'],
  'channel.outbound_failed': ['ticket', 'ai', 'approval'],
  'channel.outbound_unknown': ['ticket', 'ai', 'approval'],
  'channel.outbound_held': ['ticket', 'ai', 'approval'],
  'channel.mailbox_synced': ['ai', 'approval'],
  'ticket.inbound_ready': ['ai'],
  'ticket.merged': ['ai', 'aftersales'],
  'ticket.inbound_appended': ['ai', 'approval'],
  'ticket.reply_sent': ['approval', 'ai'],
  'ticket.no_reply_marked': ['ai'],
  'ticket.status_changed': ['ai'],
  'ticket.sla_two_hours_left': ['ai'],
  'ticket.progress_template_changed': ['ai'],
  'knowledge.entry_published': ['ai'],
  'approval.decided': ['ai'],
  'approval.executed': ['aftersales'],
  'approval.rejected': ['aftersales', 'ai'],
  'approval.withdrawn': ['aftersales', 'ai'],
  'approval.cancelled': ['ai'],
  'aftersales.created': ['ai'],
  'aftersales.tracking_returned': ['ai'],
  'aftersales.guidance_confirmed': ['ai'],
  'aftersales.returned_to_triage': ['ai'],
  'aftersales.cost_exceeded': ['approval'],
  'factory.quote_submitted': ['approval'],
  'factory.task_submitted': ['aftersales'],
  'factory.cannot_supply': ['aftersales'],
};

/** 还没接上的订阅（「事件 → 订阅模块」）：负责的待办接上时从这里划掉 */
const SUBSCRIPTIONS_NOT_YET_WIRED: readonly string[] = [
  'org.member_disabled → ai',
  // integration.action_settled 已定义（第 7 片），订阅由第 26 张（approval）、第 34 张（aftersales）接上
  'integration.action_settled → approval',
  'integration.action_settled → aftersales',
  'integration.connection_changed → approval',
  'channel.outbound_sent → ai',
  'channel.outbound_failed → ai',
  'channel.outbound_failed → approval',
  'channel.outbound_unknown → ai',
  'channel.outbound_unknown → approval',
  'channel.outbound_held → ai',
  'channel.outbound_held → approval',
  'channel.mailbox_synced → ai',
  'channel.mailbox_synced → approval',
  'ticket.merged → ai',
  'ticket.merged → aftersales',
  'ticket.inbound_appended → ai',
  'ticket.inbound_appended → approval',
  'ticket.reply_sent → approval',
  'ticket.reply_sent → ai',
  'ticket.no_reply_marked → ai',
  'ticket.sla_two_hours_left → ai',
  'ticket.progress_template_changed → ai',
  'knowledge.entry_published → ai',
  'approval.decided → ai',
  'approval.executed → aftersales',
  'approval.rejected → aftersales',
  'approval.rejected → ai',
  'approval.withdrawn → aftersales',
  'approval.withdrawn → ai',
  'approval.cancelled → ai',
  'aftersales.created → ai',
  'aftersales.tracking_returned → ai',
  'aftersales.guidance_confirmed → ai',
  'aftersales.returned_to_triage → ai',
  'aftersales.cost_exceeded → approval',
  'factory.quote_submitted → approval',
  'factory.task_submitted → aftersales',
  'factory.cannot_supply → aftersales',
];

type SpecQueue =
  | { readonly kind: 'scan'; readonly cron: string }
  | {
      readonly kind: 'periodic';
      readonly cron: string;
      readonly expireInSeconds?: number;
      readonly businessDate?: BusinessDateCadence;
    }
  | { readonly kind: 'object' };

/**
 * 规格点名的队列：1.4 的扫描与周期任务（周期、过期、回看窗口），1.2 的单张对象执行与流水线（singleton）。
 * 「按当前状态算、不分业务日期的」周期任务不设 businessDate
 */
const SPEC_QUEUES: Readonly<Record<string, SpecQueue>> = {
  'approval.due_executions': { kind: 'scan', cron: '* * * * *' },
  'ai.auto_send_due': { kind: 'scan', cron: '* * * * *' },
  'ai.triage_watchdog': { kind: 'scan', cron: '*/5 * * * *' },
  'ai.draft_reconcile': { kind: 'scan', cron: '*/5 * * * *' },
  'ai.gate_runs': { kind: 'scan', cron: '*/5 * * * *' },
  'approval.time_limits': { kind: 'scan', cron: '* * * * *' },
  'ticket.time_limits': { kind: 'scan', cron: '* * * * *' },
  'channel.outbound_watchdog': { kind: 'scan', cron: '* * * * *' },
  'aftersales.time_limits': { kind: 'scan', cron: '* * * * *' },
  'factory.time_limits': { kind: 'scan', cron: '* * * * *' },
  'ai.breaker_hourly': { kind: 'periodic', cron: '5 * * * *' },
  'ai.pick_samples': {
    kind: 'periodic',
    cron: '30 9 * * *',
    businessDate: { unit: 'day', offset: 1, lookback: 7 },
  },
  'ai.release_check': { kind: 'periodic', cron: '30 6 * * *' },
  'ai.nightly_regression': { kind: 'periodic', cron: '0 1 * * *' },
  'ai.knowledge_weekly': {
    kind: 'periodic',
    cron: '30 9 * * 1',
    expireInSeconds: 7200,
    businessDate: { unit: 'week', offset: 0, lookback: 4 },
  },
  'knowledge.expiry_reminders': { kind: 'periodic', cron: '0 8 * * *' },
  // 3.7（待办 20）：待审核汇总按天、补算嵌入
  'knowledge.review_digest': {
    kind: 'periodic',
    cron: '30 9 * * *',
    businessDate: { unit: 'day', offset: 0, lookback: 0 },
  },
  'knowledge.embed_entries': { kind: 'scan', cron: '*/5 * * * *' },
  'ai.knowledge_draft': { kind: 'object' },
  'ai.faq_proposal': { kind: 'object' },
  'aftersales.month_end_batches': {
    kind: 'periodic',
    cron: '30 0 1 * *',
    expireInSeconds: 3600,
    businessDate: { unit: 'month', offset: 1, lookback: 3 },
  },
  'integration.purge_call_records': { kind: 'periodic', cron: '30 3 * * *', expireInSeconds: 3600 },
  // 3.2 的异步回执轮询（待办 23）：每 5 分钟的扫描
  'integration.feeds_poll': { kind: 'scan', cron: '*/5 * * * *' },
  'integration.jijia_poll': { kind: 'scan', cron: '*/5 * * * *' },
  // 3.2 的 17TRACK 轮询（待办 17）：每 4 小时的周期任务（兼作 17TRACK 的连接状态）
  'integration.tracking_poll': { kind: 'periodic', cron: '0 */4 * * *' },
  'integration.model_availability_watch': { kind: 'scan', cron: '* * * * *' },
  'approval.execute': { kind: 'object' },
  'channel.send_outbound': { kind: 'object' },
  'ai.pipeline': { kind: 'object' },
  'ai.pipeline_backfill': { kind: 'object' },
  'ai.translate': { kind: 'object' },
  'ai.summarize': { kind: 'object' },
};

/** 规格点名、还没接上的队列：负责的待办接上时从这里划掉 */
const QUEUES_NOT_YET_DEFINED: readonly string[] = [
  'approval.due_executions',
  'ai.auto_send_due',
  'ai.draft_reconcile',
  'ai.gate_runs',
  'factory.time_limits',
  'ai.breaker_hourly',
  'ai.pick_samples',
  'ai.release_check',
  'ai.nightly_regression',
  'aftersales.month_end_batches',
  'approval.execute',
];

/**
 * 第一期沿用、本期规格没有改的队列（不经队列预设定义，没有种类）：单例方式与重试照第一期，都不进死信。
 * 本期新加的队列一律用预设（defineScan、definePeriodicJob、defineObjectJob、subscribe），不再加到这里
 */
const PHASE1_QUEUES: Readonly<Record<string, { policy: string; retryLimit: number }>> = {
  'core.sync_exchange_rates': { policy: 'stately', retryLimit: 3 },
  'core.send_work_notifications': { policy: 'stately', retryLimit: 0 },
  'core.self_check': { policy: 'stately', retryLimit: 0 },
  'org.dingtalk_reconcile': { policy: 'stately', retryLimit: 0 },
  'org.dingtalk_event': { policy: 'standard', retryLimit: 5 },
  'channel.store_changed': { policy: 'standard', retryLimit: 2 },
  'channel.place_unassigned': { policy: 'stately', retryLimit: 0 },
  'channel.report_acceptance': { policy: 'standard', retryLimit: 0 },
  'channel.gmail_sync': { policy: 'stately', retryLimit: 5 },
  'channel.gmail_poll': { policy: 'stately', retryLimit: 0 },
  'channel.gmail_renew_watch': { policy: 'stately', retryLimit: 3 },
  'channel.imap_sync': { policy: 'stately', retryLimit: 5 },
  'channel.imap_poll': { policy: 'stately', retryLimit: 0 },
  'ticket.attribute_reply': { policy: 'standard', retryLimit: 5 },
  'order.shopify_poll': { policy: 'stately', retryLimit: 0 },
  'order.shopify_sync': { policy: 'stately', retryLimit: 0 },
  'order.amazon_poll': { policy: 'stately', retryLimit: 0 },
  'order.amazon_sync': { policy: 'stately', retryLimit: 0 },
  'order.amazon_order_changed': { policy: 'stately', retryLimit: 3 },
  'order.sweep_page': { policy: 'stately', retryLimit: 3 },
  'order.sweep_resume': { policy: 'stately', retryLimit: 0 },
  'order.reconcile': { policy: 'stately', retryLimit: 0 },
};

const SCAN_CRON = /^(\*|\*\/\d+) \* \* \* \*$/;
const definitionOf = (name: string) => jobDefinitions.find((job) => job.name === name);
const pairs = (table: Readonly<Record<string, readonly string[]>>) =>
  Object.entries(table).flatMap(([event, modules]) => modules.map((m) => `${event} → ${m}`));

describe('后台任务总表（jobs.ts）', () => {
  it('每个队列（含订阅队列）恰有一个处理者，队列名不重复（migrate 建队列、worker 订阅用的是同一组）', () => {
    expect(handlers.map((h) => h.job.name).sort()).toEqual(
      jobDefinitions.map((j) => j.name).sort(),
    );
    expect(new Set(jobDefinitions.map((j) => j.name)).size).toBe(jobDefinitions.length);
    expect(new Set(handlers.map((h) => h.job.name)).size).toBe(handlers.length);
    // 处理者绑的就是登记的那个定义（不是同名的另一个）
    for (const handler of handlers) expect(definitionOf(handler.job.name)).toBe(handler.job);
  });
});

describe('事件注册表与规格的订阅清单逐项比对（规格 1.2）', () => {
  it('注册表 = 规格清单 − 还没接上的；还没接上的每一条都在规格清单里', () => {
    const registered = eventRegistry.subscriptions
      .map((s) => `${s.event.name} → ${s.subscriber}`)
      .sort();
    const expected = pairs(SPEC_SUBSCRIPTIONS)
      .filter((pair) => !SUBSCRIPTIONS_NOT_YET_WIRED.includes(pair))
      .sort();
    expect(registered).toEqual(expected);
    expect(
      SUBSCRIPTIONS_NOT_YET_WIRED.filter((p) => !pairs(SPEC_SUBSCRIPTIONS).includes(p)),
    ).toEqual([]);
    expect(new Set(SUBSCRIPTIONS_NOT_YET_WIRED).size).toBe(SUBSCRIPTIONS_NOT_YET_WIRED.length);
  });

  it('每个订阅是「订阅模块.on_事件」的队列，登记在 jobDefinitions 里，恰有一个处理者', () => {
    for (const subscription of eventRegistry.subscriptions) {
      expect(subscription.name).toBe(
        `${subscription.subscriber}.on_${subscription.event.name.split('.')[1]}`,
      );
      expect(definitionOf(subscription.name)).toBe(subscription);
      expect(handlers.filter((h) => h.job.name === subscription.name)).toHaveLength(1);
    }
    // 订阅队列只经注册表登记：没有漏登记进注册表的订阅队列
    const subscriptionQueues = jobDefinitions.filter((job) => job.kind === 'subscription');
    expect(subscriptionQueues).toEqual([...eventRegistry.subscriptions]);
  });
});

describe('队列策略逐项核对（规格 1.2「队列策略」、1.4）', () => {
  it.each(jobDefinitions.filter((job) => job.kind !== undefined).map((job) => [job.name, job]))(
    '%s：照种类的预设',
    (_name, job: AnyJobDefinition) => {
      const queue = job.queue ?? {};
      switch (job.kind) {
        case 'scan':
          expect(queue).toMatchObject({ policy: 'stately', retryLimit: 0 });
          expect(job.schedule).toMatchObject({ tz: SCHEDULE_TIME_ZONE, runAtStartup: true });
          expect(job.schedule!.cron).toMatch(SCAN_CRON);
          expect(queue.deadLetter).toBeUndefined();
          expect(job.singletonKeyOf).toBeUndefined();
          break;
        case 'periodic':
          expect(queue).toMatchObject({ policy: 'stately', ...PERIODIC_RETRY });
          expect(job.schedule?.tz).toBe(SCHEDULE_TIME_ZONE);
          expect(job.schedule?.runAtStartup).toBeFalsy();
          expect(queue.heartbeatSeconds).toBe(
            (queue.expireInSeconds ?? 0) > 900 ? LONG_TASK_HEARTBEAT_SECONDS : undefined,
          );
          expect(queue.deadLetter).toBeUndefined();
          expect(job.singletonKeyOf).toBeUndefined();
          break;
        case 'object':
          expect(queue.policy).toBe('singleton');
          expect(job.singletonKeyOf).toBeTypeOf('function');
          expect(job.schedule).toBeUndefined();
          expect(queue.deadLetter).toBeUndefined();
          break;
        case 'subscription':
          expect(queue).toMatchObject({ policy: 'standard', deadLetter: DEAD_LETTER_QUEUE });
          expect(queue.retryLimit).toBeGreaterThan(0);
          expect(job.schedule).toBeUndefined();
          expect(job.singletonKeyOf).toBeUndefined();
          break;
      }
    },
  );

  it('只有订阅队列进死信，死信队列本身不是任务', () => {
    for (const job of jobDefinitions) {
      if (job.queue?.deadLetter) expect(job.kind).toBe('subscription');
    }
    expect(definitionOf(DEAD_LETTER_QUEUE)).toBeUndefined();
  });

  it('规格点名的队列：已接上的照规格逐项（种类、周期、过期、回看窗口），没接上的都在名单里', () => {
    const missing = Object.keys(SPEC_QUEUES).filter((name) => !definitionOf(name));
    expect(missing).toEqual(QUEUES_NOT_YET_DEFINED);
    for (const [name, spec] of Object.entries(SPEC_QUEUES)) {
      const job = definitionOf(name);
      if (!job) continue;
      expect({ name, kind: job.kind }).toEqual({ name, kind: spec.kind });
      if (spec.kind === 'object') continue;
      expect({ name, cron: job.schedule?.cron }).toEqual({ name, cron: spec.cron });
      if (spec.kind === 'periodic') {
        expect({ name, expire: job.queue?.expireInSeconds }).toEqual({
          name,
          expire: spec.expireInSeconds,
        });
        expect({ name, cadence: (job as PeriodicJobDefinition).businessDate }).toEqual({
          name,
          cadence: spec.businessDate,
        });
      }
    }
  });

  it('第一期沿用的队列：单例方式与重试照第一期、不进死信；本期新加的队列都经预设定义', () => {
    const untyped = jobDefinitions.filter((job) => job.kind === undefined);
    expect(untyped.map((job) => job.name).sort()).toEqual(Object.keys(PHASE1_QUEUES).sort());
    for (const job of untyped) {
      expect({
        name: job.name,
        policy: job.queue?.policy ?? 'standard',
        retryLimit: job.queue?.retryLimit ?? 2,
        deadLetter: job.queue?.deadLetter,
      }).toEqual({ name: job.name, ...PHASE1_QUEUES[job.name], deadLetter: undefined });
    }
  });
});

describe('流水线的两个队列与并发（规格 4.1 ⓪ M-07，待办 13）', () => {
  it('实时 ai.pipeline 并发 4、补跑 ai.pipeline_backfill 并发 2，都按工单串行（singletonKey = 工单 id）', () => {
    expect(PIPELINE_CONCURRENCY).toEqual({ realtime: 4, backfill: 2 });
    expect(pipelineJob.concurrency).toBe(PIPELINE_CONCURRENCY.realtime);
    expect(pipelineBackfillJob.concurrency).toBe(PIPELINE_CONCURRENCY.backfill);
    const payload = {
      ticketId: '0190a8a0-0000-7000-8000-000000000001',
      runId: '0190a8a0-0000-7000-8000-000000000002',
    };
    expect(pipelineJob.singletonKeyOf!(payload)).toBe(payload.ticketId);
    expect(pipelineBackfillJob.singletonKeyOf!(payload)).toBe(payload.ticketId);
  });

  it('两者合计不超过 worker 数据库连接池（起点 20）的一半', () => {
    expect(WORKER_POOL_MAX).toBe(20);
    expect(PIPELINE_CONCURRENCY.realtime + PIPELINE_CONCURRENCY.backfill).toBeLessThanOrEqual(
      WORKER_POOL_MAX / 2,
    );
  });
});
