import { defineScan, transaction, type Logger, type Runtime } from '../core';
import { overdueManualTaskIds, remindOverdueManualTask } from './manual-tasks';

/*
 * 每分钟的时限扫描 approval.time_limits（规格 1.4、1.8；待办 23 建：登记、单例——stately 队列，同时最多一个排队、一个在跑）。
 * 本张只接人工操作清单的截止提醒（6.4，1.8「人工操作清单 · 待操作、差异待确认」的兜底）；其余检查项——审批剩 1 小时提醒与
 * 超时标记、处理锁释放、撤回的 settle、执行中的兜底、pending 超上限转结果不明、绑定回复对账、只靠事件推进的四处对账——随
 * 第 25–28、31、34、35、38 张加进来（review-05 S6）。
 */

export const approvalTimeLimitsJob = defineScan('approval.time_limits', '* * * * *');

/** 每轮每项最多处理多少（规格 1.4 approval.time_limits 每轮上限 500） */
export const APPROVAL_SCAN_LIMIT = 500;

/** 按给定的「当前时间」扫一遍（任务处理器传运行时时钟的当前时间），返回各项处理了几个 */
export async function scanApprovalTimeLimits(
  runtime: Runtime,
  now: Date,
  logger: Logger,
): Promise<{ readonly manualTasksReminded: number }> {
  // 事务的「当前时间」（tx.now）就是这次扫描的时间
  const at: Runtime = { ...runtime, clock: { now: () => now } };
  let manualTasksReminded = 0;
  for (const id of await overdueManualTaskIds(runtime.db, now, APPROVAL_SCAN_LIMIT)) {
    if (await transaction(at, (tx) => remindOverdueManualTask(tx, id))) manualTasksReminded += 1;
  }
  if (manualTasksReminded > 0) logger.info({ manualTasksReminded }, '人工操作清单到时提醒已发出');
  return { manualTasksReminded };
}
