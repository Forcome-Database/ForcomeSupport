import {
  actionPlatforms,
  manualTaskKinds,
  manualTaskStatuses,
  unifiedActions,
} from '@forcome/contracts';
import { sql } from 'drizzle-orm';
import { check, index, integer, jsonb, pgSchema, text, uuid } from 'drizzle-orm/pg-core';
import { primaryId, timestamptz } from '../core';

/** approval 模块的数据库 schema（一个模块一个 schema，ADR 0006）；表随各期待办加入 */
export const approvalSchema = pgSchema('approval');

/** 「核对后确认」清单带的对账信息（A6 补充小样：提交时刻、对账时刻与线索） */
export interface ManualTaskReconcile {
  readonly attemptId: string;
  /** 卡上四格的「动作」与「金额」（「Shopify 部分退款」「$64.00」） */
  readonly actionLabel: string;
  readonly amount: string | null;
  readonly submittedAt: string;
  readonly checkedAt: string | null;
  readonly clues: readonly string[];
  /** 横幅正文：经哪个接口提交、为什么系统确认不了 */
  readonly detail: string;
}

/**
 * 人工操作清单（PRD 6.4、11.1 ManualTask，规格 3.9「approval.manual_task」；待办 23 建框架，回填与核对在第 28 张）：
 * 四种类型——接口重试用尽转交（fallback）、映射到人工操作清单的动作批准后生成（unmapped）、查件（tracking，回复发出时生成给发送人）、
 * 结果不明待核对（reconcile，「核对后确认」）。截止时刻按生成时生效的工作时间算（4 个工作小时，查件 1 个工作日，R-CL-02），
 * 落在行上，改了工作时间不重算。到时由 approval.time_limits 提醒一次（overdue_notified_at）。
 * 来源审批单与审批项（第 24 张建表）、发信记录先只存 id 不加外键；卡头要的单号、客户、动作与金额由生成方写进来
 */
export const manualTask = approvalSchema.table(
  'manual_task',
  {
    id: primaryId(),
    kind: text('kind', { enum: manualTaskKinds }).notNull(),
    status: text('status', { enum: manualTaskStatuses }).notNull(),
    action: text('action', { enum: unifiedActions }).notNull(),
    /** 卡头：动作与金额（「亚马逊退款 MX$889.00」） */
    title: text('title').notNull(),
    /** 来源审批单与审批项（查件为空） */
    approvalId: uuid('approval_id'),
    approvalItemId: uuid('approval_item_id'),
    /** 查件：绑定的那封回复（发信记录） */
    outboundId: uuid('outbound_id'),
    ticketId: uuid('ticket_id'),
    /** 卡头的单号：审批单号（AP-…），查件为工单号 */
    sourceNo: text('source_no'),
    customer: text('customer'),
    storeId: uuid('store_id').notNull(),
    platform: text('platform', { enum: actionPlatforms }).notNull(),
    site: text('site'),
    /** 平台订单号 */
    orderId: text('order_id'),
    /** 操作步骤（左侧勾选） */
    steps: jsonb('steps').$type<string[]>().notNull(),
    /** 执行人：发起人（查件为发送人） */
    assigneeId: uuid('assignee_id').notNull(),
    /** 原审批人：回填差异待确认交他确认（一步确认的单为该店铺主管审批档的审批人，R-AP-08） */
    originalApproverId: uuid('original_approver_id'),
    /** 「核对后确认」：对账信息 */
    reconcile: jsonb('reconcile').$type<ManualTaskReconcile>(),
    /** 回填（第 28 张）：外部单号、金额、截图、差异说明、不需要了的原因 */
    externalRef: text('external_ref'),
    filledAmount: text('filled_amount'),
    filledCurrency: text('filled_currency'),
    screenshots: jsonb('screenshots').$type<string[]>(),
    discrepancyNote: text('discrepancy_note'),
    notNeededReason: text('not_needed_reason'),
    filledBy: uuid('filled_by'),
    filledAt: timestamptz('filled_at'),
    dueAt: timestamptz('due_at').notNull(),
    /** 到时提醒过的时刻（approval.time_limits 只提醒一次） */
    overdueNotifiedAt: timestamptz('overdue_notified_at'),
    version: integer('version').notNull().default(1),
    createdAt: timestamptz('created_at').notNull(),
    updatedAt: timestamptz('updated_at').notNull(),
  },
  (t) => [
    check(
      'manual_task_kind_check',
      sql`${t.kind} IN ('fallback', 'unmapped', 'tracking', 'reconcile')`,
    ),
    check(
      'manual_task_status_check',
      sql`${t.status} IN ('open', 'filled', 'not_needed', 'discrepancy')`,
    ),
    check('manual_task_platform_check', sql`${t.platform} IN ('amazon', 'shopify')`),
    // P15「人工操作清单」页签与角标：执行人的没结束的
    index('manual_task_assignee_idx')
      .on(t.assigneeId, t.dueAt)
      .where(sql`${t.status} IN ('open', 'discrepancy')`),
    // 到时提醒的扫描
    index('manual_task_due_idx')
      .on(t.dueAt)
      .where(sql`${t.status} IN ('open', 'discrepancy') AND ${t.overdueNotifiedAt} IS NULL`),
    index('manual_task_approval_item_idx').on(t.approvalItemId),
  ],
);
