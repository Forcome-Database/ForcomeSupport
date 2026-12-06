import {
  apiErrorSchema,
  isPreviewableAttachment,
  markResolvedResultSchema,
  outOfScopeErrorSchema,
  ownerCandidatesSchema,
  ownerChangeResultSchema,
  reassignRequestSchema,
  ticketNumberSchema,
} from '@forcome/contracts';
import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';
import { and, eq } from 'drizzle-orm';
import type { Context } from 'hono';
import { openMessageAttachment } from '../channel';
import type { Runtime } from '../core';
import { requireCapability, type AccessVariables } from '../org';
import {
  claimTicket,
  ownerCandidates,
  OwnerChangeRefusedError,
  reassignTicket,
  undoOwnerChange,
} from './owners';
import type { TicketRow } from './queries';
import { markResolved, MarkResolvedRefusedError, undoMarkResolved } from './resolve';
import { ticketMessage } from './schema';

/*
 * 工单操作的接口（合并期待办 14；PRD P01 操作表与「工单「更多」菜单」、I22、I23 ①、I24 ③）：认领、改派候选、改派、转客服主管、
 * 撤销改派，标记解决与撤销，来信附件的下载与预览。挂在 createTicketRoutes 里（共用会话、「查看工单」能力与店铺范围的取法）：
 * - 认领、转客服主管、撤销、标记解决要「处理工单」能力（坐席、客服主管、售后负责人）；改派要「改派、强制接手」（客服主管）；
 * - 范围外的工单照常记越权审计并 403，另带工单所属店铺的名字（G7），与详情同一写法；
 * - 附件（P01、P02、P05 来信卡的附件条）：要「查看工单」能力，工单在店铺范围内才给（范围外 403，同 G7）；一律
 *   X-Content-Type-Options: nosniff、不缓存到共享缓存；下载 Content-Disposition: attachment；只有白名单内的图片、视频 MIME
 *   （contracts previewableAttachmentTypes）在预览时 inline 返回，其余即使要预览也按下载返回、类型写 application/octet-stream。
 */

type Ctx = Context<{ Variables: AccessVariables }>;

/** 按工单号取范围内工单的结果（routes.ts 的 lookupOwnedTicket）：范围外的已记越权审计，带工单所属店铺的名字（G7） */
export type OwnedTicketLookup =
  | { readonly kind: 'found'; readonly row: TicketRow }
  | { readonly kind: 'forbidden'; readonly message: string; readonly store: { name: string } }
  | { readonly kind: 'missing' };

export interface TicketOpsRouteDeps {
  readonly runtime: Runtime;
  readonly lookupOwnedTicket: (c: Ctx, number: string) => Promise<OwnedTicketLookup>;
}

type Refusal = OwnerChangeRefusedError | MarkResolvedRefusedError;
const ERROR_CODES = { 400: 'invalid_request', 404: 'not_found', 409: 'conflict' } as const;

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { 'application/json': { schema } },
});

const unauthenticated = json(apiErrorSchema, '未登录或会话已失效');
const outOfScope = (what: string) =>
  json(
    outOfScopeErrorSchema.partial({ store: true }),
    `${what}；或工单不在店铺范围内（E-24，记审计），这时另带工单所属店铺的名字（G7）`,
  );
const noTicket = json(apiErrorSchema, '没有这张工单');
const numberParam = { params: z.object({ number: ticketNumberSchema }) };
const reassignBody = {
  body: { content: { 'application/json': { schema: reassignRequestSchema } } },
};

const candidatesRoute = createRoute({
  method: 'get',
  path: '/api/tickets/{number}/owner-candidates',
  summary:
    '改派子菜单的候选（I22 ③，待办 14）：店铺范围包含工单店铺的在职坐席与客服主管，不含现负责人，带各自的未结工单数；转客服主管只取其中的客服主管',
  request: numberParam,
  responses: {
    200: json(ownerCandidatesSchema, '候选与店铺名（子菜单底部的范围说明）'),
    401: unauthenticated,
    403: outOfScope('没有处理工单的能力'),
    404: noTicket,
  },
});

const ownerChangeResponses = (what: string) => ({
  200: json(
    ownerChangeResultSchema,
    '这次变更与变更前后的负责人（浮层写「负责人：李婷 → 陈晨」，撤销按 changeId）',
  ),
  400: json(apiErrorSchema, '工单已关闭；接手人不在候选里、不是客服主管或就是现负责人'),
  401: unauthenticated,
  403: outOfScope(what),
  404: noTicket,
  409: json(apiErrorSchema, '已有负责人（认领时别人刚认领了）'),
});

const claimRoute = createRoute({
  method: 'post',
  path: '/api/tickets/{number}/claim',
  summary: '认领（I22 ②）：负责人为空时负责人为自己；记审计。没有撤销',
  request: numberParam,
  responses: ownerChangeResponses('没有处理工单的能力'),
});

const reassignRoute = createRoute({
  method: 'post',
  path: '/api/tickets/{number}/reassign',
  summary: '改派（I22 ③，客服主管）：点了即生效、不弹确认，记审计；5 秒内可撤销',
  request: { ...numberParam, ...reassignBody },
  responses: ownerChangeResponses('没有「改派、强制接手」能力（客服主管）'),
});

const toSupervisorRoute = createRoute({
  method: 'post',
  path: '/api/tickets/{number}/transfer-to-supervisor',
  summary:
    '转客服主管（「更多」菜单，坐席也能用；协调者定）：改派给店铺范围内的一位在职客服主管，记审计；5 秒内可撤销',
  request: { ...numberParam, ...reassignBody },
  responses: ownerChangeResponses('没有处理工单的能力'),
});

const undoOwnerRoute = createRoute({
  method: 'post',
  path: '/api/tickets/{number}/owner-changes/{changeId}/undo',
  summary:
    '撤销改派或转客服主管（10 秒内、操作的人）：负责人回到变更前的人，记审计；之后负责人又变过、过了时限 409',
  request: { params: z.object({ number: ticketNumberSchema, changeId: z.uuid() }) },
  responses: {
    ...ownerChangeResponses('不是改派的人，或没有处理工单的能力'),
    409: json(apiErrorSchema, '撤销不了（undo_conflict）：过了撤销时限，或之后负责人又变过'),
  },
});

const resolveRoute = createRoute({
  method: 'post',
  path: '/api/tickets/{number}/resolve',
  summary:
    '标记解决（I23 ①）：转人工、等客户、等内部、等外部 → 已解决，返回 7 天自动关闭的时刻；留痕迹，10 秒内可撤销，ticket.status_changed 在 settle 时发；记审计',
  request: numberParam,
  responses: {
    200: json(markResolvedResultSchema, '7 天无来信自动关闭的时刻'),
    401: unauthenticated,
    403: outOfScope('没有处理工单的能力'),
    404: noTicket,
    409: json(apiErrorSchema, '当前状态不能标记解决'),
  },
});

const undoResolveRoute = createRoute({
  method: 'post',
  path: '/api/tickets/{number}/undo-resolve',
  summary:
    '撤销标记解决（10 秒内、标记的人）：回到标记前的状态，自动关闭计时取消；之后又迁移过（客户又来信）或已 settle 409（C-1）；记审计',
  request: numberParam,
  responses: {
    200: json(z.object({ ok: z.literal(true) }), '已撤销'),
    400: json(apiErrorSchema, '没有可撤销的标记解决'),
    401: unauthenticated,
    403: outOfScope('不是标记的人，或没有处理工单的能力'),
    404: noTicket,
    409: json(apiErrorSchema, '撤销不了（undo_conflict）：工单已有新的变化，或已超过撤销时限'),
  },
});

const attachmentRoute = createRoute({
  method: 'get',
  path: '/api/tickets/{number}/messages/{messageId}/attachments/{position}',
  summary:
    '来信附件的下载与预览（I24 ③ 附件条，P01、P02、P05）：下载 Content-Disposition: attachment；preview=1 且是白名单内的图片、视频时 inline 返回，其余照下载；一律 nosniff',
  request: {
    params: z.object({
      number: ticketNumberSchema,
      messageId: z.uuid(),
      position: z.coerce.number().int().nonnegative(),
    }),
    query: z.object({ preview: z.literal('1').optional() }),
  },
  responses: {
    200: {
      description: '附件内容（文件名在 Content-Disposition 的 filename*）',
      content: { 'application/octet-stream': { schema: z.string().openapi({ format: 'binary' }) } },
    },
    401: unauthenticated,
    403: outOfScope('没有「查看工单」能力'),
    404: json(apiErrorSchema, '没有这张工单、这封来信或这个附件'),
  },
});

/** Content-Disposition：中文文件名放 filename*，filename 写一个 ASCII 的备用名 */
function dispositionOf(kind: 'attachment' | 'inline', filename: string, position: number): string {
  const name = filename || `attachment-${position + 1}`;
  const fallback = name.replace(/[^\x20-\x7e]|["\\]/g, '_');
  return `${kind}; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/** 注册工单操作的接口（在 createTicketRoutes 里调，已挂上会话与「查看工单」能力） */
export function registerTicketOpsRoutes(
  routes: OpenAPIHono<{ Variables: AccessVariables }>,
  deps: TicketOpsRouteDeps,
): void {
  const { runtime, lookupOwnedTicket } = deps;
  for (const path of [
    '/api/tickets/:number/owner-candidates',
    '/api/tickets/:number/claim',
    '/api/tickets/:number/transfer-to-supervisor',
    '/api/tickets/:number/owner-changes/:changeId/undo',
    '/api/tickets/:number/resolve',
    '/api/tickets/:number/undo-resolve',
  ]) {
    routes.use(path, requireCapability('ticket.handle'));
  }
  routes.use('/api/tickets/:number/reassign', requireCapability('ticket.supervise'));

  const memberOf = (c: Ctx) => {
    const { actor } = c.get('access');
    if (actor.kind !== 'member') throw new Error('工单操作要由成员操作');
    return actor;
  };

  /**
   * 按工单号取出范围内的工单再做事（范围外 403 带店铺名，没有的 404）；被拒的写明原因，只放行该接口声明过的状态码，其余照常抛出
   */
  async function ownedAction<T extends object, S extends Refusal['status']>(
    c: Ctx,
    number: string,
    refusals: readonly S[],
    work: (found: TicketRow) => Promise<T>,
  ) {
    const owned = await lookupOwnedTicket(c, number);
    if (owned.kind === 'forbidden') {
      return c.json({ error: 'forbidden', message: owned.message, store: owned.store }, 403);
    }
    if (owned.kind === 'missing')
      return c.json({ error: 'not_found', message: '没有这张工单' }, 404);
    try {
      return c.json(await work(owned.row), 200);
    } catch (error) {
      const refused =
        error instanceof OwnerChangeRefusedError || error instanceof MarkResolvedRefusedError
          ? error
          : null;
      if (!refused || !(refusals as readonly number[]).includes(refused.status)) throw error;
      return c.json(
        { error: ERROR_CODES[refused.status], message: refused.message },
        refused.status as S,
      );
    }
  }

  routes.openapi(candidatesRoute, (c) =>
    ownedAction(c, c.req.valid('param').number, [], (found) => ownerCandidates(runtime.db, found)),
  );

  routes.openapi(claimRoute, (c) =>
    ownedAction(c, c.req.valid('param').number, [400, 409] as const, (found) =>
      claimTicket(runtime, memberOf(c), found),
    ),
  );

  routes.openapi(reassignRoute, (c) => {
    const { ownerId } = c.req.valid('json');
    return ownedAction(c, c.req.valid('param').number, [400] as const, (found) =>
      reassignTicket(runtime, memberOf(c), found, ownerId, 'reassign'),
    );
  });

  routes.openapi(toSupervisorRoute, (c) => {
    const { ownerId } = c.req.valid('json');
    return ownedAction(c, c.req.valid('param').number, [400] as const, (found) =>
      reassignTicket(runtime, memberOf(c), found, ownerId, 'to_supervisor'),
    );
  });

  routes.openapi(undoOwnerRoute, (c) => {
    const { number, changeId } = c.req.valid('param');
    return ownedAction(c, number, [400, 404] as const, (found) =>
      undoOwnerChange(runtime, memberOf(c), found, changeId),
    );
  });

  routes.openapi(resolveRoute, (c) =>
    ownedAction(c, c.req.valid('param').number, [404, 409] as const, (found) =>
      markResolved(runtime, memberOf(c), found),
    ),
  );

  routes.openapi(undoResolveRoute, (c) =>
    ownedAction(c, c.req.valid('param').number, [400, 404] as const, async (found) => {
      await undoMarkResolved(runtime, memberOf(c), found);
      return { ok: true as const };
    }),
  );

  routes.openapi(attachmentRoute, async (c) => {
    const { number, messageId, position } = c.req.valid('param');
    const preview = c.req.valid('query').preview === '1';
    const owned = await lookupOwnedTicket(c, number);
    if (owned.kind === 'forbidden') {
      return c.json({ error: 'forbidden', message: owned.message, store: owned.store }, 403);
    }
    const missing = { error: 'not_found', message: '没有这个附件' };
    if (owned.kind === 'missing') return c.json(missing, 404);
    // 这封信要在这张工单里（工单已按店铺范围取出，信跟着工单走）
    const [letter] = await runtime.db
      .select({ id: ticketMessage.id })
      .from(ticketMessage)
      .where(
        and(
          eq(ticketMessage.ticketId, owned.row.id),
          eq(ticketMessage.channelMessageId, messageId),
          eq(ticketMessage.direction, 'inbound'),
        ),
      )
      .limit(1);
    if (!letter) return c.json(missing, 404);
    const file = await openMessageAttachment(
      runtime.db,
      runtime.attachmentDir,
      messageId,
      position,
    );
    if (!file) return c.json(missing, 404);
    const inline = preview && isPreviewableAttachment(file.contentType);
    return c.body(file.stream, 200, {
      'Content-Type': inline ? file.contentType : 'application/octet-stream',
      'Content-Length': String(file.size),
      'Content-Disposition': dispositionOf(
        inline ? 'inline' : 'attachment',
        file.filename,
        position,
      ),
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': 'private, no-store',
    });
  });
}
