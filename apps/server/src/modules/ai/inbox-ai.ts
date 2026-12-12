import { and, desc, eq, inArray } from 'drizzle-orm';
import { aiUnavailableSince, type AiBacklog } from '../integration';
import { earliestLetterAt, type InboxAi } from '../ticket';
import { messagesWithReference } from './draft-store';
import { pipelineRun } from './schema';

/*
 * ai 给别的界面的几项只读状态（合并期待办 18），经端口由组装根注入（ticket、integration 不依赖 ai）：
 * - inboxAi：收件箱的「AI 暂不可用」横幅、分诊中的重试时刻、AI 未处理的每一次失败、风险工单有没有参考草稿（ticket 的端口 InboxAi；
 *   参考草稿合并期待办 21）；
 * - pipelineBacklog：P26 模型熔断卡「排队等 AI 的来信 N 封 · 最早 hh:mm」（integration 的端口 AiBacklog）。
 */

export const inboxAi: InboxAi = {
  // 主备都不可用满 10 分钟、已经通知过（integration.model_availability_watch 每分钟判），到恢复为止
  unavailable: async (db) => (await aiUnavailableSince(db)) !== null,

  async retryAt(db, ticketIds) {
    if (ticketIds.length === 0) return new Map();
    const rows = await db
      .select({ ticketId: pipelineRun.ticketId, at: pipelineRun.nextAttemptAt })
      .from(pipelineRun)
      .where(
        and(inArray(pipelineRun.ticketId, [...ticketIds]), eq(pipelineRun.status, 'waiting_model')),
      )
      .orderBy(pipelineRun.createdAt);
    return new Map(rows.flatMap((row) => (row.at ? [[row.ticketId, row.at] as const] : [])));
  },

  async attempts(db, { ticketId, messageId }) {
    const runs = await db
      .select({ degradation: pipelineRun.degradation })
      .from(pipelineRun)
      .where(and(eq(pipelineRun.ticketId, ticketId), eq(pipelineRun.messageId, messageId)))
      .orderBy(desc(pipelineRun.createdAt));
    // 最近一次有模型失败的运行：补跑又没成的按补跑那一次写
    for (const { degradation } of runs) {
      const attempts = degradation.flatMap((item) =>
        item.attempt
          ? [{ attempt: item.attempt, at: item.at, tried: [...(item.tried ?? [])] }]
          : [],
      );
      if (attempts.length > 0) return attempts;
    }
    return [];
  },

  async referenceDraft(db, messageId) {
    return (await messagesWithReference(db, [messageId])).has(messageId);
  },
};

/** 在等模型重试（waiting_model）的来信封数与其中最早一封的到达时刻；没有积压为 null */
export const pipelineBacklog: AiBacklog = {
  async backlog(db) {
    const waiting = await db
      .selectDistinct({ messageId: pipelineRun.messageId })
      .from(pipelineRun)
      .where(eq(pipelineRun.status, 'waiting_model'));
    const earliest = await earliestLetterAt(
      db,
      waiting.map((r) => r.messageId),
    );
    return earliest && { count: waiting.length, earliest };
  },
};
