import {
  isOpenStatus,
  noReplyMessages,
  slaResultOf,
  type AuditSnapshot,
  type NoReplyAction,
  type TicketStatus,
} from '@forcome/contracts';
import { and, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import {
  AccessDeniedError,
  lockForUpdate,
  recordAudit,
  settleDueCondition,
  transaction,
  UndoConflictError,
  withinUndoWindow,
  type Actor,
  type DbExecutor,
  type Runtime,
  type Tx,
} from '../core';
import { ticketsChanged } from './changes';
import { ticketNoReplyMarkedEvent } from './events';
import { noReplyEvent, ticket, ticketMessage } from './schema';
import { hasUnrepliedInbound } from './sla';
import { applyTransition } from './ticket-status';

/*
 * 「标记无需回复」与撤销（PRD P05、6.1、AC-P1-01、AC-TK-17，待办 17；待办 02 换成 6.1 完整表）：
 * - 坐席、客服主管（能力 ticket.mark_no_reply，由接口把关）对开着的工单（isOpenStatus）中的未回复来信立即标记：记操作人与时刻，
 *   应回复来信的 SLA 结果改为无需回复（不计入 SLA）；标记后工单里没有未回复来信了、且工单是转人工或等内部，按迁移表转已解决
 *   （有进行中的关联售后单时为等内部，挂着未结束的审批单时保持转人工；all_marked_no_reply）。
 * - 留痕迹的撤销（规格 1.3，合并期待办 04）：标记立即生效，来信的 no_reply_settled_at 留空，标记引起的工单迁移也先不发
 *   ticket.status_changed；标记满 10 秒（5 秒窗口 + 5 秒宽限）没被撤销，由 ticket.time_limits settle：置 no_reply_settled_at、发
 *   ticket.no_reply_marked 与那次迁移的 ticket.status_changed（settleNoReplyMarks）。
 * - 10 秒内由标记的人撤销（界面倒计时从收到结果才开始数，撤销请求还要一段网络时间，服务端多留 5 秒，同台账「设为已完成」的撤销）：
 *   清掉标记（条件更新带 no_reply_settled_at IS NULL，已 settle 的 409），SLA 结果按 slaResultOf 恢复。补偿迁移从操作的目标状态出发
 *   （规格 1.3 C-1，ADR 0008「第 3 片落地」修订）：这次标记引起了工单迁移、撤销后又有未回复来信时按迁移表回到标记前的状态
 *   （undo_mark_no_reply）；工单之后又迁移过（例如客户又来信回到分诊中）返回 409「工单已有新的变化」，标记保留、状态不动；
 *   这次标记没引起迁移的只清标记（第一期「最近一次迁移是全部标记无需回复就撤回」被取代：那次迁移可能是别的来信的标记引起的）。
 * - 每次标记、撤销记一行经过（no_reply_event，P05 的事件行；撤销不删原来那行），记审计（工单对象，前后值为来信、无需回复与工单状态）。
 * 一张工单的标记、撤销与 settle 串行：事务里先锁工单行（lockForUpdate）再锁这封来信。
 */

type MemberActor = Extract<Actor, { kind: 'member' }>;

/** 标记或撤销被拒（400 不能这样做 · 404 没有这封来信 · 409 已被别人标记）；说法见 contracts 的 noReplyMessages */
export class NoReplyRefusedError extends Error {
  override name = 'NoReplyRefusedError';
  readonly status: 400 | 404 | 409;
  constructor(status: 400 | 404 | 409, message: string) {
    super(message);
    this.status = status;
  }
}

/** 要标记或撤销的工单（接口经 access.findOwned 按店铺范围取出） */
export interface NoReplyTarget {
  readonly id: string;
  readonly number: string;
  readonly storeId: string;
  readonly customerName: string;
}

type TicketRow = typeof ticket.$inferSelect;
type LetterRow = typeof ticketMessage.$inferSelect;

/** 锁住工单与它里面的这封来信；不是这张工单的来信（或是我方发出的）为 404 */
async function lockLetter(
  tx: Tx,
  target: NoReplyTarget,
  messageId: string,
): Promise<{ current: TicketRow; letter: LetterRow }> {
  const [current] = await lockForUpdate(tx, 'ticket', ticket, target.id);
  if (!current) throw new NoReplyRefusedError(404, noReplyMessages.notFound);
  const [letter] = await tx.db
    .select()
    .from(ticketMessage)
    .where(
      and(eq(ticketMessage.ticketId, target.id), eq(ticketMessage.channelMessageId, messageId)),
    )
    .for('update');
  if (!letter || letter.direction !== 'inbound') {
    throw new NoReplyRefusedError(404, noReplyMessages.notFound);
  }
  return { current, letter };
}

/**
 * settle 一张工单上满 10 秒、没被撤销的「标记无需回复」（ticket.time_limits 调，已锁住工单，同一事务）：条件更新置
 * no_reply_settled_at，逐封发 ticket.no_reply_marked（规格 1.3）。返回发出的封数
 */
export async function settleNoReplyMarks(tx: Tx, ticketId: string): Promise<number> {
  const rows = await tx.db
    .update(ticketMessage)
    .set({ noReplySettledAt: tx.now })
    .where(
      and(
        eq(ticketMessage.ticketId, ticketId),
        isNotNull(ticketMessage.noReplyAt),
        isNull(ticketMessage.noReplySettledAt),
        settleDueCondition(ticketMessage.noReplyAt, tx.now),
      ),
    )
    .returning({ messageId: ticketMessage.channelMessageId });
  for (const { messageId } of rows.sort((a, b) => (a.messageId < b.messageId ? -1 : 1))) {
    await tx.publish(ticketNoReplyMarkedEvent, { ticketId, messageId });
  }
  return rows.length;
}

/** 有该 settle 的「标记无需回复」的工单（按标记先后，去重，最多 limit 张） */
export async function ticketsWithUnsettledMarks(
  db: DbExecutor,
  now: Date,
  limit: number,
): Promise<string[]> {
  const rows = await db
    .select({ ticketId: ticketMessage.ticketId })
    .from(ticketMessage)
    .where(
      and(
        isNotNull(ticketMessage.noReplyAt),
        isNull(ticketMessage.noReplySettledAt),
        settleDueCondition(ticketMessage.noReplyAt, now),
      ),
    )
    .groupBy(ticketMessage.ticketId)
    .orderBy(sql`min(${ticketMessage.noReplyAt})`)
    .limit(limit);
  return rows.map((row) => row.ticketId);
}

type Snapshot = AuditSnapshot<'ticket.mark_no_reply'>;

function snapshotOf(target: NoReplyTarget, letter: LetterRow, status: TicketStatus): Snapshot {
  return {
    message: { name: target.customerName, at: letter.receivedAt.toISOString() },
    noReply:
      letter.noReplyByName && letter.noReplyAt
        ? { name: letter.noReplyByName, at: letter.noReplyAt.toISOString() }
        : null,
    status,
  };
}

/** 记一行经过与一条审计 */
async function record(
  tx: Tx,
  actor: MemberActor,
  target: NoReplyTarget,
  change: {
    readonly action: NoReplyAction;
    readonly messageId: string;
    readonly before: Snapshot;
    readonly after: Snapshot;
    readonly transitioned: boolean;
  },
): Promise<void> {
  await tx.db.insert(noReplyEvent).values({
    ticketId: target.id,
    channelMessageId: change.messageId,
    action: change.action,
    actorId: actor.memberId,
    actorName: actor.name,
    toStatus: change.transitioned ? change.after.status : null,
    occurredAt: tx.now,
  });
  await ticketsChanged(tx);
  await recordAudit(tx, actor, {
    action: change.action === 'mark' ? 'ticket.mark_no_reply' : 'ticket.undo_no_reply',
    objectType: 'ticket',
    objectId: target.id,
    objectLabel: target.number,
    storeId: target.storeId,
    before: change.before,
    after: change.after,
  });
}

/** 标记一封来信无需回复；工单里没有未回复来信了时转人工、等内部 → 已解决（或等内部、保持转人工） */
export function markNoReply(
  runtime: Runtime,
  actor: MemberActor,
  target: NoReplyTarget,
  messageId: string,
): Promise<void> {
  return transaction(runtime, async (tx) => {
    const { current, letter } = await lockLetter(tx, target, messageId);
    if (letter.noReplyByName) {
      throw new NoReplyRefusedError(409, noReplyMessages.marked(letter.noReplyByName));
    }
    if (!isOpenStatus(current.status)) {
      throw new NoReplyRefusedError(400, noReplyMessages.closed);
    }
    if (letter.firstReplyAt) throw new NoReplyRefusedError(400, noReplyMessages.replied);

    const [marked] = await tx.db
      .update(ticketMessage)
      .set({
        noReplyById: actor.memberId,
        noReplyByName: actor.name,
        noReplyAt: tx.now,
        // 留痕迹：等 ticket.time_limits settle；回放期间不发事件，直接记为已 settle
        noReplySettledAt: tx.replay ? tx.now : null,
        // 应回复来信不计入 SLA；生产厂、其他供应商的来信本来就不计
        slaResult: letter.slaResult === null ? null : 'not_required',
      })
      .where(eq(ticketMessage.id, letter.id))
      .returning();
    const after =
      (current.status === 'handoff' || current.status === 'awaiting_internal') &&
      !(await hasUnrepliedInbound(tx, current.id))
        ? await applyTransition(tx, current.id, 'all_marked_no_reply', { actor })
        : current;
    await record(tx, actor, target, {
      action: 'mark',
      messageId,
      before: snapshotOf(target, letter, current.status),
      after: snapshotOf(target, marked!, after.status),
      transitioned: after.status !== current.status,
    });
  });
}

/** 这封来信最近一次标记有没有引起工单迁移（经过里记了目标状态） */
async function markTransitioned(tx: Tx, ticketId: string, messageId: string): Promise<boolean> {
  const [mark] = await tx.db
    .select({ toStatus: noReplyEvent.toStatus })
    .from(noReplyEvent)
    .where(
      and(
        eq(noReplyEvent.ticketId, ticketId),
        eq(noReplyEvent.channelMessageId, messageId),
        eq(noReplyEvent.action, 'mark'),
      ),
    )
    .orderBy(desc(noReplyEvent.occurredAt), desc(noReplyEvent.id))
    .limit(1);
  return mark?.toStatus != null;
}

/**
 * 撤销标记（10 秒内、标记的人；已 settle 的 409）；这次标记引起的迁移按迁移表撤回到标记前的状态，工单之后又迁移过的 409
 * （UndoConflictError，整个撤销不生效）
 */
export function undoNoReply(
  runtime: Runtime,
  actor: MemberActor,
  target: NoReplyTarget,
  messageId: string,
): Promise<void> {
  return transaction(runtime, async (tx) => {
    const { current, letter } = await lockLetter(tx, target, messageId);
    if (!letter.noReplyAt) throw new NoReplyRefusedError(400, noReplyMessages.notMarked);
    if (letter.noReplyById !== actor.memberId) {
      throw new AccessDeniedError(noReplyMessages.notYours);
    }
    if (!withinUndoWindow(letter.noReplyAt, tx.now)) {
      throw new NoReplyRefusedError(400, noReplyMessages.undoExpired);
    }

    const [unmarked] = await tx.db
      .update(ticketMessage)
      .set({
        noReplyById: null,
        noReplyByName: null,
        noReplyAt: null,
        // 恢复计时：按首次回复（标记期间可能已被回复）与截止重新判
        slaResult: letter.slaDueAt
          ? slaResultOf({ dueAt: letter.slaDueAt, firstReplyAt: letter.firstReplyAt, now: tx.now })
          : null,
      })
      // settle 先提交了（多个进程时钟有偏差时才会在 10 秒内碰上，规格 5.3）：影响 0 行，409
      .where(and(eq(ticketMessage.id, letter.id), isNull(ticketMessage.noReplySettledAt)))
      .returning();
    if (!unmarked) throw new UndoConflictError(noReplyMessages.undoExpired);
    const after =
      (await markTransitioned(tx, current.id, messageId)) &&
      (await hasUnrepliedInbound(tx, current.id))
        ? await applyTransition(tx, current.id, 'undo_mark_no_reply', { actor })
        : current;
    await record(tx, actor, target, {
      action: 'undo',
      messageId,
      before: snapshotOf(target, letter, current.status),
      after: snapshotOf(target, unmarked, after.status),
      transitioned: after.status !== current.status,
    });
  });
}
