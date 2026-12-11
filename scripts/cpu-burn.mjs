// 复现偶发失败用：空转占满 CPU，到点自己退出（docs/agents/testing.md）。
// 用法：node scripts/cpu-burn.mjs [线程数，默认等于逻辑核数] [秒数，默认 180]
// 本机几个工作区共用一台机器：一次压几分钟，做完就停，别让别人的测试跟着失败。
import { availableParallelism } from 'node:os';
import { isMainThread, Worker, workerData } from 'node:worker_threads';

if (isMainThread) {
  const threads = Number(process.argv[2] ?? availableParallelism());
  const seconds = Number(process.argv[3] ?? 180);
  const until = Date.now() + seconds * 1000;
  for (let i = 0; i < threads; i += 1) new Worker(new URL(import.meta.url), { workerData: until });
  console.log(`占满 ${threads} 个线程 ${seconds} 秒`);
} else {
  let x = 0;
  while (Date.now() < workerData) for (let i = 0; i < 1e6; i += 1) x += Math.sqrt(i);
  // 用到算出来的值，免得整段空转被当成死代码优化掉
  if (Number.isNaN(x)) process.exitCode = 1;
}
