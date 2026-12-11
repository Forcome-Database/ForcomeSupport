import { and, count, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import type { DbExecutor, Tx } from '../core';
import { entryCitation } from './schema';

/*
 * 条目被草稿引用的记录（P16「30 天命中」「引用它的最近工单」；待办 20）：第 21 张起草落库时调 recordCitations，一封草稿引用一个条目
 * 记一行；命中数按最近 30 天的行数算。
 */

/** 「近 30 天命中」的天数 */
export const CITATION_WINDOW_DAYS = 30;
/** 预览里「引用它的最近工单」最多几张 */
export const RECENT_CITATIONS = 3;

/** 记一封草稿引用了哪些条目（哪一版）；同一封草稿再记不重复 */
export async function recordCitations(
  tx: Tx,
  draft: { readonly draftRef: string; readonly ticketNumber: string },
  entries: readonly { readonly id: string; readonly version: number }[],
): Promise<void> {
  if (entries.length === 0) return;
  await tx.db
    .insert(entryCitation)
    .values(
      entries.map((cited) => ({
        entryId: cited.id,
        entryVersion: cited.version,
        ticketNumber: draft.ticketNumber,
        draftRef: draft.draftRef,
        citedAt: tx.now,
      })),
    )
    .onConflictDoNothing();
}

function windowStart(now: Date): Date {
  return new Date(now.getTime() - CITATION_WINDOW_DAYS * 86_400_000);
}

/** 各条目近 30 天的命中数（没有的不在结果里） */
export async function citationCounts(
  db: DbExecutor,
  entryIds: readonly string[],
  now: Date,
): Promise<Map<string, number>> {
  if (entryIds.length === 0) return new Map();
  const rows = await db
    .select({ entryId: entryCitation.entryId, n: count() })
    .from(entryCitation)
    .where(
      and(
        inArray(entryCitation.entryId, [...entryIds]),
        gte(entryCitation.citedAt, windowStart(now)),
      ),
    )
    .groupBy(entryCitation.entryId);
  return new Map(rows.map((row) => [row.entryId, row.n]));
}

/** 引用过这条的工单号，最近引用的在前（不按店铺过滤：由接口按查看者的范围挑） */
export async function citedTickets(db: DbExecutor, entryId: string): Promise<string[]> {
  const last = sql<Date>`max(${entryCitation.citedAt})`;
  const rows = await db
    .select({ ticketNumber: entryCitation.ticketNumber })
    .from(entryCitation)
    .where(eq(entryCitation.entryId, entryId))
    .groupBy(entryCitation.ticketNumber)
    .orderBy(desc(last))
    .limit(30);
  return rows.map((row) => row.ticketNumber);
}

/** 这张工单的草稿引用过条目没有（系统提议 FAQ 时：知识库有命中的不提议） */
export async function ticketHasCitation(db: DbExecutor, ticketNumber: string): Promise<boolean> {
  return (await db.$count(entryCitation, eq(entryCitation.ticketNumber, ticketNumber))) > 0;
}
