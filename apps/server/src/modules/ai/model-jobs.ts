import { businessDate, businessDateTime } from '@forcome/calendar';
import {
  isIntentBoundModelUse,
  modelUseLabels,
  type ChatModelUse,
  type ModelUse,
} from '@forcome/contracts';
import { z } from 'zod';
import {
  defineObjectJob,
  handleJob,
  subscribe,
  transaction,
  type AnyJobHandler,
  type JobContext,
  type Runtime,
  type Tx,
} from '../core';
import {
  MODEL_MAX_ATTEMPTS,
  modelAvailabilityChangedEvent,
  modelDriftDetectedEvent,
  ModelGateway,
  nextModelAttemptAt,
  type IntegrationClients,
  type ModelAvailabilityChanged,
  type ModelDriftDetected,
  type ModelOutcome,
  type ModelPrompt,
} from '../integration';
import { notifyByRule } from '../org';
import {
  conversationForAi,
  messageForAi,
  recordSummary,
  recordTranslation,
  recordTranslationFailed,
  type AiMessage,
} from '../ticket';
import { isChineseLanguage, needsTranslation } from './language';
import { outputSchemaOf, promptOf } from './prompts';
import type { OutputSchema, Prompt } from './prompts/registry';
import { summarizePromptV1, summarizeSchemaV1 } from './prompts/summarize';
import { translatePromptV1, translateSchemaV1 } from './prompts/translate';

/*
 * 来信的译文与对话摘要、模型的两种通知（合并期第 6 片，待办 07；规格 4.6「其余用途」、3.2 integration 的事件）。
 * - ai.translate（按来信）：非中文来信入库（ticket.inbound_ready）后排；中文的不翻译（language.ts），模型判出 zh 的也不存。
 * - ai.summarize（按工单）：同一事件后排、延后 1 分钟开始（同一工单同时只跑一条，singleton）；跑的时候读当时的整段对话，摘要已依据到
 *   最后一封的不再调用模型——1 分钟内的几次变化只调一次模型（规格「合并 1 分钟内的变化」）。我方回复归入后的重跑随
 *   channel.outbound_sent → ai 的订阅接上（第 9 片）。
 * - 失败按 PRD E-03 的时间线（nextModelAttemptAt）：第一次失败后 1、5、15 分钟各再排一次（第 2 次起网关先主后备），用尽时译文记
 *   放弃的时刻（I4「暂无译文」），摘要保持上一版；429 取时间线与 Retry-After 较晚的。worker 停止（aborted）抛错交给 pg-boss 重试。
 * - integration.model_drift_detected → 通知管理员「模型实际型号变了」（11.4 v2.60）；triage、draft、check 的暂停、重跑回归与
 *   备用硬规则层随第 45、48 张，不在这里发。
 * - integration.model_availability_changed → 「AI 起草暂不可用」（G10 ⑭，管理员、客服主管，站内 + 钉钉）；「AI 起草已恢复」由
 *   第 18 张的恢复补跑跑完后发（说明带补出的草稿数，协调者 2026-12-05 定），这里只留挂点 onRecovered。
 */

export const attemptFields = {
  /** 本封第几次尝试（E-03，1–4） */
  attempt: z.number().int().min(1).max(MODEL_MAX_ATTEMPTS),
  /** 第一次失败的时刻（时间线从它算）；第 1 次为空 */
  firstFailureAt: z.iso.datetime().nullable(),
};

export const translateMessageJob = defineObjectJob(
  'ai.translate',
  z.object({ ticketId: z.uuid(), messageId: z.uuid(), ...attemptFields }),
  (payload) => payload.messageId,
);

export const summarizeTicketJob = defineObjectJob(
  'ai.summarize',
  z.object({ ticketId: z.uuid(), ...attemptFields }),
  (payload) => payload.ticketId,
);

/** 摘要合并这么久之内的变化（规格 4.6「合并 1 分钟内的变化」） */
export const SUMMARIZE_DEBOUNCE_SECONDS = 60;
/** 摘要最多读最近这么多封，每封正文最多这么多字 */
export const SUMMARY_MAX_MESSAGES = 30;
export const SUMMARY_MAX_BODY_CHARS = 4000;

/** 来信已归并到工单：排译文与摘要（在 ai.on_inbound_ready 的事务里） */
export async function enqueueTranslateAndSummarize(
  tx: Tx,
  event: { readonly ticketId: string; readonly messageId: string },
): Promise<void> {
  await tx.enqueue(translateMessageJob, {
    ticketId: event.ticketId,
    messageId: event.messageId,
    attempt: 1,
    firstFailureAt: null,
  });
  await tx.enqueue(
    summarizeTicketJob,
    { ticketId: event.ticketId, attempt: 1, firstFailureAt: null },
    { startAfter: SUMMARIZE_DEBOUNCE_SECONDS },
  );
}

/** 一种用途在用版本的提示词与模式拼成一次请求 */
export function promptFrom<P extends string, T>(
  prompts: readonly Prompt<P>[],
  schemas: readonly OutputSchema<T>[],
  use: ChatModelUse,
  versions: { readonly promptVersion: string | null; readonly schemaVersion: string | null },
  values: (tool: string) => Readonly<Record<P, string>>,
): ModelPrompt<T> {
  const prompt = promptOf(prompts, use, versions.promptVersion);
  const schema = outputSchemaOf(schemas, use, versions.schemaVersion);
  const rendered = prompt.render(values(schema.name));
  return {
    messages: [
      { role: 'system', content: rendered.system },
      { role: 'user', content: rendered.user },
    ],
    output: { name: schema.name, description: schema.description, schema: schema.schema },
  };
}

/**
 * 失败：按 E-03 的时间线算下一次尝试的时刻，交给 requeue 再排一次（带下一次的尝试序号与第一次失败的时刻）；用尽返回 null
 */
export async function retryLater(
  tx: Tx,
  payload: { readonly attempt: number; readonly firstFailureAt: string | null },
  outcome: Extract<ModelOutcome<unknown>, { ok: false }>,
  requeue: (next: {
    attempt: number;
    firstFailureAt: string;
    startAfter: Date;
  }) => Promise<unknown>,
): Promise<Date | null> {
  const firstFailureAt = payload.firstFailureAt ?? tx.now.toISOString();
  const next = nextModelAttemptAt({
    firstFailureAt: new Date(firstFailureAt),
    failedAttempt: payload.attempt,
    now: tx.now,
    retryAfterMs: outcome.retryAfterMs,
  });
  if (!next) return null;
  await requeue({ attempt: payload.attempt + 1, firstFailureAt, startAfter: next });
  return next;
}

/** worker 停止时的中止交给 pg-boss 重试，不算一次尝试 */
export function throwIfAborted(outcome: ModelOutcome<unknown>): void {
  if (!outcome.ok && outcome.reason === 'aborted') {
    throw new Error(`模型调用被中止（任务停止）：${outcome.message}`);
  }
}

export interface ModelJobDeps {
  readonly clients: IntegrationClients;
  /** 「AI 起草已恢复」的挂点：第 18 张的恢复补跑接上（补跑完再发通知，说明带补出的草稿数） */
  readonly onRecovered?: (
    event: ModelAvailabilityChanged,
    context: Pick<JobContext, 'runtime' | 'logger'>,
  ) => Promise<void>;
}

/** ai.translate：一封来信的中文译文 */
export async function translateMessage(
  deps: ModelJobDeps,
  payload: z.infer<typeof translateMessageJob.payload>,
  { runtime, logger, signal }: Pick<JobContext, 'runtime' | 'logger' | 'signal'>,
): Promise<void> {
  const message = await messageForAi(runtime.db, payload.messageId);
  if (!message || message.direction !== 'inbound' || message.translation.translatedAt) return;
  if (!needsTranslation(message.body)) return;
  const gateway = new ModelGateway({ runtime, clients: deps.clients, logger });
  const outcome = await gateway.callModel('translate', {
    attempt: payload.attempt,
    signal,
    context: { ticketId: message.ticketId, messageId: message.id },
    prompt: (versions) =>
      promptFrom([translatePromptV1], [translateSchemaV1], 'translate', versions, (tool) => ({
        tool,
        subject: message.subject,
        customer_message: message.body,
      })),
  });
  throwIfAborted(outcome);
  if (outcome.ok) {
    const { sourceLanguage, translation } = outcome.output;
    if (isChineseLanguage(sourceLanguage)) return;
    await transaction(runtime, (tx) =>
      recordTranslation(tx, message.id, { text: translation, sourceLanguage }),
    );
    return;
  }
  const next = await transaction(runtime, async (tx) => {
    const at = await retryLater(tx, payload, outcome, ({ startAfter, ...next }) =>
      tx.enqueue(translateMessageJob, { ...payload, ...next }, { startAfter }),
    );
    if (!at) await recordTranslationFailed(tx, message.id);
    return at;
  });
  logger.warn(
    { messageId: message.id, attempt: payload.attempt, reason: outcome.reason, next },
    next ? '译文没有生成，按 E-03 再排一次' : '译文重试用尽，记「暂无译文」',
  );
}

/** 摘要读的对话：最近 SUMMARY_MAX_MESSAGES 封，按先后，标客户或我方与北京时间 */
export function conversationText(messages: readonly AiMessage[]): string {
  const recent = messages.slice(-SUMMARY_MAX_MESSAGES);
  const omitted = messages.length - recent.length;
  const parts = recent.map((m) => {
    const body =
      m.body.length > SUMMARY_MAX_BODY_CHARS
        ? `${m.body.slice(0, SUMMARY_MAX_BODY_CHARS)}……（以下省略）`
        : m.body;
    const who = m.direction === 'inbound' ? '客户' : '我方';
    return `【${who} · ${businessDateTime(m.receivedAt).slice(0, 16)}】\n主题：${m.subject}\n${body}`;
  });
  return [...(omitted > 0 ? [`（更早的 ${omitted} 封省略）`] : []), ...parts].join('\n\n');
}

/** ai.summarize：工单的对话摘要 */
export async function summarizeTicket(
  deps: ModelJobDeps,
  payload: z.infer<typeof summarizeTicketJob.payload>,
  { runtime, logger, signal }: Pick<JobContext, 'runtime' | 'logger' | 'signal'>,
): Promise<void> {
  const conversation = await conversationForAi(runtime.db, payload.ticketId);
  const last = conversation?.messages.at(-1);
  if (!conversation || !last || conversation.summaryMessageId === last.id) return;
  const gateway = new ModelGateway({ runtime, clients: deps.clients, logger });
  const outcome = await gateway.callModel('summarize', {
    attempt: payload.attempt,
    signal,
    context: { ticketId: payload.ticketId, messageId: last.id },
    prompt: (versions) =>
      promptFrom([summarizePromptV1], [summarizeSchemaV1], 'summarize', versions, (tool) => ({
        tool,
        conversation: conversationText(conversation.messages),
      })),
  });
  throwIfAborted(outcome);
  if (outcome.ok) {
    await transaction(runtime, (tx) =>
      recordSummary(tx, payload.ticketId, { text: outcome.output.summary, messageId: last.id }),
    );
    return;
  }
  const next = await transaction(runtime, (tx) =>
    retryLater(tx, payload, outcome, ({ startAfter, ...next }) =>
      tx.enqueue(summarizeTicketJob, { ...payload, ...next }, { startAfter }),
    ),
  );
  logger.warn(
    { ticketId: payload.ticketId, attempt: payload.attempt, reason: outcome.reason, next },
    next ? '摘要没有生成，按 E-03 再排一次' : '摘要重试用尽，保持上一版',
  );
}

// ---------------------------------------------------------------- 通知

/** 订阅 integration「实际型号变了」（队列 ai.on_model_drift_detected） */
export const onModelDriftDetected = subscribe(modelDriftDetectedEvent, 'ai');
/** 订阅 integration「AI 起草主备都不可用满 10 分钟 / 恢复」（队列 ai.on_model_availability_changed） */
export const onModelAvailabilityChanged = subscribe(modelAvailabilityChangedEvent, 'ai');

/** 北京时间的「HH:mm」；不是 at 那一天的写「MM-DD HH:mm」 */
function clockWords(time: Date, at: Date): string {
  const text = businessDateTime(time);
  return businessDate(time) === businessDate(at) ? text.slice(11, 16) : text.slice(5, 16);
}

/** 通知的写法：G10 ⑭（原型 GlobalStates）与 11.4「AI 类通知的写法」（v2.60 实际型号变了） */
export const MODEL_NOTICES = {
  unavailable: {
    title: 'AI 起草暂不可用',
    body: (since: string) => `自 ${since} 起，新来信先排队重试，仍不成功的转人工`,
    object: { type: 'setting', id: 'health', label: 'P26 · 模型调用' },
  },
  drift: {
    title: (use: ModelUse) => `模型实际型号变了 · ${modelUseLabels[use]} ${use}`,
    body: (role: 'primary' | 'fallback', requested: string, actual: string, seen: string) =>
      `${role === 'primary' ? '主模型' : '备用模型'} ${requested} 实际返回 ${actual}，首次看到 ${seen}`,
    object: { type: 'setting', id: 'models', label: 'P25 · 模型' },
  },
} as const;

export async function notifyModelDrift(
  runtime: Runtime,
  event: ModelDriftDetected,
): Promise<boolean> {
  if (isIntentBoundModelUse(event.use)) return false;
  const seen = businessDateTime(new Date(event.firstSeenAt)).slice(5, 16);
  await transaction(runtime, (tx) =>
    notifyByRule(
      tx,
      'model_drift',
      {},
      {
        title: MODEL_NOTICES.drift.title(event.use),
        body: MODEL_NOTICES.drift.body(event.role, event.requestedModel, event.actualModel, seen),
        object: { ...MODEL_NOTICES.drift.object },
      },
    ),
  );
  return true;
}

export async function notifyAiUnavailable(
  runtime: Runtime,
  event: ModelAvailabilityChanged,
): Promise<void> {
  const copy = MODEL_NOTICES.unavailable;
  await transaction(runtime, (tx) =>
    notifyByRule(
      tx,
      'ai_unavailable',
      {},
      {
        title: copy.title,
        body: copy.body(clockWords(new Date(event.since), new Date(event.at))),
        object: { ...copy.object },
      },
    ),
  );
}

/** ai 的模型任务与订阅处理器（由 apps/server/src/jobs.ts 汇总） */
export function createModelJobHandlers(deps: ModelJobDeps): AnyJobHandler[] {
  return [
    handleJob(translateMessageJob, (payload, context) => translateMessage(deps, payload, context)),
    handleJob(summarizeTicketJob, (payload, context) => summarizeTicket(deps, payload, context)),
    handleJob(onModelDriftDetected, async (payload, { runtime, logger }) => {
      const sent = await notifyModelDrift(runtime, payload);
      if (!sent) {
        logger.info(
          { use: payload.use, actualModel: payload.actualModel },
          '实际型号变了：triage、draft、check 的暂停与重跑随第 45、48 张，不在这里通知',
        );
      }
    }),
    handleJob(onModelAvailabilityChanged, async (payload, { runtime, logger }) => {
      if (!payload.available) {
        await notifyAiUnavailable(runtime, payload);
        return;
      }
      if (deps.onRecovered) await deps.onRecovered(payload, { runtime, logger });
      else logger.info({ since: payload.since }, 'AI 起草已恢复（恢复补跑与通知随第 18 张接上）');
    }),
  ];
}
