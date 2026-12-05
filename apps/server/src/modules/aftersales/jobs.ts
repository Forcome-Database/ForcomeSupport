import { handleJob, subscribe, type AnyJobHandler } from '../core';
import { memberDisabledEvent } from '../org';
import { queueOwnedCases } from './reassign';
import { aftersalesTimeLimitsJob, scanAftersalesTimeLimits } from './time-limits';

/** 订阅 org「成员已停用」：进入改派队列（队列 aftersales.on_member_disabled） */
export const onMemberDisabled = subscribe(memberDisabledEvent, 'aftersales');

/**
 * aftersales 的后台任务处理器（由 apps/server/src/jobs.ts 汇总）：
 * - org「成员已停用」→ 钉钉离职的，他负责、还没改派的进行中售后单进入改派队列，按店铺通知客服主管（AC-ST-05，待办 23）
 * - aftersales.time_limits（每分钟）→ 设为已完成的 settle（规格 1.3，合并期待办 04）
 */
export function createAftersalesJobHandlers(): AnyJobHandler[] {
  return [
    handleJob(onMemberDisabled, (payload, { runtime, logger }) =>
      queueOwnedCases(runtime, payload, logger),
    ),
    handleJob(aftersalesTimeLimitsJob, async (_payload, { runtime, logger }) => {
      await scanAftersalesTimeLimits(runtime, runtime.clock.now(), logger);
    }),
  ];
}
