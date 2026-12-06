/*
 * 本机 e2e 的跨工作区互斥：几个工作区（worktree）共用一台开发库服务器（`pnpm db:up` 的 127.0.0.1:4520）
 * 和同一个 e2e 库 forcome_e2e，而 e2e api 每次启动都删库重建（e2e-api.ts）；两个工作区同时跑 e2e，
 * 后起的会把先起的库删掉。端口固定在 4518、4519（本期本机可用 4510–4520，ADR 0013 修订），
 * 也开不出第二套，所以让本机 e2e 一次只跑一个，其余排队：
 * - `pnpm test:e2e` 经 e2e-run.ts 先排队拿锁，再起 Playwright；持锁会话的 pid 经环境变量 E2E_LOCK_PID_ENV
 *   传给 Playwright 起的 e2e api，e2e api 到 pg_locks 核对这个会话确实持有锁，才删库重建；
 * - 绕过脚本直接运行 `playwright test` 时，e2e api 删库前自己 try-lock，拿不到就报错退出、不删库。
 * 锁是 PostgreSQL 的会话级 advisory lock，属于持锁的那条数据库连接：进程正常退出、被杀或崩溃，
 * 连接一断数据库就释放它，不会残留（所以不用锁文件）。
 */
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

/**
 * e2e 锁的键（`pg_advisory_lock(bigint)`）。各工作区必须一致，不要改：改了新旧代码之间就互斥不了。
 * 取 e2e 的两个端口 4518、4519 拼成，落在 int4 范围内，pg_locks 里是 classid = 0、objid = 45184519、objsubid = 1。
 */
export const E2E_LOCK_KEY = 45184519;

/**
 * 持锁方告诉 e2e api「锁已由我持有」的环境变量：值是持锁会话的 pid（`pg_backend_pid()`）。
 * e2e api 只信 pg_locks：这个 pid 的会话正持有 E2E_LOCK_KEY 才算数，否则照常自己 try-lock。
 */
export const E2E_LOCK_PID_ENV = 'FORCOME_E2E_LOCK_PID';

/** 排队最长等多久 */
export const E2E_LOCK_WAIT_MS = 40 * 60_000;

/** 排队时多久报一次 */
export const E2E_LOCK_NOTICE_MS = 30_000;

/** 本工作区的目录名（仓库根目录），写进持锁连接的 application_name，排队时看得出是谁占着 */
const WORKSPACE = basename(fileURLToPath(new URL('../../..', import.meta.url)));

export interface E2eLockOptions {
  /** 锁的键，默认 E2E_LOCK_KEY；测试用别的键，不碰真实 e2e 的锁 */
  key?: number;
  /** 持锁连接的 application_name（pg_stat_activity 里看得到），默认「forcome-e2e 工作区目录名 进程号」 */
  applicationName?: string;
}

export interface E2eWaitOptions extends E2eLockOptions {
  /** 最长等多久（毫秒），默认 40 分钟 */
  timeoutMs?: number;
  /** 多久报一次排队（毫秒），默认 30 秒 */
  noticeEveryMs?: number;
  /** 报排队的输出，默认打到标准错误 */
  notice?: (line: string) => void;
}

/** 持有中的 e2e 锁 */
export interface E2eLock {
  /** 持锁会话在数据库里的 pid（`pg_backend_pid()`），经 E2E_LOCK_PID_ENV 交给 e2e api 核对 */
  readonly pid: number;
  /** 断开持锁连接，锁随之释放 */
  release(): Promise<void>;
  /** 持锁连接意外断开（数据库重启、网络断开）时回调：锁已随连接一起没了 */
  onLost(listener: (error: Error) => void): void;
}

/** 当前持锁的会话 */
export interface E2eLockHolder {
  pid: number;
  applicationName: string;
  /** 持锁会话的连接时间 */
  since: Date | null;
}

/** 只试一次：拿到返回持有中的锁，被别人持有返回 null */
export async function tryE2eLock(
  connectionString: string,
  options: E2eLockOptions = {},
): Promise<E2eLock | null> {
  const key = options.key ?? E2E_LOCK_KEY;
  const client = await connect(connectionString, options.applicationName);
  try {
    const { rows } = await client.query<{ locked: boolean; pid: number }>(
      'SELECT pg_try_advisory_lock($1) AS locked, pg_backend_pid() AS pid',
      [key],
    );
    const row = rows[0];
    if (row?.locked) return hold(client, row.pid);
    await client.end();
    return null;
  } catch (error) {
    await client.end().catch(() => undefined);
    throw error;
  }
}

/**
 * 排队拿锁：拿不到时在数据库里排队（pg_advisory_lock 按先来后到，前一个释放立即轮到），
 * 先报一行当前占用方，之后每 noticeEveryMs 报一次「排队中（已等 N 分钟）」；超过 timeoutMs 报错。
 */
export async function waitForE2eLock(
  connectionString: string,
  options: E2eWaitOptions = {},
): Promise<E2eLock> {
  const key = options.key ?? E2E_LOCK_KEY;
  const timeoutMs = options.timeoutMs ?? E2E_LOCK_WAIT_MS;
  const noticeEveryMs = options.noticeEveryMs ?? E2E_LOCK_NOTICE_MS;
  const notice = options.notice ?? ((line: string) => console.error(line));

  const client = await connect(connectionString, options.applicationName);
  try {
    const { rows } = await client.query<{ locked: boolean; pid: number }>(
      'SELECT pg_try_advisory_lock($1) AS locked, pg_backend_pid() AS pid',
      [key],
    );
    const row = rows[0];
    if (!row) throw new Error('查询 e2e 锁没有返回结果');
    if (row.locked) return hold(client, row.pid);

    const startedAt = Date.now();
    const holder = await holderOf(client, key);
    notice(
      `e2e 锁被占用${holder ? `：${describeHolder(holder)}` : ''}；每 ${Number((noticeEveryMs / 1000).toFixed(1))} 秒报一次，最多等 ${formatMinutes(timeoutMs)} 分钟`,
    );
    notice(waitingLine(0));
    const timer = setInterval(() => notice(waitingLine(Date.now() - startedAt)), noticeEveryMs);
    try {
      // lock_timeout 管最长等多久；排队期间本进程被杀，数据库每 5 秒查一次连接，发现客户端没了就退出队列
      await client.query(
        "SELECT set_config('lock_timeout', $1, false), set_config('client_connection_check_interval', '5000', false)",
        [String(Math.max(1, Math.round(timeoutMs)))],
      );
      await client.query('SELECT pg_advisory_lock($1)', [key]);
    } catch (error) {
      if (!isLockTimeout(error)) throw error;
      const now = await holderOf(client, key).catch(() => null);
      throw new Error(
        `排队超时：等了 ${formatMinutes(Date.now() - startedAt)} 分钟，e2e 锁仍被占用${now ? `（${describeHolder(now)}）` : ''}。` +
          '查是谁占着见 README「开发」一节的「本机 e2e 一次只跑一个」',
        { cause: error },
      );
    } finally {
      clearInterval(timer);
    }
    await client.query("SELECT set_config('lock_timeout', '0', false)");
    return hold(client, row.pid);
  } catch (error) {
    await client.end().catch(() => undefined);
    throw error;
  }
}

/** 当前持有 e2e 锁的会话；没人持有返回 null */
export async function e2eLockHolder(
  connectionString: string,
  key: number = E2E_LOCK_KEY,
): Promise<E2eLockHolder | null> {
  const client = await connect(connectionString, `forcome-e2e-check ${WORKSPACE}`);
  try {
    return await holderOf(client, key);
  } finally {
    await client.end();
  }
}

/** 一句话说明占用方（application_name、会话 pid、连接时间），用于排队与报错 */
export function describeHolder(holder: E2eLockHolder): string {
  const name = holder.applicationName || '未标名的连接';
  const since = holder.since
    ? `，${holder.since.toLocaleString('zh-CN', { hour12: false })} 起`
    : '';
  return `${name}，数据库会话 pid ${holder.pid}${since}`;
}

function waitingLine(elapsedMs: number): string {
  return `另一个工作区正在跑 e2e，排队中（已等 ${formatMinutes(elapsedMs)} 分钟）`;
}

/** 毫秒换成分钟，保留到半分钟上下的一位小数（0.5、1、1.5） */
function formatMinutes(ms: number): string {
  return String(Number((ms / 60_000).toFixed(1)));
}

/**
 * 锁都放在服务器的 postgres 库上：advisory lock 按库区分，各方必须连同一个库才互斥；
 * 不能放在 forcome_e2e 上，它正是要删的库。
 */
async function connect(connectionString: string, applicationName?: string): Promise<pg.Client> {
  const url = new URL(connectionString);
  url.pathname = '/postgres';
  const client = new pg.Client({
    connectionString: url.toString(),
    // application_name 最长 63 字节，超出由数据库截断
    application_name: applicationName ?? `forcome-e2e ${WORKSPACE} ${process.pid}`,
    keepAlive: true,
  });
  // 连接空闲时断开会以 error 事件报出，没有监听会让进程崩溃；真正的处理在 hold() 里
  client.on('error', () => undefined);
  await client.connect();
  return client;
}

function hold(client: pg.Client, pid: number): E2eLock {
  let ended = false;
  const listeners: ((error: Error) => void)[] = [];
  const lost = (error: Error) => {
    if (ended) return;
    ended = true;
    for (const listener of listeners) listener(error);
  };
  client.on('error', lost);
  client.on('end', () => lost(new Error('持有 e2e 锁的数据库连接断开了')));
  return {
    pid,
    async release() {
      if (ended) return;
      ended = true;
      await client.end();
    },
    onLost(listener) {
      listeners.push(listener);
    },
  };
}

async function holderOf(client: pg.Client, key: number): Promise<E2eLockHolder | null> {
  // bigint 键在 pg_locks 里拆成 classid（高 32 位）与 objid（低 32 位），objsubid = 1
  const { rows } = await client.query<{
    pid: number;
    application_name: string | null;
    backend_start: Date | null;
  }>(
    `SELECT l.pid, a.application_name, a.backend_start
       FROM pg_locks l
       LEFT JOIN pg_stat_activity a ON a.pid = l.pid
      WHERE l.locktype = 'advisory' AND l.granted AND l.objsubid = 1
        AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())
        AND ((l.classid::bigint << 32) | l.objid::bigint) = $1::bigint`,
    [key],
  );
  const row = rows[0];
  if (!row) return null;
  return { pid: row.pid, applicationName: row.application_name ?? '', since: row.backend_start };
}

function isLockTimeout(error: unknown): boolean {
  // 55P03 lock_not_available：等锁超过 lock_timeout
  return error instanceof Error && 'code' in error && error.code === '55P03';
}
