// 入口：worker（后台任务）。消费各模块注册的任务、运行常驻拉取（Gmail 推送等），做 pg-boss 维护与定时（ADR 0008）。
import type { ServerDeps } from './deps';
import { createFeeds, createJobHandlers, eventRegistry, WORKER_POOL_MAX } from './jobs';
import {
  createLogger,
  loadConfig,
  lockOrderViolationFor,
  startFeeds,
  startingAt,
  startRuntime,
  startWorker,
} from './modules/core';
import {
  createIntegrationClients,
  databaseCallRecorder,
  databaseCredentialVault,
} from './modules/integration';
import { installFakeModelDefaults } from './fake-models';
import { onShutdown } from './shutdown';

const config = loadConfig();
const logger = createLogger({ level: config.logLevel, name: 'worker' });
const { runtime, stop } = await startRuntime(config.databaseUrl, {
  role: 'worker',
  logger,
  events: eventRegistry,
  // 连接池起点 20（规格 4.1 ⓪）：流水线两个队列的并发合计不超过一半
  poolMax: WORKER_POOL_MAX,
  lockOrderViolation: lockOrderViolationFor(config.appEnv),
  attachmentDir: config.attachmentDir,
  // 非生产环境可设起始时刻（CLOCK_START），截图与演示对上原型的演示时刻
  clock: config.clockStart ? startingAt(config.clockStart) : undefined,
});

// 真实现的每次外部调用写一条调用记录（待办 09）；动态凭据（Shopify 访问令牌）用主密钥加密存库（待办 11）
const clients = createIntegrationClients(config, {
  callRecorder: databaseCallRecorder(runtime, logger),
  credentialVault: databaseCredentialVault(runtime, config.credentialMasterKey),
  clock: runtime.clock,
  // 模型渠道限速按进程分份额（第 6 片，ADR 0012 修订）：后台与批量在 worker
  process: 'worker',
});
installFakeModelDefaults(clients);
const deps: ServerDeps = { runtime, logger, config, clients };
const handlers = createJobHandlers(deps);
await startWorker(runtime, handlers, { logger });
const feeds = createFeeds(deps);
const runningFeeds = startFeeds(runtime, feeds, { logger });
logger.info(
  {
    jobs: handlers.map((h) => h.job.name),
    feeds: feeds.map((f) => f.name),
    appEnv: config.appEnv,
    mailSendAllowlistOnly: config.mailSend.allowlistOnly,
    writeAllowlistOnly: config.writeGuard.allowlistOnly,
  },
  'worker 已启动',
);

// 停止时先停常驻拉取，再等正在处理的任务结束（最多 30 秒），最后关连接
onShutdown(logger, async () => {
  await runningFeeds.stop();
  await stop({ timeoutMs: 30_000 });
});
