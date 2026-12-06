import {
  apiErrorSchema,
  CALL_RECORD_DEFAULT_WINDOW_MS,
  callRecordListSchema,
  callRecordQuerySchema,
  MODEL_CALL_SYSTEM,
  type CallOutcome,
  type CallRecordList,
  type CallRecordQuery,
  type ModelUse,
} from '@forcome/contracts';
import { createRoute, OpenAPIHono } from '@hono/zod-openapi';
import { sql, type SQL } from 'drizzle-orm';
import type { DbExecutor, Runtime } from '../core';
import { callRecord, modelCall } from './schema';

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

interface CallRecordRow extends Record<string, unknown> {
  id: string;
  kind: 'external' | 'model';
  system: string;
  operation: string;
  store_id: string | null;
  started_at: Date | string;
  duration_ms: number;
  outcome: CallOutcome;
  status: number | null;
  request: string;
  response: string | null;
  mailbox: string | null;
  idempotency_key: string | null;
  ticket_id: string | null;
  approval_item_id: string | null;
  use: ModelUse | null;
  requested_model: string | null;
  actual_model: string | null;
}

/**
 * 按 K26 的筛选列调用记录（时间倒序）；total、failed 为整个筛选范围的条数。模型调用（integration.model_call）并在同一列表里
 * （合并期第 6 片，协调者 2026-12-05 定）：系统写 newapi、接口写用途；给了 uses 只列这些用途的模型调用；按店铺筛时不列模型调用
 * （模型调用不属于店铺）；按店铺邮箱筛时同样不列（第 09 张）
 */
export async function listCallRecords(
  db: DbExecutor,
  query: CallRecordQuery,
  now: Date,
): Promise<CallRecordList> {
  const until = query.until ? new Date(query.until) : now;
  const since = query.since
    ? new Date(query.since)
    : new Date(until.getTime() - CALL_RECORD_DEFAULT_WINDOW_MS);
  const systems = query.systems?.split(',');
  const uses = query.uses?.split(',');
  const failedOnly = query.failedOnly === 'true';

  const parts: SQL[] = [];
  if (!uses) {
    const filters: SQL[] = [
      sql`${callRecord.startedAt} >= ${since}`,
      sql`${callRecord.startedAt} < ${until}`,
    ];
    if (systems) filters.push(sql`${callRecord.system} IN ${systems}`);
    if (query.storeId) filters.push(sql`${callRecord.storeId} = ${query.storeId}`);
    // 店铺邮箱（K26「店铺邮箱另带该邮箱」，第 09 张）：调用记录里存小写
    if (query.mailbox) filters.push(sql`${callRecord.mailbox} = ${query.mailbox.toLowerCase()}`);
    if (failedOnly) filters.push(sql`${callRecord.outcome} <> 'ok'`);
    parts.push(sql`
      SELECT id, 'external'::text AS kind, system, operation, store_id, started_at, duration_ms, outcome, status,
             request, response, mailbox, idempotency_key, ticket_id, approval_item_id,
             NULL::text AS use, NULL::text AS requested_model, NULL::text AS actual_model
        FROM ${callRecord}
       WHERE ${sql.join(filters, sql` AND `)}`);
  }
  if ((!systems || systems.includes(MODEL_CALL_SYSTEM)) && !query.storeId && !query.mailbox) {
    const filters: SQL[] = [
      sql`${modelCall.startedAt} >= ${since}`,
      sql`${modelCall.startedAt} < ${until}`,
    ];
    if (uses) filters.push(sql`${modelCall.use} IN ${uses}`);
    if (failedOnly) filters.push(sql`${modelCall.outcome} <> 'ok'`);
    parts.push(sql`
      SELECT id, 'model'::text AS kind, ${MODEL_CALL_SYSTEM}::text AS system, use AS operation, NULL::uuid AS store_id,
             started_at, duration_ms,
             CASE outcome WHEN 'ok' THEN 'ok' WHEN 'timeout' THEN 'timeout' WHEN 'network' THEN 'network' ELSE 'failed' END AS outcome,
             http_status AS status,
             requested_model
               || CASE WHEN fallback THEN ' · 备用' ELSE '' END
               || CASE WHEN attempt IS NOT NULL THEN ' · 第 ' || attempt || ' 次尝试' ELSE '' END
               || CASE WHEN retry_kind = 'validation' THEN ' · 校验重试' WHEN retry_kind = 'length' THEN ' · 关思考重试' ELSE '' END
               AS request,
             COALESCE(error, 'finish ' || COALESCE(finish_reason, '—') || ' · 输入 ' || COALESCE(input_tokens::text, '—')
               || ' / 输出 ' || COALESCE(output_tokens::text, '—') || ' tokens') AS response,
             NULL::text AS mailbox, NULL::text AS idempotency_key, ticket_id, NULL::uuid AS approval_item_id,
             use, requested_model, actual_model
        FROM ${modelCall}
       WHERE ${sql.join(filters, sql` AND `)}`);
  }
  if (parts.length === 0) return { items: [], total: 0, failed: 0, nextCursor: null };
  const records = sql`(${sql.join(parts, sql` UNION ALL `)})`;

  const counted = await db.execute<{ total: number; failed: number }>(sql`
    SELECT count(*)::int AS total, (count(*) FILTER (WHERE outcome <> 'ok'))::int AS failed
      FROM ${records} AS records`);
  const counts = counted.rows[0];

  let page = sql`TRUE`;
  if (query.cursor) {
    const cursor = decodeCursor(query.cursor);
    if (!cursor) throw new InvalidCursorError('翻页游标不对，请从第一页重新查');
    const at = new Date(cursor.startedAt);
    page = sql`(started_at < ${at} OR (started_at = ${at} AND id < ${cursor.id}))`;
  }
  const limit = query.limit ?? PAGE_DEFAULT;
  const result = await db.execute<CallRecordRow>(sql`
    SELECT * FROM ${records} AS records
     WHERE ${page}
     ORDER BY started_at DESC, id DESC
     LIMIT ${limit + 1}`);
  const rows = result.rows;
  const items = rows.slice(0, limit).map((row) => ({
    id: row.id,
    kind: row.kind,
    system: row.system,
    operation: row.operation,
    storeId: row.store_id,
    startedAt: new Date(row.started_at).toISOString(),
    durationMs: row.duration_ms,
    outcome: row.outcome,
    status: row.status,
    request: row.request,
    response: row.response,
    mailbox: row.mailbox,
    idempotencyKey: row.idempotency_key,
    ticketId: row.ticket_id,
    approvalItemId: row.approval_item_id,
    use: row.use,
    requestedModel: row.requested_model,
    actualModel: row.actual_model,
  }));
  const last = items.at(-1);
  return {
    items,
    total: counts?.total ?? 0,
    failed: counts?.failed ?? 0,
    nextCursor:
      rows.length > limit && last ? encodeCursor({ startedAt: last.startedAt, id: last.id }) : null,
  };
}

const callRecordsRoute = createRoute({
  method: 'get',
  path: '/api/system/call-records',
  tags: ['系统状态'],
  summary:
    '调用记录（K26）：外部调用与模型调用，按渠道、店铺、用途、时间、只看失败筛，时间倒序翻页；只有管理员',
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
