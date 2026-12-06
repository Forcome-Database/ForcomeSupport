// Playwright 用的 api（待办 02）：每次启动先重建 e2e 专用库、执行迁移、灌示例数据，
// 再以开发登录启动正式的 api 入口，并在同一进程里启动 worker（待办 08：示例来信由 worker 的 Fake Gmail 回放、
// 同步并归并成工单）。环境变量取自 e2e.env（端口 4518、库 forcome_e2e）。
// 删库前先确认本机 e2e 由自己独占（e2e-lock.ts）：经 pnpm test:e2e 跑时锁在父进程手里，核对后照常删库；
// 直接运行 playwright test 时自己 try-lock 并持有到进程退出，拿不到就报错退出、不删库。
import pg from 'pg';
import { jobDefinitions } from '../src/jobs';
import { runMigrations } from '../src/migrations';
import { createLogger, loadConfig } from '../src/modules/core';
import { seedDemoData } from '../src/seed-data';
import { describeHolder, E2E_LOCK_PID_ENV, e2eLockHolder, tryE2eLock } from './e2e-lock';

const config = loadConfig();
const logger = createLogger({ level: config.logLevel, name: 'e2e' });

const target = new URL(config.databaseUrl);
const database = decodeURIComponent(target.pathname.slice(1));
// 只重建 e2e 专用库，防止误删开发库
if (!/^[a-z0-9_]+_e2e$/.test(database)) {
  throw new Error(`e2e 只能重建名字以 _e2e 结尾的库，当前是 ${database}`);
}
const maintenance = new URL(target);
maintenance.pathname = '/postgres';

/** 不删库，报错退出：Playwright 只把 e2e api 的标准错误打到终端 */
function refuse(message: string): never {
  console.error(message);
  process.exit(1);
}

const lockHolderPid = Number(process.env[E2E_LOCK_PID_ENV]) || null;
const heldByParent =
  lockHolderPid !== null && (await e2eLockHolder(maintenance.toString()))?.pid === lockHolderPid;
if (!heldByParent) {
  // 持锁连接一直开着，Playwright 停掉本进程时随之断开、锁释放
  const ownLock = await tryE2eLock(maintenance.toString());
  if (!ownLock) {
    const holder = await e2eLockHolder(maintenance.toString());
    refuse(
      `${database} 正被另一个工作区使用${holder ? `（${describeHolder(holder)}）` : ''}，不删库，e2e api 退出。` +
        '请用 pnpm test:e2e 排队，等它跑完再跑',
    );
  }
  ownLock.onLost((error) =>
    refuse(`e2e 锁丢了（${error.message}），不再独占 ${database}，e2e api 退出`),
  );
  if (lockHolderPid !== null) {
    logger.warn({ lockHolderPid }, `${E2E_LOCK_PID_ENV} 指的会话没有持有 e2e 锁，已自己拿锁`);
  }
}

const admin = new pg.Client({ connectionString: maintenance.toString() });
await admin.connect();
try {
  await admin.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
  await admin.query(`CREATE DATABASE "${database}"`);
} finally {
  await admin.end();
}

await runMigrations(config.databaseUrl, jobDefinitions, logger);
const report = await seedDemoData(
  config.databaseUrl,
  config.appEnv,
  logger,
  config.credentialMasterKey,
);
logger.info({ database, steps: report.steps }, 'e2e 库已重建并灌入示例数据');

await import('../src/api');
await import('../src/worker');
