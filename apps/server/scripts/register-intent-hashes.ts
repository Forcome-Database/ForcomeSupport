import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { computeIntentHashes, intentHashesJson } from '../src/modules/ai/intent-hashes';

/*
 * 重算意图的哈希（规格 4.4、M-10；`pnpm ai:intent-hashes`）：按代码里的结构化部分与流水线用到的提示词、输出模式，写
 * src/modules/ai/intent-hashes.json。改了意图的结构化部分、初稿、提示词版本后跑一次，连同代码提交；intent-hashes.test.ts 核对两者一致。
 */

const file = fileURLToPath(new URL('../src/modules/ai/intent-hashes.json', import.meta.url));
const hashes = computeIntentHashes();
writeFileSync(file, intentHashesJson(hashes));
console.log(`已写 ${Object.keys(hashes.intents).length} 个意图的哈希`);
