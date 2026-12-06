import { definePeriodicJob, handleJob, type AnyJobHandler } from '../core';
import { feedsPollJob, jijiaPollJob, pollFeeds, pollJijia } from './action-polls';
import type { ActionStoreSource } from './actions';
import { purgeCallRecords } from './call-records';
import type { IntegrationClients } from './clients';

/**
 * 调用记录清理（规格 3.2、1.4 周期任务表；合并期第 7 片）：每天 03:30 删 90 天前的，每批 5,000 行。长任务（正常最长 1 小时），
 * 按当前状态算、不按业务日期，错过一次下一次接着删
 */
export const purgeCallRecordsJob = definePeriodicJob('integration.purge_call_records', {
  cron: '30 3 * * *',
  expireInSeconds: 3600,
});

/**
 * integration 的后台任务处理器（由 apps/server/src/jobs.ts 汇总）：外部客户端由组装根给（测试里是 Fake），
 * 店铺（Feeds 是店铺级客户端）来自 channel 的店铺配置（integration 不依赖 channel）
 */
export function createIntegrationJobHandlers(deps: {
  readonly clients: IntegrationClients;
  readonly stores: ActionStoreSource;
}): AnyJobHandler[] {
  return [
    // 积加补单的回执与积加的连接状态（每 5 分钟，待办 23）
    handleJob(jijiaPollJob, async (_payload, { runtime, logger }) => {
      const result = await pollJijia(runtime, deps.clients, logger);
      if (result.settled > 0) logger.info(result, '积加补单回执已补写');
    }),
    // SP-API Feeds 的处理报告（每 5 分钟，待办 23）
    handleJob(feedsPollJob, async (_payload, { runtime, logger }) => {
      const result = await pollFeeds(runtime, deps.clients, deps.stores, logger);
      if (result.settled > 0) logger.info(result, 'Feeds 回执已补写');
    }),
    handleJob(purgeCallRecordsJob, async (_payload, { runtime, logger, signal }) => {
      const purged = await purgeCallRecords(runtime, runtime.clock.now(), { signal });
      logger.info({ purged }, '已清理 90 天前的调用记录');
    }),
  ];
}
