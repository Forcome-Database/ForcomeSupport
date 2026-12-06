import { and, count, desc, eq, lt } from 'drizzle-orm';
import { latestSentReplyBefore, systemSentMessageIds } from '../channel';
import type { DbExecutor, Tx } from '../core';
import { ticketMessage } from './schema';

/*
 * 重复联系次数（PRD R-TK-03、6.1 补充说明 4、AC-TK-01、AC-TK-15；合并期规格 3.6；合并期待办 14，与第 16 张约定的接口）：
 * - 只在客户来信归入工单时判（归并的同一事务，merge.ts）：看这封来信之前我方最近一封回复——经本系统发出的取发信记录的回复类型
 *   （发出时刻早于这封信到达），系统外发出的（在店铺邮箱里直接回、回放时识别到的）没有回复类型；最近一封是结论性回复就计一次，
 *   排查步骤、索要信息、进展回复与没有回复类型的都不计（D-27）。我方的自动回复不算回复（R-SL-08），不看它。
 * - 逐封计（协调者定）：结论性回复之后客户连来两封、中间我方没回，算 2 次。记在来信上（ticket_message.repeat_contact），工单的次数是
 *   计了的封数，不另存计数器；之后我方再回复也不清零（只增不减）。
 * - 致谢与确认、客户的自动回复不计：系统按规则标记无需回复（short-circuit.ts 的 markNoReplyByRule；致谢由流水线提交段、自动回复由归并调）
 *   在同一事务里调 excludeFromRepeatContact 把这封撤出（第 15 张留的挂点，第 14 张合入时接上）。
 * - 次数达到 1 升一级、达到 2 转人工并升紧急由流水线的代码风险信号做（第 16 张），它取 getRepeatContactCount，读到的已含本封。
 */

/** 这封客户来信（到达时刻 receivedAt）之前我方最近一封回复是不是结论性回复（见文件头） */
export async function countsAsRepeatContact(
  tx: Tx,
  ticketId: string,
  receivedAt: Date,
): Promise<boolean> {
  return (await lastConclusiveReplyBefore(tx.db, ticketId, receivedAt)) !== null;
}

/**
 * 这封客户来信（到达时刻 receivedAt）之前我方最近一封回复是结论性回复时，它的发出时刻；不是（或没有回复）为 null。
 * 计数（countsAsRepeatContact）与转人工原因横幅「同一问题第 3 次来信（上次结论性回复 09-08）」（I29 ①，inbox.ts）共用这一个判断
 */
export async function lastConclusiveReplyBefore(
  db: DbExecutor,
  ticketId: string,
  receivedAt: Date,
): Promise<Date | null> {
  const system = await latestSentReplyBefore(db, ticketId, receivedAt);
  if (system?.replyType !== 'conclusive') return null;
  // 系统发出的那封之后还有系统外的回复：最近一封是系统外回复，没有回复类型，不计
  const outbound = await db
    .select({ id: ticketMessage.channelMessageId, at: ticketMessage.receivedAt })
    .from(ticketMessage)
    .where(
      and(
        eq(ticketMessage.ticketId, ticketId),
        eq(ticketMessage.direction, 'outbound'),
        eq(ticketMessage.autoReply, false),
        lt(ticketMessage.receivedAt, receivedAt),
      ),
    )
    .orderBy(desc(ticketMessage.receivedAt))
    .limit(20);
  const later = outbound.filter((row) => row.at > system.sentAt);
  if (later.length === 0) return system.sentAt;
  const systemSent = await systemSentMessageIds(
    db,
    later.map((row) => row.id),
  );
  return later.every((row) => systemSent.has(row.id)) ? system.sentAt : null;
}

/** 工单当前的重复联系次数（计了的客户来信封数；第 16 张的代码风险信号取它） */
export function getRepeatContactCount(tx: Tx, ticketId: string): Promise<number> {
  return repeatContactCountOf(tx.db, ticketId);
}

/** 同 getRepeatContactCount，不在事务里读（收件箱标题区「重复联系 N 次」） */
export async function repeatContactCountOf(db: DbExecutor, ticketId: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(ticketMessage)
    .where(and(eq(ticketMessage.ticketId, ticketId), eq(ticketMessage.repeatContact, true)));
  return row?.n ?? 0;
}

/**
 * 把一封来信撤出重复联系（致谢与确认、客户的自动回复；第 15 张在同一事务里调）。messageId 是 channel.message 的 id；
 * 不是这张工单的来信、本来就没计的不动，重复调用无害
 */
export async function excludeFromRepeatContact(
  tx: Tx,
  ticketId: string,
  messageId: string,
): Promise<void> {
  await tx.db
    .update(ticketMessage)
    .set({ repeatContact: false })
    .where(
      and(
        eq(ticketMessage.ticketId, ticketId),
        eq(ticketMessage.channelMessageId, messageId),
        eq(ticketMessage.repeatContact, true),
      ),
    );
}
