import { handleJob, type AnyJobHandler } from '../core';
import { approvalTimeLimitsJob, scanApprovalTimeLimits } from './time-limits';

/** approval 的后台任务处理器（由 apps/server/src/jobs.ts 汇总） */
export function createApprovalJobHandlers(): AnyJobHandler[] {
  return [
    handleJob(approvalTimeLimitsJob, async (_payload, { runtime, logger }) => {
      await scanApprovalTimeLimits(runtime, runtime.clock.now(), logger);
    }),
  ];
}
