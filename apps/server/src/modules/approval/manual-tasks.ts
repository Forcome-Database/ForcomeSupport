import {
  addWorkingDays,
  addWorkingHours,
  formatBusinessMoment,
  formatWorkingDeadline,
  type WorkCalendar,
} from '@forcome/calendar';
import {
  MANUAL_TASK_DEADLINES,
  manualTaskDeadlineWords,
  type ActionPlatform,
  type ManualTaskItem,
  type ManualTaskKind,
  type UnifiedAction,
} from '@forcome/contracts';
import { and, asc, count, eq, inArray, isNull, lte, sql } from 'drizzle-orm';
import { storeNamesById } from '../channel';
import {
  storeScopeCondition,
  workCalendarAt,
  type DbExecutor,
  type StoreScope,
  type Tx,
} from '../core';
import { memberNamesById, notifyByRule } from '../org';
import { manualTask, type ManualTaskReconcile } from './schema';

/** 「核对后确认」的对账信息（类型随表定义在 schema.ts，经这里给别的模块） */
export type { ManualTaskReconcile };

/*
 * 人工操作清单的框架（PRD 6.4、R-AP-08，规格 3.9；待办 23）：生成、P15「人工操作清单」页签的列表、到时提醒、审批角标的「待我执行」。
 * 回填、不需要了、差异待确认与「核对后确认」的两个按钮在第 28 张（fill、markNotNeeded、confirmDiscrepancy、rejectDiscrepancy、
 * confirmReconciled）。谁在什么时候生成（接口重试用尽转交、映射到人工操作清单的动作批准后、查件随回复发出、结果不明）由
 * 审批执行（第 24、26 张）与「发出后 · 不需审批」组（第 28 张）调 createManualTask。
 */

/** 生成一张清单要的内容 */
export interface ManualTaskInput {
  readonly kind: ManualTaskKind;
  readonly action: UnifiedAction;
  /** 卡头：动作与金额（「亚马逊退款 MX$889.00」） */
  readonly title: string;
  readonly storeId: string;
  readonly platform: ActionPlatform;
  readonly site?: string | null;
  readonly orderId?: string | null;
  readonly sourceNo?: string | null;
  readonly customer?: string | null;
  readonly approvalId?: string | null;
  readonly approvalItemId?: string | null;
  readonly outboundId?: string | null;
  readonly ticketId?: string | null;
  readonly steps: readonly string[];
  /** 执行人：发起人（查件为发送人） */
  readonly assigneeId: string;
  readonly originalApproverId?: string | null;
  /** 「核对后确认」的对账信息 */
  readonly reconcile?: ManualTaskReconcile | null;
}

/** 截止时刻（R-CL-02）：起算时刻为生成时刻，落在非工作时间时取下一个工作时间开始；用生成时生效的工作时间 */
export async function manualTaskDueAt(
  db: DbExecutor,
  kind: ManualTaskKind,
  from: Date,
): Promise<Date> {
  const calendar = await workCalendarAt(db, from);
  const deadline = MANUAL_TASK_DEADLINES[kind];
  return 'workingHours' in deadline
    ? addWorkingHours(from, deadline.workingHours, calendar)
    : addWorkingDays(from, deadline.workingDays, calendar);
}

/** 卡上时限的写法（R-CL-02，@forcome/calendar 的共用函数）：芯片的剩余或已超时、说明行的时限、生成与截止时刻 */
function timingOf(
  row: { readonly kind: ManualTaskKind; readonly createdAt: Date; readonly dueAt: Date },
  now: Date,
  calendar: WorkCalendar,
): ManualTaskItem['timing'] {
  const text = formatWorkingDeadline(now, row.dueAt, calendar);
  return {
    remaining: text.remaining,
    overdue: text.overdue,
    tone: text.tone,
    limit: manualTaskDeadlineWords(row.kind),
    created: formatBusinessMoment(row.createdAt, now),
    deadline: text.deadline,
  };
}

/** 通知的关联对象：有审批单的指向审批单（打开进 P15），查件指向工单 */
function noticeObject(task: {
  readonly approvalId: string | null;
  readonly ticketId: string | null;
  readonly sourceNo: string | null;
  readonly id: string;
}) {
  if (task.approvalId) {
    return {
      type: 'approval' as const,
      id: task.approvalId,
      label: task.sourceNo ?? '人工操作清单',
    };
  }
  if (task.ticketId) {
    return { type: 'ticket' as const, id: task.ticketId, label: task.sourceNo ?? '人工操作清单' };
  }
  return { type: 'approval' as const, id: task.id, label: 'P15 · 人工操作清单' };
}

/**
 * 生成一张清单（在调用方的事务里）：状态待操作，截止时刻按工作时间算好，通知执行人（11.4「人工操作清单待操作」，站内 + 钉钉）
 */
export async function createManualTask(tx: Tx, input: ManualTaskInput): Promise<string> {
  const dueAt = await manualTaskDueAt(tx.db, input.kind, tx.now);
  const [row] = await tx.db
    .insert(manualTask)
    .values({
      kind: input.kind,
      status: 'open',
      action: input.action,
      title: input.title,
      approvalId: input.approvalId ?? null,
      approvalItemId: input.approvalItemId ?? null,
      outboundId: input.outboundId ?? null,
      ticketId: input.ticketId ?? null,
      sourceNo: input.sourceNo ?? null,
      customer: input.customer ?? null,
      storeId: input.storeId,
      platform: input.platform,
      site: input.site ?? null,
      orderId: input.orderId ?? null,
      steps: [...input.steps],
      assigneeId: input.assigneeId,
      originalApproverId: input.originalApproverId ?? null,
      reconcile: input.reconcile ?? null,
      dueAt,
      createdAt: tx.now,
      updatedAt: tx.now,
    })
    .returning({ id: manualTask.id });
  if (!row) throw new Error('人工操作清单没有写入');
  const body =
    input.kind === 'reconcile'
      ? `${input.title} 结果不明，请到平台后台核对 · ${formatBusinessMoment(dueAt, tx.now)} 截止`
      : `${input.title} · ${manualTaskDeadlineWords(input.kind)}内完成，${formatBusinessMoment(dueAt, tx.now)} 截止`;
  await notifyByRule(
    tx,
    'manual_task',
    { storeId: input.storeId, people: { executor: [input.assigneeId] } },
    {
      title: input.kind === 'reconcile' ? '人工操作清单 · 结果不明请核对' : '人工操作清单待操作',
      body,
      object: noticeObject({
        approvalId: input.approvalId ?? null,
        ticketId: input.ticketId ?? null,
        sourceNo: input.sourceNo ?? null,
        id: row.id,
      }),
    },
  );
  return row.id;
}

/** 还没结束、在人手上的状态：待操作（执行人）、差异待确认（原审批人） */
const ACTIVE = ['open', 'discrepancy'] as const;

/** 截止已过、还没提醒过的清单（approval.time_limits 每轮取，按截止先后） */
export async function overdueManualTaskIds(
  db: DbExecutor,
  now: Date,
  limit: number,
): Promise<string[]> {
  const rows = await db
    .select({ id: manualTask.id })
    .from(manualTask)
    .where(
      and(
        inArray(manualTask.status, [...ACTIVE]),
        lte(manualTask.dueAt, now),
        isNull(manualTask.overdueNotifiedAt),
      ),
    )
    .orderBy(asc(manualTask.dueAt), asc(manualTask.id))
    .limit(limit);
  return rows.map((r) => r.id);
}

/**
 * 到时提醒一张（approval.time_limits 调，规格 1.8「人工操作清单 · 待操作、差异待确认」的兜底）：条件更新置 overdue_notified_at
 * （同一张只提醒一次；已回填、不需要了、已提醒过的条件不中），同一事务发通知——待操作的给执行人（manual_task），
 * 差异待确认的给原审批人（manual_task_discrepancy）。提醒了返回 true
 */
export async function remindOverdueManualTask(tx: Tx, id: string): Promise<boolean> {
  const [row] = await tx.db
    .update(manualTask)
    .set({ overdueNotifiedAt: tx.now, updatedAt: tx.now })
    .where(
      and(
        eq(manualTask.id, id),
        inArray(manualTask.status, [...ACTIVE]),
        lte(manualTask.dueAt, tx.now),
        isNull(manualTask.overdueNotifiedAt),
      ),
    )
    .returning();
  if (!row) return false;
  const object = noticeObject(row);
  if (row.status === 'discrepancy' && row.originalApproverId) {
    await notifyByRule(
      tx,
      'manual_task_discrepancy',
      { storeId: row.storeId, people: { original_approver: [row.originalApproverId] } },
      {
        title: '回填差异待确认已超时',
        body: `${row.title} · ${formatBusinessMoment(row.dueAt, tx.now)} 截止，请尽快确认`,
        object,
      },
    );
  } else {
    await notifyByRule(
      tx,
      'manual_task',
      { storeId: row.storeId, people: { executor: [row.assigneeId] } },
      {
        title: '人工操作清单已超时',
        body: `${row.title} · ${formatBusinessMoment(row.dueAt, tx.now)} 截止，请尽快处理`,
        object,
      },
    );
  }
  return true;
}

/** P15「人工操作清单」页签：指派给我、还没结束的，按截止时刻先后 */
export async function listManualTasks(
  db: DbExecutor,
  assigneeId: string,
  now: Date,
): Promise<ManualTaskItem[]> {
  const rows = await db
    .select()
    .from(manualTask)
    .where(and(eq(manualTask.assigneeId, assigneeId), inArray(manualTask.status, [...ACTIVE])))
    .orderBy(asc(manualTask.dueAt), asc(manualTask.id));
  if (rows.length === 0) return [];
  const calendar = await workCalendarAt(db, now);
  const stores = await storeNamesById(
    db,
    rows.map((r) => r.storeId),
  );
  const members = await memberNamesById(db, [...new Set(rows.map((r) => r.assigneeId))]);
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    status: row.status,
    action: row.action,
    title: row.title,
    sourceNo: row.sourceNo,
    customer: row.customer,
    storeId: row.storeId,
    storeName: stores.get(row.storeId) ?? '',
    platform: row.platform,
    site: row.site,
    orderId: row.orderId,
    steps: row.steps,
    createdAt: row.createdAt.toISOString(),
    dueAt: row.dueAt.toISOString(),
    timing: timingOf(row, now, calendar),
    assigneeId: row.assigneeId,
    assigneeName: members.get(row.assigneeId) ?? '',
    reconcile: row.reconcile
      ? {
          actionLabel: row.reconcile.actionLabel,
          amount: row.reconcile.amount,
          submittedAt: row.reconcile.submittedAt,
          checkedAt: row.reconcile.checkedAt,
          clues: [...row.reconcile.clues],
          detail: row.reconcile.detail,
        }
      : null,
  }));
}

/** 「人工操作清单」页签的数：指派给我、待操作的 */
export async function countOpenManualTasks(db: DbExecutor, assigneeId: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(manualTask)
    .where(and(eq(manualTask.assigneeId, assigneeId), eq(manualTask.status, 'open')));
  return row?.n ?? 0;
}

/**
 * 审批角标里人工操作清单的部分（PRD 4.1「待我执行」、6.4「差异待确认计入原审批人角标」）：指派给我、待操作的，加上
 * 等我确认差异的。店铺按顶栏收窄的范围算
 */
export async function manualTaskBadge(
  db: DbExecutor,
  viewer: { readonly memberId: string; readonly stores: StoreScope },
): Promise<number> {
  const inScope = storeScopeCondition(viewer.stores, manualTask.storeId);
  const [row] = await db
    .select({ n: count() })
    .from(manualTask)
    .where(
      and(
        inScope,
        sql`((${manualTask.status} = 'open' AND ${manualTask.assigneeId} = ${viewer.memberId})
          OR (${manualTask.status} = 'discrepancy' AND ${manualTask.originalApproverId} = ${viewer.memberId}))`,
      ),
    );
  return row?.n ?? 0;
}
