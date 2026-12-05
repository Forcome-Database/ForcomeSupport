import { definePeriodicJob, handleJob, type AnyJobHandler } from '../core';
import { purgeCallRecords } from './call-records';
import { modelAvailabilityWatchJob, watchModelAvailability } from './model-availability';
import { purgeModelCallBodies } from './model-gateway';

/**
 * 调用记录清理（规格 3.2、1.4 周期任务表；合并期第 7 片）：每天 03:30 删 90 天前的外部调用记录与 30 天前的模型调用正文（第 6 片，规格 1.6；
 * 模型调用的元数据长期保留），每批 5,000 行。长任务（正常最长 1 小时），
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
      const now = runtime.clock.now();
      const purged = await purgeCallRecords(runtime, now, { signal });
      const bodies = await purgeModelCallBodies(runtime, now, { signal });
      logger.info({ purged, bodies }, '已清理 90 天前的调用记录与 30 天前的模型调用正文');
    }),
    // AI 起草的可用（第 6 片）：主备都不可用满 10 分钟、恢复时发 integration.model_availability_changed
    handleJob(modelAvailabilityWatchJob, async (_payload, { runtime, logger }) => {
      const change = await watchModelAvailability(runtime);
      if (change) logger.warn({ change }, 'AI 起草的可用变了');
    }),
  ];
}
