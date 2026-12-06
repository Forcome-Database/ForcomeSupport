import { z } from 'zod';

/** P15 的页签（原型 Actions：待我审批 · 我发起的 · 人工操作清单 · 已处理）；默认的「待我审批」不写进地址栏 */
export const approvalTabs = ['submitted', 'manual_tasks', 'processed'] as const;

/**
 * P15 审批（`/approvals`，页面由第 23、24 张实现）地址栏里的条件，第 59 张先定通知落点要用的几项：
 * - tab：页签；
 * - approval：打开即展开这张审批单（审批单类通知，页面按它所在的页签打开）；
 * - task：「人工操作清单」页签里选中这一项（人工操作清单类通知，第 28 张）；
 * - kind=one_step：「已处理」里选中「一步确认」（只有一步确认那一半的「今日待抽检」，PRD 11.4，第 53 张）。
 * 写错的条件丢掉
 */
export const approvalsSearchSchema = z.object({
  tab: z.enum(approvalTabs).optional().catch(undefined),
  approval: z.string().min(1).optional().catch(undefined),
  task: z.string().min(1).optional().catch(undefined),
  kind: z.literal('one_step').optional().catch(undefined),
});
export type ApprovalsSearch = z.infer<typeof approvalsSearchSchema>;
