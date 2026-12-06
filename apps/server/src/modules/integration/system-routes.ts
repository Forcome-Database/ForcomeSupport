import {
  apiErrorSchema,
  CALL_RECORD_DEFAULT_WINDOW_MS,
  callRecordListSchema,
  callRecordQuerySchema,
  type CallRecordList,
  type CallRecordQuery,
} from '@forcome/contracts';
import { createRoute, OpenAPIHono } from '@hono/zod-openapi';
import { and, count, desc, eq, gte, inArray, lt, ne, or, sql, type SQL } from 'drizzle-orm';
import type { DbExecutor, Runtime } from '../core';
import { callRecord } from './schema';

/*
 * P26 系统状态里外部调用记录的数据（K26，规格 3.2 HTTP /api/system/*；合并期第 7 片只给数据，页面与抽屉在第 45 / 60 张）：
 * 按渠道（外部系统多选）、店铺、时间（默认近 24 小时）、只看失败筛，按时间倒序翻页。会话与权限（settings.admin_system，只有管理员）
 * 由组装根在挂这组路由之前加上（integration 不依赖 org，app.ts）。
 */

const PAGE_DEFAULT = 50;

interface Cursor {
  readonly startedAt: string;
  readonly id: string;
}

function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url');
}

function decodeCursor(text: string): Cursor | null {
  try {
    const parsed = JSON.parse(Buffer.from(text, 'base64url').toString('utf8')) as unknown;
    if (
      parsed &&
      typeof parsed === 'object' &&
      typeof (parsed as Cursor).startedAt === 'string' &&
      typeof (parsed as Cursor).id === 'string' &&
      !Number.isNaN(Date.parse((parsed as Cursor).startedAt))
    ) {
      return parsed as Cursor;
    }
  } catch {
    // 不是我们给的游标
  }
  return null;
}

/** 游标不是上一页给的 */
export class InvalidCursorError extends Error {
  override name = 'InvalidCursorError';
}

/** 按 K26 的筛选列调用记录（时间倒序）；total、failed 为整个筛选范围的条数 */
export async function listCallRecords(
  db: DbExecutor,
  query: CallRecordQuery,
  now: Date,
): Promise<CallRecordList> {
  const until = query.until ? new Date(query.until) : now;
  const since = query.since
    ? new Date(query.since)
    : new Date(until.getTime() - CALL_RECORD_DEFAULT_WINDOW_MS);
  const filters: SQL[] = [gte(callRecord.startedAt, since), lt(callRecord.startedAt, until)];
  const systems = query.systems?.split(',');
  if (systems) filters.push(inArray(callRecord.system, systems));
  if (query.storeId) filters.push(eq(callRecord.storeId, query.storeId));
  // 店铺邮箱（K26「店铺邮箱另带该邮箱」，第 09 张）：调用记录里存小写
  if (query.mailbox) filters.push(eq(callRecord.mailbox, query.mailbox.toLowerCase()));
  const failed = ne(callRecord.outcome, 'ok');
  if (query.failedOnly === 'true') filters.push(failed);
  const where = and(...filters);

  const [counts] = await db
    .select({
      total: count(),
      failed: sql<number>`count(*) FILTER (WHERE ${failed})`.mapWith(Number),
    })
    .from(callRecord)
    .where(where);

  const page: SQL[] = [];
  if (query.cursor) {
    const cursor = decodeCursor(query.cursor);
    if (!cursor) throw new InvalidCursorError('翻页游标不对，请从第一页重新查');
    const at = new Date(cursor.startedAt);
    const before = or(
      lt(callRecord.startedAt, at),
      and(eq(callRecord.startedAt, at), lt(callRecord.id, cursor.id)),
    );
    if (before) page.push(before);
  }
  const limit = query.limit ?? PAGE_DEFAULT;
  const rows = await db
    .select()
    .from(callRecord)
    .where(and(where, ...page))
    .orderBy(desc(callRecord.startedAt), desc(callRecord.id))
    .limit(limit + 1);
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return {
    items: items.map((row) => ({
      id: row.id,
      system: row.system,
      operation: row.operation,
      storeId: row.storeId,
      startedAt: row.startedAt.toISOString(),
      durationMs: row.durationMs,
      outcome: row.outcome,
      status: row.status,
      request: row.request,
      response: row.response,
      mailbox: row.mailbox,
      idempotencyKey: row.idempotencyKey,
      ticketId: row.ticketId,
      approvalItemId: row.approvalItemId,
    })),
    total: counts?.total ?? 0,
    failed: counts?.failed ?? 0,
    nextCursor:
      rows.length > limit && last
        ? encodeCursor({ startedAt: last.startedAt.toISOString(), id: last.id })
        : null,
  };
}

const callRecordsRoute = createRoute({
  method: 'get',
  path: '/api/system/call-records',
  tags: ['系统状态'],
  summary: '外部调用记录（K26）：按渠道、店铺、时间、只看失败筛，时间倒序翻页；只有管理员',
  request: { query: callRecordQuerySchema },
  responses: {
    200: {
      description: '这一页的调用记录与筛选范围内的条数',
      content: { 'application/json': { schema: callRecordListSchema } },
    },
    400: {
      description: '筛选参数或翻页游标不对',
      content: { 'application/json': { schema: apiErrorSchema } },
    },
  },
});

/** /api/system/* 里 integration 的部分（会话与权限由组装根加上） */
export function createSystemRoutes(deps: { runtime: Runtime }) {
  const routes = new OpenAPIHono();
  routes.openapi(callRecordsRoute, async (c) => {
    try {
      const list = await listCallRecords(
        deps.runtime.db,
        c.req.valid('query'),
        deps.runtime.clock.now(),
      );
      return c.json(list, 200);
    } catch (error) {
      if (error instanceof InvalidCursorError) {
        return c.json({ error: 'invalid_request', message: error.message }, 400);
      }
      throw error;
    }
  });
  return routes;
}
