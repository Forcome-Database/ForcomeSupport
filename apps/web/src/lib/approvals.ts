import { can, type CurrentMember } from '@forcome/contracts';
import { queryOptions } from '@tanstack/react-query';
import { z } from 'zod';
import { api } from './api';
import { isBackgroundFetch } from './background-fetch';

/*
 * P15 审批（原型 Actions；PRD P15、4.1）的页签与查询。待办 23 搭页面骨架、接上「人工操作清单」页签；
 * 「待我审批」「我发起的」由待办 24 接上，「已处理」里的一步确认与事后抽检由待办 53 接上。
 */

/** 页签（原型顺序）：待我审批、我发起的、人工操作清单、已处理 */
export const approvalTabs = ['awaiting', 'mine', 'manual', 'done'] as const;
export type ApprovalTab = (typeof approvalTabs)[number];

/** 地址参数：tab 选中的页签（站内通知「人工操作清单待操作」带 manual 进来）；不认识的值按没给处理 */
export const approvalsSearchSchema = z.object({
  tab: z.enum(approvalTabs).optional().catch(undefined),
});
export type ApprovalsSearch = z.infer<typeof approvalsSearchSchema>;

/**
 * 这位成员看得到的页签（PRD 4.1、A8）：能审批的（客服主管、售后负责人）四个都有，默认「待我审批」；
 * 坐席只有「我发起的」「人工操作清单」，默认「我发起的」
 */
export function visibleApprovalTabs(member: Pick<CurrentMember, 'roles'>): readonly ApprovalTab[] {
  const approver =
    can(member.roles, 'approval.approve_filing') || can(member.roles, 'approval.approve_actions');
  return approver ? approvalTabs : ['mine', 'manual'];
}

/** 选中的页签：地址里给了、且这位成员看得到的；否则是第一个 */
export function activeApprovalTab(
  tabs: readonly ApprovalTab[],
  requested: ApprovalTab | undefined,
): ApprovalTab {
  return requested && tabs.includes(requested) ? requested : (tabs[0] ?? 'manual');
}

/** P15 的查询；整组失效（回填等写操作由第 28 张接上） */
export const APPROVALS_QUERY_KEY = ['approvals'] as const;

/** 页签上的数 */
export const approvalTabCountsQuery = queryOptions({
  queryKey: [...APPROVALS_QUERY_KEY, 'tabs'],
  queryFn: ({ queryKey }) => api.approvalTabs({ background: isBackgroundFetch(queryKey) }),
});

/** 「人工操作清单」页签：指派给我、还没结束的 */
export const manualTasksQuery = queryOptions({
  queryKey: [...APPROVALS_QUERY_KEY, 'manual-tasks'],
  queryFn: ({ queryKey }) => api.manualTasks({ background: isBackgroundFetch(queryKey) }),
});
