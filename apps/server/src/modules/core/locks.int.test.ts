import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { pgSchema, text, uuid } from 'drizzle-orm/pg-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createTestDatabase,
  createTestRuntime,
  type TestDatabase,
  type TestRuntime,
} from '../../../test/database';
import { interleave } from '../../../test/tx-barrier';
import { LockOrderError, lockConfigRow, lockForUpdate, lockOrderViolationFor } from './locks';
import type { Logger } from './logger';
import { transaction, type Runtime } from './runtime';

/*
 * 加锁顺序（规格 1.2 C-02；协调者 2026-12-05：做进加锁函数）。测试对象：本测试库里建的两张表，一张当对象行（工单、审批单等
 * 共用，种类由调用方说），一张当配置行
 */
const probe = pgSchema('test_locks');
const objectRow = probe.table('object_row', { id: uuid('id').primaryKey(), note: text('note') });
const configRow = probe.table('config_row', { id: text('id').primaryKey(), value: text('value') });

let database: TestDatabase;
let t: TestRuntime;
const ids = Array.from({ length: 4 }, () => randomUUID()).sort();

beforeAll(async () => {
  database = await createTestDatabase();
  t = await createTestRuntime(database.url);
  await t.runtime.db.execute(sql`
    CREATE SCHEMA test_locks;
    CREATE TABLE test_locks.object_row (id uuid PRIMARY KEY, note text);
    CREATE TABLE test_locks.config_row (id text PRIMARY KEY, value text)`);
  await t.runtime.db.insert(objectRow).values(ids.map((id) => ({ id })));
  await t.runtime.db.insert(configRow).values({ id: 'grid', value: 'L2' });
});

afterAll(async () => {
  await t.close();
  await database.drop();
});

describe('lockForUpdate：对象行一律经它加锁', () => {
  it('按「工单 → 售后单 → 审批单 → 草稿」锁：通过；同类多行按 id 升序锁住并返回，不存在的 id 没有行', async () => {
    const [a, b, c, d] = ids as [string, string, string, string];
    const locked = await transaction(t.runtime, async (tx) => ({
      tickets: (await lockForUpdate(tx, 'ticket', objectRow, [c, a, randomUUID()])).map(
        (r) => r.id,
      ),
      aftersales: (await lockForUpdate(tx, 'aftersales', objectRow, b)).map((r) => r.id),
      approvals: (await lockForUpdate(tx, 'approval', objectRow, [d])).map((r) => r.id),
      drafts: (await lockForUpdate(tx, 'draft', objectRow, [])).map((r) => r.id),
    }));
    expect(locked).toEqual({ tickets: [a, c], aftersales: [b], approvals: [d], drafts: [] });
  });

  it('先锁审批单再锁工单：开发与测试环境当场抛错，整个事务回滚', async () => {
    const [a, b] = ids as [string, string];
    const run = transaction(t.runtime, async (tx) => {
      await tx.db.update(objectRow).set({ note: 'touched' }).where(eq(objectRow.id, a));
      await lockForUpdate(tx, 'approval', objectRow, b);
      await lockForUpdate(tx, 'ticket', objectRow, a);
    });
    await expect(run).rejects.toThrow(LockOrderError);
    await expect(run).rejects.toThrow('已锁了审批单，又锁工单');
    const [row] = await t.runtime.db.select().from(objectRow).where(eq(objectRow.id, a));
    expect(row!.note).toBeNull();
  });

  it('同类分两次锁、后一次的 id 比已锁的小：没按 id 升序，抛错；重锁已锁的行不算', async () => {
    const [a, , c] = ids as [string, string, string];
    await expect(
      transaction(t.runtime, async (tx) => {
        await lockForUpdate(tx, 'ticket', objectRow, c);
        await lockForUpdate(tx, 'ticket', objectRow, c);
        await lockForUpdate(tx, 'ticket', objectRow, a);
      }),
    ).rejects.toThrow('工单没按 id 升序锁');
  });

  it('生产环境只记错误日志、不抛，照常锁住', async () => {
    const errors: string[] = [];
    const logger = {
      error: (_detail: unknown, message: string) => errors.push(message),
    } as unknown as Logger;
    const production: Runtime = { ...t.runtime, lockOrderViolation: 'log', logger };
    const [a, b] = ids as [string, string];
    const rows = await transaction(production, async (tx) => {
      await lockForUpdate(tx, 'draft', objectRow, b);
      return lockForUpdate(tx, 'ticket', objectRow, a);
    });
    expect(rows.map((r) => r.id)).toEqual([a]);
    expect(errors).toEqual([
      '加锁顺序不对：已锁了草稿，又锁工单（顺序是工单 → 售后单 → 审批单 → 草稿）',
    ]);
  });

  it('运行环境对应的处理：production 记日志，其余抛错', () => {
    expect(lockOrderViolationFor('production')).toBe('log');
    expect(lockOrderViolationFor('staging')).toBe('throw');
    expect(lockOrderViolationFor('development')).toBe('throw');
    expect(lockOrderViolationFor('test')).toBe('throw');
  });

  it('配置行用 lockConfigRow，不在对象行的链上：锁了审批单之后照样能锁格（降回 FOR UPDATE、确认 FOR SHARE）', async () => {
    const [, , , d] = ids as [string, string, string, string];
    const rows = await transaction(t.runtime, async (tx) => {
      await lockForUpdate(tx, 'approval', objectRow, d);
      const shared = await lockConfigRow(tx, configRow, eq(configRow.id, 'grid'), 'share');
      const updated = await lockConfigRow(tx, configRow, eq(configRow.id, 'grid'), 'update');
      await lockForUpdate(tx, 'draft', objectRow, d);
      return [...shared, ...updated];
    });
    expect(rows).toEqual([
      { id: 'grid', value: 'L2' },
      { id: 'grid', value: 'L2' },
    ]);
  });

  it('两事务屏障：两边传入的 id 顺序相反也按升序锁，第二方等第一方提交，不会死锁', async () => {
    const [a, b] = ids as [string, string];
    const result = await interleave(t.runtime, {
      first: () =>
        transaction(t.runtime, async (tx) =>
          (await lockForUpdate(tx, 'ticket', objectRow, [a, b])).map((r) => r.id),
        ),
      second: () =>
        transaction(t.runtime, async (tx) =>
          (await lockForUpdate(tx, 'ticket', objectRow, [b, a])).map((r) => r.id),
        ),
    });
    expect(result).toEqual({
      first: { status: 'fulfilled', value: [a, b] },
      second: { status: 'fulfilled', value: [a, b] },
      secondBlocked: true,
    });
  });
});
