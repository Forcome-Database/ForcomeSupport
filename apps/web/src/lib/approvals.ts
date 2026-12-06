import { can, type CurrentMember } from '@forcome/contracts';
import { queryOptions } from '@tanstack/react-query';
import { approvalTabs, type ApprovalsSearch } from '@/pages/approvals/approvals-search';
import { api } from './api';
import { isBackgroundFetch } from './background-fetch';

/*
 * P15 审批（原型 Actions；PRD P15、4.1）的页签与查询。待办 23 搭页面骨架、接上「人工操作清单」页签；
 * 「待我审批」「我发起的」与「已处理」里主管审批档处理过的单由待办 24 接上，「已处理」里的一步确认与事后抽检由待办 53 接上。
 */

/**
 * P15 的页签（原型顺序：待我审批 · 我发起的 · 人工操作清单 · 已处理）。地址栏的键只有一套：approvals-search.ts 的 tab
 * （第 59 张定：submitted、manual_tasks、processed）；默认的「待我审批」不写进地址栏，这里记作 undefined
 */
export type ApprovalTab = ApprovalsSearch['tab'];

/**
 * 这位成员看得到的页签（PRD 4.1、A8）：能审批的（客服主管、售后负责人）四个都有，默认「待我审批」；
 * 坐席只有「我发起的」「人工操作清单」，默认「我发起的」
 */
export function visibleApprovalTabs(member: Pick<CurrentMember, 'roles'>): readonly ApprovalTab[] {
  const approver =
    can(member.roles, 'approval.approve_filing') || can(member.roles, 'approval.approve_actions');
  return approver ? [undefined, ...approvalTabs] : ['submitted', 'manual_tasks'];
}

/**
 * 选中的页签：地址里给了、且这位成员看得到的；否则是第一个（地址里没写 tab 的，能审批的落在「待我审批」，坐席落在「我发起的」。
 * 通知落点带 approval 进来时按此落在默认页签，展开那张由第 24 张接上；带 kind=one_step 时同带 tab=processed）
 */
export function activeApprovalTab(
  tabs: readonly ApprovalTab[],
  requested: ApprovalTab,
): ApprovalTab {
  return tabs.includes(requested) ? requested : tabs[0];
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
