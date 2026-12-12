import type { SendDecision } from '@forcome/contracts';
import { z } from 'zod';
import {
  defineObjectJob,
  handleJob,
  systemActor,
  transaction,
  type AnyJobHandler,
  type JobContext,
  type Tx,
} from '../core';
import { ModelGateway, type IntegrationClients } from '../integration';
import { recordCitations, recordGap } from '../knowledge';
import { applyTransition, riskFactsOf } from '../ticket';
import type { ComputedDrafts } from './draft-compute';
import { LOW_CONFIDENCE } from './draft-decide';
import { draftById, insertDrafts, saveDraftTranslation } from './draft-store';
import { attemptFields, promptFrom, retryLater, throwIfAborted } from './model-jobs';
import { isChineseLanguage } from './language';
import type { PipelineRunView } from './pipeline';
import { backTranslatePromptV1, backTranslateSchemaV1 } from './prompts/translate-reply';
import type { TriageDecision } from './triage-decide';

/*
 * 草稿的提交段（规格 4.0 提交段、4.1 ⑤、3.8；合并期待办 21）：调用方已锁工单、核过三条前提。
 * - 发送方式已按当前值重判过（send-mode.ts 的 judgeAtCommit，N-M1），判定随草稿写下。
 * - commitDrafts：写草稿（ai.draft，状态待审；判为自动发送的排队随第 49 张，这之前只判不发，照样是待审）、草稿用到的知识条目记引用
 *   （recordCitations，一组记一次）、置信度低于 60% 记知识缺口（low_confidence，来源为推荐版草稿 id，同一来源只记一次）、排各版的
 *   中文译文，流水线草稿把工单迁到待审草稿（triage_draft_ready）。风险工单的参考草稿随转人工一起写，不迁移、不记缺口。
 * - ai.translate_draft：草稿正文的中文译文（translate 的回译 back，后台一档）；失败按 E-03 再排，用尽就不给译文（卡片只显示原文）。
 */

export const translateDraftJob = defineObjectJob(
  'ai.translate_draft',
  z.object({ draftId: z.uuid(), ...attemptFields }),
  (payload) => payload.draftId,
);

/** 写一组草稿与随之的引用、缺口、译文（见文件头）；返回各版 id */
export async function commitDrafts(
  tx: Tx,
  input: {
    readonly run: Pick<PipelineRunView, 'id' | 'ticketId' | 'messageId'>;
    readonly drafts: ComputedDrafts;
    readonly intent: TriageDecision['intent'];
    readonly decision: SendDecision;
  },
): Promise<readonly string[]> {
  const { run, drafts } = input;
  const ticket = await riskFactsOf(tx.db, run.ticketId);
  if (!ticket) throw new Error(`工单 ${run.ticketId} 不在`);
  const { batchId, ids } = await insertDrafts(tx, {
    ticketId: run.ticketId,
    messageId: run.messageId,
    pipelineRunId: run.id,
    intent: input.intent,
    drafts,
    sendDecision: input.decision,
  });
  const cited = new Set(drafts.versions.flatMap((v) => v.basis.flatMap((b) => b.refs)));
  await recordCitations(
    tx,
    { draftRef: batchId, ticketNumber: ticket.number },
    drafts.knowledge.filter((k) => cited.has(k.key)),
  );
  if (drafts.kind === 'pipeline' && drafts.confidence < LOW_CONFIDENCE) {
    await recordGap(tx, {
      reason: 'low_confidence',
      sourceRef: ids[drafts.recommendIndex]!,
      ticketId: run.ticketId,
      ticketNumber: ticket.number,
      storeId: ticket.storeId,
      site: drafts.letter.site,
      language: drafts.letter.language,
      letter: drafts.letter.text,
      occurredAt: new Date(drafts.letter.receivedAt),
    });
  }
  for (const draftId of ids) {
    await tx.enqueue(translateDraftJob, { draftId, attempt: 1, firstFailureAt: null });
  }
  if (drafts.kind === 'pipeline') {
    await applyTransition(tx, run.ticketId, 'triage_draft_ready', {
      actor: systemActor,
      cause: { messageId: run.messageId },
    });
  }
  return ids;
}

const LANGUAGE_NAMES: Readonly<Record<string, string>> = { en: '英语', es: '西班牙语' };

async function translateDraft(
  clients: IntegrationClients,
  payload: z.infer<typeof translateDraftJob.payload>,
  { runtime, logger, signal }: Pick<JobContext, 'runtime' | 'logger' | 'signal'>,
): Promise<void> {
  const row = await draftById(runtime.db, payload.draftId);
  if (!row || row.translation || isChineseLanguage(row.language)) return;
  const gateway = new ModelGateway({ runtime, clients, logger });
  const outcome = await gateway.callModel('translate', {
    attempt: payload.attempt,
    signal,
    context: { ticketId: row.ticketId, messageId: row.messageId, draftId: row.id },
    prompt: (versions) =>
      promptFrom(
        [backTranslatePromptV1],
        [backTranslateSchemaV1],
        'translate',
        versions,
        (tool) => ({
          tool,
          language: LANGUAGE_NAMES[row.language] ?? row.language,
          reply: row.body,
        }),
      ),
  });
  throwIfAborted(outcome);
  if (outcome.ok) {
    await transaction(runtime, (tx) =>
      saveDraftTranslation(tx, {
        draftId: row.id,
        version: row.version,
        translation: {
          text: outcome.output.backTranslation,
          at: tx.now.toISOString(),
          sourceLanguage: row.language,
        },
      }),
    );
    return;
  }
  const next = await transaction(runtime, (tx) =>
    retryLater(tx, payload, outcome, ({ startAfter, ...rest }) =>
      tx.enqueue(translateDraftJob, { ...payload, ...rest }, { startAfter }),
    ),
  );
  logger.warn(
    { draftId: row.id, attempt: payload.attempt, reason: outcome.reason, next },
    next ? '草稿译文没有生成，按 E-03 再排一次' : '草稿译文重试用尽，卡片只显示原文',
  );
}

export function createDraftJobHandlers(deps: {
  readonly clients: IntegrationClients;
}): AnyJobHandler[] {
  return [
    handleJob(translateDraftJob, (payload, context) =>
      translateDraft(deps.clients, payload, context),
    ),
  ];
}
