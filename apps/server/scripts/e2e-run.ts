// `pnpm test:e2e`（apps/web 的 test:e2e 转到这里）：本机 e2e 一次只跑一个（e2e-lock.ts）。
// 先在共用开发库服务器上排队拿 e2e 锁，拿到后在 apps/web 起 Playwright（参数原样转过去），
// 并把持锁会话的 pid 经环境变量交给 Playwright 起的 e2e api；Playwright 退出后断开连接释放锁，退出码照它的。
// 设了 E2E_BASE_URL（对开发测试环境的冒烟）时不起本机服务，不连本机库、不拿锁，直接跑 Playwright。
import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { E2E_LOCK_PID_ENV, waitForE2eLock } from './e2e-lock';

const webDir = fileURLToPath(new URL('../../web/', import.meta.url));
const playwrightCli = createRequire(new URL('../../web/package.json', import.meta.url)).resolve(
  '@playwright/test/cli',
);

/**
 * e2e api 用的库：与 `tsx --env-file=e2e.env` 的取法一致，命令行里已设的 DATABASE_URL 优先。
 * 只读这一项，不把 e2e.env 整个灌进环境（会传给 Playwright 起的前端构建与预览）。
 */
function e2eDatabaseUrl(): string {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const file = parseEnv(readFileSync(new URL('../e2e.env', import.meta.url), 'utf8'));
  if (!file.DATABASE_URL) throw new Error('apps/server/e2e.env 里没有 DATABASE_URL');
  return file.DATABASE_URL;
}

function runPlaywright(env: NodeJS.ProcessEnv): { child: ChildProcess; exited: Promise<number> } {
  const child = spawn(process.execPath, [playwrightCli, 'test', ...process.argv.slice(2)], {
    cwd: webDir,
    env,
    stdio: 'inherit',
  });
  const exited = new Promise<number>((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
  // 终端里按 Ctrl+C 时 Playwright 自己也收到，由它收尾（停掉起的服务）后退出，本进程等它退出再释放锁；
  // 单独发给本进程的 SIGTERM 转给它
  process.on('SIGINT', () => undefined);
  process.on('SIGTERM', () => child.kill('SIGTERM'));
  return { child, exited };
}

/** 停掉 Playwright 连同它起的服务（Windows 上 kill 只停得掉它自己） */
function stopTree(child: ChildProcess) {
  if (child.pid === undefined || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    child.kill('SIGTERM');
  }
}

async function main(): Promise<number> {
  if (process.env.E2E_BASE_URL) return runPlaywright(process.env).exited;

  const databaseUrl = e2eDatabaseUrl();
  const lock = await waitForE2eLock(databaseUrl).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ECONNREFUSED') {
      throw new Error(`连不上开发库服务器（${new URL(databaseUrl).host}），先 pnpm db:up`, {
        cause: error,
      });
    }
    throw error;
  });
  console.error(`已拿到 e2e 锁（数据库会话 pid ${lock.pid}），开始跑 Playwright`);

  let lost = false;
  try {
    const { child, exited } = runPlaywright({
      ...process.env,
      [E2E_LOCK_PID_ENV]: String(lock.pid),
    });
    lock.onLost((error) => {
      // 锁没了就不再独占 forcome_e2e，别的工作区可能随即删库：停掉本次运行，腾出 4518、4519
      lost = true;
      console.error(`e2e 锁丢了（${error.message}），停止 Playwright`);
      stopTree(child);
    });
    const code = await exited;
    return lost ? 1 : code;
  } finally {
    await lock.release().catch(() => undefined);
  }
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
