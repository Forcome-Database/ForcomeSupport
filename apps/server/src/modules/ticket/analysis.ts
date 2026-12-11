import {
  changeIntentMessages,
  type Intent,
  type LetterAnalysis,
  type Sentiment,
  type TicketChannel,
  type Site,
  type TicketUrgency,
} from '@forcome/contracts';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { lockForUpdate, recordAudit, type Actor, type DbExecutor, type Tx } from '../core';
import { ticketsChanged } from './changes';
import { customer, ticket, ticketMessage, type LetterAnalysisDetail } from './schema';

/*
 * 来信分析结果在 ticket 一侧的读写（规格 3.6、4.1 ③b，PRD R-AI-02、I26 ③；合并期待办 18）：
 * - triageFactsOf：分诊的上下文要的工单事实（店铺、站点、客户、订单号、来信自己的渠道与到达时刻）。
 * - recordAnalysis：流水线提交段把分诊结果写在来信上，工单的紧急度与截止日期随之更新（取最近一封客户来信的分析；流水线只为工单最后
 *   一封来信提交，所以写的就是它）。风险信号另由 recordRiskAnalysis 写（risk.ts）。
 * - letterAnalysisOf：P03 右栏「✦ AI 分析」卡与标题区的意图：工单最近一封客户来信的分析；系统按规则标记无需回复的（致谢、自动回复）
 *   不算。queueAnalysisOf：左栏队列一行的意图与情绪，同一口径。
 * - changeIntent：坐席改意图。改的是那封来信的 intent，模型给的留在 model_intent；再分析同一封来信（恢复补跑）不覆盖坐席改的；记审计。
 */

export interface TicketTriageFacts {
  readonly ticketId: string;
  readonly number: string;
  readonly storeId: string;
  readonly site: Site;
  readonly customerName: string;
  /** 工单关联的订单号（亚马逊订单号或 Shopify 订单名）；没关联为空 */
  readonly orderNumber: string | null;
  /** 来信自己的渠道与到达时刻 */
  readonly channel: TicketChannel;
  readonly receivedAt: Date;
}

/** 分诊要的工单事实；工单或来信不在了（被清空的开发数据）为 null */
export async function triageFactsOf(
  db: DbExecutor,
  input: { readonly ticketId: string; readonly messageId: string },
): Promise<TicketTriageFacts | null> {
  const [row] = await db
    .select({
      ticketId: ticket.id,
      number: ticket.number,
      storeId: ticket.storeId,
      site: ticket.site,
      customerName: customer.name,
      orderNumber: ticket.orderNumber,
      ticketChannel: ticket.channel,
      letterChannel: ticketMessage.channel,
      receivedAt: ticketMessage.receivedAt,
    })
    .from(ticketMessage)
    .innerJoin(ticket, eq(ticket.id, ticketMessage.ticketId))
    .innerJoin(customer, eq(customer.id, ticket.customerId))
    .where(
      and(
        eq(ticketMessage.ticketId, input.ticketId),
        eq(ticketMessage.channelMessageId, input.messageId),
      ),
    );
  if (!row) return null;
  const { ticketChannel, letterChannel, ...facts } = row;
  return { ...facts, channel: letterChannel ?? ticketChannel };
}

/** 这些来信里最早到达的时刻（P26「排队等 AI 的来信 N 封 · 最早 hh:mm」）；一封都不在为 null */
export async function earliestLetterAt(
  db: DbExecutor,
  messageIds: readonly string[],
): Promise<Date | null> {
  if (messageIds.length === 0) return null;
  const [row] = await db
    .select({ receivedAt: ticketMessage.receivedAt })
    .from(ticketMessage)
    .where(inArray(ticketMessage.channelMessageId, [...messageIds]))
    .orderBy(asc(ticketMessage.receivedAt))
    .limit(1);
  return row?.receivedAt ?? null;
}

/** 一封来信的分诊结果（ai 判好的；风险信号另写） */
export interface LetterAnalysisInput {
  readonly intent: Intent | null;
  readonly secondaryIntent: Intent | null;
  readonly sentiment: Sentiment;
  readonly language: string;
  readonly urgency: TicketUrgency;
  readonly dueDate: string | null;
  readonly certain: boolean;
  readonly detail: LetterAnalysisDetail;
}

/** 写一封来信的分诊结果与工单的紧急度、截止日期（流水线提交段，调用方已锁工单行） */
export async function recordAnalysis(
  tx: Tx,
  input: {
    readonly ticketId: string;
    readonly messageId: string;
    readonly runId: string;
    readonly analysis: LetterAnalysisInput;
  },
): Promise<void> {
  const { analysis } = input;
  await tx.db
    .update(ticketMessage)
    .set({
      // 坐席改过意图的不覆盖；模型这次给的另记
      intent: sql`CASE WHEN ${ticketMessage.intentCorrectedAt} IS NULL THEN ${analysis.intent} ELSE ${ticketMessage.intent} END`,
      modelIntent: analysis.intent,
      secondaryIntent: analysis.secondaryIntent,
      sentiment: analysis.sentiment,
      language: analysis.language,
      urgency: analysis.urgency,
      dueDate: analysis.dueDate,
      analysisCertain: analysis.certain,
      analysisRunId: input.runId,
      analyzedAt: tx.now,
      analysisDetail: analysis.detail,
    })
    .where(
      and(
        eq(ticketMessage.ticketId, input.ticketId),
        eq(ticketMessage.channelMessageId, input.messageId),
      ),
    );
  await tx.db
    .update(ticket)
    .set({
      urgency: analysis.urgency,
      dueDate: analysis.dueDate,
      version: sql`${ticket.version} + 1`,
    })
    .where(eq(ticket.id, input.ticketId));
  await ticketsChanged(tx);
}

/** 算意图与情绪的那封来信：客户来信里按归入顺序最后一封，系统按规则标记无需回复的（致谢、自动回复）不算 */
export const ANALYZED_LETTER = and(
  eq(ticketMessage.direction, 'inbound'),
  eq(ticketMessage.source, 'customer'),
  isNull(ticketMessage.noReplyRule),
)!;

/** 最近一封客户来信（上面的口径） */
async function latestLetter(db: DbExecutor, ticketId: string) {
  const [row] = await db
    .select()
    .from(ticketMessage)
    .where(and(eq(ticketMessage.ticketId, ticketId), ANALYZED_LETTER))
    .orderBy(desc(ticketMessage.attachedAt), desc(ticketMessage.receivedAt), desc(ticketMessage.id))
    .limit(1);
  return row ?? null;
}

/** 工单最近一封客户来信的分析（P03 右栏 AI 分析卡、标题区的意图）；还没分析为空 */
export async function letterAnalysisOf(
  db: DbExecutor,
  ticketId: string,
): Promise<LetterAnalysis | null> {
  const row = await latestLetter(db, ticketId);
  const detail = row?.analysisDetail;
  if (!row || !detail || !row.analyzedAt || !row.sentiment || !row.urgency) return null;
  const secondary = row.secondaryIntent === row.intent ? null : row.secondaryIntent;
  return {
    messageId: row.channelMessageId,
    at: row.analyzedAt.toISOString(),
    basis: [...detail.basis],
    intent: row.intent,
    modelIntent: row.modelIntent,
    correction:
      row.intentCorrectedAt && row.intentCorrectedByName
        ? { by: row.intentCorrectedByName, at: row.intentCorrectedAt.toISOString() }
        : null,
    intentExcerpt: detail.intentExcerpt,
    secondaryIntent: secondary,
    secondaryExcerpt: secondary ? detail.secondaryExcerpt : null,
    sentiment: row.sentiment,
    language: row.language,
    riskSignals: [...(row.riskSignals ?? [])],
    urgency: row.urgency,
    dueDate: row.dueDate,
    dueExcerpt: detail.dueExcerpt,
  };
}

/** 改意图被拒：改的不是最近一封来信（客户又来信了），或这封来信还没分析（409） */
export class ChangeIntentRefusedError extends Error {
  override readonly name = 'ChangeIntentRefusedError';

  constructor(reason: keyof typeof changeIntentMessages) {
    super(changeIntentMessages[reason]);
  }
}

/**
 * 坐席改意图（P01「改」、I26 ③）：改最近一封客户来信的意图，队列、标题区、筛选与报表随之按新值；改回模型给的值就不算改过。
 * 记审计「改意图」（前后值为意图）；值没变的什么都不做
 */
export async function changeIntent(
  tx: Tx,
  actor: Actor,
  input: { readonly ticketId: string; readonly messageId: string; readonly intent: Intent },
): Promise<void> {
  const [row] = await lockForUpdate(tx, 'ticket', ticket, input.ticketId);
  if (!row) throw new Error(`没有这张工单：${input.ticketId}`);
  const letter = await latestLetter(tx.db, input.ticketId);
  if (!letter || letter.channelMessageId !== input.messageId) {
    throw new ChangeIntentRefusedError('stale');
  }
  if (!letter.analyzedAt) throw new ChangeIntentRefusedError('notAnalyzed');
  if (letter.intent === input.intent) return;
  const corrected = input.intent !== letter.modelIntent;
  await tx.db
    .update(ticketMessage)
    .set({
      intent: input.intent,
      intentCorrectedAt: corrected ? tx.now : null,
      intentCorrectedByName: corrected ? (actor.kind === 'member' ? actor.name : '系统') : null,
    })
    .where(eq(ticketMessage.id, letter.id));
  await recordAudit(tx, actor, {
    action: 'ticket.change_intent',
    objectType: 'ticket',
    objectId: input.ticketId,
    objectLabel: row.number,
    storeId: row.storeId,
    before: { intent: letter.intent },
    after: { intent: input.intent },
  });
  await ticketsChanged(tx);
}
