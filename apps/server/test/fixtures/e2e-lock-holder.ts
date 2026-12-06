// e2e-lock.int.test.ts 用：在单独的进程里拿 e2e 锁并一直持有，等测试把本进程杀掉，
// 验证进程被杀后锁随连接断开自动释放。地址与键经环境变量 LOCK_URL、LOCK_KEY 传入。
import { tryE2eLock } from '../../scripts/e2e-lock';

const lock = await tryE2eLock(process.env.LOCK_URL ?? '', { key: Number(process.env.LOCK_KEY) });
if (!lock) {
  console.log('busy');
  process.exit(2);
}
console.log(`locked ${lock.pid}`);
// 持锁连接本身就让进程不退出；这里再挂一个定时器，免得连接意外断开后进程悄悄退出
setInterval(() => undefined, 60_000);
