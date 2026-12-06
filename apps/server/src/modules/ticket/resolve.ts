import {
  markResolvedMessages,
  ticketUndoMessages,
  type MarkResolvedResult,
} from '@forcome/contracts';
import {
  AccessDeniedError,
  lockForUpdate,
  recordAudit,
  transaction,
  UndoConflictError,
  withinUndoWindow,
  type Actor,
  type Runtime,
  type Tx,
} from '../core';
import { IllegalTransitionError } from './lifecycle';
import { ticket } from './schema';
import { applyTransition, latestChangeOf } from './ticket-status';

/*
 * 标记解决与撤销（PRD P01 操作表「标记解决（更多菜单）」、6.1、I23 ①；合并期规格 1.3 留痕迹一类、3.6；合并期待办 14）：
 * - 转人工、等客户、等内部、等外部可用（6.1 mark_resolved 一行）：工单转已解决，7 天无来信自动关闭（到期时刻随迁移写在工单上），
 *   返回给浮层「7 天无来信将于 {时刻} 自动关闭」；别的状态 409（迁移表没有这一行）。
 * - 留痕迹（规格 1.3，第 04 张的机制）：立即生效，ticket.status_changed 等生效满 10 秒由 ticket.time_limits settle 时才发。
 *   10 秒内由标记的人撤销：经迁移表的撤销行回到标记前的状态（自动关闭计时取消）；工单之后又迁移过（客户又来信回到分诊中）、已 settle
 *   的都 409（UndoConflictError，C-1）。
 * - 标记与撤销各记一条审计（前后值为工单状态）。
 */

type MemberActor = Extract<Actor, { kind: 'member' }>;

/** 标记解决与撤销被拒（400 没有可撤销的 · 404 没有这张工单 · 409 当前状态不能标记解决） */
export class MarkResolvedRefusedError extends Error {
  override name = 'MarkResolvedRefusedError';
  readonly status: 400 | 404 | 409;
  constructor(status: 400 | 404 | 409, message: string) {
    super(message);
    this.status = status;
  }
}

/** 要标记的工单（接口经 access.findOwned 按店铺范围取出） */
export interface ResolveTarget {
  readonly id: string;
  readonly number: string;
  readonly storeId: string;
}

async function lockTicket(tx: Tx, target: ResolveTarget) {
  const [row] = await lockForUpdate(tx, 'ticket', ticket, target.id);
  if (!row) throw new MarkResolvedRefusedError(404, '没有这张工单');
  return row;
}

/** 标记解决（见文件头） */
export function markResolved(
  runtime: Runtime,
  actor: MemberActor,
  target: ResolveTarget,
): Promise<MarkResolvedResult> {
  return transaction(runtime, async (tx) => {
    const row = await lockTicket(tx, target);
    let resolved;
    try {
      resolved = await applyTransition(tx, row.id, 'mark_resolved', { actor });
    } catch (error) {
      if (!(error instanceof IllegalTransitionError)) throw error;
      throw new MarkResolvedRefusedError(409, markResolvedMessages.notAllowed(row.status));
    }
    await recordAudit(tx, actor, {
      action: 'ticket.mark_resolved',
      objectType: 'ticket',
      objectId: row.id,
      objectLabel: row.number,
      storeId: row.storeId,
      before: { status: row.status },
      after: { status: resolved.status },
    });
    if (!resolved.statusChangeDueAt) throw new Error(`工单 ${row.number} 已解决却没有自动关闭时刻`);
    return { autoCloseAt: resolved.statusChangeDueAt.toISOString() };
  });
}

/** 撤销标记解决（见文件头）：10 秒内、标记的人；回到标记前的状态 */
export function undoMarkResolved(
  runtime: Runtime,
  actor: MemberActor,
  target: ResolveTarget,
): Promise<void> {
  return transaction(runtime, async (tx) => {
    const row = await lockTicket(tx, target);
    const mark = await latestChangeOf(tx, row.id, 'mark_resolved');
    if (!mark) throw new MarkResolvedRefusedError(400, markResolvedMessages.nothingToUndo);
    if (mark.actorId !== actor.memberId) throw new AccessDeniedError(markResolvedMessages.notYours);
    if (!withinUndoWindow(mark.occurredAt, tx.now)) {
      throw new UndoConflictError(ticketUndoMessages.settled(row.status));
    }
    // 之后又迁移过的（不在已解决了）由写入口抛 UndoConflictError「工单已有新的变化」，已 settle 的抛「已超过撤销时限」
    const undone = await applyTransition(tx, row.id, 'undo_mark_resolved', { actor });
    await recordAudit(tx, actor, {
      action: 'ticket.undo_mark_resolved',
      objectType: 'ticket',
      objectId: row.id,
      objectLabel: row.number,
      storeId: row.storeId,
      before: { status: row.status },
      after: { status: undone.status },
    });
  });
}
