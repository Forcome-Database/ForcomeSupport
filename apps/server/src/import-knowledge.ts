// 入口：import-knowledge（一次性，上线前在生产执行；开发测试环境也可用）。知识条目批量导入（PRD 14 节「知识准备」，AC-AI-40，
// 合并期待办 20，不用模型）：
//   node dist/import-knowledge.mjs <知识表.xlsx|.csv> [--dry-run]
// 一行一条，列为 层、标题、正文、适用店铺、语言、渠道、适用意图、负责人、有效期；先 --dry-run 只出导入报告、不写库，知识库负责人
// 核对签收后去掉 --dry-run 正式导入：条目直接生效，每条记审计「批量导入」，嵌入由 worker 补。已有的同一条跳过（可重跑）。
// 报告逐行写到标准输出；有报错的行时退出码为 1。命令本身在 import-knowledge-command.ts，这里只组装运行时。
import { eventRegistry } from './jobs';
import { runImportKnowledgeCommand } from './import-knowledge-command';
import { createLogger, loadConfig, lockOrderViolationFor, startRuntime } from './modules/core';

const config = loadConfig();
const logger = createLogger({ level: config.logLevel, name: 'import-knowledge' });

try {
  process.exitCode = await runImportKnowledgeCommand(
    process.argv.slice(2),
    async () => {
      const { runtime, stop } = await startRuntime(config.databaseUrl, {
        role: 'api',
        logger,
        events: eventRegistry,
        lockOrderViolation: lockOrderViolationFor(config.appEnv),
        poolMax: 1,
      });
      return { runtime, stop: () => stop({ graceful: false }) };
    },
    {
      stdout: (text) => process.stdout.write(text),
      stderr: (text) => process.stderr.write(text),
    },
  );
} catch (error) {
  logger.error({ err: error }, '知识条目导入失败');
  process.exitCode = 1;
}
