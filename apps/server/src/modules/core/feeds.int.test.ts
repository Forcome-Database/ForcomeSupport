import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createTestDatabase,
  createTestRuntime,
  type TestDatabase,
  type TestRuntime,
} from '../../../test/database';
import { defineFeed, silentLogger, startFeeds, type RunningFeeds } from './index';

/*
 * 常驻拉取的选主（ADR 0008「常驻连接用 advisory lock 保证只有一个 worker 持有，持有者挂掉时自动由其他实例接手」，待办 05）：
 * 两个 worker（同一个库上的两个运行时）都起同一个独占的拉取源，只有一个在拉；持有者停止后另一个接手，
 * 交出持有权时断开长连接（release）。普通的拉取源两个 worker 都拉。用真实的计时，间隔调短。
 */

const TIMING = { waitSeconds: 0, idleMs: 20, standbyMs: 50, heartbeatMs: 50 };
/**
 * 等拉取发生的上限：vi.waitFor 默认 1 秒，全量集成测试时本机负载高，第一次拿咨询锁可能超过 1 秒（待办 26、28 都遇到过）；
 * 只是上限，正常时几十毫秒就满足
 */
const WAIT = { timeout: 10_000, interval: 20 };

let database: TestDatabase;
let a: TestRuntime;
let b: TestRuntime;

beforeAll(async () => {
  database = await createTestDatabase();
  a = await createTestRuntime(database.url, { role: 'worker' });
  b = await createTestRuntime(database.url, { role: 'worker' });
});

afterAll(async () => {
  await a.close();
  await b.close();
  await database.drop();
});

/** 一个 worker 上的拉取源：记下它拉了几次、断开了几次 */
function workerFeeds(exclusive: boolean) {
  const stats = { pulls: 0, releases: 0 };
  const feed = defineFeed(
    'test.stream',
    () => {
      stats.pulls += 1;
      return Promise.resolve(0);
    },
    {
      exclusive,
      release: () => {
        stats.releases += 1;
        return Promise.resolve();
      },
    },
  );
  return { feed, stats };
}

describe('独占的常驻拉取：多个 worker 时只有一个在拉', () => {
  it('先拿到持有权的拉，另一个待命；持有者停止（交出持有权、断开长连接）后另一个接手', async () => {
    const onA = workerFeeds(true);
    const onB = workerFeeds(true);
    const runningA = startFeeds(a.runtime, [onA.feed], { logger: silentLogger, timing: TIMING });
    await vi.waitFor(() => expect(onA.stats.pulls).toBeGreaterThan(0), WAIT);
    const runningB = startFeeds(b.runtime, [onB.feed], { logger: silentLogger, timing: TIMING });
    let stopped: RunningFeeds | null = null;
    try {
      // B 至少试过几轮选主，仍然没有拉
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(onB.stats.pulls).toBe(0);

      await runningA.stop();
      stopped = runningA;
      expect(onA.stats.releases).toBe(1);
      const pullsOfA = onA.stats.pulls;
      await vi.waitFor(() => expect(onB.stats.pulls).toBeGreaterThan(0), WAIT);
      expect(onA.stats.pulls).toBe(pullsOfA);
    } finally {
      if (!stopped) await runningA.stop();
      await runningB.stop();
    }
    expect(onB.stats.releases).toBe(1);
  });

  it('持有者的数据库连接断了（进程崩溃时同样如此）：锁随连接释放，持有者停拉并断开长连接，之后仍只有一个在拉', async () => {
    // 同一实例上别的库里的 worker（共用的开发库上别的工作区在跑 e2e 时就是这样）：同名 forcome-worker、也持有咨询锁。
    // 测试只认、只断本测试库里的连接，它不受影响
    const bystanderDb = await createTestDatabase();
    const bystander = new pg.Client({
      connectionString: bystanderDb.url,
      application_name: 'forcome-worker',
    });
    const bystanderErrors: unknown[] = [];
    bystander.on('error', (error) => bystanderErrors.push(error));
    await bystander.connect();
    await bystander.query('SELECT pg_advisory_lock(1)');
    const onA = workerFeeds(true);
    const onB = workerFeeds(true);
    const runningA = startFeeds(a.runtime, [onA.feed], { logger: silentLogger, timing: TIMING });
    await vi.waitFor(() => expect(onA.stats.pulls).toBeGreaterThan(0), WAIT);
    const runningB = startFeeds(b.runtime, [onB.feed], { logger: silentLogger, timing: TIMING });
    const holders = async () => {
      // 只看本测试库里、应用连接池上的：pg_locks 与 pg_stat_activity 是整个实例的，同一实例上别的库也有同名的 worker；
      // pg-boss 自己的连接名是 forcome-worker-pgboss，它也会短暂持有咨询锁
      const { rows } = await b.runtime.db.$client.query<{ pid: number }>(
        `SELECT l.pid FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
          WHERE l.locktype = 'advisory' AND l.granted AND a.application_name = 'forcome-worker'
            AND a.datname = current_database()`,
      );
      return rows.map((row) => row.pid);
    };
    try {
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(onB.stats.pulls).toBe(0);
      const holding = await holders();
      expect(holding).toHaveLength(1);
      const [holder] = holding;
      // 从 B 的连接上断掉持有咨询锁的那条连接：条件里再带一次本库，绝不断别的库的连接
      const { rows: terminated } = await b.runtime.db.$client.query<{ ok: boolean }>(
        `SELECT pg_terminate_backend(pid) AS ok FROM pg_stat_activity
          WHERE pid = $1 AND datname = current_database()`,
        [holder],
      );
      expect(terminated).toEqual([{ ok: true }]);
      // A 发现持有权没了：停拉、断开长连接
      await vi.waitFor(() => expect(onA.stats.releases).toBe(1), WAIT);
      // 之后由重新选出的一个（A 或 B）接着拉，锁只在一条连接上
      const before = onA.stats.pulls + onB.stats.pulls;
      await vi.waitFor(
        () => expect(onA.stats.pulls + onB.stats.pulls).toBeGreaterThan(before),
        WAIT,
      );
      const after = await holders();
      expect(after).toHaveLength(1);
      expect(after[0]).not.toBe(holder);
      // 别的库里的那条连接还在、锁还在
      const { rows: bystanderLocks } = await bystander.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM pg_locks
          WHERE locktype = 'advisory' AND granted AND pid = pg_backend_pid()`,
      );
      expect(bystanderLocks).toEqual([{ n: 1 }]);
      expect(bystanderErrors).toEqual([]);
    } finally {
      await runningA.stop();
      await runningB.stop();
      await bystander.end().catch(() => undefined);
      await bystanderDb.drop();
    }
  });

  it('普通的拉取源每个 worker 都拉', async () => {
    const onA = workerFeeds(false);
    const onB = workerFeeds(false);
    const runningA = startFeeds(a.runtime, [onA.feed], { logger: silentLogger, timing: TIMING });
    const runningB = startFeeds(b.runtime, [onB.feed], { logger: silentLogger, timing: TIMING });
    try {
      await vi.waitFor(() => {
        expect(onA.stats.pulls).toBeGreaterThan(0);
        expect(onB.stats.pulls).toBeGreaterThan(0);
      }, WAIT);
    } finally {
      await runningA.stop();
      await runningB.stop();
    }
  });
});
