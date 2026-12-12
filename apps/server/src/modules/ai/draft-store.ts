import {
  draftVersionLabel,
  separatelyCountedSources,
  type DraftActionLine,
  type DraftSource,
  type Intent,
  type LetterDrafts,
  type SendDecision,
  type TicketDrafts,
} from '@forcome/contracts';
import { and, asc, desc, eq, gte, inArray, isNotNull, ne, notInArray, sql } from 'drizzle-orm';
import { createHash, randomUUID } from 'node:crypto';
import type { DbExecutor, Tx } from '../core';
import { ADOPTION_WINDOW_DAYS } from './draft-decide';
import type { ComputedDrafts } from './draft-compute';
import { draft } from './schema';

/*
 * ai.draft 的读写（规格 3.8、4.3；合并期待办 21）：
 * - insertDrafts：提交段（已锁工单、三条前提都过）写一组草稿，每版一行，版本号接着这封来信已有的往后排；
 * - adoptionStatsOf：采纳率因子（R-SD-05）要的该意图近 30 天的样本与采纳数——一封来信一个结果，只数流水线、恢复补跑、上线补跑的
 *   （坐席发起、风险工单、备用模型单独记，R-SD-04）；采纳结果由第 22 张按处置写，这之前样本为 0、因子取 1；
 * - ticketDrafts：读接口（GET /api/ai/tickets/{number}/drafts）：要回复的那封来信的最近一组流水线草稿与风险工单参考草稿。
 */

/** 审批项的规范化哈希（判断坐席改没改过审批项，第 22 张；规格 3.8 items_hash） */
export function itemsHash(lines: readonly DraftActionLine[]): string {
  const items = lines
    .filter((line) => line.group === 'approval')
    .map((line) => [
      line.action,
      line.target ?? '',
      line.amount ? `${line.amount.amount} ${line.amount.currency}` : '',
    ])
    .sort((a, b) => a.join('|').localeCompare(b.join('|')));
  return createHash('sha256').update(JSON.stringify(items)).digest('hex');
}

/** 写一组草稿（提交段）；返回各版的 id（按版本先后）与这一组的 batch id */
export async function insertDrafts(
  tx: Tx,
  input: {
    readonly ticketId: string;
    readonly messageId: string;
    readonly pipelineRunId: string;
    readonly intent: Intent | null;
    readonly drafts: ComputedDrafts;
    /** 提交段按当前值重判过的 */
    readonly sendDecision: SendDecision;
  },
): Promise<{ readonly batchId: string; readonly ids: readonly string[] }> {
  const { drafts } = input;
  const [last] = await tx.db
    .select({ max: sql<number | null>`max(${draft.versionNo})` })
    .from(draft)
    .where(eq(draft.messageId, input.messageId));
  const base = last?.max ?? 0;
  const batchId = randomUUID();
  const rows = await tx.db
    .insert(draft)
    .values(
      drafts.versions.map((version, index) => ({
        messageId: input.messageId,
        ticketId: input.ticketId,
        batchId,
        versionNo: base + index + 1,
        source: drafts.source,
        status: 'pending_review' as const,
        intent: input.intent,
        fallbackModel: drafts.fallbackModel,
        scheme: version.scheme,
        body: version.body,
        language: version.language,
        replyType: version.replyType,
        recommended: index === drafts.recommendIndex,
        recommendReason: drafts.recommendReason,
        singleVersionReason: drafts.singleVersionReason,
        uncertainty: drafts.uncertainty,
        facts: [...drafts.facts],
        knowledge: [...drafts.knowledge],
        missingBasis: [...drafts.missingBasis],
        basis: [...version.basis],
        unsupported: [...version.unsupported],
        actionLines: [...version.actionLines],
        commitment: version.commitment,
        checkResult: version.check,
        checkRuleVersion: version.check.ruleVersion,
        itemsHash: itemsHash(version.actionLines),
        confidence: drafts.confidence,
        basisCompleteness: Math.round(drafts.completeness * 100),
        sendDecision: input.sendDecision,
        modelCallIds: [...drafts.callIds],
        pipelineRunId: input.pipelineRunId,
        createdAt: tx.now,
        updatedAt: tx.now,
      })),
    )
    .returning({ id: draft.id, versionNo: draft.versionNo });
  return {
    batchId,
    ids: rows.sort((a, b) => a.versionNo - b.versionNo).map((row) => row.id),
  };
}

/** 采纳率因子的样本（见文件头） */
export async function adoptionStatsOf(
  db: DbExecutor,
  intent: Intent,
  now: Date,
): Promise<{ readonly samples: number; readonly adopted: number }> {
  const since = new Date(now.getTime() - ADOPTION_WINDOW_DAYS * 86_400_000);
  const [row] = await db
    .select({
      samples: sql<number>`count(DISTINCT ${draft.messageId})::int`,
      adopted: sql<number>`count(DISTINCT ${draft.messageId}) FILTER (WHERE ${draft.adoption}->>'result' = 'adopted')::int`,
    })
    .from(draft)
    .where(
      and(
        eq(draft.intent, intent),
        isNotNull(draft.adoption),
        notInArray(draft.source, [...separatelyCountedSources]),
        gte(sql`(${draft.adoption}->>'at')::timestamptz`, since),
      ),
    );
  return { samples: row?.samples ?? 0, adopted: row?.adopted ?? 0 };
}

type DraftRow = typeof draft.$inferSelect;

function groupOf(rows: readonly DraftRow[]): LetterDrafts | null {
  const first = rows[0];
  if (!first) return null;
  return {
    messageId: first.messageId,
    source: first.source,
    fallbackModel: first.fallbackModel,
    generatedAt: first.createdAt.toISOString(),
    singleVersionReason: first.singleVersionReason,
    recommendReason: first.recommendReason,
    uncertainty: first.uncertainty ?? null,
    facts: first.facts,
    knowledge: first.knowledge,
    missingBasis: first.missingBasis,
    sendDecision: first.sendDecision,
    versions: rows.map((row) => ({
      id: row.id,
      versionNo: row.versionNo,
      label: draftVersionLabel(row.versionNo),
      scheme: row.scheme,
      body: row.body,
      assetIds: row.assetIds,
      links: row.links,
      language: row.language,
      replyType: row.replyType,
      recommended: row.recommended,
      status: row.status,
      basis: row.basis,
      unsupported: row.unsupported,
      actionLines: row.actionLines,
      check: row.checkResult,
      translation: row.translation ?? null,
      version: row.version,
    })),
  };
}

/** 一封来信最近一组的草稿（参考草稿或其余来源）；已失效的不给 */
async function latestBatch(
  db: DbExecutor,
  messageId: string,
  reference: boolean,
): Promise<LetterDrafts | null> {
  const sourceCondition = reference
    ? eq(draft.source, 'risk_ticket' satisfies DraftSource)
    : ne(draft.source, 'risk_ticket' satisfies DraftSource);
  const [latest] = await db
    .select({ batchId: draft.batchId })
    .from(draft)
    .where(and(eq(draft.messageId, messageId), sourceCondition, ne(draft.status, 'invalidated')))
    .orderBy(desc(draft.createdAt), desc(draft.versionNo))
    .limit(1);
  if (!latest) return null;
  const rows = await db
    .select()
    .from(draft)
    .where(and(eq(draft.batchId, latest.batchId), ne(draft.status, 'invalidated')))
    .orderBy(asc(draft.versionNo));
  return groupOf(rows);
}

/** 读接口：要回复的那封来信的草稿（没有来信为两项都 null） */
export async function ticketDrafts(
  db: DbExecutor,
  messageId: string | null,
): Promise<TicketDrafts> {
  if (!messageId) return { drafts: null, reference: null };
  return {
    drafts: await latestBatch(db, messageId, false),
    reference: await latestBatch(db, messageId, true),
  };
}

/** 这几封来信里有风险工单参考草稿的（收件箱横幅「已预先起草参考草稿」） */
export async function messagesWithReference(
  db: DbExecutor,
  messageIds: readonly string[],
): Promise<Set<string>> {
  if (messageIds.length === 0) return new Set();
  const rows = await db
    .selectDistinct({ messageId: draft.messageId })
    .from(draft)
    .where(
      and(
        inArray(draft.messageId, [...messageIds]),
        eq(draft.source, 'risk_ticket'),
        ne(draft.status, 'invalidated'),
      ),
    );
  return new Set(rows.map((row) => row.messageId));
}

/** 写一版的中文译文（后台 ai.translate_draft）；草稿已不在或正文改过（版本变了）不写 */
export async function saveDraftTranslation(
  tx: Tx,
  input: {
    readonly draftId: string;
    readonly version: number;
    readonly translation: NonNullable<DraftRow['translation']>;
  },
): Promise<boolean> {
  const rows = await tx.db
    .update(draft)
    .set({ translation: input.translation, updatedAt: tx.now })
    .where(and(eq(draft.id, input.draftId), eq(draft.version, input.version)))
    .returning({ id: draft.id });
  return rows.length > 0;
}

/** 一版草稿（译文任务读） */
export async function draftById(db: DbExecutor, id: string): Promise<DraftRow | null> {
  const [row] = await db.select().from(draft).where(eq(draft.id, id));
  return row ?? null;
}
