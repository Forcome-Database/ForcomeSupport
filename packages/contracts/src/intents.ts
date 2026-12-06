import { z } from 'zod';

/*
 * 意图与流程键（PRD 7.3 意图表，规格 7.3、4.4「进展回复」规-07；合并期待办 13，协调者 2026-12-05 定键名）：
 * - 12 个意图的键与中文名放在同一个常量里（键 → 中文名），顺序照 PRD 7.3 表；中文名逐字取自 PRD，intents.test.ts 读 PRD 核对。
 * - 键一旦落库（ticket_message.intent、意图流程、发送配置、回归样例……）不改名；改中文名只改这里的标签。
 * - 流程键 = 12 个意图 + progress_reply（P19 第 13 行「进展回复」：K24 进展回复模板就是它的处理说明，有自己的回归样例与放开条件）。
 * 第 18 张分诊（③a 的主次意图取值）、第 20 张知识过滤直接用。
 */

/** 12 个意图：键 → 中文名（PRD 7.3 表的「意图」列，顺序同表） */
export const intentLabels = {
  product_inquiry: '产品咨询',
  purchase_inquiry: '购买咨询',
  wholesale_partnership: '批发与合作',
  order_status: '订单查询',
  not_received: '未收到与异常',
  order_change: '修改订单',
  arrival_issue: '到货问题',
  product_issue: '产品故障与使用问题',
  return_refund: '退货与退款',
  warranty_parts: '保修与配件购买',
  invoice_receipt: '发票与收据',
  review_feedback: '评价与反馈',
} as const;

export type Intent = keyof typeof intentLabels;

/** 意图的键，顺序同 PRD 7.3 表 */
export const intents = Object.keys(intentLabels) as [Intent, ...Intent[]];
export const intentSchema = z.enum(intents);

/** 流程键：12 个意图 + 进展回复（P19 意图流程、发送配置、回归样例按它分） */
export const flowLabels = { ...intentLabels, progress_reply: '进展回复' } as const;

export type FlowKey = keyof typeof flowLabels;

export const flowKeys = Object.keys(flowLabels) as [FlowKey, ...FlowKey[]];
export const flowKeySchema = z.enum(flowKeys);
