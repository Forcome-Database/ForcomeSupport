import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { OUTPUT_SCHEMAS, PROMPTS } from '../src/modules/ai/prompts';
import type { PromptHashes } from '../src/modules/ai/prompts/registry';

/*
 * 登记新的提示词与输出模式版本（规格 4.4；`pnpm ai:register-prompts`）：把代码里还没登记的版本的内容哈希补进
 * src/modules/ai/prompt-hashes.json。只补新的——已登记的版本内容变了不覆盖，报错退出（已发布的版本只增不改，改动请新增版本号）。
 */

const file = fileURLToPath(new URL('../src/modules/ai/prompt-hashes.json', import.meta.url));
const current: PromptHashes = existsSync(file)
  ? (JSON.parse(readFileSync(file, 'utf8')) as PromptHashes)
  : { prompts: {}, schemas: {} };

const added: string[] = [];
const changed: string[] = [];
const merge = (
  kind: string,
  table: Readonly<Record<string, string>>,
  items: readonly { key: string; hash: string }[],
) => {
  const next: Record<string, string> = { ...table };
  for (const item of items) {
    const registered = table[item.key];
    if (registered === undefined) {
      next[item.key] = item.hash;
      added.push(`${kind} ${item.key}`);
    } else if (registered !== item.hash) {
      changed.push(`${kind} ${item.key}`);
    }
  }
  return Object.fromEntries(Object.entries(next).sort(([a], [b]) => a.localeCompare(b)));
};

const next: PromptHashes = {
  prompts: merge('提示词', current.prompts, PROMPTS),
  schemas: merge('输出模式', current.schemas, OUTPUT_SCHEMAS),
};
if (changed.length > 0) {
  console.error(`已发布的版本内容变了，不能覆盖（改动请新增版本号）：${changed.join('、')}`);
  process.exit(1);
}
writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
console.log(added.length > 0 ? `已登记：${added.join('、')}` : '没有要登记的新版本');
