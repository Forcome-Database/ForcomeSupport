import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createTestDatabase,
  createTestRuntime,
  type TestDatabase,
  type TestRuntime,
} from '../../../test/database';
import { DEAD_LETTER_QUEUE, defineEvent, subscribe } from './events';
import { ensureQueues, type AnyJobDefinition } from './jobs';
import { defineObjectJob, definePeriodicJob, defineScan } from './queues';
import { transaction } from './runtime';

/*
 * 队列策略（规格 1.2 S-10、1.4 三条前提；合并期待办 03）：用测试队列核对预设建出的队列与 pg-boss 12.36 的实际行为——
 * stately 同一任务名同一时刻最多一条在跑、一条在等；singleton 同一对象同时只有一条在跑、后来的排队、不同对象并行。
 * 各业务队列在各自待办接上时照预设生成，apps/server/test/jobs.test.ts 按种类逐条核对定义
 */
const scanJob = defineScan('test.scan_probe', '* * * * *');
const periodicJob = definePeriodicJob('test.periodic_probe', { cron: '30 9 * * *' });
const longJob = definePeriodicJob('test.long_probe', { cron: '30 9 * * 1', expireInSeconds: 7200 });
const objectJob = defineObjectJob(
  'test.object_probe',
  z.object({ objectId: z.string() }),
  (payload) => payload.objectId,
  { retryLimit: 2, retryDelay: 60 },
);
const subscription = subscribe(
  defineEvent('testpub.happened', z.object({ id: z.string() })),
  'testsub',
);
const jobs: readonly AnyJobDefinition[] = [scanJob, periodicJob, longJob, objectJob, subscription];

let database: TestDatabase;
let t: TestRuntime;

beforeAll(async () => {
  database = await createTestDatabase();
  t = await createTestRuntime(database.url);
  await ensureQueues(t.runtime.boss, jobs);
});

afterAll(async () => {
  await t.close();
  await database.drop();
});

beforeEach(async () => {
  for (const job of jobs) await t.runtime.boss.deleteAllJobs(job.name);
});

const enqueue = (job: AnyJobDefinition, payload: object, options?: { singletonKey?: string }) =>
  transaction(t.runtime, (tx) => tx.enqueue(job, payload, options));

async function fetchIds(name: string, batchSize = 10): Promise<string[]> {
  const fetched = await t.runtime.boss.fetch(name, { batchSize });
  return fetched.map((job) => job.id);
}

describe('建出的队列：单例方式、重试、过期、心跳与死信照预设', () => {
  it('逐个队列核对 pg-boss 里的设置', async () => {
    const { rows } = await t.runtime.db.execute(sql`
      SELECT name, policy, retry_limit, retry_delay, retry_backoff, expire_seconds, heartbeat_seconds, dead_letter
        FROM pgboss.queue WHERE name LIKE 'test%' ORDER BY name`);
    expect(rows).toEqual([
      {
        name: 'test.long_probe',
        policy: 'stately',
        retry_limit: 3,
        retry_delay: 1800,
        retry_backoff: false,
        expire_seconds: 7200,
        heartbeat_seconds: 60,
        dead_letter: null,
      },
      {
        name: 'test.object_probe',
        policy: 'singleton',
        retry_limit: 2,
        retry_delay: 60,
        retry_backoff: false,
        expire_seconds: 900,
        heartbeat_seconds: null,
        dead_letter: null,
      },
      {
        name: 'test.periodic_probe',
        policy: 'stately',
        retry_limit: 3,
        retry_delay: 1800,
        retry_backoff: false,
        expire_seconds: 900,
        heartbeat_seconds: null,
        dead_letter: null,
      },
      {
        name: 'test.scan_probe',
        policy: 'stately',
        retry_limit: 0,
        retry_delay: 0,
        retry_backoff: false,
        expire_seconds: 900,
        heartbeat_seconds: null,
        dead_letter: null,
      },
      {
        name: 'testsub.on_happened',
        policy: 'standard',
        retry_limit: 5,
        retry_delay: 10,
        retry_backoff: true,
        expire_seconds: 900,
        heartbeat_seconds: null,
        dead_letter: DEAD_LETTER_QUEUE,
      },
    ]);
  });
});

describe('stately（扫描与周期任务）：同一任务名共用一个槽，同一时刻最多一条在跑、一条在等', () => {
  it.each([scanJob, periodicJob])('$name', async (job) => {
    const first = await enqueue(job, {});
    expect(first).not.toBeNull();
    // 已有一条在等：再排（cron 到点、补排）不插入，返回 null 不报错
    expect(await enqueue(job, {})).toBeNull();
    expect(await fetchIds(job.name)).toEqual([first]);
    // 那一条在跑：可以再等一条
    const second = await enqueue(job, {});
    expect(second).not.toBeNull();
    expect(await enqueue(job, {})).toBeNull();
    // 有一条在跑时取不到等着的那条：同一时刻最多一条 active
    expect(await fetchIds(job.name)).toEqual([]);
    await t.runtime.boss.complete(job.name, first!);
    expect(await fetchIds(job.name)).toEqual([second]);
  });

  it('前提 ①：扫描与周期任务不能带 singletonKey（带了就成了每个键一个槽）', async () => {
    await expect(enqueue(scanJob, {}, { singletonKey: '2026-09-10' })).rejects.toThrow(
      '扫描与周期任务不带 singletonKey',
    );
    await expect(enqueue(periodicJob, {}, { singletonKey: '2026-09-10' })).rejects.toThrow();
  });
});

describe('singleton（单张对象的执行）：同一对象同时只有一条在跑、后来的排队，不同对象并行', () => {
  it('按载荷自动带对象 id 作键；同一对象的第二条照样排上，等第一条做完才取得到', async () => {
    const a1 = await enqueue(objectJob, { objectId: 'a' });
    const a2 = await enqueue(objectJob, { objectId: 'a' });
    const b1 = await enqueue(objectJob, { objectId: 'b' });
    expect([a1, a2, b1].every((id) => id !== null)).toBe(true);
    const { rows } = await t.runtime.db.execute<{ key: string }>(sql`
      SELECT singleton_key AS key FROM pgboss.job WHERE name = ${objectJob.name} ORDER BY created_on`);
    expect(rows.map((row) => row.key)).toEqual(['a', 'a', 'b']);

    expect((await fetchIds(objectJob.name)).sort()).toEqual([a1, b1].sort());
    expect(await fetchIds(objectJob.name)).toEqual([]);
    await t.runtime.boss.complete(objectJob.name, a1!);
    expect(await fetchIds(objectJob.name)).toEqual([a2]);
  });

  it('调用方不能另给 singletonKey', async () => {
    await expect(enqueue(objectJob, { objectId: 'a' }, { singletonKey: 'x' })).rejects.toThrow(
      '按载荷自动带 singletonKey',
    );
  });
});
