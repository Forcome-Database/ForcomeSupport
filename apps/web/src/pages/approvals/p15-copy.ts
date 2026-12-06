import type { ManualTaskItem, UnifiedAction } from '@forcome/contracts';
import type { ApprovalTab } from '@/lib/approvals';

/*
 * P15 审批的文案（原型 Actions、StatesApproval A6；PRD P15）：逐字照原型，p15-copy.test.ts 核对。
 * 原型没画的（人工操作清单页签为空、还没接上的页签那一行、出库单的「结果不明」横幅标题）是拼出来的，待办 23 的 Comments 里写明。
 */

export const PAGE_TITLE = '审批';

/** 页头右侧的说明（原型 p15() 的 note；时限取 P23 的默认值，第 24 张接审批时限时改为取配置） */
export const FILING_NOTE = '含报备的由客服主管审批，时限 4 小时';

/** 默认页签（地址栏不写 tab）的名字 */
export const AWAITING_LABEL = '待我审批';

/** 其余页签的名字（按地址栏的 tab，原型顺序） */
export const TAB_LABELS: Record<NonNullable<ApprovalTab>, string> = {
  submitted: '我发起的',
  manual_tasks: '人工操作清单',
  processed: '已处理',
};

/** 页签名 */
export function tabLabel(tab: ApprovalTab): string {
  return tab ? TAB_LABELS[tab] : AWAITING_LABEL;
}

/** 页签条右侧的处理顺序说明（原型 kbd_tabs()） */
export const ORDER_HINT = '按截止时间排序 · 批准后自动展开下一张';

/**
 * 还没接上的页签里只写一行（同开发占位页的写法，原型没有这个画面）：「待我审批」「我发起的」由待办 24 接上；「已处理」里主管审批档
 * 处理过的单的列表也归 24，A12 的一步确认筛选与事后抽检归 53（协调者 2026-12-05 定）
 */
export function tabNotYet(tab: Exclude<ApprovalTab, 'manual_tasks'>): string {
  return tab === 'processed'
    ? '本页签由待办 24 实现（一步确认与抽检由第 53 张）'
    : '本页签由待办 24 实现';
}

/** 人工操作清单卡（原型 StatesApproval A6 manual_head() 与补充小样 a6_reconcile()） */
export const MANUAL_CARD = {
  /** 时限说明行：「4 个工作小时 · 10:45 生成 · 14:45 截止」 */
  timing: (timing: ManualTaskItem['timing']) =>
    `${timing.limit} · ${timing.created} 生成 · ${timing.deadline}`,
  order: (orderId: string) => `订单 ${orderId}`,
  steps: '操作步骤',
  reconcile: {
    chip: '结果不明 · 请核对',
    /** 横幅标题：退款照原型；建售后出库单是拼的（E-35 只有这两种动作会结果不明待核对） */
    title: (action: UnifiedAction) =>
      action === 'create_outbound'
        ? '这张售后出库单可能已经建好，系统无法确认'
        : '这笔退款可能已经生效，系统无法确认',
    action: '动作',
    amount: '金额',
    submittedAt: '提交时刻',
    checked: '对账',
    /** 「10:04 · 未查到」 */
    checkedValue: (at: string) => `${at} · 未查到`,
    /** 还没对过账（null）时只写「未查到」 */
    notChecked: '未查到',
    steps: '核对步骤',
  },
} as const;

/** 「人工操作清单」页签为空（原型没画：照 A1「待我审批为空」的写法拼） */
export const MANUAL_EMPTY = {
  title: '没有待你操作的人工操作清单',
  description: '接口执行失败或暂无接口的动作会在这里生成清单，并通过通知提醒你。',
} as const;
