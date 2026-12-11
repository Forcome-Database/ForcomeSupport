import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { jobDefinitions } from '../src/jobs';
import { MIGRATIONS_FOLDER, runMigrations } from '../src/migrations';
import { auditLog } from '../src/modules/core/schema';
import { silentLogger, transaction } from '../src/modules/core';
import { REPORT_READER_ROLE, runReportQuery } from '../src/modules/report';
import {
  createEmptyDatabase,
  createTestDatabase,
  createTestRuntime,
  type TestDatabase,
  type TestRuntime,
} from './database';

/** 后端模块目录名即 schema 名（ADR 0005、0006） */
const MODULES = readdirSync(new URL('../src/modules', import.meta.url), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();

/** 数据约定的例外，每条写明原因 */
const TABLES_WITHOUT_UUID_ID = new Set([
  // 计数器按（编号种类，计数周期）唯一，不是业务实体
  'core.business_number_counter',
  // 钉钉通讯录同步的状态只有一行（id 固定为 directory），不是业务实体
  'org.dingtalk_sync',
  // 团队的单项配置（备用审批人、销售对接人、安全事故通知对象）只有一行（id 固定为 team，合并期待办 05），不是业务实体
  'org.team_setting',
  // P19「风险信号」页签（K15）的设置只有一行（id 固定为 risk_signals，合并期待办 16），不是业务实体
  'ai.risk_signal_config',
  // 上线切换的状态只有一行（id 固定为 1，待办 26），不是业务实体
  'channel.mail_cutover',
  // 历史邮件回放的清单按（邮箱，Gmail 消息 ID）唯一，是一次性命令的工作清单，不是业务实体
  'channel.mail_replay_item',
  // worker 心跳、汇率同步的状态都只有一行（id 固定，待办 28），不是业务实体
  'core.worker_heartbeat',
  'core.exchange_rate_sync',
  // 自检正在告警的异常项按异常项的键唯一（待办 28），不是业务实体
  'core.alert',
  // 周期任务的运行记录按（任务名，业务日期）唯一（合并期待办 03，规格 1.4），是幂等的登记，不是业务实体
  'core.periodic_run',
  // 客户端提交类请求的幂等记录按（操作，request_id）唯一（合并期待办 04，规格 1.2、1.3），是幂等的登记，不是业务实体
  'core.client_request',
  // 模型接入层（合并期待办 07，规格 3.2）：「AI 起草」能不能用的状态只有一行（id 固定为 ai_drafting）；调用记录正文按调用记录
  // 一对一（call_id，30 天清理）；实际型号的登记按（用途，配置名）唯一。都不是业务实体
  'integration.model_availability',
  'integration.model_call_body',
  'integration.model_observed',
  // 来信与附件的对应按（来信，在信里的顺序）唯一（合并期待办 09，规格 3.5 channel.attachment），是关联行，不是业务实体
  'channel.message_attachment',
  // 编辑锁是一张工单最多一行的租约，主键就是工单 id（合并期待办 10，规格 3.6 ticket.edit_lock），不是业务实体
  'ticket.edit_lock',
  // 发信记录的后续事项（发送后转「等外部」与在等谁）与发信记录一对一，主键就是发信记录 id（合并期待办 14），不是业务实体
  'ticket.outbound_follow_up',
  // 工单一侧已处理过的发信结果按（发信记录，结果种类）唯一（待办 11，规格 1.8），是「只标记、通知一次」的幂等登记，不是业务实体
  'ticket.outbound_notice',
  // 知识库（合并期待办 20，规格 3.7）：素材的步骤图按内容哈希唯一（主键就是哈希），是文件的登记；条目的各版本按（条目，版本）唯一；
  // 知识缺口每周聚类的结果按周一的日期唯一，是周期任务的登记。都不是业务实体
  'knowledge.asset_image',
  'knowledge.entry_version',
  'knowledge.gap_week',
]);
const VERSION_COLUMNS_NOT_LOCK = new Set<string>([
  // 知识条目的历史版本（合并期待办 20，规格 3.7）：version 是这一版的版本号、与 entry_id 一起做主键，不是乐观锁
  'knowledge.entry_version.version',
]);
const NUMERIC_COLUMNS_NOT_MONEY = new Set<string>([
  // 汇率 numeric(12,6)：1 USD = 汇率 原币（R-FL-06），不是金额
  'core.exchange_rate.rate',
  'aftersales.aftersales.product_cost_rate',
  'aftersales.aftersales.freight_rate',
  'aftersales.aftersales.compensation_rate',
  'aftersales.aftersales.other_cost_rate',
  // 模型调用的估算成本（美元）numeric(14,8)：单次调用常不到一分钱，按 12,2 存全是 0；只给 P25「成本」与报表汇总用，固定美元、
  // 不进任何业务金额（合并期待办 07，ADR 0012 修订第 6 片落地）
  'integration.model_call.cost_usd',
]);

let database: TestDatabase;
let t: TestRuntime;

beforeAll(async () => {
  database = await createTestDatabase();
  t = await createTestRuntime(database.url);
});

afterAll(async () => {
  await t.close();
  await database.drop();
});

async function rows<T>(query: ReturnType<typeof sql>): Promise<T[]> {
  const result = await t.runtime.db.execute(query);
  return result.rows as T[];
}

describe('migrate：只向前执行 drizzle-kit 生成的迁移', () => {
  it('迁移目录只有 drizzle-kit 日志登记过的 SQL，没有回滚脚本', () => {
    const journal = JSON.parse(
      readFileSync(path.join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8'),
    ) as { entries: { tag: string }[] };
    const sqlFiles = readdirSync(MIGRATIONS_FOLDER).filter((f) => f.endsWith('.sql'));
    expect(sqlFiles.sort()).toEqual(journal.entries.map((e) => `${e.tag}.sql`).sort());
  });

  it('全部迁移都已执行，重复执行是空操作', async () => {
    const journal = JSON.parse(
      readFileSync(path.join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8'),
    ) as { entries: unknown[] };
    const count = async () =>
      (
        await rows<{ n: number }>(sql`SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations`)
      )[0]?.n;

    expect(await count()).toBe(journal.entries.length);
    await runMigrations(database.url, jobDefinitions, silentLogger);
    expect(await count()).toBe(journal.entries.length);
  });

  it('每个模块一个 schema', async () => {
    const schemas = await rows<{ name: string }>(
      sql`SELECT nspname AS name FROM pg_namespace ORDER BY nspname`,
    );
    expect(MODULES.length).toBeGreaterThanOrEqual(12);
    expect(schemas.map((s) => s.name)).toEqual(expect.arrayContaining(MODULES));
  });

  it('pg-boss 的表也由 migrate 安装', async () => {
    expect(await t.runtime.boss.isInstalled()).toBe(true);
  });
});

/*
 * 迁移在两种库上都能跑（待办 19 起，S-19）：
 * - 空库：新装的环境（CI、本机新开的开发库、评测实例、生产首次部署）；
 * - 第一期库：已经跑着第一期的库（开发测试环境）。夹具 fixtures/phase1-db/phase1.sql.gz 是第一期的最后一版
 *   （迁移到 0039_mailbox_provider_required，在提交 c1bbcbb 上）灌示例数据、worker 把示例来信归并成工单之后的整库导出：
 *   pg_dump --no-owner --inserts --rows-per-insert=100，不含 pg-boss 的任务与统计数据（job、job_common、queue_stats*、
 *   instance），去掉 pg_dump 18 的 \restrict、\unrestrict 两行（psql 元命令）。只有原型示例数据。第一期已冻结，夹具不再重新生成；
 *   以后各期加的迁移都会在它上面跑一遍，在第一期数据上跑不通（如加非空列却没有回填）的迁移在这里就会失败。
 *   导出里的默认授权写的是 FOR ROLE forcome：测试库的用户须是 forcome（本机开发库与 CI 服务容器都是）。
 * 两种库都要装上 vector 扩展（迁移 0040，规格 3.7「pgvector」）。
 */
const PHASE1_DUMP = new URL('./fixtures/phase1-db/phase1.sql.gz', import.meta.url);
const PHASE1_LAST_MIGRATION = '0039_mailbox_provider_required';

/** 第一期的业务数据：迁移前后行数应当一样（迁移不丢数据）。某期的迁移有意删行时，在这里写明并改断言 */
const PHASE1_TABLES = [
  'org.member',
  'channel.store',
  'channel.store_mailbox',
  'channel.message',
  'ticket.ticket',
  'ticket.ticket_message',
  'ticket.customer',
  'aftersales.aftersales',
  'core.audit_log',
] as const;

describe('migrate：在空库与第一期库上都能跑', () => {
  const journal = JSON.parse(
    readFileSync(path.join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8'),
  ) as { entries: { tag: string; when: number }[] };
  const databases: TestDatabase[] = [];

  afterAll(async () => {
    for (const database of databases) await database.drop();
  });

  async function query<T>(url: string, text: string): Promise<T[]> {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
      return (await client.query(text)).rows as T[];
    } finally {
      await client.end();
    }
  }

  /** 已执行的迁移：条数与最后一条的时刻（drizzle 按 created_at 判断哪些还没执行） */
  async function applied(url: string) {
    const [row] = await query<{ count: number; last: string }>(
      url,
      `SELECT count(*)::int AS count, max(created_at)::text AS last FROM drizzle.__drizzle_migrations`,
    );
    return row;
  }

  async function vectorSchema(url: string): Promise<string | undefined> {
    const [row] = await query<{ schema: string }>(
      url,
      `SELECT n.nspname AS schema FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
        WHERE e.extname = 'vector'`,
    );
    return row?.schema;
  }

  async function rowCounts(url: string): Promise<Record<string, number>> {
    const counts: Record<string, number> = {};
    for (const table of PHASE1_TABLES) {
      const [schema, name] = table.split('.');
      const [row] = await query<{ n: number }>(
        url,
        `SELECT count(*)::int AS n FROM "${schema}"."${name}"`,
      );
      counts[table] = row?.n ?? -1;
    }
    return counts;
  }

  it('空库：全部迁移执行完，装上 vector 扩展（public）', async () => {
    const database = await createEmptyDatabase();
    databases.push(database);
    expect(await vectorSchema(database.url)).toBeUndefined();

    await runMigrations(database.url, jobDefinitions, silentLogger);

    expect((await applied(database.url))?.count).toBe(journal.entries.length);
    expect(await vectorSchema(database.url)).toBe('public');
  });

  it('第一期库：补跑之后的迁移，装上 vector 扩展；成员、店铺、来信、工单与售后单一行不少；再跑一次是空操作', async () => {
    const database = await createEmptyDatabase();
    databases.push(database);
    const client = new pg.Client({ connectionString: database.url });
    await client.connect();
    try {
      await client.query(gunzipSync(readFileSync(PHASE1_DUMP)).toString('utf8'));
    } finally {
      await client.end();
    }

    // 夹具确实是第一期的最后一版：执行到 0039，没有 vector 扩展，有示例工单、来信与售后单
    const phase1 = journal.entries.findIndex((e) => e.tag === PHASE1_LAST_MIGRATION);
    expect(phase1).toBeGreaterThan(0);
    expect(await applied(database.url)).toEqual({
      count: phase1 + 1,
      last: String(journal.entries[phase1]?.when),
    });
    expect(await vectorSchema(database.url)).toBeUndefined();
    const before = await rowCounts(database.url);
    expect(before['ticket.ticket']).toBeGreaterThan(0);
    expect(before['channel.message']).toBeGreaterThan(0);
    expect(before['aftersales.aftersales']).toBeGreaterThan(0);

    await runMigrations(database.url, jobDefinitions, silentLogger);

    expect((await applied(database.url))?.count).toBe(journal.entries.length);
    expect(await vectorSchema(database.url)).toBe('public');
    expect(await rowCounts(database.url)).toEqual(before);

    await runMigrations(database.url, jobDefinitions, silentLogger);
    expect((await applied(database.url))?.count).toBe(journal.entries.length);
  });
});

describe('report 只读数据库角色（ADR 0005、0006）', () => {
  it('角色已创建且不能直接登录', async () => {
    const [role] = await rows<{ canLogin: boolean }>(
      sql`SELECT rolcanlogin AS "canLogin" FROM pg_roles WHERE rolname = ${REPORT_READER_ROLE}`,
    );
    expect(role).toEqual({ canLogin: false });
  });

  it('能读所有模块 schema 的每张表，不能写；读不到 pg-boss 与迁移记录', async () => {
    const privileges = await rows<{
      schema: string;
      table: string;
      select: boolean;
      write: boolean;
    }>(sql`
      SELECT n.nspname AS schema, c.relname AS table,
             has_table_privilege(${REPORT_READER_ROLE}, c.oid, 'SELECT') AS select,
             has_table_privilege(${REPORT_READER_ROLE}, c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE') AS write
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('r', 'v', 'm', 'p')
        AND n.nspname IN ('pgboss', 'drizzle', ${sql.join(
          MODULES.map((m) => sql`${m}`),
          sql`, `,
        )})
    `);
    const moduleTables = privileges.filter((p) => MODULES.includes(p.schema));
    expect(moduleTables.length).toBeGreaterThan(0);
    for (const p of moduleTables) {
      expect({ table: `${p.schema}.${p.table}`, select: p.select, write: p.write }).toEqual({
        table: `${p.schema}.${p.table}`,
        select: true,
        write: false,
      });
    }
    const internal = privileges.filter((p) => !MODULES.includes(p.schema));
    expect(internal.length).toBeGreaterThan(0);
    expect(internal.filter((p) => p.select || p.write)).toEqual([]);
  });

  it('以后迁移新建的表自动可读', async () => {
    await t.runtime.db.execute(sql`CREATE TABLE ticket.__future_table (id uuid PRIMARY KEY)`);
    const [p] = await rows<{ select: boolean }>(
      sql`SELECT has_table_privilege(${REPORT_READER_ROLE}, 'ticket.__future_table', 'SELECT') AS select`,
    );
    await t.runtime.db.execute(sql`DROP TABLE ticket.__future_table`);
    expect(p).toEqual({ select: true });
  });

  it('runReportQuery 能读别的模块的表，写入被数据库拒绝', async () => {
    await transaction(t.runtime, (tx) =>
      tx.db.insert(auditLog).values({
        occurredAt: tx.now,
        actorType: 'system',
        actorName: '系统',
        source: 'system',
        action: 'store.create',
        objectType: 'store',
        objectId: 'store-for-report',
      }),
    );

    const read = await runReportQuery(t.runtime.db, (tx) =>
      tx.select({ objectId: auditLog.objectId }).from(auditLog),
    );
    expect(read).toContainEqual({ objectId: 'store-for-report' });

    await expect(
      runReportQuery(t.runtime.db, (tx) =>
        tx.execute(sql`DELETE FROM core.audit_log WHERE object_id = 'store-for-report'`),
      ),
    ).rejects.toThrow();
  });

  it('即使不在只读事务里，切到这个角色后写入也会因权限不足失败', async () => {
    await expect(
      t.runtime.db.transaction(async (tx) => {
        await tx.execute(sql.raw(`SET LOCAL ROLE ${REPORT_READER_ROLE}`));
        await tx.execute(sql`DELETE FROM core.audit_log`);
      }),
    ).rejects.toMatchObject({ cause: { code: '42501' } });
  });
});

describe('数据约定（规格「数据约定」、ADR 0006）', () => {
  type Column = {
    schema: string;
    table: string;
    column: string;
    type: string;
    precision: number | null;
    scale: number | null;
    default: string | null;
    nullable: 'YES' | 'NO';
  };

  /** 各模块的表（kind 'BASE TABLE'）或视图（'VIEW'）的列；数据约定逐条针对表，视图另有一条 */
  async function moduleColumns(kind: 'BASE TABLE' | 'VIEW' = 'BASE TABLE'): Promise<Column[]> {
    return rows<Column>(sql`
      SELECT c.table_schema AS schema, c.table_name AS table, c.column_name AS column,
             c.data_type AS type, c.numeric_precision AS precision, c.numeric_scale AS scale,
             c.column_default AS default, c.is_nullable AS nullable
      FROM information_schema.columns c
      JOIN information_schema.tables t
        ON t.table_schema = c.table_schema AND t.table_name = c.table_name
      WHERE t.table_type = ${kind}
        AND c.table_schema IN (${sql.join(
          MODULES.map((m) => sql`${m}`),
          sql`, `,
        )})
      ORDER BY 1, 2, c.ordinal_position
    `);
  }

  it('视图（如售后成本视图）的金额是冻结的美元值：numeric(12,2)、列名以 _usd 结尾，不带币种列', async () => {
    const views = await moduleColumns('VIEW');
    expect(new Set(views.map((c) => `${c.schema}.${c.table}`))).toContain(
      'aftersales.aftersales_cost',
    );
    const offenders = views.filter(
      (c) =>
        c.type === 'numeric' && (c.precision !== 12 || c.scale !== 2 || !c.column.endsWith('_usd')),
    );
    expect(offenders.map((c) => `${c.schema}.${c.table}.${c.column}`)).toEqual([]);
  });

  it('时间列一律 timestamptz，JSON 列一律 jsonb', async () => {
    const offenders = (await moduleColumns()).filter((c) =>
      ['timestamp without time zone', 'time without time zone', 'json'].includes(c.type),
    );
    expect(offenders.map((c) => `${c.schema}.${c.table}.${c.column}: ${c.type}`)).toEqual([]);
  });

  it('金额列一律 numeric(12,2)', async () => {
    const offenders = (await moduleColumns()).filter(
      (c) =>
        c.type === 'numeric' &&
        !NUMERIC_COLUMNS_NOT_MONEY.has(`${c.schema}.${c.table}.${c.column}`) &&
        (c.precision !== 12 || c.scale !== 2),
    );
    expect(offenders.map((c) => `${c.schema}.${c.table}.${c.column}`)).toEqual([]);
  });

  it('有金额列的表必须有币种列（currency 或 *_currency）', async () => {
    const columns = await moduleColumns();
    const tablesWithMoney = new Set(
      columns
        .filter(
          (c) =>
            c.type === 'numeric' &&
            c.precision === 12 &&
            c.scale === 2 &&
            !NUMERIC_COLUMNS_NOT_MONEY.has(`${c.schema}.${c.table}.${c.column}`),
        )
        .map((c) => `${c.schema}.${c.table}`),
    );
    const offenders = [...tablesWithMoney].filter(
      (table) =>
        !columns.some(
          (c) =>
            `${c.schema}.${c.table}` === table &&
            (c.column === 'currency' || c.column.endsWith('_currency')),
        ),
    );
    expect(offenders).toEqual([]);
  });

  it('乐观锁的 version 列是非空整数、从 1 开始', async () => {
    const offenders = (await moduleColumns())
      .filter((c) => c.column === 'version')
      .filter((c) => !VERSION_COLUMNS_NOT_LOCK.has(`${c.schema}.${c.table}.${c.column}`))
      .filter((c) => c.type !== 'integer' || c.nullable !== 'NO' || c.default !== '1');
    expect(offenders.map((c) => `${c.schema}.${c.table}.version`)).toEqual([]);
  });

  it('主键是 UUIDv7 的 id 列（登记过的例外除外）', async () => {
    const columns = await moduleColumns();
    const tables = [...new Set(columns.map((c) => `${c.schema}.${c.table}`))];
    const pkColumns = await rows<{ table: string; column: string }>(sql`
      SELECT tc.table_schema || '.' || tc.table_name AS table, kcu.column_name AS column
      FROM information_schema.table_constraints tc
      JOIN information_schema.key_column_usage kcu
        ON kcu.constraint_name = tc.constraint_name AND kcu.table_schema = tc.table_schema
      WHERE tc.constraint_type = 'PRIMARY KEY'
    `);
    for (const table of tables) {
      if (TABLES_WITHOUT_UUID_ID.has(table)) continue;
      const pk = pkColumns.filter((p) => p.table === table).map((p) => p.column);
      const id = columns.find((c) => `${c.schema}.${c.table}` === table && c.column === 'id');
      expect({ table, pk, type: id?.type, default: id?.default }).toEqual({
        table,
        pk: ['id'],
        type: 'uuid',
        default: 'uuidv7()',
      });
    }
  });
});
