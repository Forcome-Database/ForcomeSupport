import { spawn } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  E2E_LOCK_KEY,
  e2eLockHolder,
  tryE2eLock,
  waitForE2eLock,
  type E2eLock,
} from '../scripts/e2e-lock';
import { TEST_ADMIN_URL } from './database-url';

/*
 * 本机 e2e 的跨工作区互斥（scripts/e2e-lock.ts）：用两个连接验证会话级 advisory lock 的行为。
 * 每个用例用自己的随机键，不碰真实 e2e 的锁（E2E_LOCK_KEY），也不与并行跑的测试文件互相影响。
 */
function freshKey(): number {
  let key = E2E_LOCK_KEY;
  while (key === E2E_LOCK_KEY) key = randomInt(1, 2 ** 31 - 1);
  return key;
}

const held: E2eLock[] = [];
function track(lock: E2eLock | null): E2eLock {
  expect(lock).not.toBeNull();
  held.push(lock as E2eLock);
  return lock as E2eLock;
}

afterEach(async () => {
  await Promise.all(held.splice(0).map((lock) => lock.release()));
});

describe('e2e 锁', () => {
  it('第一个持锁时，第二个 try-lock 拿不到；持锁方查得到是谁', async () => {
    const key = freshKey();
    const first = track(
      await tryE2eLock(TEST_ADMIN_URL, { key, applicationName: 'e2e-lock 第一' }),
    );

    expect(await tryE2eLock(TEST_ADMIN_URL, { key })).toBeNull();
    const holder = await e2eLockHolder(TEST_ADMIN_URL, key);
    expect(holder).toMatchObject({ pid: first.pid });
    // application_name 只保留可打印的 ASCII，中文会变成问号
    expect(holder?.applicationName).toMatch(/^e2e-lock /);
  });

  it('第一个断开后，第二个能拿到', async () => {
    const key = freshKey();
    const first = await tryE2eLock(TEST_ADMIN_URL, { key });
    expect(first).not.toBeNull();
    await first?.release();

    const second = track(await tryE2eLock(TEST_ADMIN_URL, { key }));
    expect((await e2eLockHolder(TEST_ADMIN_URL, key))?.pid).toBe(second.pid);
  });

  it('持锁的进程被杀，锁随连接断开自动释放', async () => {
    const key = freshKey();
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', fileURLToPath(new URL('fixtures/e2e-lock-holder.ts', import.meta.url))],
      {
        cwd: fileURLToPath(new URL('..', import.meta.url)),
        env: { ...process.env, LOCK_URL: TEST_ADMIN_URL, LOCK_KEY: String(key) },
        stdio: ['ignore', 'pipe', 'inherit'],
      },
    );
    try {
      const pid = await new Promise<number>((resolve, reject) => {
        let output = '';
        child.stdout.on('data', (chunk: Buffer) => {
          output += chunk.toString();
          const match = /locked (\d+)/.exec(output);
          if (match) resolve(Number(match[1]));
          else if (output.includes('busy')) reject(new Error('子进程没拿到锁'));
        });
        child.once('exit', (code) => reject(new Error(`子进程提前退出：${code}`)));
      });
      expect((await e2eLockHolder(TEST_ADMIN_URL, key))?.pid).toBe(pid);
      expect(await tryE2eLock(TEST_ADMIN_URL, { key })).toBeNull();

      const exited = new Promise((resolve) => child.once('exit', resolve));
      child.kill('SIGKILL');
      await exited;

      // 数据库察觉连接断开要一点时间：排队等，几秒内必须拿到
      const lock = track(
        await waitForE2eLock(TEST_ADMIN_URL, { key, timeoutMs: 10_000, notice: () => undefined }),
      );
      expect((await e2eLockHolder(TEST_ADMIN_URL, key))?.pid).toBe(lock.pid);
    } finally {
      child.kill('SIGKILL');
    }
  });

  it('排队：先报占用方与「排队中」，前一个释放后立即拿到', async () => {
    const key = freshKey();
    const first = await tryE2eLock(TEST_ADMIN_URL, { key, applicationName: 'e2e-lock first' });
    expect(first).not.toBeNull();

    const lines: string[] = [];
    const waiting = waitForE2eLock(TEST_ADMIN_URL, {
      key,
      noticeEveryMs: 100,
      notice: (line) => lines.push(line),
    });
    // 等报出开头两行与两次计时再释放：不按固定时长（原来等 350 毫秒）——并发跑全量集成测试时连库、查占用方要更久，
    // 计时器起得晚，350 毫秒里不一定报够（合并期待办 10 跑全量时两次只报出 2 行）
    await expect
      .poll(() => lines.length, { timeout: 10_000, interval: 20 })
      .toBeGreaterThanOrEqual(4);
    await first?.release();
    const second = track(await waiting);

    expect(lines[0]).toMatch(
      /^e2e 锁被占用：e2e-lock first，数据库会话 pid \d+，.+ 起；每 0\.1 秒报一次/,
    );
    expect(lines[1]).toBe('另一个工作区正在跑 e2e，排队中（已等 0 分钟）');
    // 之后每 100 毫秒报一次
    expect(lines.length).toBeGreaterThanOrEqual(4);
    expect((await e2eLockHolder(TEST_ADMIN_URL, key))?.pid).toBe(second.pid);
  });

  it('排队超时报错，不拿锁', async () => {
    const key = freshKey();
    const first = track(await tryE2eLock(TEST_ADMIN_URL, { key }));

    const lines: string[] = [];
    await expect(
      waitForE2eLock(TEST_ADMIN_URL, {
        key,
        timeoutMs: 300,
        noticeEveryMs: 100,
        notice: (line) => lines.push(line),
      }),
    ).rejects.toThrow(/^排队超时：等了 [\d.]+ 分钟，e2e 锁仍被占用（.+，数据库会话 pid \d+，/);
    expect(lines).toContain('另一个工作区正在跑 e2e，排队中（已等 0 分钟）');
    expect((await e2eLockHolder(TEST_ADMIN_URL, key))?.pid).toBe(first.pid);
  });
});
