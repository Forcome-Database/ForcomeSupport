import type { Intent, MessageTranslation, TicketSummary } from '@forcome/contracts';
import { and, asc, eq, gte, isNull, lt } from 'drizzle-orm';
import { listMessageSummaries } from '../channel';
import { SYSTEM_STORE_SCOPE, type DbExecutor, type Tx } from '../core';
import { ticketsChanged } from './changes';
import { ticket, ticketMessage } from './schema';

/*
 * 交给 ai 的工单与来信，以及 ai 写回的译文与摘要（合并期第 6 片，待办 07；规格 3.6、4.6「其余用途」）。ai 读不了 ticket 的表，
 * 经这里读写：
 * - translate：非中文来信入库（ticket.inbound_ready）后生成中文译文，写在这封来信上，带生成时刻与依据的原文语言（R-LG-01、R-AI-01）；
 *   主备都不可用、重试用尽时记放弃的时刻（I4「暂无译文」），之后再成功时清掉。
 * - summarize：工单来信或回复变化后（合并 1 分钟内的变化）写对话摘要，带生成时刻与依据到哪一封（R-AI-01）。
 * 消息的 id 一律是 channel.message 的 id（与 ticket.inbound_ready、P05 详情里的一致）。后台任务读，不受店铺范围限制。
 */

/** 交给模型的一封消息 */
export interface AiMessage {
  /** channel.message 的 id */
  readonly id: string;
  readonly ticketId: string;
  readonly direction: 'inbound' | 'outbound';
  readonly subject: string;
  /** 显示的正文（与 P05 一致：纯文本优先，只有 HTML 时转成文字，Shopify 联系表单只取留言） */
  readonly body: string;
  readonly receivedAt: Date;
}

/** 一封来信的译文状态 */
export interface AiTranslationState {
  readonly translatedAt: Date | null;
  readonly failedAt: Date | null;
}

/** 一封工单里的消息（不在工单里的为 null） */
export async function messageForAi(
  db: DbExecutor,
  messageId: string,
): Promise<(AiMessage & { readonly translation: AiTranslationState }) | null> {
  const [link] = await db
    .select({
      ticketId: ticketMessage.ticketId,
      direction: ticketMessage.direction,
      translatedAt: ticketMessage.translatedAt,
      failedAt: ticketMessage.translationFailedAt,
    })
    .from(ticketMessage)
    .where(eq(ticketMessage.channelMessageId, messageId));
  if (!link) return null;
  const [summary] = await listMessageSummaries(db, SYSTEM_STORE_SCOPE, [messageId]);
  if (!summary) return null;
  return {
    id: messageId,
    ticketId: link.ticketId,
    direction: link.direction,
    subject: summary.subject,
    body: summary.body,
    receivedAt: summary.receivedAt,
    translation: { translatedAt: link.translatedAt, failedAt: link.failedAt },
  };
}

/** 一张工单的对话（来信与归到这里的我方回复，按到达先后）与现有摘要依据到哪一封 */
export async function conversationForAi(
  db: DbExecutor,
  ticketId: string,
): Promise<{
  readonly ticketId: string;
  readonly messages: readonly AiMessage[];
  readonly summary: string | null;
  readonly summaryMessageId: string | null;
} | null> {
  const [row] = await db
    .select({
      id: ticket.id,
      summary: ticket.summary,
      summaryMessageId: ticket.summaryMessageId,
    })
    .from(ticket)
    .where(eq(ticket.id, ticketId));
  if (!row) return null;
  const links = await db
    .select({ id: ticketMessage.channelMessageId, direction: ticketMessage.direction })
    .from(ticketMessage)
    .where(eq(ticketMessage.ticketId, ticketId))
    .orderBy(asc(ticketMessage.receivedAt), asc(ticketMessage.createdAt));
  const summaries = await listMessageSummaries(
    db,
    SYSTEM_STORE_SCOPE,
    links.map((l) => l.id),
  );
  const byId = new Map(summaries.map((s) => [s.id, s]));
  const messages = links.flatMap((link) => {
    const s = byId.get(link.id);
    return s
      ? [
          {
            id: link.id,
            ticketId,
            direction: link.direction,
            subject: s.subject,
            body: s.body,
            receivedAt: s.receivedAt,
          },
        ]
      : [];
  });
  return { ticketId, messages, summary: row.summary, summaryMessageId: row.summaryMessageId };
}

/** 写一封来信的中文译文（清掉之前放弃的标记）；已有译文的不覆盖，返回是否写了 */
export async function recordTranslation(
  tx: Tx,
  messageId: string,
  translation: { readonly text: string; readonly sourceLanguage: string },
): Promise<boolean> {
  const updated = await tx.db
    .update(ticketMessage)
    .set({
      translation: translation.text,
      translationSourceLanguage: translation.sourceLanguage,
      translatedAt: tx.now,
      translationFailedAt: null,
    })
    .where(and(eq(ticketMessage.channelMessageId, messageId), isNull(ticketMessage.translatedAt)))
    .returning({ id: ticketMessage.id });
  if (updated.length > 0) await ticketsChanged(tx);
  return updated.length > 0;
}

/** 主备都不可用、重试用尽：记放弃的时刻（I4「暂无译文」）；已有译文的不记 */
export async function recordTranslationFailed(tx: Tx, messageId: string): Promise<void> {
  const updated = await tx.db
    .update(ticketMessage)
    .set({ translationFailedAt: tx.now })
    .where(and(eq(ticketMessage.channelMessageId, messageId), isNull(ticketMessage.translatedAt)))
    .returning({ id: ticketMessage.id });
  if (updated.length > 0) await ticketsChanged(tx);
}

/** 写工单的对话摘要：依据到 messageId 这一封 */
export async function recordSummary(
  tx: Tx,
  ticketId: string,
  summary: { readonly text: string; readonly messageId: string },
): Promise<void> {
  await tx.db
    .update(ticket)
    .set({ summary: summary.text, summaryAt: tx.now, summaryMessageId: summary.messageId })
    .where(eq(ticket.id, ticketId));
  await ticketsChanged(tx);
}

/** P05 详情：工单里各封来信的译文（含放弃的），按消息 id */
export function translationsOf(
  rows: readonly {
    readonly channelMessageId: string;
    readonly translation: string | null;
    readonly translationSourceLanguage: string | null;
    readonly translatedAt: Date | null;
    readonly translationFailedAt: Date | null;
  }[],
): MessageTranslation[] {
  return rows.flatMap((row): MessageTranslation[] => {
    if (row.translatedAt && row.translation !== null) {
      return [
        {
          messageId: row.channelMessageId,
          text: row.translation,
          sourceLanguage: row.translationSourceLanguage,
          at: row.translatedAt.toISOString(),
        },
      ];
    }
    if (row.translationFailedAt) {
      return [
        {
          messageId: row.channelMessageId,
          text: null,
          sourceLanguage: null,
          at: row.translationFailedAt.toISOString(),
        },
      ];
    }
    return [];
  });
}

/** P05 详情：对话摘要 */
export function summaryOf(row: {
  readonly summary: string | null;
  readonly summaryAt: Date | null;
  readonly summaryMessageId: string | null;
}): TicketSummary | null {
  if (row.summary === null || !row.summaryAt) return null;
  return { text: row.summary, at: row.summaryAt.toISOString(), messageId: row.summaryMessageId };
}

/** 一次意图纠正（坐席在 P01–P03 改了 AI 判的意图，I26 ③） */
export interface IntentCorrection {
  readonly ticketNumber: string;
  /** 改的那封来信（channel.message 的 id） */
  readonly messageId: string;
  readonly modelIntent: Intent | null;
  readonly intent: Intent | null;
  readonly at: Date;
}

/**
 * 一段时间里的意图纠正（处理说明的每周修改建议，R-KB-05，合并期待办 43）：改的时刻落在 [from, to) 的、现在仍与模型判的不一样的；
 * 按改的先后
 */
export async function intentCorrectionsBetween(
  db: DbExecutor,
  from: Date,
  to: Date,
): Promise<IntentCorrection[]> {
  const rows = await db
    .select({
      ticketNumber: ticket.number,
      messageId: ticketMessage.channelMessageId,
      modelIntent: ticketMessage.modelIntent,
      intent: ticketMessage.intent,
      at: ticketMessage.intentCorrectedAt,
    })
    .from(ticketMessage)
    .innerJoin(ticket, eq(ticket.id, ticketMessage.ticketId))
    .where(and(gte(ticketMessage.intentCorrectedAt, from), lt(ticketMessage.intentCorrectedAt, to)))
    .orderBy(asc(ticketMessage.intentCorrectedAt));
  return rows.flatMap((row) => (row.at ? [{ ...row, at: row.at }] : []));
}
