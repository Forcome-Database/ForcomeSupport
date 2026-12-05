import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createEventRegistry,
  DEAD_LETTER_QUEUE,
  defineEvent,
  defineObjectJob,
  handleJob,
  subscribe,
  transaction,
  type JobDefinition,
} from '../src/modules/core';
import { startTestHarness, type TestHarness } from './harness';

/*
 * 测试工具自测：「掐掉正常推进」（规格 Testing「每个非终态的兜底」，合并期待办 03）——1.8 表每一行的兜底测试先用它把正常推进掐掉
 * （事件不发，或处理者抛错直到重试用尽），再断言兜底扫描把对象推进了或交给了人。
 * 示范事件有两个订阅方；示范执行任务形同单张对象的执行（重试 2 次）
 */
const shippedEvent = defineEvent('testpub.shipped', z.object({ orderId: z.string() }));
const alphaOnShipped = subscribe(shippedEvent, 'testalpha', { retryLimit: 2, retryDelay: 60 });
const betaOnShipped = subscribe(shippedEvent, 'testbeta');
const executeJob = defineObjectJob(
  'test.execute_probe',
  z.object({ objectId: z.string() }),
  (payload) => payload.objectId,
  { retryLimit: 1, retryDelay: 60 },
);

const handled: string[] = [];

/** 示范处理者：只记下收到了什么 */
function recorder<T extends object>(job: JobDefinition<T>) {
  return handleJob(job, (payload) => {
    handled.push(`${job.name} ${JSON.stringify(payload)}`);
    return Promise.resolve();
  });
}

let t: TestHarness;

beforeAll(async () => {
  t = await startTestHarness({
    events: createEventRegistry([alphaOnShipped, betaOnShipped]),
    jobHandlers: () => [recorder(alphaOnShipped), recorder(betaOnShipped), recorder(executeJob)],
    feeds: () => [],
  });
});

afterAll(async () => {
  await t.close();
});

beforeEach(async () => {
  handled.length = 0;
  for (const job of [alphaOnShipped, betaOnShipped, executeJob, { name: DEAD_LETTER_QUEUE }]) {
    await t.runtime.boss.deleteAllJobs(job.name);
  }
});

const publish = (orderId: string) =>
  transaction(t.runtime, (tx) => tx.publish(shippedEvent, { orderId }));

async function jobStates(): Promise<string[]> {
  const { rows } = await t.runtime.db.execute<{
    name: string;
    state: string;
    source: string | null;
  }>(sql`
    SELECT name, state, source_name AS source FROM pgboss.job
     WHERE name LIKE 'test%' OR name = ${DEAD_LETTER_QUEUE} ORDER BY name, state`);
  return rows.map((row) => `${row.name} ${row.state}${row.source ? ` ← ${row.source}` : ''}`);
}

describe('掐掉正常推进之一：事件不发（t.dropJobs）', () => {
  it('只删给出的订阅队列里还没开始的任务，像事件从没送到；同一事件的别的订阅方照常收到', async () => {
    await publish('o-1');
    expect(await t.dropJobs(alphaOnShipped)).toBe(1);
    await t.runJobs();
    expect(handled).toEqual(['testbeta.on_shipped {"orderId":"o-1"}']);
    expect(await jobStates()).toEqual(['testbeta.on_shipped completed']);
  });

  it('等重试的任务也删（处理过一次失败、排在重试里的）；按队列名给也行；没有可删的返回 0', async () => {
    await publish('o-2');
    const [job] = await t.runtime.boss.fetch(alphaOnShipped.name);
    await t.runtime.boss.fail(alphaOnShipped.name, job!.id, { message: '第一次失败' });
    expect(await jobStates()).toContain('testalpha.on_shipped retry');
    expect(await t.dropJobs('testalpha.on_shipped', betaOnShipped)).toBe(2);
    expect(await t.dropJobs(alphaOnShipped)).toBe(0);
    await t.runJobs();
    expect(handled).toEqual([]);
  });
});

describe('掐掉正常推进之二：处理者抛错直到重试用尽（t.exhaustJobs）', () => {
  it('订阅队列：不经处理者，按 retryLimit 失败到底进入 failed，同时进死信（记来源队列）；别的订阅方不受影响', async () => {
    await publish('o-3');
    expect(await t.exhaustJobs(alphaOnShipped)).toEqual({ jobs: 1, attempts: 3 });
    expect(handled).toEqual([]);
    await t.runJobs();
    expect(handled).toEqual(['testbeta.on_shipped {"orderId":"o-3"}']);
    expect(await jobStates()).toEqual([
      `${DEAD_LETTER_QUEUE} created ← testalpha.on_shipped`,
      'testalpha.on_shipped failed',
      'testbeta.on_shipped completed',
    ]);
  });

  it('单张对象的执行：几个对象的任务都失败到底，不进死信（只有订阅队列有死信）', async () => {
    await t.enqueue(executeJob, { objectId: 'a' });
    await t.enqueue(executeJob, { objectId: 'b' });
    expect(await t.exhaustJobs(executeJob)).toEqual({ jobs: 2, attempts: 4 });
    expect(await jobStates()).toEqual(['test.execute_probe failed', 'test.execute_probe failed']);
    await t.runJobs();
    expect(handled).toEqual([]);
  });
});
