import { randomUUID } from 'node:crypto';
import { inArray } from 'drizzle-orm';
import { callRecordListSchema, type CallOutcome, type CallRecordList } from '@forcome/contracts';
import { getDemoFixture } from '@forcome/fixtures';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CALL_RECORD_RETENTION_DAYS, purgeCallRecords } from '../src/modules/integration';
import { callRecord } from '../src/modules/integration/schema';
import type { ApiClient } from './api-client';
import { startTestHarness, type TestHarness } from './harness';

/*
 * P26 系统状态 · 外部调用记录的数据（待办 08，合并期第 7 片；规格 3.2 HTTP /api/system/*、K26，PRD P26）：
 * GET /api/system/call-records 按渠道（外部系统多选）、店铺、时间（默认近 24 小时）、只看失败筛，按时间倒序翻页，total、failed
 * 是整个筛选范围的条数；只有管理员（settings.admin_system）。页面上的卡与抽屉在第 45 / 60 张。
 * 店铺邮箱（Gmail、IMAP、SMTP）的调用记录另带邮箱，可按邮箱筛（K26「店铺邮箱另带该邮箱」，待办 09）。
 * 另验 90 天清理（integration.purge_call_records）：只删 90 天前的，分批删到没有为止。
 * 调用记录直接写进表（真实现的 HTTP 客户端怎样记见 integration/http.test.ts），店铺用示例数据里的。
 */

const fixture = getDemoFixture();
const storeNamed = (name: string) => fixture.stores.find((s) => s.name === name)!;
const DIRECT = storeNamed('Forcome Direct');
const MX = storeNamed('forcome.mx');

let t: TestHarness;
let admin: ApiClient;

const HOUR = 60 * 60_000;

interface Seed {
  readonly system: string;
  readonly operation: string;
  readonly storeId?: string | null;
  /** 距此刻多久之前 */
  readonly ago: number;
  readonly outcome?: CallOutcome;
  readonly status?: number | null;
  readonly idempotencyKey?: string;
  /** 店铺邮箱（Gmail、IMAP、SMTP 的调用，小写） */
  readonly mailbox?: string | null;
}

async function seed(rows: readonly Seed[]): Promise<string[]> {
  const now = t.clock.now().getTime();
  const values = rows.map((row) => ({
    id: randomUUID(),
    system: row.system,
    operation: row.operation,
    storeId: row.storeId ?? null,
    startedAt: new Date(now - row.ago),
    durationMs: 120,
    outcome: row.outcome ?? 'ok',
    status: row.status === undefined ? 200 : row.status,
    request: `POST https://example.test/${row.operation}`,
    response: row.outcome && row.outcome !== 'ok' ? '调用失败' : '{"ok":true}',
    idempotencyKey: row.idempotencyKey ?? null,
    mailbox: row.mailbox ?? null,
  }));
  await t.runtime.db.insert(callRecord).values(values);
  return values.map((v) => v.id);
}

async function list(query = '', client: ApiClient = admin): Promise<CallRecordList> {
  const res = await client.get(`/api/system/call-records${query}`);
  expect(res.status, await res.clone().text()).toBe(200);
  return callRecordListSchema.parse(await res.json());
}

beforeAll(async () => {
  t = await startTestHarness();
  await t.loadFixtures();
  admin = await t.loginAs('管理员');
  await t.runtime.db.delete(callRecord);
  await seed([
    { system: 'sp_api', operation: 'searchOrders', storeId: DIRECT.id, ago: 1 * HOUR },
    {
      system: 'sp_api',
      operation: 'createRefund',
      storeId: DIRECT.id,
      ago: 2 * HOUR,
      outcome: 'failed',
      status: 503,
      idempotencyKey: 'approval_item:5b0d4c0e-31a2-4f7c-9d55-2b3c5e8f1a10:1',
    },
    { system: 'amazon_sqs', operation: 'ReceiveMessage', ago: 3 * HOUR },
    {
      system: 'shopify',
      operation: 'orders',
      storeId: MX.id,
      ago: 4 * HOUR,
      outcome: 'timeout',
      status: null,
    },
    {
      system: 'shopify',
      operation: 'refundCreate',
      storeId: MX.id,
      ago: 5 * HOUR,
      outcome: 'blocked',
      status: null,
    },
    { system: 'dingtalk', operation: 'sendWorkNotification', ago: 23 * HOUR },
    // 近 24 小时以外
    { system: 'sp_api', operation: 'searchOrders', storeId: DIRECT.id, ago: 25 * HOUR },
  ]);
});

afterAll(async () => {
  await t.close();
});

describe('GET /api/system/call-records（K26 的数据）', () => {
  it('只有管理员：未登录 401，客服主管、坐席 403', async () => {
    expect((await t.api.get('/api/system/call-records')).status).toBe(401);
    for (const role of ['客服主管', '坐席', '售后负责人']) {
      const client = await t.loginAs(role);
      expect((await client.get('/api/system/call-records')).status, role).toBe(403);
    }
  });

  it('默认近 24 小时、按时间倒序；total、failed 是整个筛选范围的条数（失败含超时、网络错误与守卫拦下）', async () => {
    const page = await list();
    expect(page.items.map((r) => [r.system, r.operation])).toEqual([
      ['sp_api', 'searchOrders'],
      ['sp_api', 'createRefund'],
      ['amazon_sqs', 'ReceiveMessage'],
      ['shopify', 'orders'],
      ['shopify', 'refundCreate'],
      ['dingtalk', 'sendWorkNotification'],
    ]);
    expect(page).toMatchObject({ total: 6, failed: 3, nextCursor: null });
    expect(page.items[1]).toMatchObject({
      storeId: DIRECT.id,
      outcome: 'failed',
      status: 503,
      idempotencyKey: 'approval_item:5b0d4c0e-31a2-4f7c-9d55-2b3c5e8f1a10:1',
      ticketId: null,
      approvalItemId: null,
    });
  });

  it('按渠道（外部系统多选）、店铺、只看失败、时间筛', async () => {
    expect((await list('?systems=sp_api,amazon_sqs')).items.map((r) => r.operation)).toEqual([
      'searchOrders',
      'createRefund',
      'ReceiveMessage',
    ]);
    expect((await list(`?storeId=${MX.id}`)).items.map((r) => r.operation)).toEqual([
      'orders',
      'refundCreate',
    ]);
    const failedOnly = await list('?failedOnly=true');
    expect(failedOnly.items.map((r) => r.outcome)).toEqual(['failed', 'timeout', 'blocked']);
    expect(failedOnly).toMatchObject({ total: 3, failed: 3 });
    expect(
      (await list(`?systems=shopify&storeId=${MX.id}&failedOnly=true`)).items.map((r) => r.outcome),
    ).toEqual(['timeout', 'blocked']);

    const now = t.clock.now().getTime();
    const since = new Date(now - 26 * HOUR).toISOString();
    const until = new Date(now - 4.5 * HOUR).toISOString();
    const window = await list(`?since=${since}&until=${until}`);
    expect(window.items.map((r) => r.operation)).toEqual([
      'refundCreate',
      'sendWorkNotification',
      'searchOrders',
    ]);
    expect(window).toMatchObject({ total: 3, failed: 1 });
  });

  it('店铺邮箱的调用带邮箱，按邮箱筛（不分大小写），可与渠道、只看失败一起用（K26，待办 09）', async () => {
    const AUTO = storeNamed('Forcome Auto');
    const ids = await seed([
      {
        system: 'gmail',
        operation: 'users.messages.send',
        storeId: MX.id,
        mailbox: MX.mailbox,
        ago: 0.5 * HOUR,
      },
      {
        system: 'qiye163',
        operation: 'smtp.send',
        storeId: AUTO.id,
        mailbox: AUTO.mailbox,
        ago: 0.6 * HOUR,
        outcome: 'failed',
        status: 451,
      },
      {
        system: 'qiye163',
        operation: 'imap.append',
        storeId: AUTO.id,
        mailbox: AUTO.mailbox,
        ago: 0.7 * HOUR,
      },
    ]);
    try {
      const byMailbox = await list(`?mailbox=${encodeURIComponent(AUTO.mailbox.toUpperCase())}`);
      expect(byMailbox.items.map((r) => [r.operation, r.mailbox])).toEqual([
        ['smtp.send', AUTO.mailbox],
        ['imap.append', AUTO.mailbox],
      ]);
      expect(byMailbox).toMatchObject({ total: 2, failed: 1 });
      expect(
        (await list(`?systems=qiye163&mailbox=${AUTO.mailbox}&failedOnly=true`)).items.map(
          (r) => r.operation,
        ),
      ).toEqual(['smtp.send']);
      expect((await list(`?mailbox=${MX.mailbox}`)).items).toEqual([
        expect.objectContaining({ system: 'gmail', storeId: MX.id, mailbox: MX.mailbox }),
      ]);
      // 不是店铺邮箱的调用不带邮箱
      expect((await list('?systems=shopify')).items.map((r) => r.mailbox)).toEqual([null, null]);
    } finally {
      await t.runtime.db.delete(callRecord).where(inArray(callRecord.id, ids));
    }
  });

  it('翻页：nextCursor 接着上一页往前取，同一时刻的记录不漏不重', async () => {
    // 同一时刻的三条（时间相同按 id 倒序）
    const sameMoment = await seed([
      { system: 'jijia', operation: 'getPickingOrders', ago: 30 * 60_000 },
      { system: 'jijia', operation: 'getPickingOrders', ago: 30 * 60_000 },
      { system: 'jijia', operation: 'getPickingOrders', ago: 30 * 60_000 },
    ]);
    const all = (await list('?limit=200')).items.map((r) => r.id);
    expect(all).toHaveLength(9);
    const paged: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page: CallRecordList = await list(
        `?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      );
      expect(page.total).toBe(9);
      paged.push(...page.items.map((r) => r.id));
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor);
    expect(pages).toBe(5);
    expect(paged).toEqual(all);
    expect(all.slice(0, 3)).toEqual([...sameMoment].sort().reverse());
  });

  it('参数不对 400：游标不是上一页给的、一页超过 200 条、外部系统名不对', async () => {
    const badCursor = await admin.get('/api/system/call-records?cursor=not-a-cursor');
    expect(badCursor.status).toBe(400);
    expect(await badCursor.json()).toMatchObject({ error: 'invalid_request' });
    expect((await admin.get('/api/system/call-records?limit=201')).status).toBe(400);
    expect((await admin.get('/api/system/call-records?systems=SP-API')).status).toBe(400);
    expect((await admin.get('/api/system/call-records?storeId=forcome')).status).toBe(400);
  });
});

describe('90 天清理（integration.purge_call_records）', () => {
  it('只删 90 天前的；分批删到没有为止，返回删了几行', async () => {
    const DAY = 24 * HOUR;
    await seed([
      {
        system: 'gmail',
        operation: 'users.history.list',
        ago: (CALL_RECORD_RETENTION_DAYS + 1) * DAY,
      },
      {
        system: 'gmail',
        operation: 'users.history.list',
        ago: (CALL_RECORD_RETENTION_DAYS + 2) * DAY,
      },
      {
        system: 'gmail',
        operation: 'users.history.list',
        ago: (CALL_RECORD_RETENTION_DAYS + 3) * DAY,
      },
      { system: 'gmail', operation: 'users.history.list', ago: 200 * DAY },
      {
        system: 'gmail',
        operation: 'users.history.list',
        ago: (CALL_RECORD_RETENTION_DAYS - 1) * DAY,
      },
    ]);
    const before = await t.runtime.db.$count(callRecord);
    expect(await purgeCallRecords(t.runtime, t.clock.now(), { batchSize: 2 })).toBe(4);
    expect(await t.runtime.db.$count(callRecord)).toBe(before - 4);
    expect(await purgeCallRecords(t.runtime, t.clock.now(), { batchSize: 2 })).toBe(0);
  });

  it('signal 触发时停在两批之间，剩下的下一次接着删', async () => {
    const DAY = 24 * HOUR;
    await seed(
      Array.from({ length: 3 }, (_, i) => ({
        system: 'gmail',
        operation: 'users.history.list',
        ago: (CALL_RECORD_RETENTION_DAYS + 10 + i) * DAY,
      })),
    );
    const controller = new AbortController();
    controller.abort();
    expect(
      await purgeCallRecords(t.runtime, t.clock.now(), { batchSize: 1, signal: controller.signal }),
    ).toBe(0);
    expect(await purgeCallRecords(t.runtime, t.clock.now(), { batchSize: 1 })).toBe(3);
  });
});
