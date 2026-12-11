import { addDays, businessDate, startOfBusinessDate } from '@forcome/calendar';
import {
  daysUntilExpiry,
  KNOWLEDGE_EXPIRING_DAYS,
  knowledgeAccessOf,
  knowledgeLayers,
  knowledgeReviewSourceLabels,
  knowledgeReviewSources,
  reviewerRoleOf,
  type KnowledgeReviewSource,
} from '@forcome/contracts';
import { and, asc, eq, gte, isNull, lt, lte, ne, or } from 'drizzle-orm';
import {
  announceChange,
  handleByBusinessDate,
  handleJob,
  transaction,
  type AnyJobHandler,
  type Logger,
  type Runtime,
} from '../core';
import type { IntegrationClients } from '../integration';
import { listMembersWithRoles, notifyByRule } from '../org';
import { refreshEmbeddings } from './embedding';
import { embedEntriesJob, expiryRemindersJob, reviewDigestJob } from './job-definitions';
import { entry, review } from './schema';

/*
 * knowledge 的后台任务（规格 1.4、3.7，PRD 11.4；待办 20）：
 * - knowledge.expiry_reminders（每天 08:00）：7 天内到期、还没为这个到期日提醒过的，通知负责人；过了到期日的置 expired
 *   （检索自己也按当天判，不等它）；
 * - knowledge.review_digest（每天 09:30）：给每位审核人一条分给自己的待审核汇总，昨天没有新增的不发；按天幂等；
 * - knowledge.embed_entries：补算嵌入。
 */

/** 通知的写法（11.4「AI 类通知的写法」）；7 天以内才提醒到的（到期日改近了、停机几天）按剩几天写 */
export const KNOWLEDGE_NOTICES = {
  expiring: {
    title: (days: number) => (days <= 0 ? '知识条目今天到期' : `知识条目 ${days} 天后过期`),
    body: (title: string, validUntil: string) =>
      `${title} · ${validUntil} 到期，请更新或延长有效期`,
    label: (title: string) => `P16 · ${title}`,
  },
  digest: {
    title: (n: number) => `知识库待审核 ${n} 条`,
    body: (added: number, sources: string) => `昨天新增 ${added} 条 · ${sources}`,
    label: 'P16 · 待审核',
  },
} as const;

/** 到期提醒与过期（见文件头）；返回提醒、置过期的条数 */
export async function remindExpiring(
  runtime: Runtime,
  logger: Logger,
): Promise<{ readonly reminded: number; readonly expired: number }> {
  return transaction(runtime, async (tx) => {
    const today = businessDate(tx.now);
    const due = await tx.db
      .select({
        id: entry.id,
        title: entry.title,
        ownerId: entry.ownerId,
        validUntil: entry.validUntil,
      })
      .from(entry)
      .where(
        and(
          eq(entry.status, 'active'),
          gte(entry.validUntil, today),
          lte(entry.validUntil, addDays(today, KNOWLEDGE_EXPIRING_DAYS)),
          or(isNull(entry.expiryRemindedFor), ne(entry.expiryRemindedFor, entry.validUntil)),
        ),
      )
      .orderBy(asc(entry.validUntil), asc(entry.title));
    for (const row of due) {
      const validUntil = row.validUntil!;
      const copy = KNOWLEDGE_NOTICES.expiring;
      const delivered = await notifyByRule(
        tx,
        'knowledge_entry_expiring',
        { people: { entry_owner: row.ownerId ? [row.ownerId] : [] } },
        {
          title: copy.title(daysUntilExpiry(validUntil, today)!),
          body: copy.body(row.title, validUntil),
          object: { type: 'knowledge_entry', id: row.id, label: copy.label(row.title) },
        },
      );
      if (delivered.length === 0) {
        logger.warn(
          { entryId: row.id, title: row.title },
          '知识条目快到期，负责人不在职，没有人收到提醒',
        );
      }
      await tx.db.update(entry).set({ expiryRemindedFor: validUntil }).where(eq(entry.id, row.id));
    }
    const expired = await tx.db
      .update(entry)
      .set({ status: 'expired' })
      .where(and(eq(entry.status, 'active'), lt(entry.validUntil, today)))
      .returning({ id: entry.id });
    if (due.length > 0 || expired.length > 0) await announceChange(tx, { topic: 'knowledge' });
    return { reminded: due.length, expired: expired.length };
  });
}

/** 「FAQ 候选 2 条、✦ 缺口起草 1 条」：按来源数一遍，没有的不写 */
function bySource(sources: readonly KnowledgeReviewSource[]): string {
  return knowledgeReviewSources
    .map((source) => ({ source, n: sources.filter((s) => s === source).length }))
    .filter(({ n }) => n > 0)
    .map(({ source, n }) => `${knowledgeReviewSourceLabels[source]} ${n} 条`)
    .join('、');
}

/** 某一天（北京时间）早上的待审核汇总：每位审核人一条；返回发给了几个人 */
export async function sendReviewDigest(runtime: Runtime, date: string): Promise<number> {
  return transaction(runtime, async (tx) => {
    const pending = await tx.db
      .select({ layer: review.layer, source: review.source, submittedAt: review.submittedAt })
      .from(review)
      .where(eq(review.status, 'pending'));
    if (pending.length === 0) return 0;
    const from = startOfBusinessDate(addDays(date, -1));
    const to = startOfBusinessDate(date);
    const roles = [...new Set(knowledgeLayers.map(reviewerRoleOf))];
    let sent = 0;
    for (const member of await listMembersWithRoles(tx.db, roles)) {
      const { review: layers } = knowledgeAccessOf(member.roles);
      const mine = pending.filter((row) => layers.includes(row.layer));
      const added = mine.filter((row) => row.submittedAt >= from && row.submittedAt < to);
      if (added.length === 0) continue;
      const copy = KNOWLEDGE_NOTICES.digest;
      await notifyByRule(
        tx,
        'knowledge_review_digest',
        { people: { knowledge_reviewer: [member.id] } },
        {
          title: copy.title(mine.length),
          body: copy.body(added.length, bySource(mine.map((row) => row.source))),
          object: { type: 'knowledge_review', id: date, label: copy.label },
        },
      );
      sent += 1;
    }
    return sent;
  });
}

export function createKnowledgeJobHandlers(deps: {
  readonly clients: IntegrationClients;
}): AnyJobHandler[] {
  return [
    handleJob(expiryRemindersJob, async (_payload, { runtime, logger }) => {
      const report = await remindExpiring(runtime, logger);
      if (report.reminded > 0 || report.expired > 0) logger.info(report, '知识条目的到期检查');
    }),
    handleByBusinessDate(reviewDigestJob, async (date, { runtime }) => {
      await sendReviewDigest(runtime, date);
    }),
    handleJob(embedEntriesJob, async (_payload, { runtime, logger, signal }) => {
      const done = await refreshEmbeddings({ runtime, clients: deps.clients, logger }, signal);
      if (done) logger.info({ done }, '补算了知识条目的嵌入');
    }),
  ];
}
