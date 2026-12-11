import { parseArgs } from 'node:util';
import { HistoryImportError, readHistorySheet } from './modules/aftersales';
import { listScopeStores } from './modules/channel';
import {
  formatKnowledgeImportReport,
  importKnowledge,
  KnowledgeImportError,
} from './modules/knowledge';
import type { ImportCommandOutput, OpenRuntime } from './import-aftersales-command';

/*
 * 知识条目批量导入命令（部署子命令 import-knowledge，合并期待办 20，AC-AI-40）：读参数与表格，连库导入或试运行，把导入报告写到
 * 标准输出。入口 import-knowledge.ts 只组装运行时，测试用测试库调用同一个函数。表格的读法与 import-aftersales 共用（.xlsx 或
 * UTF-8 的 .csv，第 1 行是表头），逐行的校验与写入在 knowledge 的 import.ts。
 */

export const IMPORT_KNOWLEDGE_USAGE = '用法：import-knowledge <知识表.xlsx|.csv> [--dry-run]';

/**
 * 执行一次导入命令，返回退出码：全部导入或跳过为 0；有报错的行（其余行照常导入）、或参数、表头、文件有问题（一行也不导入）为 1。
 * 别的错误（例如连不上库）照常抛出
 */
export async function runImportKnowledgeCommand(
  argv: readonly string[],
  open: OpenRuntime,
  output: ImportCommandOutput,
): Promise<number> {
  try {
    let args;
    try {
      args = parseArgs({
        args: [...argv],
        allowPositionals: true,
        options: { 'dry-run': { type: 'boolean', default: false } },
      });
    } catch (error) {
      throw new KnowledgeImportError(`${(error as Error).message}\n${IMPORT_KNOWLEDGE_USAGE}`);
    }
    const [file, ...rest] = args.positionals;
    if (!file || rest.length > 0) throw new KnowledgeImportError(IMPORT_KNOWLEDGE_USAGE);
    const sheet = await readHistorySheet(file, { headerRow: 1 });

    const { runtime, stop } = await open();
    try {
      const report = await importKnowledge(
        runtime,
        sheet,
        { stores: await listScopeStores(runtime.db) },
        { dryRun: args.values['dry-run'] },
      );
      output.stdout(`${formatKnowledgeImportReport(report)}\n`);
      return report.rows.every((row) => row.outcome !== 'failed') ? 0 : 1;
    } finally {
      await stop();
    }
  } catch (error) {
    if (!(error instanceof KnowledgeImportError) && !(error instanceof HistoryImportError)) {
      throw error;
    }
    output.stderr(`${error.message}\n`);
    return 1;
  }
}
