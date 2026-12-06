import {
  EDIT_LOCK_IDLE_MS,
  editLockMessages,
  isOpenStatus,
  type EditLock,
} from '@forcome/contracts';
import { and, eq, gt, lte, sql } from 'drizzle-orm';
import { memberNamesById } from '../org';
import { lockForUpdate, recordAudit, type Actor, type DbExecutor, type Tx } from '../core';
import { ticketsChanged } from './changes';
import { editLock, ticket } from './schema';

/*
 * 编辑锁（R-TK-06、E-12，规格 3.6 `ticket`「编辑锁」，合并期待办 10；ADR 0006、0008「锁」，口径 #23）：
 * - 一张工单一行租约（ticket.edit_lock）。坐席开始编辑回复（第一次输入、点发送）即加锁；别人持着时只读，看到「谁在处理」。
 * - 按最后一次用户操作判超时：满 5 分钟视为已释放——读时按时刻判（不等扫描），每分钟的 ticket.time_limits 删掉超时的行并推送变化。
 *   前端 30 秒心跳只证明在线，带上距最后一次用户操作的时长：服务端把操作时刻推到「此刻 − 时长」（只进不退），心跳本身不续期，
 *   已超时的锁不会被心跳续回来。
 * - 客服主管强制接手（I6 ②）：别人持着、没超时时才可以，接手人持锁、被接手的人记下（G7 横幅只给他看），记审计。
 * - 加锁、续期、强制接手先锁工单行（lockForUpdate，加锁顺序 工单 → 售后单 → 审批单 → 草稿），与发送、合并等同一张工单的写操作串行。
 * - 坐席手动发送要持锁（ticket.sendReply 的 manual，系统发送除外）；恢复补跑（第 18 张）与自动发送到点核对（第 49 张）用
 *   hasActiveEditLock 判「有没有人持编辑锁」。
 */

type EditLockRow = typeof editLock.$inferSelect;
type TicketRow = typeof ticket.$inferSelect;

/** 锁还在：最后一次用户操作距此刻不满 5 分钟 */
function alive(row: Pick<EditLockRow, 'lastActivityAt'>, now: Date): boolean {
  return now.getTime() - row.lastActivityAt.getTime() < EDIT_LOCK_IDLE_MS;
}

/** 超时的界线：最后一次用户操作早于或等于它的锁已释放 */
function idleBefore(now: Date): Date {
  return new Date(now.getTime() - EDIT_LOCK_IDLE_MS);
}

/** 编辑锁被拒（接口返回 409，带当前的锁）：别人正持锁、没有别人在编辑（强制接手）；工单已关闭（400） */
export class EditLockRefusedError extends Error {
  override readonly name = 'EditLockRefusedError';
  readonly reason: 'held' | 'nobody' | 'closed';
  readonly lock: EditLock | null;

  constructor(reason: 'held' | 'nobody' | 'closed', lock: EditLock | null) {
    super(
      reason === 'held'
        ? editLockMessages.heldByOther(lock?.holder.name ?? '')
        : reason === 'nobody'
          ? editLockMessages.nobodyEditing
          : editLockMessages.closed,
    );
    this.reason = reason;
    this.lock = lock;
  }
}

async function lockRowOf(db: DbExecutor, ticketId: string): Promise<EditLockRow | null> {
  const [row] = await db.select().from(editLock).where(eq(editLock.ticketId, ticketId));
  return row ?? null;
}

/** 给界面的锁：持锁人与被接手的人带名字（org 的成员表；取不到名字的写空） */
async function viewOf(db: DbExecutor, row: EditLockRow): Promise<EditLock> {
  const ids = [row.holderId, ...(row.takenOverFromId ? [row.takenOverFromId] : [])];
  const names = await memberNamesById(db, ids);
  return {
    holder: { id: row.holderId, name: names.get(row.holderId) ?? '' },
    since: row.acquiredAt.toISOString(),
    lastActivityAt: row.lastActivityAt.toISOString(),
    takenOverFrom: row.takenOverFromId
      ? { id: row.takenOverFromId, name: names.get(row.takenOverFromId) ?? '' }
      : null,
  };
}

/** 一张工单此刻的编辑锁（超时的当作没有） */
export async function editLockOf(
  db: DbExecutor,
  ticketId: string,
  now: Date,
): Promise<EditLock | null> {
  const row = await lockRowOf(db, ticketId);
  return row && alive(row, now) ? viewOf(db, row) : null;
}

/** 此刻有没有人持这张工单的编辑锁（恢复补跑「没人持编辑锁」、自动发送到点核对用） */
export async function hasActiveEditLock(
  db: DbExecutor,
  ticketId: string,
  now: Date,
): Promise<boolean> {
  const row = await lockRowOf(db, ticketId);
  return row !== null && alive(row, now);
}

/** 先锁工单行再读锁（加锁、续期、接手、手动发送都在这之后判断） */
async function lockTicket(tx: Tx, ticketId: string): Promise<TicketRow> {
  const [row] = await lockForUpdate(tx, 'ticket', ticket, ticketId);
  if (!row) throw new Error(`没有这张工单：${ticketId}`);
  return row;
}

/**
 * 加锁或续期（用户操作：规格 3.6 acquireEditLock / touch）。没人持锁、锁已超时或是自己的 → 自己持锁并把最后一次操作记为此刻
 * （自己的续期加锁时刻不变）；别人持着 → EditLockRefusedError('held')；工单已关闭、已合并 → EditLockRefusedError('closed')。
 * 新加上的锁推送变化（别人的只读横幅随之出现）
 */
export async function touchEditLock(tx: Tx, ticketId: string, memberId: string): Promise<EditLock> {
  const current = await lockTicket(tx, ticketId);
  if (!isOpenStatus(current.status)) throw new EditLockRefusedError('closed', null);
  const row = await lockRowOf(tx.db, ticketId);
  const live = row && alive(row, tx.now) ? row : null;
  if (live && live.holderId !== memberId) {
    throw new EditLockRefusedError('held', await viewOf(tx.db, live));
  }
  const values = {
    ticketId,
    holderId: memberId,
    acquiredAt: live ? live.acquiredAt : tx.now,
    lastActivityAt: tx.now,
    takenOverFromId: live ? live.takenOverFromId : null,
  };
  const [saved] = await tx.db
    .insert(editLock)
    .values(values)
    .onConflictDoUpdate({ target: editLock.ticketId, set: values })
    .returning();
  if (!live) await ticketsChanged(tx);
  return viewOf(tx.db, saved!);
}

/**
 * 心跳（30 秒，只证明在线）：自己持着、没超时的锁，把最后一次操作推到「此刻 − idleMs」（只进不退）；不加锁、不续回已超时的锁。
 * 返回此刻的锁（被强制接手、已超时的，持锁人一看就知道）
 */
export async function heartbeatEditLock(
  tx: Tx,
  ticketId: string,
  memberId: string,
  idleMs: number,
): Promise<EditLock | null> {
  const activity = new Date(tx.now.getTime() - Math.max(0, idleMs));
  await tx.db
    .update(editLock)
    .set({
      lastActivityAt: sql`GREATEST(${editLock.lastActivityAt}, ${activity.toISOString()}::timestamptz)`,
    })
    .where(
      and(
        eq(editLock.ticketId, ticketId),
        eq(editLock.holderId, memberId),
        gt(editLock.lastActivityAt, idleBefore(tx.now)),
      ),
    );
  return editLockOf(tx.db, ticketId, tx.now);
}

/** 释放自己的锁（离开工单、发送之后）；别人的不动。返回此刻的锁 */
export async function releaseEditLock(
  tx: Tx,
  ticketId: string,
  memberId: string,
): Promise<EditLock | null> {
  const deleted = await tx.db
    .delete(editLock)
    .where(and(eq(editLock.ticketId, ticketId), eq(editLock.holderId, memberId)))
    .returning({ ticketId: editLock.ticketId });
  if (deleted.length > 0) await ticketsChanged(tx);
  return editLockOf(tx.db, ticketId, tx.now);
}

/**
 * 客服主管强制接手（I6 ②、PRD P01「更多」菜单的「强制接手」）：别人持着、没超时 → 接手人持锁（加锁时刻为此刻），记下被接手的人，
 * 记审计「强制接手」；没有别人在编辑（没人持锁、已超时、自己持着）→ EditLockRefusedError('nobody')。能力由接口把关（ticket.supervise）
 */
export async function forceTakeOver(
  tx: Tx,
  ticketId: string,
  actor: Extract<Actor, { kind: 'member' }>,
): Promise<EditLock> {
  const current = await lockTicket(tx, ticketId);
  const row = await lockRowOf(tx.db, ticketId);
  if (!row || !alive(row, tx.now) || row.holderId === actor.memberId) {
    throw new EditLockRefusedError(
      'nobody',
      row && alive(row, tx.now) ? await viewOf(tx.db, row) : null,
    );
  }
  const previous = await viewOf(tx.db, row);
  const [saved] = await tx.db
    .update(editLock)
    .set({
      holderId: actor.memberId,
      acquiredAt: tx.now,
      lastActivityAt: tx.now,
      takenOverFromId: row.holderId,
    })
    .where(eq(editLock.ticketId, ticketId))
    .returning();
  await recordAudit(tx, actor, {
    action: 'ticket.force_take_over',
    objectType: 'ticket',
    objectId: ticketId,
    objectLabel: current.number,
    storeId: current.storeId,
    before: { holder: previous.holder.name },
    after: { holder: actor.name },
  });
  await ticketsChanged(tx);
  return viewOf(tx.db, saved!);
}

/**
 * 坐席手动发送前核对（ticket.sendReply 的 manual，规格 3.6「校验编辑锁持有人（系统发送除外）」）：调用方已锁工单行；
 * 发送人持着、没超时才放行，否则 EditLockRefusedError('held')（别人持着或没人持着都拒）
 */
export async function assertEditLockHolder(
  tx: Tx,
  ticketId: string,
  memberId: string,
): Promise<void> {
  const row = await lockRowOf(tx.db, ticketId);
  if (row && alive(row, tx.now) && row.holderId === memberId) return;
  throw new EditLockRefusedError(
    'held',
    row && alive(row, tx.now) ? await viewOf(tx.db, row) : null,
  );
}

/** 每分钟的时限扫描：删掉最后一次用户操作满 5 分钟的锁，推送变化；返回删了几把 */
export async function releaseIdleEditLocks(tx: Tx): Promise<number> {
  const released = await tx.db
    .delete(editLock)
    .where(lte(editLock.lastActivityAt, idleBefore(tx.now)))
    .returning({ ticketId: editLock.ticketId });
  if (released.length > 0) await ticketsChanged(tx);
  return released.length;
}
