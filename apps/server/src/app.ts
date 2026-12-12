import {
  healthResponseSchema,
  PORTAL_GROUPS,
  portalGroups,
  storeOverrideKinds,
  undoErrorCodes,
  type HealthResponse,
  type StoreOverride,
} from '@forcome/contracts';
import { createRoute, OpenAPIHono } from '@hono/zod-openapi';
import { sql } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import type { ServerDeps } from './deps';
import { aftersalesHandover, createAftersalesRoutes, searchAftersales } from './modules/aftersales';
import {
  createAiRoutes,
  createDevInstructionRoutes,
  defaultPublishGate,
  inboxAi,
  instructionOverrideCounts,
  pipelineBacklog,
  promptCatalog,
  type PublishGate,
} from './modules/ai';
import { createApprovalRoutes, manualTaskBadge } from './modules/approval';
import {
  assetUseCounts,
  createChannelRoutes,
  createDevAcceptanceRoutes,
  createDevFakeMailRoutes,
  listScopeStores,
  listStoreChoices,
  storeNamesById,
  type StoreOverridesSource,
} from './modules/channel';
import {
  AccessDeniedError,
  FieldValidationError,
  MemberMismatchError,
  OptimisticLockError,
  UndoConflictError,
  type ChangeFeed,
  type DbExecutor,
  type Logger,
  type Runtime,
} from './modules/core';
import {
  createActionMappingRoutes,
  createModelBreakerRoutes,
  createModelSettingsRoutes,
  createSystemRoutes,
} from './modules/integration';
import {
  createAuditLogRoutes,
  createDevDingtalkRoutes,
  createDevLoginRoutes,
  createDevNotificationRoutes,
  createDingtalkLoginRoutes,
  createLiveRoutes,
  createNotificationRoutes,
  createOrgRoutes,
  createPortalLoginRoutes,
  createTeamRoutes,
  createTopbarRoutes,
  devDingtalkScanAvailable,
  requireCapability,
  requirePortalSession,
  requireSession,
  type AccessVariables,
  type NavBadgeCounters,
  devLoginAvailable,
} from './modules/org';
import {
  assetOverrideCounts,
  createKnowledgeRoutes,
  whitelistOverrideCounts,
} from './modules/knowledge';
import { createReportRoutes } from './modules/report';
import {
  countInboxNeedsAction,
  createTicketRoutes,
  searchTickets,
  templateOverrideCounts,
  ticketBriefs,
  ticketNumbersOfMessages,
} from './modules/ticket';

const DATABASE_CHECK_TIMEOUT_MS = 3_000;

/**
 * P18 店铺表「覆盖项」（R-ST-04 只读汇总，合并期待办 12、20、43）：处理说明在 ai（覆盖的段数）、模板在 ticket、链接白名单与素材在
 * knowledge，在这里汇总给 channel
 * （channel 不依赖 ticket）；按 storeOverrideKinds 的先后，没有的项不列
 */
const storeOverrides: StoreOverridesSource = async (db: DbExecutor) => {
  const [instructions, template, whitelist, asset] = await Promise.all([
    instructionOverrideCounts(db),
    templateOverrideCounts(db),
    whitelistOverrideCounts(db),
    assetOverrideCounts(db),
  ]);
  const counts = { instructions, template, whitelist, asset };
  const byStore = new Map<string, StoreOverride[]>();
  for (const kind of storeOverrideKinds) {
    for (const [storeId, count] of counts[kind]) {
      if (count === 0) continue;
      byStore.set(storeId, [...(byStore.get(storeId) ?? []), { kind, count }]);
    }
  }
  return byStore;
};

const healthRoute = createRoute({
  method: 'get',
  path: '/api/health',
  summary: '健康检查',
  responses: {
    200: {
      description: '正常',
      content: { 'application/json': { schema: healthResponseSchema } },
    },
    503: {
      description: '数据库不可用',
      content: { 'application/json': { schema: healthResponseSchema } },
    },
  },
});

async function databaseIsUp(runtime: Runtime, logger: Logger): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => {
      logger.warn({ timeoutMs: DATABASE_CHECK_TIMEOUT_MS }, '健康检查：数据库超时未响应');
      resolve(false);
    }, DATABASE_CHECK_TIMEOUT_MS);
  });
  const check = runtime.db.execute(sql`SELECT 1`).then(
    () => true,
    (error: unknown) => {
      logger.warn({ err: error }, '健康检查：数据库不可用');
      return false;
    },
  );
  try {
    return await Promise.race([check, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 导航角标各入口挂上的计数函数（PRD 4.1 角标表，待办 05 搭架子）：收件箱「待审草稿 + 转人工」= 团队队列的需处理，与 P01 分段计数
 * 同一口径（ticket 的 countInboxNeedsAction，待办 06 挂上）；审批「待我审批 + 待我确认 + 待我执行」与售后「需我处理」由审批、
 * 售后那几片（待办 24、29 等）挂，挂上之前为 0，不显示。
 * 审批的「待我执行」（指派给我的待操作清单，加上等我确认的回填差异）由待办 23 挂
 */
const NAV_BADGE_COUNTERS: NavBadgeCounters = {
  inbox: [countInboxNeedsAction],
  approvals: [manualTaskBadge],
};

/** HTTP 应用另需的依赖：数据变化的来源（实时推送 /api/live，待办 18；只在 api 进程里有，worker 不用） */
export interface AppDeps extends ServerDeps {
  readonly changes: ChangeFeed;
  /** 实时推送的心跳间隔（默认 LIVE_HEARTBEAT_MS；测试里调短） */
  readonly liveHeartbeatMs?: number;
  /** 导航角标的计数函数（默认 NAV_BADGE_COUNTERS；测试里换成假的计数） */
  readonly navBadgeCounters?: NavBadgeCounters;
  /**
   * 处理说明的发布门（合并期待办 43）：不给时按运行配置取（defaultPublishGate：模型用 Fake 的非生产环境放行，其余「暂时不能发布」，
   * 直到第 44 张接上回归）；测试换成 FakePublishGate 的过与不过
   */
  readonly publishGate?: PublishGate;
}

/**
 * HTTP 应用（ADR 0006）：接口用 contracts 的 zod 模式声明并生成 OpenAPI 文档；各模块的接口从模块的
 * index.ts 取来挂上。入口 api.ts 用它起服务；测试在进程内直接调用 app.request（规格「测试接缝」主接缝）。
 */
export function createApp(deps: AppDeps) {
  const { runtime, logger, config, clients, changes } = deps;
  const app = new OpenAPIHono({
    // 请求参数不符合 contracts 的模式：400，写明哪里不对
    defaultHook: (result, c) => {
      if (!result.success) {
        const detail = result.error.issues
          .map((issue) => `${issue.path.join('.') || '请求'}：${issue.message}`)
          .join('；');
        return c.json({ error: 'invalid_request', message: `请求参数不对：${detail}` }, 400);
      }
    },
  });

  // 公网的两组接口（合并期规格 3.3，待办 36）：整组前缀先按会话来源把关——工厂工作台的会话只能调 /api/factory/*，
  // 手机审批的只能调 /api/mobile/*，内网会话与另一组的会话来调都 403 并记越权审计（E-24）；前缀下还没有的接口也先把关。
  // 挂在所有接口之前，两组的业务接口（待办 37、42）挂上来就在它之后
  for (const group of portalGroups) {
    const { apiPrefix } = PORTAL_GROUPS[group];
    const guard = requirePortalSession(runtime, config.appEnv, group);
    app.use(apiPrefix, guard);
    app.use(`${apiPrefix}/*`, guard);
  }

  app.openapi(healthRoute, async (c) => {
    const up = await databaseIsUp(runtime, logger);
    const body: HealthResponse = {
      status: up ? 'ok' : 'unavailable',
      checks: { database: up ? 'ok' : 'unavailable' },
      time: runtime.clock.now().toISOString(),
    };
    return up ? c.json(body, 200) : c.json(body, 503);
  });

  app.route('/', createOrgRoutes({ runtime, appEnv: config.appEnv }));
  // P20 团队与权限在 org；授权可选的全部店铺由这里注入 channel 的查询（org 不依赖 channel），停用成员时他负责的售后单
  // 由这里注入 aftersales 的查询与改派（改派与停用同一事务，org 不依赖 aftersales、不读写售后单表）
  app.route(
    '/',
    createTeamRoutes({
      runtime,
      appEnv: config.appEnv,
      storeChoices: listStoreChoices,
      handover: aftersalesHandover,
    }),
  );
  // 钉钉扫码登录（G11、G12）：换出与开发登录同一种会话
  app.route('/', createDingtalkLoginRoutes({ runtime, appEnv: config.appEnv, clients, logger }));
  // 公网入口的钉钉内免登（工厂工作台、手机审批）：换出公网会话，按目标与角色定组
  app.route('/', createPortalLoginRoutes({ runtime, appEnv: config.appEnv, clients, logger }));
  // 站内通知（G10）的铃铛面板：只看自己的通知，在 org（会话与店铺范围）；写入与查询在 core
  app.route('/', createNotificationRoutes({ runtime, appEnv: config.appEnv }));
  // 实时推送（SSE）：数据变化时推「某类对象变了」，浏览器重新拉取（按会话与成员决定推什么，所以在 org）
  app.route(
    '/',
    createLiveRoutes({
      runtime,
      appEnv: config.appEnv,
      changes,
      heartbeatMs: deps.liveHeartbeatMs,
    }),
  );
  app.route(
    '/',
    createChannelRoutes({ runtime, appEnv: config.appEnv, clients, logger, storeOverrides }),
  );
  // 收件箱的 AI 状态（横幅、重试时刻、失败明细）由 ai 的运行记录给（ticket 不依赖 ai，合并期待办 18）
  app.route('/', createTicketRoutes({ runtime, appEnv: config.appEnv, clients, logger, inboxAi }));
  // P16 知识库（待办 20；素材库的图登录成员都能看）：适用店铺的选项、工单的客户名与状态、素材的引用次数由这里注入 channel、ticket
  // 的查询（knowledge 不依赖它们）
  app.route(
    '/',
    createKnowledgeRoutes({
      runtime,
      appEnv: config.appEnv,
      stores: listScopeStores,
      ticketBriefs,
      assetUseCounts,
    }),
  );
  // 回复框的检查与发送（合并期待办 10）：模型项经网关、发信经 ticket，所以在 ai
  // P19「处理说明」页签（待办 43）同在 ai：发布门由这里给
  app.route(
    '/',
    createAiRoutes({
      runtime,
      appEnv: config.appEnv,
      clients,
      logger,
      publishGate: deps.publishGate ?? defaultPublishGate(clients, config.appEnv),
    }),
  );
  // 造数用的新建登记与开发登录同一个开关（台账上没有新建登记的入口，ADR 0010 修订：第 1 片落地）
  app.route(
    '/',
    createAftersalesRoutes({
      runtime,
      appEnv: config.appEnv,
      devRegistrations: devLoginAvailable(config),
    }),
  );
  app.route('/', createReportRoutes({ runtime, appEnv: config.appEnv }));
  // P15 审批（待办 23 起：页签上的数与「人工操作清单」页签）
  app.route('/', createApprovalRoutes({ runtime, appEnv: config.appEnv }));
  // 顶栏的导航角标与全局搜索在 org（按会话与顶栏店铺范围）；各入口的计数、工单与售后单的搜索由这里注入（org 不依赖它们）
  app.route(
    '/',
    createTopbarRoutes({
      runtime,
      appEnv: config.appEnv,
      storeNamesById,
      badgeCounters: deps.navBadgeCounters ?? NAV_BADGE_COUNTERS,
      searchTickets,
      searchAftersales,
    }),
  );
  // P27 审计日志在 org（查看范围看角色、店铺范围与财务权限）；店铺名与来信所在的工单号由这里注入 channel、ticket 的查询
  // （org 不依赖它们）
  app.route(
    '/',
    createAuditLogRoutes({
      runtime,
      appEnv: config.appEnv,
      storeNamesById,
      ticketNumbersOfMessages,
    }),
  );
  // P26 系统状态里外部调用记录的数据（K26，合并期第 7 片）在 integration；会话与「系统状态」权限（只有管理员）在这里加上
  // （integration 不依赖 org）
  // P25 设置 · 模型与 P26 的模型熔断卡（第 6 片）同样在 integration、同一项权限；提示词与模式的版本由 ai 经端口给
  const system = new OpenAPIHono<{ Variables: AccessVariables }>();
  for (const path of ['/api/system/*', '/api/settings/models', '/api/settings/models/*']) {
    system.use(
      path,
      requireSession(runtime, config.appEnv),
      requireCapability('settings.admin_system'),
    );
  }
  system.route('/', createSystemRoutes({ runtime }));
  system.route('/', createModelBreakerRoutes({ runtime, backlog: pipelineBacklog }));
  system.route('/', createModelSettingsRoutes({ runtime, catalog: promptCatalog }));
  app.route('/', system);
  // P22 动作映射（待办 23）在 integration；会话与「动作映射」权限（settings.admin_system，只有管理员）在这里加上
  const actionMapping = new OpenAPIHono<{ Variables: AccessVariables }>();
  actionMapping.use(
    '/api/settings/action-mapping',
    requireSession(runtime, config.appEnv),
    requireCapability('settings.admin_system'),
  );
  actionMapping.route('/', createActionMappingRoutes({ runtime }));
  app.route('/', actionMapping);
  if (devLoginAvailable(config)) {
    app.route('/', createDevLoginRoutes({ runtime, appEnv: config.appEnv }));
    // 示例通知与开发登录同一个开关（产生通知的业务上线前，演示与 Playwright 用）
    app.route('/', createDevNotificationRoutes({ runtime, appEnv: config.appEnv }));
    // 验收夹具的来信：AC-P1-14（P17 的 Playwright 用，待办 24）worker 在验收日投 73 封客户来信；风险样例来信（P03 横幅，待办 16）
    app.route('/', createDevAcceptanceRoutes({ runtime, appEnv: config.appEnv }));
    // 开发投信（Playwright 的截图与演示用真实流程造状态，合并期待办 14）：worker 把一封信投进 Fake 店铺邮箱的收件箱或「已发送」
    app.route('/', createDevFakeMailRoutes({ runtime, appEnv: config.appEnv }));
    // 处理说明的修改建议（待办 43；Playwright 截图用真实流程造「本周修改建议」）：按到此刻的 7 天排一次起草
    app.route('/', createDevInstructionRoutes({ runtime, appEnv: config.appEnv }));
  }
  if (devDingtalkScanAvailable(config, clients)) {
    // 钉钉的开发工具（钉钉用 Fake 时）：模拟扫码走扫码登录的回调页；模拟回到通讯录（P20 的 e2e 可重复执行）
    app.route('/', createDevDingtalkRoutes({ clients, appEnv: config.appEnv, runtime }));
  }

  app.doc31('/api/openapi.json', {
    openapi: '3.1.0',
    info: { title: 'Forcome Support API', version: '0.0.0' },
  });

  app.notFound((c) => c.json({ error: 'not_found', message: '接口不存在' }, 404));

  app.onError((error, c) => {
    if (error instanceof AccessDeniedError) {
      return c.json({ error: 'forbidden', message: error.message }, 403);
    }
    if (error instanceof FieldValidationError) {
      return c.json(
        { error: 'invalid_request', message: error.message, fields: error.fields },
        400,
      );
    }
    if (error instanceof MemberMismatchError) {
      return c.json({ error: undoErrorCodes.memberMismatch, message: error.message }, 403);
    }
    if (error instanceof UndoConflictError) {
      return c.json({ error: undoErrorCodes.undoConflict, message: error.message }, 409);
    }
    if (error instanceof OptimisticLockError) {
      logger.info({ table: error.table, rowId: error.rowId }, '乐观锁冲突');
      return c.json({ error: 'optimistic_lock', message: '数据已被他人修改' }, 409);
    }
    if (error instanceof HTTPException) {
      // 自带响应的照原样返回；Hono 自己抛的按 contracts 的错误形状返回。接口只收 JSON，
      // 框架抛 400 只在请求体不是合法 JSON 时（Content-Type 不对时校验器跳过，由 zod 模式报 400）
      if (error.res) return error.getResponse();
      return error.status === 400
        ? c.json(
            { error: 'invalid_request', message: '请求参数不对：请求体必须是合法的 JSON' },
            400,
          )
        : c.json({ error: 'http_error', message: '请求失败' }, error.status);
    }
    logger.error({ err: error, path: c.req.path }, '未处理的接口错误');
    return c.json({ error: 'internal', message: '服务器内部错误' }, 500);
  });

  return app;
}
