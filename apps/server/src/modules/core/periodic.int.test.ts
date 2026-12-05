import { asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createTestDatabase,
  createTestRuntime,
  type TestDatabase,
  type TestRuntime,
} from '../../../test/database';
import { exhaustQueuedJobs, runQueuedJobs, type RunJobsOptions } from '../../../test/run-jobs';
import { DEFAULT_ALERT_SETTINGS } from './config';
import { ensureQueues, type JobContext } from './jobs';
import { silentLogger } from './logger';
import { handleByBusinessDate, periodicRunProbe } from './periodic';
import { definePeriodicJob } from './queues';
import { transaction } from './runtime';
import { periodicRun } from './schema';

/*
 * 周期任务按业务日期幂等（规格 1.4 N-S10、S-6；1.8「周期任务运行记录 · running、failed」；合并期待办 03）。
 * 示范任务形同抽检：每天北京时间 09:30 跑，本期取前一天，回看 7 天。runPeriod 按子项幂等续跑（做过的子项记在本测试库的表里），
 * 每做完一个子项看一次 context.signal
 */
const samplesJob = definePeriodicJob('test.pick_samples', {
  cron: '30 9 * * *',
  businessDate: { unit: 'day', offset: 1, lookback: 7 },
});
const ITEMS = ['refund', 'reship', 'address'];

/** 测试控制：某一期还要失败几次（Infinity 一直失败）；做完第 n 个子项后触发 signal */
const failures = new Map<string, number>();
let abortAfterItems: number | null = null;
let controller = new AbortController();
const runOrder: string[] = [];
/** 实际做了的子项（「日期 子项」）：续跑不重做做过的 */
const performed: string[] = [];

async function runPeriod(businessDate: string, context: JobContext): Promise<void> {
  runOrder.push(businessDate);
  const left = failures.get(businessDate) ?? 0;
  if (left > 0) {
    failures.set(businessDate, left - 1);
    throw new Error(`示范：${businessDate} 这一期出错`);
  }
  for (const item of ITEMS) {
    if (context.signal.aborted) return;
    // 按子项幂等：做过的跳过，做一个子项一个事务
    const done = await transaction(context.runtime, async (tx) => {
      const inserted = await tx.db.execute(sql`
        INSERT INTO test_periodic.done_item (business_date, item) VALUES (${businessDate}, ${item})
        ON CONFLICT DO NOTHING`);
      return (inserted.rowCount ?? 0) > 0;
    });
    if (!done) continue;
    performed.push(`${businessDate} ${item}`);
    if (abortAfterItems !== null) {
      abortAfterItems -= 1;
      if (abortAfterItems === 0) controller.abort();
    }
  }
}

const worker = { handlers: [handleByBusinessDate(samplesJob, runPeriod)], feeds: [] };

let database: TestDatabase;
let t: TestRuntime;

beforeAll(async () => {
  database = await createTestDatabase();
  t = await createTestRuntime(database.url);
  await t.runtime.db.execute(sql`
    CREATE SCHEMA test_periodic;
    CREATE TABLE test_periodic.done_item (
      business_date date NOT NULL,
      item text NOT NULL,
      PRIMARY KEY (business_date, item)
    )`);
  await ensureQueues(t.runtime.boss, [samplesJob]);
});

afterAll(async () => {
  await t.close();
  await database.drop();
});

beforeEach(async () => {
  failures.clear();
  abortAfterItems = null;
  controller = new AbortController();
  runOrder.length = 0;
  performed.length = 0;
  await t.runtime.db.delete(periodicRun);
  await t.runtime.db.execute(sql`DELETE FROM test_periodic.done_item`);
  await t.runtime.boss.deleteAllJobs(samplesJob.name);
  // 2026-09-11 09:30 北京时间：本期是 09-10，回看窗口从 09-03 起
  t.clock.set('2026-09-11T01:30:00Z');
});

/** cron 到点：排一次（载荷 {}）并跑到空闲 */
async function tick(options: RunJobsOptions = {}) {
  await transaction(t.runtime, (tx) => tx.enqueue(samplesJob, {}));
  return runQueuedJobs(t.runtime, worker, silentLogger, { signal: controller.signal, ...options });
}

/** pg-boss 的重试（失败后排在 30 分钟后；测试的「跑完任务」不等间隔） */
const retry = (options: RunJobsOptions = {}) =>
  runQueuedJobs(t.runtime, worker, silentLogger, { signal: controller.signal, ...options });

async function runs() {
  const rows = await t.runtime.db
    .select({
      businessDate: periodicRun.businessDate,
      status: periodicRun.status,
      error: periodicRun.error,
    })
    .from(periodicRun)
    .where(eq(periodicRun.jobName, samplesJob.name))
    .orderBy(asc(periodicRun.businessDate));
  return rows.map((row) => `${row.businessDate} ${row.status}${row.error ? `：${row.error}` : ''}`);
}

async function doneItems(): Promise<string[]> {
  const { rows } = await t.runtime.db.execute<{ d: string; item: string }>(sql`
    SELECT business_date::text AS d, item FROM test_periodic.done_item ORDER BY business_date, item`);
  return rows.map((row) => `${row.d} ${row.item}`);
}

async function seedRuns(rows: { businessDate: string; status: 'running' | 'done' | 'failed' }[]) {
  await t.runtime.db.insert(periodicRun).values(
    rows.map((row) => ({
      jobName: samplesJob.name,
      businessDate: row.businessDate,
      status: row.status,
      startedAt: new Date('2026-09-01T01:30:00Z'),
      finishedAt: row.status === 'done' ? new Date('2026-09-01T01:31:00Z') : null,
      error: row.status === 'failed' ? '之前的错误' : null,
    })),
  );
}

const probe = periodicRunProbe([samplesJob]);
const probeNow = () =>
  probe.check({
    db: t.runtime.db,
    now: t.clock.now(),
    appEnv: 'test',
    settings: DEFAULT_ALERT_SETTINGS,
  });

describe('周期任务按业务日期幂等', () => {
  it('首次部署（还没有任何记录）：只做本期，不回补上线前的日期', async () => {
    await tick();
    expect(runOrder).toEqual(['2026-09-10']);
    expect(await runs()).toEqual(['2026-09-10 done']);
    // 同一天再跑（补排、重复触发）：本期已 done，直接跳过
    await tick();
    expect(runOrder).toEqual(['2026-09-10']);
  });

  it('第一次失败后重试照常跑：这一期置 failed 带错误，pg-boss 30 分钟后重试，重试时续跑完置 done', async () => {
    failures.set('2026-09-10', 1);
    const first = await tick({ allowFailures: true });
    expect(first.failed.map((job) => job.name)).toEqual([samplesJob.name]);
    expect(await runs()).toEqual(['2026-09-10 failed：示范：2026-09-10 这一期出错']);
    const { rows } = await t.runtime.db.execute<{
      state: string;
      delay: number;
      later: boolean;
    }>(sql`
      SELECT state, retry_delay AS delay, start_after > now() + interval '29 minutes' AS later
        FROM pgboss.job WHERE name = ${samplesJob.name}`);
    expect(rows).toEqual([{ state: 'retry', delay: 1800, later: true }]);

    await retry();
    expect(await runs()).toEqual(['2026-09-10 done']);
    expect(await doneItems()).toEqual(ITEMS.map((item) => `2026-09-10 ${item}`).sort());
  });

  it('context.signal 触发即停手：这一期留在 running；之后看到 running 就续跑，做过的子项不重做', async () => {
    abortAfterItems = 1;
    await tick();
    expect(await runs()).toEqual(['2026-09-10 running']);
    expect(await doneItems()).toEqual(['2026-09-10 refund']);

    // 上一个持有者已停（任务过期或进程退出后 pg-boss 再派）：没有「运行中超时」，看到 running 直接续跑
    controller = new AbortController();
    await tick();
    expect(await runs()).toEqual(['2026-09-10 done']);
    expect(await doneItems()).toEqual(ITEMS.map((item) => `2026-09-10 ${item}`).sort());
    expect(runOrder).toEqual(['2026-09-10', '2026-09-10']);
    expect(performed).toEqual(ITEMS.map((item) => `2026-09-10 ${item}`));
  });

  it('回看窗口内没做完的业务日期先补（S-6）：running、failed、该有却没有记录的，按日期先后续跑完再做本期', async () => {
    await seedRuns([
      { businessDate: '2026-09-01', status: 'done' },
      { businessDate: '2026-09-02', status: 'failed' },
      { businessDate: '2026-09-05', status: 'done' },
      { businessDate: '2026-09-07', status: 'running' },
      { businessDate: '2026-09-08', status: 'failed' },
    ]);
    await t.runtime.db.execute(sql`
      INSERT INTO test_periodic.done_item (business_date, item) VALUES ('2026-09-07', 'refund')`);
    await tick();
    // 窗口 [09-03, 09-10)：09-03、09-04、09-06、09-09 没有记录（在最早一条记录之后），09-07 续跑，09-08 重做；09-02 在窗口外不再补
    expect(runOrder).toEqual([
      '2026-09-03',
      '2026-09-04',
      '2026-09-06',
      '2026-09-07',
      '2026-09-08',
      '2026-09-09',
      '2026-09-10',
    ]);
    expect(await runs()).toEqual([
      '2026-09-01 done',
      '2026-09-02 failed：之前的错误',
      '2026-09-03 done',
      '2026-09-04 done',
      '2026-09-05 done',
      '2026-09-06 done',
      '2026-09-07 done',
      '2026-09-08 done',
      '2026-09-09 done',
      '2026-09-10 done',
    ]);
    // 09-07 续跑没有重做已做的子项
    expect(performed.filter((p) => p.startsWith('2026-09-07'))).toEqual([
      '2026-09-07 reship',
      '2026-09-07 address',
    ]);
  });

  it('一期失败不挡后面的（各期互不依赖）：其余照做，最后统一抛错交给重试；重试时只剩失败的那期', async () => {
    await seedRuns([{ businessDate: '2026-09-08', status: 'done' }]);
    failures.set('2026-09-09', 1);
    const first = await tick({ allowFailures: true });
    expect(first.failed).toHaveLength(1);
    expect(String(first.failed[0]!.error)).toContain('有 1 期失败：2026-09-09');
    expect(await runs()).toEqual([
      '2026-09-08 done',
      '2026-09-09 failed：示范：2026-09-09 这一期出错',
      '2026-09-10 done',
    ]);
    runOrder.length = 0;
    await retry();
    expect(runOrder).toEqual(['2026-09-09']);
    expect(await runs()).toEqual(['2026-09-08 done', '2026-09-09 done', '2026-09-10 done']);
  });
});

describe('自检「周期任务」（规格 1.4、1.8）', () => {
  it('窗口内有 failed 的期立即报出来，带错误；过了回看窗口仍没做完的另报；最早一条记录之前的不算；全做完不报', async () => {
    await seedRuns([
      { businessDate: '2026-08-30', status: 'done' },
      { businessDate: '2026-09-01', status: 'running' },
      { businessDate: '2026-09-02', status: 'done' },
      { businessDate: '2026-09-08', status: 'failed' },
    ]);
    expect(await probeNow()).toEqual([
      {
        key: `periodic_run:${samplesJob.name}`,
        subject: `周期任务 ${samplesJob.name}`,
        problem:
          '业务日期 2026-09-08 失败（之前的错误），重试与下一次运行会续跑；' +
          '业务日期 2026-08-31、2026-09-01 过了回看窗口（7 天）仍没做完，不会再自动补',
      },
    ]);

    await t.runtime.db.delete(periodicRun);
    await seedRuns([{ businessDate: '2026-09-09', status: 'done' }]);
    await tick();
    expect(await probeNow()).toEqual([]);
  });
});

describe('1.8「周期任务运行记录 · running、failed」：掐掉正常推进，兜底把它推进或交给人', () => {
  it('处理者抛错直到重试用尽：这一期停在 failed、自检报出；下一次运行开始先补它，续跑完置 done', async () => {
    await seedRuns([{ businessDate: '2026-09-09', status: 'done' }]);
    failures.set('2026-09-10', Infinity);
    // 第一次加 3 次重试，都失败：任务进 failed
    for (let attempt = 0; attempt < 4; attempt += 1) {
      if (attempt === 0) await tick({ allowFailures: true });
      else await retry({ allowFailures: true });
    }
    const { rows } = await t.runtime.db.execute<{ state: string }>(
      sql`SELECT state FROM pgboss.job WHERE name = ${samplesJob.name}`,
    );
    expect(rows).toEqual([{ state: 'failed' }]);
    expect(await runs()).toEqual([
      '2026-09-09 done',
      '2026-09-10 failed：示范：2026-09-10 这一期出错',
    ]);
    const findings = await probeNow();
    expect(findings).toHaveLength(1);
    expect(findings[0]!.problem).toContain(
      '业务日期 2026-09-10 失败（示范：2026-09-10 这一期出错）',
    );

    // 第二天 09:30：先补 09-10，再做本期 09-11
    failures.clear();
    runOrder.length = 0;
    t.clock.set('2026-09-12T01:30:00Z');
    await tick();
    expect(runOrder).toEqual(['2026-09-10', '2026-09-11']);
    expect(await runs()).toEqual(['2026-09-09 done', '2026-09-10 done', '2026-09-11 done']);
    expect(await probeNow()).toEqual([]);
  });

  it('持有者中途死掉（signal 触发、进程退出）、之后又没运行：下一次运行续跑 running 的那期', async () => {
    await seedRuns([{ businessDate: '2026-09-09', status: 'done' }]);
    abortAfterItems = 2;
    await tick();
    expect(await runs()).toEqual(['2026-09-09 done', '2026-09-10 running']);

    controller = new AbortController();
    t.clock.set('2026-09-13T01:30:00Z');
    runOrder.length = 0;
    await tick();
    expect(runOrder).toEqual(['2026-09-10', '2026-09-11', '2026-09-12']);
    expect(await runs()).toEqual([
      '2026-09-09 done',
      '2026-09-10 done',
      '2026-09-11 done',
      '2026-09-12 done',
    ]);
  });

  it('一直没做完、过了回看窗口：不再自动补，自检写运维告警，直到那一期做完', async () => {
    await seedRuns([{ businessDate: '2026-09-09', status: 'done' }]);
    failures.set('2026-09-10', Infinity);
    await tick({ allowFailures: true });
    // 剩下的重试也都失败（掐掉正常推进的测试工具：不经处理者直接记失败到用尽）
    expect(await exhaustQueuedJobs(t.runtime, [samplesJob])).toEqual({ jobs: 1, attempts: 3 });
    // 8 天后：09-10 已在窗口 [09-11, 09-18) 之外
    failures.clear();
    t.clock.set('2026-09-19T01:30:00Z');
    runOrder.length = 0;
    await tick();
    expect(runOrder).not.toContain('2026-09-10');
    expect(await probeNow()).toEqual([
      expect.objectContaining({
        problem: '业务日期 2026-09-10 过了回看窗口（7 天）仍没做完，不会再自动补',
      }),
    ]);
  });
});
