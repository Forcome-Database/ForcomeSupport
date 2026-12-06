import { SYSTEM_ACTOR_NAME, type LetterRiskSignal, type NoReplyRule } from '@forcome/contracts';
import { and, eq, isNull, ne } from 'drizzle-orm';
import { systemActor, type DbExecutor, type Tx } from '../core';
import { ticketNoReplyMarkedEvent } from './events';
import { ticketMessage } from './schema';
import { applyTransition } from './ticket-status';

/*
 * 流水线 ① 短路与归并时的规则在 ticket 这边的落点（PRD 7.3 表下「非业务消息与规则短路」，规格 4.1 ①；合并期待办 15）：
 * - 系统按规则标记无需回复（markNoReplyByRule）：致谢与确认（流水线提交段）、客户的自动回复（归并时）。标记人 id 为空、姓名「系统」、
 *   记是哪条规则（ticket_message.no_reply_rule，「标记人 id 为空 ⇔ 系统标记」由表约束保证）；不给撤销窗口，标记即 settle、
 *   同一事务里发 ticket.no_reply_marked（协调者 2026-12-06 定）。应回复来信的 SLA 结果改为无需回复（不计 SLA）。
 *   致谢与确认（R-TK-03）、客户的自动回复（6.1）都不计重复联系：同一事务里把这封撤出重复联系计数（第 14 张的
 *   excludeFromRepeatContact，见下）。
 * - 致谢与确认（resolveThanks）：标记无需回复，工单按迁移表 thanks_detected 转已解决（7 天无来信自动关闭，AC-TK-31）。
 * - 无法处理的内容（recordLetterSignals）：在来信上记命中的风险信号（逐项带原文片段）与判出的语言（P03 横幅读它们）。
 */

/**
 * 把一封来信撤出重复联系计数（R-TK-03、6.1）。第 14 张在归并的同一事务里逐封计重复联系，并导出
 * ticket.excludeFromRepeatContact(tx, ticketId, messageId)；它合入之前这里是空的挂点，谁后合入谁把这里换成那一个
 * （协调者 2026-12-06 定）
 */
async function excludeFromRepeatContact(
  _tx: Tx,
  _ticketId: string,
  _messageId: string,
): Promise<void> {
  // 第 14 张合入后换成 ticket.excludeFromRepeatContact(tx, ticketId, messageId)
}

/** 系统按规则把一封来信标记为无需回复（同一事务；已标记的不动），返回是否标上了 */
export async function markNoReplyByRule(
  tx: Tx,
  input: { readonly ticketId: string; readonly messageId: string; readonly rule: NoReplyRule },
): Promise<boolean> {
  const [letter] = await tx.db
    .select({ id: ticketMessage.id, slaResult: ticketMessage.slaResult })
    .from(ticketMessage)
    .where(
      and(
        eq(ticketMessage.ticketId, input.ticketId),
        eq(ticketMessage.channelMessageId, input.messageId),
        eq(ticketMessage.direction, 'inbound'),
        isNull(ticketMessage.noReplyAt),
      ),
    )
    .for('update');
  if (!letter) return false;
  await tx.db
    .update(ticketMessage)
    .set({
      noReplyById: null,
      noReplyByName: SYSTEM_ACTOR_NAME,
      noReplyAt: tx.now,
      noReplySettledAt: tx.now,
      noReplyRule: input.rule,
      slaResult: letter.slaResult === null ? null : 'not_required',
    })
    .where(eq(ticketMessage.id, letter.id));
  await excludeFromRepeatContact(tx, input.ticketId, input.messageId);
  if (!tx.replay) {
    await tx.publish(ticketNoReplyMarkedEvent, {
      ticketId: input.ticketId,
      messageId: input.messageId,
    });
  }
  return true;
}

/** 致谢与确认（AC-TK-31）：标记无需回复、工单转已解决（流水线提交段，工单已锁住、核过仍在分诊中） */
export async function resolveThanks(
  tx: Tx,
  input: { readonly ticketId: string; readonly messageId: string },
): Promise<void> {
  await markNoReplyByRule(tx, { ...input, rule: 'thanks' });
  await applyTransition(tx, input.ticketId, 'thanks_detected', {
    actor: systemActor,
    cause: { messageId: input.messageId },
  });
}

/** 在来信上记命中的风险信号与判出的语言（流水线提交段） */
export async function recordLetterSignals(
  tx: Tx,
  input: {
    readonly ticketId: string;
    readonly messageId: string;
    readonly signals: readonly LetterRiskSignal[];
    readonly language: string | null;
  },
): Promise<void> {
  await tx.db
    .update(ticketMessage)
    .set({
      riskSignals: input.signals,
      ...(input.language ? { language: input.language } : {}),
    })
    .where(
      and(
        eq(ticketMessage.ticketId, input.ticketId),
        eq(ticketMessage.channelMessageId, input.messageId),
      ),
    );
}

/** 工单里除这封以外还有没有未回复来信（1.4：没有首次回复、没被标记无需回复的来信；流水线 ① 判致谢时用） */
export async function hasOtherUnrepliedInbound(
  db: DbExecutor,
  input: { readonly ticketId: string; readonly messageId: string },
): Promise<boolean> {
  const [row] = await db
    .select({ id: ticketMessage.id })
    .from(ticketMessage)
    .where(
      and(
        eq(ticketMessage.ticketId, input.ticketId),
        eq(ticketMessage.direction, 'inbound'),
        ne(ticketMessage.channelMessageId, input.messageId),
        isNull(ticketMessage.firstReplyAt),
        isNull(ticketMessage.noReplyAt),
      ),
    )
    .limit(1);
  return Boolean(row);
}
