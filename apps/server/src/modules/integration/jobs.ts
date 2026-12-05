import { definePeriodicJob, handleJob, type AnyJobHandler } from '../core';
import { purgeCallRecords } from './call-records';

/**
 * 调用记录清理（规格 3.2、1.4 周期任务表；合并期第 7 片）：每天 03:30 删 90 天前的，每批 5,000 行。长任务（正常最长 1 小时），
 * 按当前状态算、不按业务日期，错过一次下一次接着删
 */
export const purgeCallRecordsJob = definePeriodicJob('integration.purge_call_records', {
  cron: '30 3 * * *',
  expireInSeconds: 3600,
});

/** integration 的后台任务处理器（由 apps/server/src/jobs.ts 汇总） */
export function createIntegrationJobHandlers(): AnyJobHandler[] {
  return [
    handleJob(purgeCallRecordsJob, async (_payload, { runtime, logger, signal }) => {
      const purged = await purgeCallRecords(runtime, runtime.clock.now(), { signal });
      logger.info({ purged }, '已清理 90 天前的调用记录');
    }),
  ];
}
