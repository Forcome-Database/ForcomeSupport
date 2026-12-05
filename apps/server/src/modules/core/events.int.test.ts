import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createTestDatabase,
  createTestRuntime,
  type TestDatabase,
  type TestRuntime,
} from '../../../test/database';
import { runQueuedJobs } from '../../../test/run-jobs';
import { DEFAULT_ALERT_SETTINGS } from './config';
import {
  createEventRegistry,
  DEAD_LETTER_QUEUE,
  defineEvent,
  subscribe,
  type AnySubscription,
} from './events';
import { ensureQueues, handleJob, type AnyJobHandler, type JobContext } from './jobs';
import { silentLogger } from './logger';
import { transaction } from './runtime';
import { coreSelfCheckProbes, type SelfCheckContext } from './self-check';

/*
 * 事件扇出（规格 1.2「事件扇出」「订阅处理者不假设事件先后」，Testing「事件扇出」；合并期待办 03）。
 * 示范事件与订阅只在本测试里登记：一个审批结论、一个回复已发出，两个订阅模块各订阅这两个事件
 */
const decidedEvent = defineEvent(
  'testpub.decided',
  z.object({ draftId: z.uuid(), outcome: z.enum(['approved', 'rejected']) }),
);
const replySentEvent = defineEvent('testpub.reply_sent', z.object({ draftId: z.uuid() }));
const unheardEvent = defineEvent('testpub.unheard', z.object({ id: z.uuid() }));

const alphaOnDecided = subscribe(decidedEvent, 'testalpha', { retryLimit: 2, retryDelay: 1 });
const betaOnDecided = subscribe(decidedEvent, 'testbeta');
const alphaOnReplySent = subscribe(replySentEvent, 'testalpha');
const betaOnReplySent = subscribe(replySentEvent, 'testbeta');
const subscriptions: readonly AnySubscription[] = [
  alphaOnDecided,
  betaOnDecided,
  alphaOnReplySent,
  betaOnReplySent,
];

interface Delivery {
  readonly queue: string;
  readonly payload: unknown;
  readonly event: JobContext['event'];
}
const deliveries: Delivery[] = [];
/** 各订阅队列还要失败几次（Infinity：一直失败） */
const failures = new Map<string, number>();

/**
 * 订阅方的处理者：照规格的写法，按对象当前状态与事件内容幂等合并——采纳结果与发送状态分两列、各自条件写，
 * 不拿「状态仍是上一步」推断先后（N-S2）。每个订阅模块在自己的表行里记它看到的草稿
 */
function handler(subscription: AnySubscription): AnyJobHandler {
  return handleJob(
    subscription,
    async (payload: { draftId: string; outcome?: string }, context) => {
      deliveries.push({ queue: subscription.name, payload, event: context.event });
      const left = failures.get(subscription.name) ?? 0;
      if (left > 0) {
        failures.set(subscription.name, left - 1);
        throw new Error(`${subscription.name} 暂时失败`);
      }
      await transaction(context.runtime, async (tx) => {
        const view = { subscriber: subscription.subscriber, draftId: payload.draftId };
        if (subscription.event === decidedEvent) {
          await tx.db.execute(sql`
          INSERT INTO test_fanout.draft_view (subscriber, draft_id, outcome)
          VALUES (${view.subscriber}, ${view.draftId}, ${payload.outcome})
          ON CONFLICT (subscriber, draft_id) DO UPDATE SET outcome = excluded.outcome
           WHERE test_fanout.draft_view.outcome IS NULL`);
        } else {
          await tx.db.execute(sql`
          INSERT INTO test_fanout.draft_view (subscriber, draft_id, sent)
          VALUES (${view.subscriber}, ${view.draftId}, true)
          ON CONFLICT (subscriber, draft_id) DO UPDATE SET sent = true`);
        }
      });
    },
  );
}
const worker = { handlers: subscriptions.map(handler), feeds: [] };

let database: TestDatabase;
let t: TestRuntime;

beforeAll(async () => {
  database = await createTestDatabase();
  t = await createTestRuntime(database.url, { events: createEventRegistry(subscriptions) });
  await t.runtime.db.execute(sql`
    CREATE SCHEMA test_fanout;
    CREATE TABLE test_fanout.draft_view (
      subscriber text NOT NULL,
      draft_id uuid NOT NULL,
      outcome text,
      sent boolean NOT NULL DEFAULT false,
      PRIMARY KEY (subscriber, draft_id)
    )`);
  await ensureQueues(t.runtime.boss, subscriptions);
});

afterAll(async () => {
  await t.close();
  await database.drop();
});

beforeEach(async () => {
  deliveries.length = 0;
  failures.clear();
  for (const name of [...subscriptions.map((s) => s.name), DEAD_LETTER_QUEUE]) {
    await t.runtime.boss.deleteAllJobs(name);
  }
});

async function queued(): Promise<{ name: string; data: Record<string, unknown> }[]> {
  const { rows } = await t.runtime.db.execute<{ name: string; data: Record<string, unknown> }>(sql`
    SELECT name, data FROM pgboss.job
     WHERE name LIKE 'test%' AND state IN ('created', 'retry') ORDER BY name`);
  return rows;
}

async function viewsOf(draftId: string) {
  const { rows } = await t.runtime.db.execute<{
    subscriber: string;
    outcome: string | null;
    sent: boolean;
  }>(sql`
    SELECT subscriber, outcome, sent FROM test_fanout.draft_view
     WHERE draft_id = ${draftId} ORDER BY subscriber`);
  return rows;
}

const probeContext = (): SelfCheckContext => ({
  db: t.runtime.db,
  now: t.clock.now(),
  appEnv: 'test',
  settings: DEFAULT_ALERT_SETTINGS,
});
const probeNamed = (name: string) => coreSelfCheckProbes.find((probe) => probe.name === name)!;

describe('tx.publish：按注册表对每个订阅队列各插一条，与业务事务一起提交', () => {
  it('一次发布：每个订阅方一条任务，带同一个事件信封；处理者从 context.event 读到事件 id 与发生时刻，载荷里没有信封', async () => {
    const draftId = randomUUID();
    await transaction(t.runtime, (tx) =>
      tx.publish(decidedEvent, { draftId, outcome: 'approved' }),
    );
    const jobs = await queued();
    expect(jobs.map((job) => job.name)).toEqual(['testalpha.on_decided', 'testbeta.on_decided']);
    const envelopes = jobs.map((job) => job.data._event);
    expect(envelopes[0]).toEqual(envelopes[1]);

    await runQueuedJobs(t.runtime, worker, silentLogger);
    expect(deliveries).toHaveLength(2);
    for (const delivery of deliveries) {
      expect(delivery.payload).toEqual({ draftId, outcome: 'approved' });
      expect(delivery.event).toEqual({
        id: (envelopes[0] as { id: string }).id,
        occurredAt: t.clock.now(),
      });
    }
  });

  it('业务事务回滚：哪个订阅队列都没有', async () => {
    await expect(
      transaction(t.runtime, async (tx) => {
        await tx.publish(decidedEvent, { draftId: randomUUID(), outcome: 'approved' });
        throw new Error('业务出错');
      }),
    ).rejects.toThrow('业务出错');
    expect(await queued()).toEqual([]);
  });

  it('没有订阅方的事件照样可以发布：不插任务、不报错', async () => {
    await transaction(t.runtime, (tx) => tx.publish(unheardEvent, { id: randomUUID() }));
    expect(await queued()).toEqual([]);
  });

  it('载荷不符合事件的模式：在发送端就拒绝，事务回滚', async () => {
    await expect(
      transaction(t.runtime, (tx) =>
        tx.publish(decidedEvent, { draftId: 'not-a-uuid', outcome: 'approved' }),
      ),
    ).rejects.toThrow();
    expect(await queued()).toEqual([]);
  });
});

describe('各订阅方各自重试、互不影响（规格 1.2）', () => {
  it('一个订阅方失败重试，另一个照常处理一次、不跟着重跑', async () => {
    const draftId = randomUUID();
    failures.set(alphaOnDecided.name, 1);
    await transaction(t.runtime, (tx) =>
      tx.publish(decidedEvent, { draftId, outcome: 'approved' }),
    );
    const first = await runQueuedJobs(t.runtime, worker, silentLogger, { allowFailures: true });
    expect(first.failed.map((job) => job.name)).toEqual(['testalpha.on_decided']);
    expect(first.completed.map((job) => job.name)).toEqual(['testbeta.on_decided']);

    const second = await runQueuedJobs(t.runtime, worker, silentLogger);
    expect(second.completed.map((job) => job.name)).toEqual(['testalpha.on_decided']);
    expect(deliveries.map((d) => d.queue)).toEqual([
      'testalpha.on_decided',
      'testbeta.on_decided',
      'testalpha.on_decided',
    ]);
    expect(await viewsOf(draftId)).toEqual([
      { subscriber: 'testalpha', outcome: 'approved', sent: false },
      { subscriber: 'testbeta', outcome: 'approved', sent: false },
    ]);
  });

  it('一个订阅方重试用尽：它的任务进死信（记来源队列），另一个照常；自检报「死信 N 条」并列出来源，不算队列积压', async () => {
    const draftId = randomUUID();
    failures.set(alphaOnDecided.name, Infinity);
    await transaction(t.runtime, (tx) =>
      tx.publish(decidedEvent, { draftId, outcome: 'rejected' }),
    );
    // retryLimit 2：一共尝试 3 次
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await runQueuedJobs(t.runtime, worker, silentLogger, { allowFailures: true });
    }
    expect(deliveries.filter((d) => d.queue === 'testalpha.on_decided')).toHaveLength(3);
    expect(deliveries.filter((d) => d.queue === 'testbeta.on_decided')).toHaveLength(1);
    const { rows } = await t.runtime.db.execute<{
      name: string;
      state: string;
      source: string;
    }>(sql`
      SELECT name, state, source_name AS source FROM pgboss.job
       WHERE name IN (${alphaOnDecided.name}, ${DEAD_LETTER_QUEUE}) ORDER BY name`);
    expect(rows).toEqual([
      { name: DEAD_LETTER_QUEUE, state: 'created', source: alphaOnDecided.name },
      { name: alphaOnDecided.name, state: 'failed', source: null },
    ]);
    expect(await viewsOf(draftId)).toEqual([
      { subscriber: 'testbeta', outcome: 'rejected', sent: false },
    ]);

    expect(await probeNamed('死信').check(probeContext())).toEqual([
      {
        key: 'dead_letters',
        subject: '死信队列',
        problem: '死信 1 条（testalpha.on_decided 1 条）',
      },
    ]);
    // 死信一直排着、没有处理者：等再久也不报「任务队列积压」
    await t.runtime.db.execute(sql`
      UPDATE pgboss.job SET start_after = now() - interval '1 hour', created_on = now() - interval '1 hour'
       WHERE name = ${DEAD_LETTER_QUEUE}`);
    expect(await probeNamed('任务队列积压').check(probeContext())).toEqual([]);
    expect(await probeNamed('失败任务').check(probeContext())).toEqual([
      expect.objectContaining({ key: `job_failed:${alphaOnDecided.name}` }),
    ]);
  });

  it('死信队列保留 30 天（按死信队列自己的保留期算）', async () => {
    const { rows } = await t.runtime.db.execute<{ retention_seconds: number; retry_limit: number }>(
      sql`SELECT retention_seconds, retry_limit FROM pgboss.queue WHERE name = ${DEAD_LETTER_QUEUE}`,
    );
    expect(rows).toEqual([{ retention_seconds: 30 * 24 * 60 * 60, retry_limit: 0 }]);
    const { rows: queues } = await t.runtime.db.execute<{ name: string; dead_letter: string }>(sql`
      SELECT name, dead_letter FROM pgboss.queue WHERE name LIKE 'test%' ORDER BY name`);
    expect(queues.every((q) => q.dead_letter === DEAD_LETTER_QUEUE)).toBe(true);
  });
});

describe('两个事件逆序到达：各订阅方的结果都对（N-S2）', () => {
  it('「审批结论」先发、「回复已发出」后发；一个订阅方的结论失败重试，回复先处理完——两个订阅方的最终结果一样', async () => {
    const draftId = randomUUID();
    failures.set(alphaOnDecided.name, 1);
    await transaction(t.runtime, (tx) =>
      tx.publish(decidedEvent, { draftId, outcome: 'approved' }),
    );
    await transaction(t.runtime, (tx) => tx.publish(replySentEvent, { draftId }));

    await runQueuedJobs(t.runtime, worker, silentLogger, { allowFailures: true });
    // 第一轮：testbeta 按发布先后处理完两条；testalpha 的结论失败，回复先到
    expect(await viewsOf(draftId)).toEqual([
      { subscriber: 'testalpha', outcome: null, sent: true },
      { subscriber: 'testbeta', outcome: 'approved', sent: true },
    ]);

    await runQueuedJobs(t.runtime, worker, silentLogger);
    expect(deliveries.filter((d) => d.queue.startsWith('testalpha')).map((d) => d.queue)).toEqual([
      'testalpha.on_decided',
      'testalpha.on_reply_sent',
      'testalpha.on_decided',
    ]);
    expect(await viewsOf(draftId)).toEqual([
      { subscriber: 'testalpha', outcome: 'approved', sent: true },
      { subscriber: 'testbeta', outcome: 'approved', sent: true },
    ]);
  });

  it('同一事件重复送达（重试、重放死信）：结果不变（处理者幂等）', async () => {
    const draftId = randomUUID();
    for (let i = 0; i < 2; i += 1) {
      await transaction(t.runtime, (tx) =>
        tx.publish(decidedEvent, { draftId, outcome: i === 0 ? 'approved' : 'rejected' }),
      );
    }
    await runQueuedJobs(t.runtime, worker, silentLogger);
    expect(await viewsOf(draftId)).toEqual([
      { subscriber: 'testalpha', outcome: 'approved', sent: false },
      { subscriber: 'testbeta', outcome: 'approved', sent: false },
    ]);
  });
});
