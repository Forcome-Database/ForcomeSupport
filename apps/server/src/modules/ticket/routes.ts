import {
  apiErrorSchema,
  changeIntentRequestSchema,
  DEFAULT_INBOX_SEGMENT,
  editLockHeartbeatSchema,
  editLockStateSchema,
  inboxQueueQuerySchema,
  inboxQueueSchema,
  inboxTicketSchema,
  myOutboundsQuerySchema,
  myOutboundsSchema,
  outboundActionRequestSchema,
  outboundActionResultSchema,
  outOfScopeErrorSchema,
  removeSafetyTagRequestSchema,
  replyComposerSchema,
  safetyTagMessages,
  ticketDetailSchema,
  ticketListQuerySchema,
  ticketListSchema,
  ticketNumberSchema,
  trackingRefreshResultSchema,
} from '@forcome/contracts';
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import type { Context } from 'hono';
import {
  OutboundStateError,
  ReplyTargetError,
  storeAccessTarget,
  storeNamesById,
} from '../channel';
import {
  AccessDeniedError,
  assertSameMember,
  narrowStoreScope,
  runClientRequest,
  transaction,
  type AppEnv,
  type Logger,
  type Runtime,
  type Tx,
} from '../core';
import type { IntegrationClients } from '../integration';
import { requireCapability, requireSession, type Access, type AccessVariables } from '../org';
import { changeIntent, ChangeIntentRefusedError, letterAnalysisOf } from './analysis';
import { refreshTicketTracking, ticketDetail } from './detail';
import {
  EditLockRefusedError,
  editLockOf,
  forceTakeOver,
  heartbeatEditLock,
  releaseEditLock,
  touchEditLock,
} from './edit-lock';
import {
  inboxHandoffOf,
  inboxOrderAdminUrl,
  inboxOwnerOf,
  inboxQueue,
  inboxTicketDetail,
  NO_INBOX_AI,
  type InboxAi,
} from './inbox';
import { markNoReply, NoReplyRefusedError, undoNoReply } from './no-reply';
import { registerTicketOpsRoutes, type OwnedTicketLookup } from './ops-routes';
import { repeatContactCountOf } from './repeat-contact';
import { confirmSentReply, myOutbounds, retryReplyNow } from './outbound-replies';
import { findTicketByNumber, listTickets, type TicketRow } from './queries';
import { addReplyAssistRoutes } from './reply-assist-routes';
import { replyComposer } from './reply-composer';
import { removeSafetyTag, SafetyTagNotFoundError } from './risk';

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { 'application/json': { schema } },
});

const unauthenticated = json(apiErrorSchema, '未登录或会话已失效');
const notFound = json(apiErrorSchema, '没有这张工单，或工单里没有这封来信');

const listRoute = createRoute({
  method: 'get',
  path: '/api/tickets',
  summary:
    'P04 工单列表（PRD P04「第一阶段」v2.32）：店铺范围内按筛选（状态、渠道、店铺、站点、来源、最近来信，默认近 30 天）与报表下钻条件筛出的一页工单，带 SLA 剩余；默认按 SLA 剩余排序',
  request: { query: ticketListQuerySchema },
  responses: {
    200: json(ticketListSchema, '一页工单、总条数、这次按的最近来信、下钻的数量与服务端当前时刻'),
    400: json(apiErrorSchema, '查询条件不对'),
    401: unauthenticated,
    403: json(apiErrorSchema, '没有「查看工单」能力，或店铺筛选选了范围外的店铺（E-24，记审计）'),
  },
});

const numberParam = { params: z.object({ number: ticketNumberSchema }) };

const detailRoute = createRoute({
  method: 'get',
  path: '/api/tickets/{number}',
  summary:
    'P05 工单详情（I18）：工单、消息（正文、首次回复、SLA、无需回复）、事件行、状态流转、自动关闭预计与订单卡',
  request: numberParam,
  responses: {
    200: json(ticketDetailSchema, '工单详情'),
    401: unauthenticated,
    403: json(
      outOfScopeErrorSchema.partial({ store: true }),
      '没有「查看工单」能力（PRD 10.1：坐席、客服主管、售后负责人、知识库负责人只读）；或工单不在店铺范围内（E-24，记审计），这时另带工单所属店铺的名字（G7 数据范围横幅），不带工单内容',
    ),
    404: json(apiErrorSchema, '没有这张工单'),
  },
});

const letterParams = {
  params: z.object({ number: ticketNumberSchema, messageId: z.uuid() }),
};

const markRoute = createRoute({
  method: 'post',
  path: '/api/tickets/{number}/messages/{messageId}/no-reply',
  summary:
    '标记无需回复（P05「第一阶段」、AC-P1-01：坐席、客服主管，只对未关闭工单中的未回复来信；不计入 SLA，全部未回复来信都被标记后工单转已解决；记审计）',
  request: letterParams,
  responses: {
    200: json(ticketDetailSchema, '标记后的工单详情'),
    400: json(apiErrorSchema, '工单已关闭，或这封来信已被回复'),
    401: unauthenticated,
    403: json(
      apiErrorSchema,
      '没有「标记无需回复」能力（PRD 10.1：坐席、客服主管），或工单不在店铺范围内（E-24，记审计）',
    ),
    404: notFound,
    409: json(apiErrorSchema, '这封来信已被标记无需回复（message 写是谁标记的）'),
  },
});

const undoRoute = createRoute({
  method: 'post',
  path: '/api/tickets/{number}/messages/{messageId}/undo-no-reply',
  summary:
    '撤销标记无需回复（10 秒内、标记的人：恢复计时，这次标记引起了工单迁移的按迁移表撤回；记审计）',
  request: letterParams,
  responses: {
    200: json(ticketDetailSchema, '撤销后的工单详情'),
    400: json(apiErrorSchema, '已超过撤销时限，或这封来信没有标记'),
    401: unauthenticated,
    403: json(
      apiErrorSchema,
      '没有「标记无需回复」能力，不是标记的人，或工单不在店铺范围内（E-24，记审计）',
    ),
    404: notFound,
    409: json(
      apiErrorSchema,
      '撤销不了（undo_conflict）：标记已 settle，或这次标记引起的迁移之后工单又迁移过（规格 1.3 C-1）',
    ),
  },
});

const inboxQueueRoute = createRoute({
  method: 'get',
  path: '/api/inbox/queue',
  summary:
    'P01–P03 收件箱左栏队列（PRD P01、R-SL-04，待办 06）：分段（默认需处理）与「只看我的」的全部行，按 SLA 剩余升序、没有 SLA 计时的按状态分组；各分段计数（与导航角标同一口径）；按顶栏店铺范围收窄',
  request: { query: inboxQueueQuerySchema },
  responses: {
    200: json(inboxQueueSchema, '当前分段的行、各分段计数与服务端当前时刻'),
    400: json(apiErrorSchema, '查询条件不对'),
    401: unauthenticated,
    403: json(
      apiErrorSchema,
      '没有处理工单的能力（PRD 10.1「回复…」：坐席、客服主管、售后负责人），或顶栏选了范围外的店铺（E-24，记审计）',
    ),
  },
});

const inboxTicketRoute = createRoute({
  method: 'get',
  path: '/api/inbox/tickets/{number}',
  summary:
    'P01–P03 中栏与右栏的工单（待办 06）：P05 的工单详情（消息、订单卡等）+ 工单头的负责人与优先级；自动选中第一行时取它也没有副作用（不加编辑锁、不记查看审计）',
  request: numberParam,
  responses: {
    200: json(inboxTicketSchema, '工单详情与工单头'),
    401: unauthenticated,
    403: json(
      outOfScopeErrorSchema.partial({ store: true }),
      '没有处理工单的能力；或工单不在店铺范围内（E-24，记审计），这时另带工单所属店铺的名字（G7 数据范围横幅），不带工单内容',
    ),
    404: json(apiErrorSchema, '没有这张工单'),
  },
});

const trackingRefreshRoute = createRoute({
  method: 'post',
  path: '/api/inbox/tickets/{number}/tracking-refresh',
  summary:
    'P01–P03 右栏订单卡打开时即时查一次物流轨迹（规格 3.4 refreshTracking，协调者 Q1 ②，第 17 张）：工单关联了订单才查；没注册过的单号注册 17TRACK，15 分钟内没查过的查一次（17TRACK 限流内）；17TRACK 不可用时不报错、照显示已有的轨迹',
  request: numberParam,
  responses: {
    200: json(trackingRefreshResultSchema, '查到了没有（查到了界面重新取工单）'),
    401: unauthenticated,
    403: json(
      outOfScopeErrorSchema.partial({ store: true }),
      '没有处理工单的能力；或工单不在店铺范围内（E-24，记审计）',
    ),
    404: json(apiErrorSchema, '没有这张工单'),
  },
});

const composerRoute = createRoute({
  method: 'get',
  path: '/api/inbox/tickets/{number}/reply',
  summary:
    'P01–P03 与 P05 的回复框（待办 10）：未关闭与否、编辑锁（I6「谁在处理」）、发信邮箱、最近一封我方回复的发信状态、编辑期间又来的信（G7，只给持锁的人）；只读取，没有副作用',
  request: numberParam,
  responses: {
    200: json(replyComposerSchema, '回复框的状态'),
    401: unauthenticated,
    403: json(
      outOfScopeErrorSchema.partial({ store: true }),
      '没有处理工单的能力；或工单不在店铺范围内（E-24，记审计），这时另带工单所属店铺的名字（G7）',
    ),
    404: json(apiErrorSchema, '没有这张工单'),
  },
});

const removeSafetyTagRoute = createRoute({
  method: 'post',
  path: '/api/inbox/tickets/{number}/safety-tag/remove',
  summary:
    '去掉系统标签「安全事故」（18-7、AC-AI-36，合并期待办 16）：只有客服主管（改派、强制接手能力）能去掉，仅在误报时；原因必填，记审计「去掉安全事故标签」。返回最新的工单（同中栏）',
  request: {
    ...numberParam,
    body: { content: { 'application/json': { schema: removeSafetyTagRequestSchema } } },
  },
  responses: {
    200: json(inboxTicketSchema, '去掉后的工单详情与工单头'),
    400: json(apiErrorSchema, '没填原因（「请填写去掉的原因」）'),
    401: unauthenticated,
    403: json(
      outOfScopeErrorSchema.partial({ store: true }),
      '不是客服主管（坐席不能去掉系统标签）；或工单不在店铺范围内（E-24，记审计）',
    ),
    404: json(apiErrorSchema, '没有这张工单，或工单上没有「安全事故」标签'),
  },
});

const changeIntentRoute = createRoute({
  method: 'post',
  path: '/api/inbox/tickets/{number}/intent',
  summary:
    '改意图（P01「改」、I26 ③，合并期待办 18）：改最近一封客户来信的意图，队列、标题区、筛选与报表立即按新值，模型给的留着；记审计「改意图」。返回最新的工单（同中栏）',
  request: {
    ...numberParam,
    body: { content: { 'application/json': { schema: changeIntentRequestSchema } } },
  },
  responses: {
    200: json(inboxTicketSchema, '改后的工单详情与工单头'),
    400: json(apiErrorSchema, '请求参数不对（意图不在 12 个里）'),
    401: unauthenticated,
    403: json(
      outOfScopeErrorSchema.partial({ store: true }),
      '没有处理工单的能力；或工单不在店铺范围内（E-24，记审计），这时另带工单所属店铺的名字（G7）',
    ),
    404: json(apiErrorSchema, '没有这张工单'),
    409: json(apiErrorSchema, '客户又来信了（改的不是最近一封），或这封来信还没有分析结果'),
  },
});

const lockState = json(editLockStateSchema, '此刻的编辑锁与服务端时刻');
const lockRefused = json(
  apiErrorSchema.extend({ editLock: editLockStateSchema.shape.editLock }),
  '被拒：别人正持锁（message「李婷正在处理这张工单」，带当前的锁），或强制接手时没有别人在编辑',
);
const lockForbidden = json(
  apiErrorSchema,
  '没有处理工单的能力（强制接手另要「改派、强制接手」能力，客服主管），或工单不在店铺范围内（E-24，记审计）',
);
/** 编辑锁四个接口共用的响应（同一个处理函数；心跳与释放不会被拒） */
const lockResponses = {
  200: lockState,
  400: json(apiErrorSchema, '工单已关闭或已合并，不能回复；或请求参数不对'),
  401: unauthenticated,
  403: lockForbidden,
  404: json(apiErrorSchema, '没有这张工单'),
  409: lockRefused,
};

const acquireLockRoute = createRoute({
  method: 'post',
  path: '/api/inbox/tickets/{number}/edit-lock',
  summary:
    '加锁或续期（R-TK-06，待办 10）：开始编辑回复、点发送等用户操作；没人持锁、已超时或是自己的即持锁并把最后一次操作记为此刻，别人持着 409',
  request: numberParam,
  responses: lockResponses,
});

const heartbeatLockRoute = createRoute({
  method: 'post',
  path: '/api/inbox/tickets/{number}/edit-lock/heartbeat',
  summary:
    '编辑锁心跳（30 秒，只证明在线；ADR 0006）：带距最后一次用户操作的毫秒数，自己持着、没超时的锁把操作时刻推到「此刻 − 时长」，心跳本身不续期；返回此刻的锁',
  request: {
    ...numberParam,
    body: { content: { 'application/json': { schema: editLockHeartbeatSchema } } },
  },
  responses: lockResponses,
});

const releaseLockRoute = createRoute({
  method: 'delete',
  path: '/api/inbox/tickets/{number}/edit-lock',
  summary: '释放自己的编辑锁（离开工单）；别人的锁不动。返回此刻的锁',
  request: numberParam,
  responses: lockResponses,
});

const takeOverRoute = createRoute({
  method: 'post',
  path: '/api/inbox/tickets/{number}/edit-lock/take-over',
  summary:
    '强制接手（I6 ②，客服主管）：别人编辑中时立即接手，被接手的人转只读并看到 G7 横幅；记审计「强制接手」。没有别人在编辑 409',
  request: numberParam,
  responses: lockResponses,
});

const outboundParams = {
  params: z.object({ number: ticketNumberSchema, outboundId: z.uuid() }),
};
const outboundActionBody = {
  body: { content: { 'application/json': { schema: outboundActionRequestSchema } } },
};
/** 「已发出」「立即重试」共用的响应 */
const outboundActionResponses = {
  200: json(outboundActionResultSchema, '已处理：这条发信记录'),
  400: json(apiErrorSchema, '工单已关闭或已合并；或请求参数不对'),
  401: unauthenticated,
  403: json(
    apiErrorSchema,
    '请求里点下时的成员与会话不一致（member_mismatch）；没有处理工单的能力，或工单不在店铺范围内（E-24，记审计）',
  ),
  404: json(apiErrorSchema, '没有这张工单'),
  409: json(
    apiErrorSchema.extend({ editLock: editLockStateSchema.shape.editLock.optional() }),
    '别人正持编辑锁（edit_locked，带当前的锁）；或这封回复的状态已变（outbound_changed：已发出、已重新发送、已在重试）',
  ),
};

const confirmSentRoute = createRoute({
  method: 'post',
  path: '/api/inbox/tickets/{number}/outbounds/{outboundId}/confirm-sent',
  summary:
    '「已发出」（E-35、AC-TK-35，I5 ④，待办 11）：工单标着「发送结果不明」的那封由人核对过「已发送」——按回复已发出处理（结束 SLA、按规则转等客户、清标记）。request_id 幂等；持编辑锁做，做完释放',
  request: { ...outboundParams, ...outboundActionBody },
  responses: outboundActionResponses,
});

const retrySendRoute = createRoute({
  method: 'post',
  path: '/api/inbox/tickets/{number}/outbounds/{outboundId}/retry',
  summary:
    '「立即重试」（E-04，I5 ①③，待办 11）：发送失败、在等自动重试的那封马上再试，重试用尽的重新排上（再自动重试 3 次）；同一条发信记录，幂等键与 Message-ID 不变，照样过发出前复核。request_id 幂等；持编辑锁做，做完释放',
  request: { ...outboundParams, ...outboundActionBody },
  responses: outboundActionResponses,
});

const myOutboundsRoute = createRoute({
  method: 'get',
  path: '/api/inbox/outbounds',
  summary:
    '本人这次提交的几封回复此刻的发信状态（待办 11）：离开工单页后，前端对还没有结果的低频轮询，发送失败、结果不明、未发出时弹右上浮层；不是本人提交的、范围外的不返回',
  request: { query: myOutboundsQuerySchema },
  responses: {
    200: json(myOutboundsSchema, '这几封的发信状态'),
    400: json(apiErrorSchema, '查询条件不对'),
    401: unauthenticated,
    403: json(apiErrorSchema, '没有处理工单的能力'),
  },
});

/**
 * ticket 的接口：P04 工单列表、P05 工单详情（有「查看工单」能力的成员）与标记无需回复（坐席、客服主管）；P01–P03 收件箱的队列与
 * 中栏工单（有「处理工单」能力的成员：坐席、客服主管、售后负责人）
 */
export function createTicketRoutes(deps: {
  runtime: Runtime;
  appEnv: AppEnv;
  /** 订单卡打开时即时查轨迹（17TRACK） */
  clients: IntegrationClients;
  logger: Logger;
  /** 收件箱里由 ai 给的几项（AI 暂不可用、重试时刻、起草失败的明细；组装根注入，合并期待办 18） */
  inboxAi?: InboxAi;
}) {
  const { runtime, appEnv, inboxAi = NO_INBOX_AI } = deps;
  const routes = new OpenAPIHono<{ Variables: AccessVariables }>();
  routes.use('/api/tickets', requireSession(runtime, appEnv), requireCapability('ticket.view'));
  routes.use('/api/tickets/*', requireSession(runtime, appEnv), requireCapability('ticket.view'));
  for (const path of [
    '/api/tickets/:number/messages/:messageId/no-reply',
    '/api/tickets/:number/messages/:messageId/undo-no-reply',
  ]) {
    routes.use(path, requireCapability('ticket.mark_no_reply'));
  }
  // 「已发出」「立即重试」：点下时的成员先于能力与店铺范围核对（core/client-request.ts）
  for (const path of [
    '/api/inbox/tickets/:number/outbounds/:outboundId/confirm-sent',
    '/api/inbox/tickets/:number/outbounds/:outboundId/retry',
  ]) {
    routes.use(path, requireSession(runtime, appEnv), async (c, next) => {
      const { actor } = c.get('access');
      if (actor.kind === 'member') {
        assertSameMember(await c.req.json().catch(() => null), actor.memberId);
      }
      await next();
    });
  }
  // 只挂收件箱这几条路径（/api/inbox/archived 是 channel 的，规格 3.5）
  for (const path of ['/api/inbox/queue', '/api/inbox/tickets/*', '/api/inbox/outbounds']) {
    routes.use(path, requireSession(runtime, appEnv), requireCapability('ticket.handle'));
  }
  for (const path of [
    '/api/inbox/tickets/:number/edit-lock/take-over',
    '/api/inbox/tickets/:number/safety-tag/remove',
  ]) {
    routes.use(path, requireCapability('ticket.supervise'));
  }

  /**
   * 按工单号取工单；范围外的记越权审计并 403（findOwned），没有为 null。onStore 拿到工单的店铺（取出就给，不论在不在范围内）
   */
  function findOwnedTicket(
    access: Access,
    number: string,
    onStore: (storeId: string) => void = () => {},
  ) {
    return access.findOwned(
      (scope) => findTicketByNumber(runtime.db, scope, number),
      (row) => {
        onStore(row.storeId);
        return {
          storeIds: [row.storeId],
          objectType: 'ticket',
          objectId: row.id,
          objectLabel: row.number,
        };
      },
    );
  }

  /**
   * 工单详情。范围外的工单（合并期待办 05，协调者定）照常记越权审计并 403，另带工单所属店铺的名字，界面出 G7 数据范围横幅
   * 「工单属于店铺 ……」；不带工单的任何内容
   */
  async function detailResponse(c: Context<{ Variables: AccessVariables }>, number: string) {
    return ownedTicketResponse(c, number, (found) =>
      ticketDetail(runtime.db, c.get('access').stores, found, runtime.clock.now()),
    );
  }

  /** 按工单号取出范围内的工单：范围外的记越权审计并带上工单所属店铺的名字（G7），没有的为 missing */
  async function lookupOwnedTicket(
    c: Context<{ Variables: AccessVariables }>,
    number: string,
  ): Promise<OwnedTicketLookup> {
    let storeId: string | null = null;
    try {
      const found = await findOwnedTicket(c.get('access'), number, (id) => (storeId = id));
      return found ? { kind: 'found', row: found } : { kind: 'missing' };
    } catch (error) {
      if (!(error instanceof AccessDeniedError) || storeId === null) throw error;
      const names = await storeNamesById(runtime.db, [storeId]);
      return {
        kind: 'forbidden',
        message: error.message,
        store: { name: names.get(storeId) ?? '' },
      };
    }
  }

  /** 按工单号取出范围内的工单再组织返回体；范围外的 403 带店铺名（G7），没有的 404 */
  async function ownedTicketResponse<T extends object>(
    c: Context<{ Variables: AccessVariables }>,
    number: string,
    body: (found: TicketRow) => Promise<T>,
  ) {
    const owned = await lookupOwnedTicket(c, number);
    if (owned.kind === 'forbidden') {
      return c.json({ error: 'forbidden', message: owned.message, store: owned.store }, 403);
    }
    if (owned.kind === 'missing')
      return c.json({ error: 'not_found', message: '没有这张工单' }, 404);
    return c.json(await body(owned.row), 200);
  }

  routes.openapi(listRoute, async (c) => {
    const access = c.get('access');
    const query = c.req.valid('query');
    // 店铺筛选：范围外的店铺记越权审计并 403（E-24）
    if (query.store) await access.requireStores(storeAccessTarget(runtime.db, query.store));
    return c.json(await listTickets(runtime.db, access.stores, query, runtime.clock.now()), 200);
  });

  routes.openapi(detailRoute, (c) => detailResponse(c, c.req.valid('param').number));

  routes.openapi(inboxQueueRoute, async (c) => {
    const access = c.get('access');
    const query = c.req.valid('query');
    // 顶栏店铺范围：范围外的店铺记越权审计并 403（E-24），在范围内的收窄到它（与导航角标同一写法）
    if (query.store) await access.requireStores(storeAccessTarget(runtime.db, query.store));
    const stores = query.store ? narrowStoreScope(access.stores, query.store) : access.stores;
    const queue = await inboxQueue(
      runtime.db,
      { stores, mineOf: query.mine ? access.member.id : null },
      query.segment ?? DEFAULT_INBOX_SEGMENT,
      runtime.clock.now(),
      inboxAi,
    );
    return c.json(queue, 200);
  });

  /*
   * 中栏工单：只读取，没有副作用——不加编辑锁、不记「查看」类的审计、不改已读状态（协调者 2026-12-05：收件箱进来时自动选中第一行，
   * 自动选中不能有副作用；编辑锁（第 9 片，待办 10）与工单操作（待办 14）只在用户自己点开或开始操作时发生，接手时照这条做）
   */
  /**
   * 中栏工单的返回体：工单详情（含系统标签）+ 工单头（负责人、优先级、重复联系次数）+ 订单后台链接 + 转人工原因横幅（第 15 张起，
   * 风险信号的写法第 16 张补进，意图规则、AI 未处理等第 18 张补进）+ 最近一封客户来信的 AI 分析（第 18 张）
   */
  async function inboxTicketBody(c: Context<{ Variables: AccessVariables }>, found: TicketRow) {
    const stores = c.get('access').stores;
    const detail = await inboxTicketDetail(runtime.db, stores, found, runtime.clock.now());
    return {
      ...detail,
      head: {
        owner: await inboxOwnerOf(runtime.db, found),
        priority: found.priority,
        repeatContactCount: await repeatContactCountOf(runtime.db, found.id),
      },
      orderAdminUrl: await inboxOrderAdminUrl(runtime.db, stores, found),
      handoff: await inboxHandoffOf(runtime.db, found, detail, inboxAi),
      analysis: await letterAnalysisOf(runtime.db, found.id),
    };
  }

  routes.openapi(inboxTicketRoute, (c) =>
    ownedTicketResponse(c, c.req.valid('param').number, (found) => inboxTicketBody(c, found)),
  );

  routes.openapi(changeIntentRoute, async (c) => {
    const access = c.get('access');
    const { number } = c.req.valid('param');
    const { messageId, intent } = c.req.valid('json');
    const found = await findOwnedTicket(access, number);
    if (!found) return c.json({ error: 'not_found', message: '没有这张工单' }, 404);
    try {
      await transaction(runtime, (tx) =>
        changeIntent(tx, access.actor, { ticketId: found.id, messageId, intent }),
      );
    } catch (error) {
      if (!(error instanceof ChangeIntentRefusedError)) throw error;
      return c.json({ error: 'conflict', message: error.message }, 409);
    }
    return ownedTicketResponse(c, number, (row) => inboxTicketBody(c, row));
  });

  routes.openapi(
    removeSafetyTagRoute,
    async (c) => {
      const access = c.get('access');
      const { number } = c.req.valid('param');
      const { reason } = c.req.valid('json');
      const found = await findOwnedTicket(access, number);
      if (!found) return c.json({ error: 'not_found', message: '没有这张工单' }, 404);
      try {
        await transaction(runtime, (tx) =>
          removeSafetyTag(tx, access.actor, { ticketId: found.id, reason }),
        );
      } catch (error) {
        if (!(error instanceof SafetyTagNotFoundError)) throw error;
        return c.json({ error: 'not_found', message: error.message }, 404);
      }
      return ownedTicketResponse(c, number, (row) => inboxTicketBody(c, row));
    },
    // 原因没填：照界面上的话回「请填写去掉的原因」（不套「请求参数不对：……」）
    (result, c) => {
      if (!result.success) {
        const reasonIssue = result.error.issues.find(
          (issue) => issue.path[0] === 'reason' && issue.code !== 'too_big',
        );
        const message = reasonIssue
          ? safetyTagMessages.reasonRequired
          : `请求参数不对：${result.error.issues.map((issue) => issue.message).join('；')}`;
        return c.json({ error: 'invalid_request', message }, 400);
      }
    },
  );

  // 订单卡打开时即时查一次轨迹：只在用户点开工单时由界面发起（自动选中第一行时也发：只读外部状态，不改工单，不记审计）
  routes.openapi(trackingRefreshRoute, (c) =>
    ownedTicketResponse(c, c.req.valid('param').number, async (found) => ({
      refreshed: await refreshTicketTracking(
        runtime,
        deps.clients,
        c.get('access').stores,
        found,
        deps.logger,
      ),
    })),
  );

  routes.openapi(composerRoute, (c) =>
    ownedTicketResponse(c, c.req.valid('param').number, (found) =>
      replyComposer(runtime.db, found, c.get('access').member.id, runtime.clock.now()),
    ),
  );

  /** 编辑锁的写操作：先按店铺范围取出工单（范围外记越权审计并 403），在一个事务里做，返回此刻的锁；被拒的 409 / 400 */
  async function lockAction(
    c: Context<{ Variables: AccessVariables }>,
    number: string,
    action: (tx: Tx, ticketId: string, memberId: string) => Promise<unknown>,
  ) {
    const access = c.get('access');
    const found = await findOwnedTicket(access, number);
    if (!found) return c.json({ error: 'not_found', message: '没有这张工单' }, 404);
    try {
      const editLock = await transaction(runtime, async (tx) => {
        await action(tx, found.id, access.member.id);
        return editLockOf(tx.db, found.id, tx.now);
      });
      return c.json({ editLock, now: runtime.clock.now().toISOString() }, 200);
    } catch (error) {
      if (!(error instanceof EditLockRefusedError)) throw error;
      if (error.reason === 'closed') {
        return c.json({ error: 'ticket_closed', message: error.message }, 400);
      }
      return c.json({ error: 'edit_locked', message: error.message, editLock: error.lock }, 409);
    }
  }

  routes.openapi(acquireLockRoute, (c) =>
    lockAction(c, c.req.valid('param').number, (tx, id, memberId) =>
      touchEditLock(tx, id, memberId),
    ),
  );
  routes.openapi(heartbeatLockRoute, (c) => {
    const { idleMs } = c.req.valid('json');
    return lockAction(c, c.req.valid('param').number, (tx, id, memberId) =>
      heartbeatEditLock(tx, id, memberId, idleMs),
    );
  });
  routes.openapi(releaseLockRoute, (c) =>
    lockAction(c, c.req.valid('param').number, (tx, id, memberId) =>
      releaseEditLock(tx, id, memberId),
    ),
  );
  routes.openapi(takeOverRoute, (c) => {
    const { actor } = c.get('access');
    if (actor.kind !== 'member') throw new Error('强制接手要由成员操作');
    return lockAction(c, c.req.valid('param').number, (tx, id) => forceTakeOver(tx, id, actor));
  });

  /**
   * 发送失败、结果不明的人工处理（I5 ①③④）：按店铺范围取出工单，request_id 幂等（runClientRequest）地在一个事务里先加锁或续期
   * 编辑锁（用户操作；别人持着 409），做完释放（与发送同一写法）。这封已不在这个状态的 409
   */
  async function outboundAction(
    c: Context<{ Variables: AccessVariables }>,
    params: { number: string; outboundId: string },
    body: { requestId: string; memberId: string },
    operation: string,
    action: (tx: Tx, ticketId: string, memberId: string) => Promise<void>,
  ) {
    const access = c.get('access');
    if (access.actor.kind !== 'member') throw new Error('发送失败的处理要由成员操作');
    const found = await findOwnedTicket(access, params.number);
    if (!found) return c.json({ error: 'not_found', message: '没有这张工单' }, 404);
    try {
      const { result } = await runClientRequest(
        runtime,
        {
          operation,
          requestId: body.requestId,
          memberId: body.memberId,
          sessionMemberId: access.actor.memberId,
        },
        outboundActionResultSchema,
        async (tx) => {
          await touchEditLock(tx, found.id, body.memberId);
          await action(tx, found.id, body.memberId);
          await releaseEditLock(tx, found.id, body.memberId);
          return { outboundId: params.outboundId };
        },
      );
      return c.json(result, 200);
    } catch (error) {
      if (error instanceof EditLockRefusedError) {
        if (error.reason === 'closed') {
          return c.json({ error: 'ticket_closed', message: error.message }, 400);
        }
        return c.json({ error: 'edit_locked', message: error.message, editLock: error.lock }, 409);
      }
      if (error instanceof OutboundStateError || error instanceof ReplyTargetError) {
        return c.json({ error: 'outbound_changed', message: error.message }, 409);
      }
      throw error;
    }
  }

  routes.openapi(confirmSentRoute, (c) => {
    const params = c.req.valid('param');
    return outboundAction(
      c,
      params,
      c.req.valid('json'),
      'ticket.confirm_sent',
      (tx, id, memberId) =>
        confirmSentReply(tx, { ticketId: id, outboundId: params.outboundId, memberId }),
    );
  });

  routes.openapi(retrySendRoute, (c) => {
    const params = c.req.valid('param');
    return outboundAction(c, params, c.req.valid('json'), 'ticket.retry_send', (tx, id, memberId) =>
      retryReplyNow(tx, { ticketId: id, outboundId: params.outboundId, memberId }),
    );
  });

  routes.openapi(myOutboundsRoute, async (c) => {
    const access = c.get('access');
    if (access.actor.kind !== 'member') return c.json({ outbounds: [] }, 200);
    const { ids } = c.req.valid('query');
    return c.json(
      { outbounds: await myOutbounds(runtime.db, access.stores, access.actor.memberId, ids) },
      200,
    );
  });

  const ERROR_CODES = { 400: 'invalid_request', 404: 'not_found', 409: 'conflict' } as const;

  /**
   * 标记或撤销：先按店铺范围取出工单，做完返回最新的详情；被拒的写明原因（只放行该接口声明过的状态码，其余照常抛出）
   */
  async function noReplyAction<S extends NoReplyRefusedError['status']>(
    c: Context<{ Variables: AccessVariables }>,
    params: { number: string; messageId: string },
    action: typeof markNoReply,
    refusals: readonly S[],
  ) {
    const access = c.get('access');
    const found = await findOwnedTicket(access, params.number);
    if (!found) return c.json({ error: 'not_found', message: '没有这张工单' }, 404);
    if (access.actor.kind !== 'member') throw new Error('标记无需回复要由成员操作');
    try {
      await action(runtime, access.actor, found, params.messageId);
    } catch (error) {
      const status = error instanceof NoReplyRefusedError ? error.status : null;
      if (!status || !(refusals as readonly number[]).includes(status)) throw error;
      const refusal = error as NoReplyRefusedError;
      return c.json({ error: ERROR_CODES[status], message: refusal.message }, status as S);
    }
    return detailResponse(c, params.number);
  }

  routes.openapi(markRoute, (c) =>
    noReplyAction(c, c.req.valid('param'), markNoReply, [400, 404, 409] as const),
  );
  routes.openapi(undoRoute, (c) =>
    noReplyAction(c, c.req.valid('param'), undoNoReply, [400, 404] as const),
  );

  // 回复辅助（合并期待办 12）：K14 素材、插入链接的白名单、按工单取模板，与 K24 模板设置页
  addReplyAssistRoutes(routes, { runtime, appEnv });
  // 工单操作：认领、改派、转客服主管、撤销改派，标记解决与撤销，来信附件（合并期待办 14）
  registerTicketOpsRoutes(routes, { runtime, lookupOwnedTicket });

  return routes;
}
