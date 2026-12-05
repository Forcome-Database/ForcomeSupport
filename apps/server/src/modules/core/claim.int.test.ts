import { randomUUID } from 'node:crypto';
import { and, asc, eq, sql } from 'drizzle-orm';
import { integer, pgSchema, text, uuid } from 'drizzle-orm/pg-core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createTestDatabase,
  createTestRuntime,
  type TestDatabase,
  type TestRuntime,
} from '../../../test/database';
import { STALE_CASES, STALE_NOW, STALE_RULE } from '../../../test/stale-cases';
import { interleave } from '../../../test/tx-barrier';
import { claimEach, claimRow, isStale, staleCondition, type StaleAfter } from './claim';
import { timestamptz } from './columns';
import { ensureQueues } from './jobs';
import { defineObjectJob } from './queues';
import { transaction, type Runtime } from './runtime';

/*
 * 判死与抢占的公共写法（规格 1.8 表头、1.2「抢占与排执行任务同一事务」；合并期待办 03）。
 * 测试对象：一张只在本测试库里建的表，形同发信记录（排队带下次尝试时刻、发送中看最近一次活动）
 */
const probe = pgSchema('test_claim');
const subject = probe.table('subject', {
  id: uuid('id').primaryKey(),
  status: text('status').notNull(),
  nextAttemptAt: timestamptz('next_attempt_at'),
  lastActivityAt: timestamptz('last_activity_at').notNull(),
  claims: integer('claims').notNull().default(0),
});

/** 抢到后排的执行任务（单张对象：singleton，按对象 id 带键） */
const executeJob = defineObjectJob(
  'test.claim_execute',
  z.object({ subjectId: z.uuid() }),
  (payload) => payload.subjectId,
);

const RULE: StaleAfter = { pastNextAttempt: { minutes: 1 }, sinceLastActivity: { minutes: 10 } };

let database: TestDatabase;
let t: TestRuntime;

beforeAll(async () => {
  database = await createTestDatabase();
  t = await createTestRuntime(database.url);
  await t.runtime.db.execute(sql`
    CREATE SCHEMA test_claim;
    CREATE TABLE test_claim.subject (
      id uuid PRIMARY KEY,
      status text NOT NULL,
      next_attempt_at timestamptz,
      last_activity_at timestamptz NOT NULL,
      claims integer NOT NULL DEFAULT 0
    )`);
  await ensureQueues(t.runtime.boss, [executeJob]);
});

afterAll(async () => {
  await t.close();
  await database.drop();
});

beforeEach(async () => {
  await t.runtime.db.delete(subject);
  await t.runtime.boss.deleteAllJobs(executeJob.name);
  t.clock.set(STALE_NOW);
});

type Subject = typeof subject.$inferSelect;

/** 一轮兜底扫描：按判死取候选（扫描时刻 $now），逐条条件更新抢占、同一事务排执行任务 */
async function scan(runtime: Runtime, limit = 500) {
  const now = runtime.clock.now();
  const candidates = await runtime.db
    .select()
    .from(subject)
    .where(
      and(
        eq(subject.status, 'sending'),
        staleCondition(
          { nextAttemptAt: subject.nextAttemptAt, lastActivityAt: subject.lastActivityAt },
          RULE,
          now,
        ),
      ),
    )
    .orderBy(asc(subject.id))
    .limit(limit);
  return claimEach(
    runtime,
    candidates,
    (tx, row: Subject) =>
      claimRow(
        tx,
        subject,
        { id: row.id, status: row.status, lastActivityAt: row.lastActivityAt },
        { lastActivityAt: tx.now, nextAttemptAt: null, claims: sql`${subject.claims} + 1` },
      ),
    (tx, row) => tx.enqueue(executeJob, { subjectId: row.id }),
  );
}

async function queuedExecutions(): Promise<string[]> {
  const { rows } = await t.runtime.db.execute<{ subject_id: string }>(sql`
    SELECT data->>'subjectId' AS subject_id FROM pgboss.job
     WHERE name = ${executeJob.name} AND state = 'created' ORDER BY 1`);
  return rows.map((row) => row.subject_id);
}

async function addSubject(values: Partial<Subject> = {}): Promise<Subject> {
  const [row] = await t.runtime.db
    .insert(subject)
    .values({
      id: randomUUID(),
      status: 'sending',
      lastActivityAt: new Date(STALE_NOW.getTime() - 11 * 60_000),
      ...values,
    })
    .returning();
  return row!;
}

describe('判死：isStale 与 staleCondition 是同一条规则（协调者 2026-12-05）', () => {
  it('同一张用例表：SQL 在库里算的结果与 isStale 逐条相等，也等于期望', async () => {
    for (const item of STALE_CASES) {
      await t.runtime.db.delete(subject);
      await addSubject({
        nextAttemptAt: item.nextAttemptAt,
        lastActivityAt: item.lastActivityAt,
      });
      const [row] = await t.runtime.db
        .select({
          stale: staleCondition(
            { nextAttemptAt: subject.nextAttemptAt, lastActivityAt: subject.lastActivityAt },
            STALE_RULE,
            STALE_NOW,
          ).mapWith(Boolean),
        })
        .from(subject);
      const ts = isStale(item, STALE_RULE, STALE_NOW);
      expect({ name: item.name, sql: row!.stale, ts }).toEqual({
        name: item.name,
        sql: item.stale,
        ts: item.stale,
      });
    }
  });

  it('没有下次尝试时刻这一列的对象（如流水线 running）只按最近一次活动判断', async () => {
    await addSubject({ lastActivityAt: new Date(STALE_NOW.getTime() - 10 * 60_000 - 1) });
    const [row] = await t.runtime.db
      .select({
        stale: staleCondition({ lastActivityAt: subject.lastActivityAt }, RULE, STALE_NOW).mapWith(
          Boolean,
        ),
      })
      .from(subject);
    expect(row!.stale).toBe(true);
  });
});

describe('抢占：条件更新带读到的值，抢到才在同一事务里排任务（规格 1.2、1.8）', () => {
  it('第二个抢占者带着旧值去更新，影响 0 行', async () => {
    const row = await addSubject();
    const seen = { id: row.id, status: row.status, lastActivityAt: row.lastActivityAt };
    const set = { lastActivityAt: STALE_NOW, claims: sql`${subject.claims} + 1` };
    expect(await transaction(t.runtime, (tx) => claimRow(tx, subject, seen, set))).toBe(true);
    expect(await transaction(t.runtime, (tx) => claimRow(tx, subject, seen, set))).toBe(false);
    const [after] = await t.runtime.db.select().from(subject);
    expect(after).toMatchObject({ claims: 1, lastActivityAt: STALE_NOW });
  });

  it('读到的值里的空值按 IS NULL 比，时间按毫秒比', async () => {
    const at = new Date('2026-09-11T02:05:00.123Z');
    const row = await addSubject({ nextAttemptAt: null, lastActivityAt: at });
    const claimed = await transaction(t.runtime, (tx) =>
      claimRow(
        tx,
        subject,
        { id: row.id, nextAttemptAt: null, lastActivityAt: new Date(at.getTime()) },
        { claims: 1 },
      ),
    );
    expect(claimed).toBe(true);
  });

  it('扫描：只抢判死的，抢到的同一事务排了执行任务；没死的不碰', async () => {
    const dead = await addSubject();
    const waiting = await addSubject({
      nextAttemptAt: new Date(STALE_NOW.getTime() - 30_000),
      lastActivityAt: new Date(STALE_NOW.getTime() - 60 * 60_000),
    });
    const fresh = await addSubject({ lastActivityAt: new Date(STALE_NOW.getTime() - 60_000) });
    expect(await scan(t.runtime)).toEqual({ claimed: 1, lost: 0 });
    expect(await queuedExecutions()).toEqual([dead.id]);
    const rows = await t.runtime.db.select().from(subject).orderBy(asc(subject.id));
    const claims = Object.fromEntries(rows.map((r) => [r.id, r.claims]));
    expect(claims).toEqual({ [dead.id]: 1, [waiting.id]: 0, [fresh.id]: 0 });
    // 刚抢到的最近一次活动是扫描时刻，同一轮再扫不再判死
    expect(await scan(t.runtime)).toEqual({ claimed: 0, lost: 0 });
  });

  it('排任务失败连抢占一起回滚，一条出错不挡后面的，最后统一抛错', async () => {
    const [a, b] = [await addSubject(), await addSubject()].sort((x, y) =>
      x.id.localeCompare(y.id),
    );
    const failing = claimEach(
      t.runtime,
      [a!, b!],
      (tx, row) =>
        claimRow(
          tx,
          subject,
          { id: row.id, status: row.status, lastActivityAt: row.lastActivityAt },
          { lastActivityAt: tx.now, claims: sql`${subject.claims} + 1` },
        ),
      async (tx, row) => {
        if (row.id === a!.id) throw new Error('排任务失败');
        await tx.enqueue(executeJob, { subjectId: row.id });
      },
    );
    await expect(failing).rejects.toThrow('抢占出错 1 条（抢到 1 条）');
    const rows = await t.runtime.db.select().from(subject).orderBy(asc(subject.id));
    expect(rows.map((r) => [r.id, r.claims])).toEqual([
      [a!.id, 0],
      [b!.id, 1],
    ]);
    expect(await queuedExecutions()).toEqual([b!.id]);
    // 没抢成的那条仍是死的，下一轮扫描照常抢
    expect(await scan(t.runtime)).toEqual({ claimed: 1, lost: 0 });
  });

  it('两事务屏障：两轮扫描同时抢同一个对象，先提交的抢到并排任务，后一个等锁后影响 0 行，只排了一条任务', async () => {
    const row = await addSubject();
    const result = await interleave(t.runtime, {
      first: () => scan(t.runtime),
      second: () => scan(t.runtime),
    });
    expect(result.secondBlocked).toBe(true);
    expect(result.first).toEqual({ status: 'fulfilled', value: { claimed: 1, lost: 0 } });
    expect(result.second).toEqual({ status: 'fulfilled', value: { claimed: 0, lost: 1 } });
    const [after] = await t.runtime.db.select().from(subject);
    expect(after!.claims).toBe(1);
    expect(await queuedExecutions()).toEqual([row.id]);
  });
});

describe('起点数值的校准（规格 1.4 每轮上限 200 / 500）', () => {
  it('一轮抢占加排任务：500 条候选在一分钟内做完', async () => {
    const rows = Array.from({ length: 500 }, () => ({
      id: randomUUID(),
      status: 'sending',
      lastActivityAt: new Date(STALE_NOW.getTime() - 11 * 60_000),
    }));
    await t.runtime.db.insert(subject).values(rows);
    const started = performance.now();
    const first = await scan(t.runtime, 200);
    const afterFirst = performance.now();
    const second = await scan(t.runtime, 500);
    const finished = performance.now();
    expect(first).toEqual({ claimed: 200, lost: 0 });
    expect(second).toEqual({ claimed: 300, lost: 0 });
    const perRow = (finished - started) / 500;
    console.info(
      `[校准] 抢占加排任务：200 条 ${Math.round(afterFirst - started)} ms，其余 300 条 ${Math.round(finished - afterFirst)} ms，每条约 ${perRow.toFixed(1)} ms（500 条一轮约 ${Math.round(perRow * 500)} ms）`,
    );
    expect(perRow * 500).toBeLessThan(60_000);
    expect(await queuedExecutions()).toHaveLength(500);
  }, 120_000);
});
