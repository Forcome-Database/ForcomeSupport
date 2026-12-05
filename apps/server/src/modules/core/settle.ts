import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import { toMilliseconds, UNDO_GRACE, type Duration } from './clock';

/*
 * 留痕迹操作的 settle（规格 1.3「撤销窗口的两种做法」留痕迹一类、5.3 竞争表、1.8「留痕迹操作 · 已生效未 settle」；ADR 0008 第四批修订、
 * 「第 3 片落地」修订，合并期待办 04）：
 * - 服务端立即生效（改状态、写状态变更记录与审计，界面即时可见），对象记生效时刻、settled_at 留空；
 * - 撤销在生效后 SETTLE_AFTER（5 秒窗口 + 5 秒宽限）内都接受：补偿迁移的条件更新带 settled_at IS NULL，影响 0 行返回 409（UndoConflictError）；
 * - 对外的后续（给其他模块的事件、通知）不在迁移的事务里发：各模块每分钟的 time_limits 取「生效已过 SETTLE_AFTER、settled_at 为空」的，
 *   条件更新置 settled_at，同一事务里 tx.publish、排通知；撤销了的整组不发。对外后续因此晚 10 秒到 1 分多钟。
 * 撤销接受到「恰好 10 秒」、settle 只取「超过 10 秒」：同一个时钟下两边碰不上；多个进程时钟有偏差时由 settled_at 的条件更新保证只有一方生效。
 */

/** 可逆操作的撤销窗口（G5：5 秒撤销浮层），各模块的撤销按钮都按它倒计时 */
export const UNDO_WINDOW: Duration = { seconds: 5 };

/** 生效后多久之内接受撤销、过了多久才 settle：撤销窗口 + 服务端多留的网络时间（UNDO_GRACE） */
export const SETTLE_AFTER: Duration = {
  milliseconds: toMilliseconds(UNDO_WINDOW) + toMilliseconds(UNDO_GRACE),
};

/** 撤销还接受吗：生效之后不超过 SETTLE_AFTER（恰好在边界上仍接受） */
export function withinUndoWindow(effectiveAt: Date, now: Date): boolean {
  return now.getTime() - effectiveAt.getTime() <= toMilliseconds(SETTLE_AFTER);
}

/** 该 settle 了吗（与 settleDueCondition 同一条规则的 TS 写法）：生效之后超过 SETTLE_AFTER */
export function isSettleDue(effectiveAt: Date, now: Date): boolean {
  return now.getTime() - effectiveAt.getTime() > toMilliseconds(SETTLE_AFTER);
}

/** settle 扫描取候选的 SQL 片段：生效时刻早于「扫描时刻 − SETTLE_AFTER」；now 传扫描时刻（$now），不用数据库的 now() */
export function settleDueCondition(effectiveAt: SQLWrapper, now: Date): SQL {
  const cutoff = new Date(now.getTime() - toMilliseconds(SETTLE_AFTER));
  return sql`${effectiveAt} < ${cutoff.toISOString()}::timestamptz`;
}

/**
 * 留痕迹的操作撤销不了（接口统一返回 409 undo_conflict）：已 settle（对外的后续已发出），或对象之后又有了新的变化（补偿迁移从操作的
 * 目标状态出发，对象已不在那里，规格 1.3 C-1）。message 是可以直接显示的中文说明
 */
export class UndoConflictError extends Error {
  override name = 'UndoConflictError';
}
