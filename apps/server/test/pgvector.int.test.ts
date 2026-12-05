import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runReportQuery } from '../src/modules/report';
import { createTestDatabase, createTestRuntime, type TestDatabase } from './database';

/*
 * pgvector（规格 3.7「pgvector」，S-19；待办 19）：数据库镜像带 pgvector，迁移 0040 在库里 CREATE EXTENSION vector，
 * 知识检索（第 14 片，待办 20）的 knowledge.entry.embedding vector(1536) 用得上。这里用一张临时表验证那种写法：
 * vector(1536) 列、HNSW 余弦索引、按余弦距离取最近的条目、report 的只读角色能读。
 * 迁移在空库与第一期库上都能跑的测试在 migrations.int.test.ts。
 */

let database: TestDatabase;

beforeAll(async () => {
  database = await createTestDatabase();
});

afterAll(async () => {
  await database.drop();
});

/** 1536 维的向量：前几维给定，其余为 0（余弦距离只看方向） */
const embedding = (...head: number[]) =>
  `[${[...head, ...Array<number>(1536 - head.length).fill(0)].join(',')}]`;

describe('向量列（知识检索要用的写法，规格 3.7）', () => {
  it('vector 扩展装在 public', async () => {
    const t = await createTestRuntime(database.url);
    try {
      const { rows } = await t.runtime.db.execute(sql`
        SELECT n.nspname AS schema FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
         WHERE e.extname = 'vector'`);
      expect(rows).toEqual([{ schema: 'public' }]);
    } finally {
      await t.close();
    }
  });

  it('vector(1536) 列与 HNSW 余弦索引：按余弦距离取最近的条目，走索引；report 的只读角色也能读', async () => {
    const t = await createTestRuntime(database.url);
    try {
      const db = t.runtime.db;
      await db.execute(sql`
        CREATE TABLE knowledge.__vector_probe (
          id uuid PRIMARY KEY DEFAULT uuidv7(),
          title text NOT NULL,
          embedding vector(1536) NOT NULL
        )`);
      await db.execute(sql`
        CREATE INDEX __vector_probe_embedding ON knowledge.__vector_probe
          USING hnsw (embedding vector_cosine_ops)`);
      for (const [title, vector] of [
        ['退货政策', embedding(1, 0, 0)],
        ['物流时效', embedding(0, 1, 0)],
        ['滤网更换', embedding(0, 0, 1)],
      ] as const) {
        await db.execute(
          sql`INSERT INTO knowledge.__vector_probe (title, embedding) VALUES (${title}, ${vector}::vector)`,
        );
      }

      const query = embedding(0.9, 0.1, 0);
      const nearest = await db.transaction(async (tx) => {
        // 只有 3 行时规划器宁可顺序扫描；关掉它看索引用不用得上
        await tx.execute(sql`SET LOCAL enable_seqscan = off`);
        const plan = await tx.execute(sql`
          EXPLAIN SELECT title FROM knowledge.__vector_probe
          ORDER BY embedding <=> ${query}::vector LIMIT 2`);
        const rows = await tx.execute(sql`
          SELECT title, round((embedding <=> ${query}::vector)::numeric, 4) AS distance
            FROM knowledge.__vector_probe
           ORDER BY embedding <=> ${query}::vector LIMIT 2`);
        return {
          plan: plan.rows.map((r) => Object.values(r).join('')).join('\n'),
          rows: rows.rows,
        };
      });
      expect(nearest.plan).toContain('__vector_probe_embedding');
      expect(nearest.rows).toEqual([
        { title: '退货政策', distance: '0.0061' },
        { title: '物流时效', distance: '0.8896' },
      ]);

      const read = await runReportQuery(db, (tx) =>
        tx.execute(sql`SELECT count(*)::int AS n, max(vector_dims(embedding)) AS dims
                         FROM knowledge.__vector_probe`),
      );
      expect(read.rows).toEqual([{ n: 3, dims: 1536 }]);
    } finally {
      await t.close();
    }
  });
});
