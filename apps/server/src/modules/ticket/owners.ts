import {
  isOpenStatus,
  ownerChangeMessages,
  ticketTerminalStatuses,
  type AuditAction,
  type OwnerCandidates,
  type OwnerChangeKind,
  type OwnerChangeResult,
} from '@forcome/contracts';
import { and, count, desc, eq, inArray, isNotNull, notInArray } from 'drizzle-orm';
import { storeNamesById } from '../channel';
import {
  AccessDeniedError,
  lockForUpdate,
  recordAudit,
  transaction,
  UndoConflictError,
  updateWithVersion,
  withinUndoWindow,
  type Actor,
  type DbExecutor,
  type Runtime,
  type Tx,
} from '../core';
import { listTicketAssignees, lockMembersForShare, memberNamesById } from '../org';
import { ticketsChanged } from './changes';
import { ownerChange, ticket } from './schema';

/*
 * 负责人：认领、改派、转客服主管与撤销（PRD P01 操作表与「工单「更多」菜单」、I22 ②③、D-32 ⑦；合并期规格 3.6；合并期待办 14）：
 * - 认领：负责人为空时标题区「未分配 · 认领」，点后负责人为自己；已有负责人（别人刚认领）409。没有撤销；
 * - 改派（客服主管，能力 ticket.supervise）与转客服主管（坐席也能用，协调者定；只能转给客服主管）：接手人必须在职、是坐席或客服主管、
 *   店铺范围包含工单的店铺（与候选同一口径，在事务里给接手人加共享锁再核，同 aftersales 的改派），不能是现负责人；
 * - 撤销（留痕迹一类，规格 1.3）：点了即生效、浮层 5 秒撤销，服务端多留 5 秒宽限（withinUndoWindow）；只有操作的人能撤；
 *   之后负责人又变过（最近一次变更不是它）409「工单已有新的变化」——补偿只从操作的目标出发，不覆盖之后的变更（同 C-1）。
 *   改派没有对外的事件与通知（11.4 没有改派通知），不需要 settle；
 * - 每次变更记一行 owner_change 与一条审计（前后值为负责人姓名），推送工单变化。负责人只是工单上的一列：流水线提交段不看它，
 *   计算期间的认领、改派与流水线并存（规格 4.0、5.3，AC-AI-52）。
 * 工单已关闭、已合并的不改负责人（400）。一张工单的负责人变更串行：事务里先锁工单行。
 */

type MemberActor = Extract<Actor, { kind: 'member' }>;
type TicketRow = typeof ticket.$inferSelect;

/** 认领、改派与撤销被拒（400 不能这样做 · 409 已被别人认领）；说法见 contracts 的 ownerChangeMessages */
export class OwnerChangeRefusedError extends Error {
  override name = 'OwnerChangeRefusedError';
  readonly status: 400 | 404 | 409;
  constructor(status: 400 | 404 | 409, message: string) {
    super(message);
    this.status = status;
  }
}

/** 要改负责人的工单（接口经 access.findOwned 按店铺范围取出） */
export interface OwnerTarget {
  readonly id: string;
  readonly number: string;
  readonly storeId: string;
}

const AUDIT_OF = {
  claim: 'ticket.claim',
  reassign: 'ticket.reassign',
  to_supervisor: 'ticket.transfer_to_supervisor',
  undo: 'ticket.undo_reassign',
} as const satisfies Record<OwnerChangeKind, AuditAction>;

async function lockOpen(tx: Tx, target: OwnerTarget): Promise<TicketRow> {
  const [row] = await lockForUpdate(tx, 'ticket', ticket, target.id);
  if (!row) throw new OwnerChangeRefusedError(404, '没有这张工单');
  if (!isOpenStatus(row.status)) throw new OwnerChangeRefusedError(400, ownerChangeMessages.closed);
  return row;
}

async function namesOf(tx: Tx, ids: readonly (string | null)[]) {
  const names = await memberNamesById(
    tx.db,
    ids.filter((id): id is string => id !== null),
  );
  return (id: string | null) => (id ? { id, name: names.get(id) ?? '' } : null);
}

/** 改负责人、记一行变更与一条审计、推送变化（已锁住工单） */
async function change(
  tx: Tx,
  actor: MemberActor,
  row: TicketRow,
  kind: OwnerChangeKind,
  toOwnerId: string | null,
  undoes: string | null = null,
): Promise<OwnerChangeResult> {
  await updateWithVersion(tx, ticket, row, { ownerId: toOwnerId, updatedAt: tx.now });
  const [recorded] = await tx.db
    .insert(ownerChange)
    .values({
      ticketId: row.id,
      kind,
      fromOwnerId: row.ownerId,
      toOwnerId,
      actorId: actor.memberId,
      actorName: actor.name,
      undoesId: undoes,
      occurredAt: tx.now,
    })
    .returning({ id: ownerChange.id });
  const name = await namesOf(tx, [row.ownerId, toOwnerId]);
  const from = name(row.ownerId);
  const to = name(toOwnerId);
  await recordAudit(tx, actor, {
    action: AUDIT_OF[kind],
    objectType: 'ticket',
    objectId: row.id,
    objectLabel: row.number,
    storeId: row.storeId,
    before: { owner: from?.name ?? null },
    after: { owner: to?.name ?? null },
  });
  await ticketsChanged(tx);
  return { changeId: recorded!.id, kind, from, to };
}

/** 认领：负责人为空时负责人为自己 */
export function claimTicket(
  runtime: Runtime,
  actor: MemberActor,
  target: OwnerTarget,
): Promise<OwnerChangeResult> {
  return transaction(runtime, async (tx) => {
    const row = await lockOpen(tx, target);
    if (row.ownerId) {
      const name = await namesOf(tx, [row.ownerId]);
      throw new OwnerChangeRefusedError(
        409,
        ownerChangeMessages.alreadyOwned(name(row.ownerId)!.name),
      );
    }
    return change(tx, actor, row, 'claim', actor.memberId);
  });
}

/**
 * 改派（kind = reassign，客服主管）或转客服主管（kind = to_supervisor，只能转给客服主管）：接手人要在候选里（见文件头）
 */
export function reassignTicket(
  runtime: Runtime,
  actor: MemberActor,
  target: OwnerTarget,
  ownerId: string,
  kind: 'reassign' | 'to_supervisor',
): Promise<OwnerChangeResult> {
  return transaction(runtime, async (tx) => {
    const row = await lockOpen(tx, target);
    await lockMembersForShare(tx.db, [ownerId]);
    const candidate = (await listTicketAssignees(tx.db, row.storeId)).find((m) => m.id === ownerId);
    if (!candidate) throw new OwnerChangeRefusedError(400, ownerChangeMessages.notCandidate);
    if (kind === 'to_supervisor' && candidate.role !== 'supervisor') {
      throw new OwnerChangeRefusedError(400, ownerChangeMessages.notSupervisor);
    }
    if (row.ownerId === ownerId) {
      throw new OwnerChangeRefusedError(400, ownerChangeMessages.sameOwner(candidate.name));
    }
    return change(tx, actor, row, kind, ownerId);
  });
}

/** 撤销一次改派或转客服主管（见文件头）：负责人回到变更前的人 */
export function undoOwnerChange(
  runtime: Runtime,
  actor: MemberActor,
  target: OwnerTarget,
  changeId: string,
): Promise<OwnerChangeResult> {
  return transaction(runtime, async (tx) => {
    const row = await lockOpen(tx, target);
    const [undone] = await tx.db
      .select()
      .from(ownerChange)
      .where(and(eq(ownerChange.id, changeId), eq(ownerChange.ticketId, row.id)))
      .limit(1);
    if (!undone || (undone.kind !== 'reassign' && undone.kind !== 'to_supervisor')) {
      throw new OwnerChangeRefusedError(404, '没有可撤销的改派');
    }
    if (undone.actorId !== actor.memberId)
      throw new AccessDeniedError(ownerChangeMessages.notYours);
    const current = await namesOf(tx, [row.ownerId]);
    if (undone.undoneAt || !withinUndoWindow(undone.occurredAt, tx.now)) {
      throw new UndoConflictError(
        ownerChangeMessages.undoExpired(current(row.ownerId)?.name ?? null),
      );
    }
    const [latest] = await tx.db
      .select({ id: ownerChange.id })
      .from(ownerChange)
      .where(eq(ownerChange.ticketId, row.id))
      .orderBy(desc(ownerChange.occurredAt), desc(ownerChange.id))
      .limit(1);
    if (latest?.id !== undone.id || row.ownerId !== undone.toOwnerId) {
      throw new UndoConflictError(ownerChangeMessages.changed);
    }
    await tx.db.update(ownerChange).set({ undoneAt: tx.now }).where(eq(ownerChange.id, undone.id));
    return change(tx, actor, row, 'undo', undone.fromOwnerId, undone.id);
  });
}

/** 改派子菜单的候选（I22 ③）：店铺范围包含工单店铺的在职坐席与客服主管，不含现负责人，带各自的未结工单数 */
export async function ownerCandidates(db: DbExecutor, row: TicketRow): Promise<OwnerCandidates> {
  const assignees = (await listTicketAssignees(db, row.storeId)).filter(
    (m) => m.id !== row.ownerId,
  );
  const ids = assignees.map((m) => m.id);
  const open =
    ids.length === 0
      ? []
      : await db
          .select({ ownerId: ticket.ownerId, n: count() })
          .from(ticket)
          .where(
            and(
              isNotNull(ticket.ownerId),
              inArray(ticket.ownerId, ids),
              notInArray(ticket.status, [...ticketTerminalStatuses]),
            ),
          )
          .groupBy(ticket.ownerId);
  const openOf = new Map(open.map((r) => [r.ownerId, r.n]));
  const names = await storeNamesById(db, [row.storeId]);
  return {
    store: { name: names.get(row.storeId) ?? '' },
    candidates: assignees.map((m) => ({
      id: m.id,
      name: m.name,
      role: m.role,
      openTickets: openOf.get(m.id) ?? 0,
    })),
  };
}
