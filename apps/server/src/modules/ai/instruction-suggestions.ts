import { startOfBusinessDate } from '@forcome/calendar';
import {
  instructionMessages,
  instructionSectionLabels,
  instructionSuggestionMessages,
  intentLabels,
  intents,
  intentSchema,
  type InstructionSuggestions,
  type Intent,
} from '@forcome/contracts';
import { and, asc, eq, gte, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { sentBodiesOfDrafts } from '../channel';
import {
  defineObjectJob,
  lockConfigRow,
  recordAudit,
  SYSTEM_STORE_SCOPE,
  transaction,
  type Actor,
  type DbExecutor,
  type JobContext,
  type Runtime,
  type Tx,
} from '../core';
import { ModelGateway, type IntegrationClients } from '../integration';
import { intentCorrectionsBetween, messageForAi, ticketNumbersOfMessages } from '../ticket';
import { instructionDetail, InstructionConflictError, writeDraft } from './instruction-store';
import { attemptFields, promptFrom, retryLater, throwIfAborted } from './model-jobs';
import { knowledgeInstructionsPromptV1, knowledgeInstructionsSchemaV1 } from './prompts/knowledge';
import { draft, weeklySuggestion, weeklySuggestionBatch } from './schema';

/*
 * 处理说明的本周修改建议（PRD R-KB-05、19-8，K21 右栏「✦ 本周修改建议」；规格 3.8 ai.weekly_suggestion；合并期待办 43）：
 * - 每周一 ai.knowledge_weekly（knowledge-jobs.ts）先给上周有材料的意图各排一个 ai.instruction_suggest（「周 + 意图」一个任务，
 *   已有这一批的不再排），与知识缺口的聚类互不牵连。材料取这周一 00:00（北京时间）之前 7 天：该意图被坐席改了才发出的草稿（附 AI
 *   草稿与实际发出的正文）、坐席拒绝的草稿（附原因）、意图纠正（模型判成这个意图被改走的，与被改成这个意图的，附来信）。
 * - 起草走 knowledge 用途的 knowledge.instructions@v1（工具调用 + zod）：哪一段（封闭枚举）、什么类别、改成什么（一句与这一段的全文）、
 *   依据哪几张工单。工单号由代码核对确在这次的材料里，编造的丢掉，一张都不剩的整条丢掉；材料里客户与坐席写的字是 untrusted_json。
 *   主备都不可用按 E-03 重试，用尽记 failed_at，卡上不出。
 * - 采纳：写进该意图的全局草稿（没有草稿就由发布版本建一个），照常过发布门才能发布；起草时这一段的正文（base_text）与现在草稿里的
 *   不一样了（别人已改过这段）就 409，请手动对照，免得覆盖。忽略：只记处置。两者都记审计。
 * 开发与 e2e 的 Fake 模型按材料照着写（fake-model.ts）；e2e 经开发接口 /api/dev/instruction-suggestions 按「到此刻的 7 天」排一次。
 */

/** 材料与卡头依据的统计窗口：周一之前 7 天 */
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
/** 材料里每段正文最多这么多字 */
const MATERIAL_MAX_CHARS = 1500;
/** 每个意图最多带这么多条材料（新的在后，取最近的） */
const MATERIAL_MAX_ITEMS = 40;

export const instructionSuggestJob = defineObjectJob(
  'ai.instruction_suggest',
  z.object({
    /** 周一的营业日：这一批的键 */
    week: z.iso.date(),
    intent: intentSchema,
    /** 材料的窗口 [from, to) */
    from: z.iso.datetime(),
    to: z.iso.datetime(),
    ...attemptFields,
  }),
  (payload) => `${payload.week}:${payload.intent}`,
);
export type InstructionSuggestPayload = z.infer<typeof instructionSuggestJob.payload>;

export interface InstructionSuggestionDeps {
  readonly clients: IntegrationClients;
}

const clip = (text: string) =>
  text.length > MATERIAL_MAX_CHARS ? `${text.slice(0, MATERIAL_MAX_CHARS)}……` : text;

/** 交给模型的一条材料 */
type MaterialItem =
  | {
      readonly ticket: string;
      readonly type: 'modified';
      readonly draft: string;
      readonly sent: string;
    }
  | {
      readonly ticket: string;
      readonly type: 'rejected';
      readonly reason: string | null;
      readonly draft: string;
    }
  | {
      readonly ticket: string;
      readonly type: 'intent_corrected';
      readonly judgedAs: string;
      readonly correctedTo: string;
      readonly letter: string;
    };

export interface SuggestionMaterial {
  readonly items: readonly MaterialItem[];
  readonly basis: {
    readonly modified: number;
    readonly rejected: number;
    readonly corrected: number;
  };
}

/** 一个意图在 [from, to) 的材料（见文件头） */
export async function suggestionMaterial(
  db: DbExecutor,
  intent: Intent,
  from: Date,
  to: Date,
): Promise<SuggestionMaterial> {
  const adoptedAt = sql<Date>`(${draft.adoption}->>'at')::timestamptz`;
  const modified = await db
    .select({ id: draft.id, messageId: draft.messageId, body: draft.body })
    .from(draft)
    .where(
      and(
        eq(draft.intent, intent),
        sql`${draft.adoption}->>'result' = 'modified'`,
        gte(adoptedAt, from),
        lt(adoptedAt, to),
      ),
    )
    .orderBy(asc(adoptedAt));
  const rejected = await db
    .select({
      messageId: draft.messageId,
      body: draft.body,
      reason: sql<string | null>`${draft.adoption}->>'reason'`,
    })
    .from(draft)
    .where(
      and(
        eq(draft.intent, intent),
        eq(draft.status, 'rejected'),
        gte(draft.updatedAt, from),
        lt(draft.updatedAt, to),
      ),
    )
    .orderBy(asc(draft.updatedAt));
  const corrections = (await intentCorrectionsBetween(db, from, to)).filter(
    (c) => c.modelIntent !== c.intent && (c.modelIntent === intent || c.intent === intent),
  );
  const numbers = await ticketNumbersOfMessages(db, SYSTEM_STORE_SCOPE, [
    ...modified.map((d) => d.messageId),
    ...rejected.map((d) => d.messageId),
  ]);
  const sent = await sentBodiesOfDrafts(
    db,
    modified.map((d) => d.id),
  );
  const items: MaterialItem[] = [];
  for (const d of modified) {
    const ticket = numbers.get(d.messageId);
    const body = sent.get(d.id);
    if (ticket && body !== undefined) {
      items.push({ ticket, type: 'modified', draft: clip(d.body), sent: clip(body) });
    }
  }
  for (const d of rejected) {
    const ticket = numbers.get(d.messageId);
    if (ticket) items.push({ ticket, type: 'rejected', reason: d.reason, draft: clip(d.body) });
  }
  for (const c of corrections) {
    const letter = await messageForAi(db, c.messageId);
    items.push({
      ticket: c.ticketNumber,
      type: 'intent_corrected',
      judgedAs: c.modelIntent ? intentLabels[c.modelIntent] : '无法识别意图',
      correctedTo: c.intent ? intentLabels[c.intent] : '无法识别意图',
      letter: clip(letter ? `${letter.subject}\n${letter.body}` : ''),
    });
  }
  const count = (type: MaterialItem['type']) => items.filter((i) => i.type === type).length;
  return {
    items: items.slice(-MATERIAL_MAX_ITEMS),
    basis: {
      modified: count('modified'),
      rejected: count('rejected'),
      corrected: count('intent_corrected'),
    },
  };
}

/** 一周的窗口：周一 00:00（北京时间）之前 7 天 */
export function weekWindow(week: string): { from: Date; to: Date } {
  const to = startOfBusinessDate(week);
  return { from: new Date(to.getTime() - WEEK_MS), to };
}

async function batchOf(db: DbExecutor, week: string, intent: Intent) {
  const [row] = await db
    .select()
    .from(weeklySuggestionBatch)
    .where(and(eq(weeklySuggestionBatch.week, week), eq(weeklySuggestionBatch.intent, intent)));
  return row ?? null;
}

/**
 * 给有材料、还没有这一批的意图各排一次起草（每周一，或开发接口按到此刻的 7 天）；返回排了几个意图
 */
export async function requestInstructionSuggestions(
  runtime: Runtime,
  week: string,
  window: { readonly from: Date; readonly to: Date } = weekWindow(week),
): Promise<Intent[]> {
  const wanted: Intent[] = [];
  for (const intent of intents) {
    if (await batchOf(runtime.db, week, intent)) continue;
    const material = await suggestionMaterial(runtime.db, intent, window.from, window.to);
    if (material.items.length > 0) wanted.push(intent);
  }
  if (wanted.length === 0) return [];
  await transaction(runtime, async (tx) => {
    for (const intent of wanted) {
      await tx.enqueue(instructionSuggestJob, {
        week,
        intent,
        from: window.from.toISOString(),
        to: window.to.toISOString(),
        attempt: 1,
        firstFailureAt: null,
      });
    }
  });
  return wanted;
}

/** 模型给的工单号只留材料里有的（去重、按材料里的写法）；一张都不剩为空 */
export function verifiedTickets(
  cited: readonly string[],
  material: readonly MaterialItem[],
): string[] {
  const known = new Set(material.map((item) => item.ticket));
  return [...new Set(cited.map((ticket) => ticket.trim()))].filter((ticket) => known.has(ticket));
}

/** 起草一个意图这一周的建议（见文件头）；已有这一批的不再起草 */
export async function suggestForIntent(
  deps: InstructionSuggestionDeps,
  payload: InstructionSuggestPayload,
  { runtime, logger, signal }: Pick<JobContext, 'runtime' | 'logger' | 'signal'>,
): Promise<'written' | 'retrying' | 'failed' | 'skipped'> {
  const { week, intent } = payload;
  if (await batchOf(runtime.db, week, intent)) return 'skipped';
  const material = await suggestionMaterial(
    runtime.db,
    intent,
    new Date(payload.from),
    new Date(payload.to),
  );
  if (material.items.length === 0) return 'skipped';
  const current = await instructionDetail(runtime.db, intent, null);
  const sections = Object.fromEntries(
    Object.entries(current.sections).map(([key, text]) => [
      key,
      { name: instructionSectionLabels[key as keyof typeof instructionSectionLabels], text },
    ]),
  );
  const gateway = new ModelGateway({ runtime, clients: deps.clients, logger });
  const outcome = await gateway.callModel('knowledge', {
    attempt: payload.attempt,
    signal,
    prompt: (versions) =>
      promptFrom(
        [knowledgeInstructionsPromptV1],
        [knowledgeInstructionsSchemaV1],
        'knowledge',
        versions,
        (tool) => ({
          intent: `${intentLabels[intent]}（${intent}）`,
          tool,
          sections: JSON.stringify(sections),
          material: JSON.stringify(material.items),
        }),
      ),
  });
  throwIfAborted(outcome);
  if (!outcome.ok) {
    const next = await transaction(runtime, async (tx) => {
      const at = await retryLater(tx, payload, outcome, ({ startAfter, ...rest }) =>
        tx.enqueue(instructionSuggestJob, { ...payload, ...rest }, { startAfter }),
      );
      if (!at) {
        await tx.db
          .insert(weeklySuggestionBatch)
          .values({
            week,
            intent,
            basis: material.basis,
            failedAt: tx.now,
            modelCallIds: [...outcome.callIds],
            createdAt: tx.now,
          })
          .onConflictDoNothing();
      }
      return at;
    });
    logger.warn(
      { week, intent, attempt: payload.attempt, reason: outcome.reason, next },
      next
        ? '处理说明的修改建议没有生成出来，按 E-03 再排一次'
        : '处理说明的修改建议重试用尽，这一周不出',
    );
    return next ? 'retrying' : 'failed';
  }
  const kept = outcome.output.suggestions.flatMap((s) => {
    const tickets = verifiedTickets(s.tickets, material.items);
    return tickets.length > 0 ? [{ ...s, tickets }] : [];
  });
  const written = await transaction(runtime, async (tx) => {
    const [batch] = await tx.db
      .insert(weeklySuggestionBatch)
      .values({
        week,
        intent,
        basis: material.basis,
        generatedAt: tx.now,
        modelCallIds: [...outcome.callIds],
        createdAt: tx.now,
      })
      .onConflictDoNothing()
      .returning();
    if (!batch) return false;
    for (const [position, s] of kept.entries()) {
      await tx.db.insert(weeklySuggestion).values({
        batchId: batch.id,
        position: position + 1,
        section: s.section,
        category: s.category,
        change: s.change.trim(),
        revisedText: s.revisedText.trim(),
        baseText: current.sections[s.section],
        tickets: s.tickets,
        status: 'pending',
      });
    }
    return true;
  });
  logger.info(
    { week, intent, suggested: outcome.output.suggestions.length, kept: kept.length },
    written ? '处理说明的修改建议已生成' : '这一周的修改建议已有，这次不写',
  );
  return written ? 'written' : 'skipped';
}

// ---------------------------------------------------------------- P19 的读与处置

/** 一个意图最近一批生成出来的建议（卡上只出最近一周的；没有为 null） */
export async function instructionSuggestions(
  db: DbExecutor,
  intent: Intent,
): Promise<InstructionSuggestions | null> {
  const [batch] = await db
    .select()
    .from(weeklySuggestionBatch)
    .where(
      and(
        eq(weeklySuggestionBatch.intent, intent),
        sql`${weeklySuggestionBatch.generatedAt} IS NOT NULL`,
      ),
    )
    .orderBy(sql`${weeklySuggestionBatch.week} DESC`)
    .limit(1);
  if (!batch?.generatedAt) return null;
  const items = await db
    .select()
    .from(weeklySuggestion)
    .where(eq(weeklySuggestion.batchId, batch.id))
    .orderBy(asc(weeklySuggestion.position));
  return {
    intent,
    generatedAt: batch.generatedAt.toISOString(),
    basis: batch.basis,
    items: items.map((item) => ({
      id: item.id,
      section: item.section,
      category: item.category,
      change: item.change,
      revisedText: item.revisedText,
      tickets: item.tickets,
      status: item.status,
      decidedBy: item.decidedByName,
      decidedAt: item.decidedAt?.toISOString() ?? null,
    })),
  };
}

/** 处置被拒（409）：已处置过、这一段已被改过 */
export class SuggestionDecisionError extends Error {
  override readonly name = 'SuggestionDecisionError';
}

/** 处置的建议不存在（404） */
export class SuggestionNotFoundError extends Error {
  override readonly name = 'SuggestionNotFoundError';

  constructor() {
    super('没有这条建议');
  }
}

async function lockSuggestion(tx: Tx, id: string) {
  const [row] = await lockConfigRow(tx, weeklySuggestion, eq(weeklySuggestion.id, id), 'update');
  if (!row) throw new SuggestionNotFoundError();
  if (row.status !== 'pending')
    throw new SuggestionDecisionError(instructionSuggestionMessages.decided);
  const [batch] = await tx.db
    .select()
    .from(weeklySuggestionBatch)
    .where(eq(weeklySuggestionBatch.id, row.batchId));
  return { row, intent: batch!.intent };
}

function decidedBy(actor: Actor) {
  return actor.kind === 'member'
    ? { decidedById: actor.memberId, decidedByName: actor.name }
    : { decidedById: null, decidedByName: '系统' };
}

/** 采纳：这一段写进全局草稿（见文件头）；返回意图 */
export async function adoptSuggestion(tx: Tx, actor: Actor, id: string): Promise<Intent> {
  const { row, intent } = await lockSuggestion(tx, id);
  const current = await instructionDetail(tx.db, intent, null);
  if (current.sections[row.section] !== row.baseText) {
    throw new SuggestionDecisionError(instructionSuggestionMessages.sectionChanged);
  }
  const drafted = await writeDraft(
    tx,
    actor,
    intent,
    { platform: null, storeId: null },
    { sections: { [row.section]: row.revisedText } },
    { source: 'suggestion' },
  ).catch((error: unknown) => {
    if (error instanceof InstructionConflictError) {
      throw new SuggestionDecisionError(instructionMessages.stale);
    }
    throw error;
  });
  await tx.db
    .update(weeklySuggestion)
    .set({
      status: 'adopted',
      decidedAt: tx.now,
      ...decidedBy(actor),
      draftVersionId: drafted.id,
      version: sql`${weeklySuggestion.version} + 1`,
    })
    .where(eq(weeklySuggestion.id, id));
  await recordAudit(tx, actor, {
    action: 'setting.instruction_suggestion_adopt',
    objectType: 'setting',
    objectId: id,
    objectLabel: `处理规则 · 处理说明 · ${intentLabels[intent]} · 修改建议`,
    before: {
      intent,
      section: row.section,
      change: row.change,
      tickets: row.tickets,
      status: 'pending',
      draftNo: null,
    },
    after: {
      intent,
      section: row.section,
      change: row.change,
      tickets: row.tickets,
      status: 'adopted',
      draftNo: drafted.versionNo,
    },
  });
  return intent;
}

/** 忽略：只记处置与审计；返回意图 */
export async function ignoreSuggestion(tx: Tx, actor: Actor, id: string): Promise<Intent> {
  const { row, intent } = await lockSuggestion(tx, id);
  await tx.db
    .update(weeklySuggestion)
    .set({
      status: 'ignored',
      decidedAt: tx.now,
      ...decidedBy(actor),
      version: sql`${weeklySuggestion.version} + 1`,
    })
    .where(eq(weeklySuggestion.id, id));
  await recordAudit(tx, actor, {
    action: 'setting.instruction_suggestion_ignore',
    objectType: 'setting',
    objectId: id,
    objectLabel: `处理规则 · 处理说明 · ${intentLabels[intent]} · 修改建议`,
    before: {
      intent,
      section: row.section,
      change: row.change,
      tickets: row.tickets,
      status: 'pending',
      draftNo: null,
    },
    after: {
      intent,
      section: row.section,
      change: row.change,
      tickets: row.tickets,
      status: 'ignored',
      draftNo: null,
    },
  });
  return intent;
}
