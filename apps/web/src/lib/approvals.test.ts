import { describe, expect, it } from 'vitest';
import { activeApprovalTab, approvalsSearchSchema, visibleApprovalTabs } from './approvals';

describe('P15 的页签（PRD 4.1、A8）', () => {
  it('能审批的四个页签都有，坐席只有「我发起的」「人工操作清单」', () => {
    expect(visibleApprovalTabs({ roles: ['supervisor'] })).toEqual([
      'awaiting',
      'mine',
      'manual',
      'done',
    ]);
    expect(visibleApprovalTabs({ roles: ['aftersales_owner'] })).toEqual([
      'awaiting',
      'mine',
      'manual',
      'done',
    ]);
    expect(visibleApprovalTabs({ roles: ['agent'] })).toEqual(['mine', 'manual']);
  });

  it('选中的页签：地址里给了且看得到的，否则第一个；不认识的值按没给处理', () => {
    const agent = visibleApprovalTabs({ roles: ['agent'] });
    expect(activeApprovalTab(agent, 'manual')).toBe('manual');
    expect(activeApprovalTab(agent, 'awaiting')).toBe('mine');
    expect(activeApprovalTab(agent, undefined)).toBe('mine');
    expect(approvalsSearchSchema.parse({ tab: 'nope' })).toEqual({ tab: undefined });
    expect(approvalsSearchSchema.parse({ tab: 'manual' })).toEqual({ tab: 'manual' });
  });
});
