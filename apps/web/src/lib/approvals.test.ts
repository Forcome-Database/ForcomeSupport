import { describe, expect, it } from 'vitest';
import { approvalsSearchSchema } from '@/pages/approvals/approvals-search';
import { activeApprovalTab, visibleApprovalTabs } from './approvals';

describe('P15 的页签（PRD 4.1、A8；地址栏的键照第 59 张的 approvals-search.ts）', () => {
  it('能审批的四个页签都有（默认「待我审批」不写 tab），坐席只有「我发起的」「人工操作清单」', () => {
    const all = [undefined, 'submitted', 'manual_tasks', 'processed'];
    expect(visibleApprovalTabs({ roles: ['supervisor'] })).toEqual(all);
    expect(visibleApprovalTabs({ roles: ['aftersales_owner'] })).toEqual(all);
    expect(visibleApprovalTabs({ roles: ['agent'] })).toEqual(['submitted', 'manual_tasks']);
  });

  it('选中的页签：地址里给了且看得到的，否则第一个；不认识的值按没给处理', () => {
    const supervisor = visibleApprovalTabs({ roles: ['supervisor'] });
    expect(activeApprovalTab(supervisor, undefined)).toBeUndefined();
    expect(activeApprovalTab(supervisor, 'processed')).toBe('processed');
    const agent = visibleApprovalTabs({ roles: ['agent'] });
    expect(activeApprovalTab(agent, 'manual_tasks')).toBe('manual_tasks');
    expect(activeApprovalTab(agent, 'processed')).toBe('submitted');
    expect(activeApprovalTab(agent, undefined)).toBe('submitted');
    expect(approvalsSearchSchema.parse({ tab: 'manual' })).toEqual({ tab: undefined });
    expect(approvalsSearchSchema.parse({ tab: 'manual_tasks', task: 'T-1' })).toEqual({
      tab: 'manual_tasks',
      task: 'T-1',
    });
  });
});
