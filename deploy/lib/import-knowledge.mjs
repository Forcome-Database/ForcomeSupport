// 「知识条目批量导入」子命令（合并期待办 20，AC-AI-40）：node deploy/deploy.mjs <环境> import-knowledge <知识表> [--dry-run]
// 用当前部署的版本起一次性容器执行 dist/import-knowledge.mjs；表格以只读方式挂进容器的 /import/（同 import-aftersales）。
import path from 'node:path';
import { parseArgs } from 'node:util';

export const IMPORT_KNOWLEDGE_SYNOPSIS = 'import-knowledge <知识表.xlsx|.csv> [--dry-run]';

/**
 * 子命令的参数 → 一次性容器的挂载（docker compose run 的 -v）与容器里的命令。容器里的文件名沿用原名（导入报告写的来源就是它）。
 * @param {string[]} args 子命令后的参数
 * @param {(file: string) => string} resolve 本机路径 → 绝对路径（Docker 挂载要绝对路径）
 * @returns {{ volumes: string[], command: string[] } | { error: string }}
 */
export function importKnowledgeRun(args, resolve) {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      allowPositionals: true,
      options: { 'dry-run': { type: 'boolean', default: false } },
    });
  } catch (error) {
    return { error: `${error.message}\n用法：${IMPORT_KNOWLEDGE_SYNOPSIS}` };
  }
  const [sheet, ...rest] = parsed.positionals;
  if (!sheet || rest.length > 0) return { error: `用法：${IMPORT_KNOWLEDGE_SYNOPSIS}` };
  const inContainer = `/import/${path.basename(sheet)}`;
  const command = ['node', 'dist/import-knowledge.mjs', inContainer];
  if (parsed.values['dry-run']) command.push('--dry-run');
  return { volumes: [`${resolve(sheet)}:${inContainer}:ro`], command };
}
