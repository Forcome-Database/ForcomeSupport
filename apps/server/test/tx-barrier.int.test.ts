import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { transaction, type Runtime } from '../src/modules/core';
import {
  createTestDatabase,
  createTestRuntime,
  type TestDatabase,
  type TestRuntime,
} from './database';
import { interleave } from './tx-barrier';

/*
 * 测试工具自测：两事务屏障（规格 Testing「接缝与替身」S-20，合并期待办 03）。
 * 用一张只在本测试库里建的表：两方各开一个事务写它，屏障停住、按给定顺序提交，从外面核对谁先生效
 */

let database: TestDatabase;
let t: TestRuntime;

beforeAll(async () => {
  database = await createTestDatabase();
  t = await createTestRuntime(database.url);
  await t.runtime.db.execute(sql`
    CREATE SCHEMA test_barrier;
    CREATE TABLE test_barrier.item (id uuid PRIMARY KEY, status text NOT NULL, owner text)`);
});

afterAll(async () => {
  await t.close();
  await database.drop();
});

beforeEach(async () => {
  await t.runtime.db.execute(sql`DELETE FROM test_barrier.item`);
});

async function addItem(status = 'pending'): Promise<string> {
  const id = randomUUID();
  await t.runtime.db.execute(
    sql`INSERT INTO test_barrier.item (id, status) VALUES (${id}, ${status})`,
  );
  return id;
}

async function itemOf(id: string): Promise<{ status: string; owner: string | null }> {
  const { rows } = await t.runtime.db.execute<{ status: string; owner: string | null }>(
    sql`SELECT status, owner FROM test_barrier.item WHERE id = ${id}`,
  );
  return rows[0]!;
}

/** 条件更新：只有还是 pending 的才改成 taken，返回影响了几行 */
function take(runtime: Runtime, id: string, owner: string): Promise<number> {
  return transaction(runtime, async (tx) => {
    const result = await tx.db.execute(sql`
      UPDATE test_barrier.item SET status = 'taken', owner = ${owner}
       WHERE id = ${id} AND status = 'pending'`);
    return result.rowCount ?? 0;
  });
}

describe('两事务屏障：两个连接各开一个事务，在指定点停住，按给定顺序提交', () => {
  it('同一行的条件更新：第一方停在提交前，第二方等锁；第一方提交后第二方影响 0 行', async () => {
    const id = await addItem();
    const result = await interleave(t.runtime, {
      first: () => take(t.runtime, id, 'first'),
      second: () => take(t.runtime, id, 'second'),
    });
    expect(result).toEqual({
      first: { status: 'fulfilled', value: 1 },
      second: { status: 'fulfilled', value: 0 },
      secondBlocked: true,
    });
    expect(await itemOf(id)).toEqual({ status: 'taken', owner: 'first' });
  });

  it('按给定顺序提交：先提交第二方时，两次提交之间从外面只看得到第二方的写入', async () => {
    const [a, b] = [await addItem(), await addItem()];
    const seenBetween: unknown[] = [];
    const result = await interleave(
      t.runtime,
      {
        first: () => take(t.runtime, a, 'first'),
        second: () => take(t.runtime, b, 'second'),
      },
      {
        commitOrder: ['second', 'first'],
        between: async () => {
          seenBetween.push(await itemOf(a), await itemOf(b));
        },
      },
    );
    expect(result.secondBlocked).toBe(false);
    expect(seenBetween).toEqual([
      { status: 'pending', owner: null },
      { status: 'taken', owner: 'second' },
    ]);
    expect(await itemOf(a)).toEqual({ status: 'taken', owner: 'first' });
  });

  it('停在一方开的第 n 个事务：之前的事务照常提交，停住的那个在放行前看不到', async () => {
    const [a, b, c] = [await addItem(), await addItem(), await addItem()];
    const seenBetween: unknown[] = [];
    await interleave(
      t.runtime,
      {
        first: async () => {
          await take(t.runtime, a, 'first-1');
          return take(t.runtime, b, 'first-2');
        },
        second: () => take(t.runtime, c, 'second'),
      },
      {
        pauseAt: { first: 2 },
        commitOrder: ['second', 'first'],
        between: async () => {
          seenBetween.push(await itemOf(a), await itemOf(b), await itemOf(c));
        },
      },
    );
    expect(seenBetween).toEqual([
      { status: 'taken', owner: 'first-1' },
      { status: 'pending', owner: null },
      { status: 'taken', owner: 'second' },
    ]);
    expect(await itemOf(b)).toEqual({ status: 'taken', owner: 'first-2' });
  });

  it('第二方在等第一方的锁时要求先提交第二方：报错说明交错不成立，两方仍各自跑完、不悬着连接', async () => {
    const id = await addItem();
    await expect(
      interleave(
        t.runtime,
        {
          first: () => take(t.runtime, id, 'first'),
          second: () => take(t.runtime, id, 'second'),
        },
        { commitOrder: ['second', 'first'] },
      ),
    ).rejects.toThrow('第二方在等第一方的锁');
    expect(await itemOf(id)).toEqual({ status: 'taken', owner: 'first' });
    // 连接都已归还：之后照常能开事务
    expect(await take(t.runtime, await addItem(), 'after')).toBe(1);
  });

  it('一方抛错：照常回滚，结果里如实带出错误', async () => {
    const id = await addItem();
    const result = await interleave(t.runtime, {
      first: () =>
        transaction(t.runtime, async (tx) => {
          await tx.db.execute(sql`UPDATE test_barrier.item SET status = 'taken' WHERE id = ${id}`);
          throw new Error('第一方出错');
        }),
      second: () => take(t.runtime, id, 'second'),
    });
    expect(result.first).toMatchObject({ status: 'rejected', reason: new Error('第一方出错') });
    expect(result.second).toEqual({ status: 'fulfilled', value: 1 });
    expect(await itemOf(id)).toEqual({ status: 'taken', owner: 'second' });
  });
});
