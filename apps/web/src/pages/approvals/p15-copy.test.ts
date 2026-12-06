import { readFileSync } from 'node:fs';
import { manualTaskStatusLabels } from '@forcome/contracts';
import { describe, expect, it } from 'vitest';
import { pages } from '@/lib/pages';
import { approvalTabs } from './approvals-search';
import { FILING_NOTE, MANUAL_CARD, ORDER_HINT, PAGE_TITLE, tabLabel, tabNotYet } from './p15-copy';

/* P15 的文案与原型画板 Actions、StatesApproval（A6、A8）逐字一致（CLAUDE.md「文案逐字照原型」） */

const read = (name: string) =>
  readFileSync(new URL(`../../../../../design/${name}.dc.html`, import.meta.url), 'utf8');
const ACTIONS = read('Actions');
const STATES_APPROVAL = read('StatesApproval');
/** 四个页签名，原型顺序（默认的「待我审批」地址栏不写 tab） */
const LABELS = ([undefined, ...approvalTabs] as const).map(tabLabel);

function expectIn(html: string, board: string, text: string) {
  expect(text, '要核对的文案为空').toBeTruthy();
  expect(html.includes(`>${text}<`), `${board} 里没有「${text}」`).toBe(true);
}

describe('P15 页头与页签条（原型 Actions）', () => {
  it('标题、右侧说明、四个页签与页签条右侧的处理顺序', () => {
    expectIn(ACTIONS, 'Actions', PAGE_TITLE);
    expectIn(ACTIONS, 'Actions', pages.approvals.label);
    expectIn(ACTIONS, 'Actions', FILING_NOTE);
    expectIn(ACTIONS, 'Actions', ORDER_HINT);
    // 页签名后紧跟计数块或页签结束（原型 tabs()：「待我审批<div …>4</div>」）
    for (const label of LABELS) {
      expect(ACTIONS, `Actions 里没有页签「${label}」`).toMatch(
        new RegExp(`white-space: nowrap;">${label}<`),
      );
    }
  });

  it('页签顺序照原型：待我审批、我发起的、人工操作清单、已处理；坐席（A8）只有我发起的、人工操作清单', () => {
    const order = LABELS;
    const at = order.map((label) => ACTIONS.indexOf(`nowrap;">${label}<`));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(STATES_APPROVAL).toMatch(/nowrap;">我发起的<div[^>]*>2<\/div>/);
  });

  it('还没接上的页签那一行沿用开发占位页的写法（原型没有这个画面）', () => {
    expect([tabNotYet(undefined), tabNotYet('submitted'), tabNotYet('processed')]).toEqual([
      '本页签由待办 24 实现',
      '本页签由待办 24 实现',
      '本页签由待办 24 实现（一步确认与抽检由第 53 张）',
    ]);
  });
});

describe('人工操作清单卡（原型 StatesApproval A6 与补充小样「核对后确认」）', () => {
  it('状态、时限说明行、订单、操作步骤', () => {
    expectIn(STATES_APPROVAL, 'StatesApproval', manualTaskStatusLabels.open);
    expectIn(
      STATES_APPROVAL,
      'StatesApproval',
      MANUAL_CARD.timing({
        remaining: '剩 4 个工作小时',
        overdue: false,
        tone: 'normal',
        limit: '4 个工作小时',
        created: '10:45',
        deadline: '14:45 截止',
      }),
    );
    expectIn(STATES_APPROVAL, 'StatesApproval', MANUAL_CARD.order('302-8811234-9901122'));
    expectIn(STATES_APPROVAL, 'StatesApproval', MANUAL_CARD.steps);
    // 订正后的 A6：剩余写法照 R-CL-02，着色同审批单卡（> 1 个工作小时灰）
    expect(STATES_APPROVAL).toContain('剩 4 个工作小时');
    expect(STATES_APPROVAL).not.toContain('3h 44m');
    expect(STATES_APPROVAL).not.toContain('3h 45m');
  });

  it('「核对后确认」：芯片、横幅标题、四格标签、对账写法与核对步骤', () => {
    const r = MANUAL_CARD.reconcile;
    expect(STATES_APPROVAL).toContain(`${r.chip}</div>`);
    expectIn(STATES_APPROVAL, 'StatesApproval', r.title('refund'));
    for (const label of [r.action, r.amount, r.submittedAt, r.checked, r.steps]) {
      expectIn(STATES_APPROVAL, 'StatesApproval', label);
    }
    expectIn(STATES_APPROVAL, 'StatesApproval', r.checkedValue('10:04'));
  });
});
