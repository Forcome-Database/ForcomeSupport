import {
  isIntentBoundModelUse,
  modelUses,
  noFallbackModelUses,
  type ChatModelUse,
  type ModelCallOutcome,
  type ModelCallTier,
  type ModelThinking,
  type ModelUse,
} from '@forcome/contracts';
import { and, eq, inArray, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  defineEvent,
  transaction,
  type DbExecutor,
  type Logger,
  type Runtime,
  type Tx,
} from '../core';
import type { IntegrationClients } from './clients';
import { claimBreaker, countsAsBreakerFailure, recordBreakerSample } from './model-breaker';
import { modelClient } from './model-client';
import {
  ModelCallError,
  type ChatMessage,
  type ChatRequest,
  type ChatResponse,
  type ModelClient,
  type ModelUsage,
} from './model-types';
import { modelCall, modelCallBody, modelObserved, modelUse, type ModelPrice } from './schema';

/*
 * 模型网关（合并期第 6 片，规格 3.2、4.6；ADR 0001、0012 修订第 6 片落地）：业务代码只按用途调用，不写模型名。
 * - 选模型（PRD E-03 的时间线，N-S17）：调用方传本封第几次尝试。第 1 次（与界面一档）主模型熔断关着打主模型、打开打备用；第 2 次起
 *   （主模型失败 1 分钟后再试、5、15 分钟再试）熔断关着先打主模型，失败当场改打备用，打开只打备用。备用留空、judge（不设备用）、
 *   triage / draft / check 的备用硬规则层不是「已过」（或过的不是现在这个备用）、备用自己熔断打开，都按没有备用；主备都不能用返回
 *   unavailable，不发请求。
 * - 一次尝试在一个模型上：校验不合格带错误重试 1 次；finish_reason=length 且没关思考的关思考重试 1 次；其余失败不在网关里重试
 *   （后台的重试由调用方按 nextModelAttemptAt 重排任务，ADR 0008）。
 * - 每次 HTTP 调用写一行调用记录（元数据长期、正文 30 天），熔断样本只取「这次尝试在这个模型上的最终结果」。
 * - 每次响应把实际型号与 model_observed 比较，变了在同一事务里发 integration.model_drift_detected（规-10）。
 * - 每次调用前按本进程的份额取限速额度（model-rate-limit.ts）。
 */

/** E-03：第一次失败后 1、5、15 分钟再试（第 2、3、4 次尝试）；第 4 次仍失败即用尽 */
export const MODEL_RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000] as const;
export const MODEL_MAX_ATTEMPTS = MODEL_RETRY_DELAYS_MS.length + 1;
/** 调用记录正文保留 30 天（规格 1.6） */
export const MODEL_CALL_BODY_RETENTION_DAYS = 30;

/**
 * 下一次尝试的时刻（PRD E-03、I4「16:03 / 16:07 / 16:17」）：从这一封第一次失败的时刻起算 +1、+5、+15 分钟；429 带 Retry-After 时
 * 取时间线与「现在 + Retry-After」较晚的。第 failedAttempt 次已是最后一次时返回 null（用尽）
 */
export function nextModelAttemptAt(input: {
  readonly firstFailureAt: Date;
  readonly failedAttempt: number;
  readonly now: Date;
  readonly retryAfterMs?: number | null;
}): Date | null {
  const delay = MODEL_RETRY_DELAYS_MS[input.failedAttempt - 1];
  if (delay === undefined) return null;
  const timeline = input.firstFailureAt.getTime() + delay;
  const retryAfter = input.retryAfterMs ? input.now.getTime() + input.retryAfterMs : 0;
  return new Date(Math.max(timeline, retryAfter, input.now.getTime()));
}

export interface ModelDeps {
  readonly runtime: Runtime;
  readonly clients: IntegrationClients;
  readonly logger: Logger;
}

/** 实际型号变了（规格 3.2 事件；ai 订阅：其余用途通知管理员，triage / draft / check 的暂停与重跑在第 45、48 张） */
export const modelDriftDetectedEvent = defineEvent(
  'integration.model_drift_detected',
  z.object({
    use: z.enum(modelUses),
    /** 变的是配置里的主模型还是备用模型 */
    role: z.enum(['primary', 'fallback']),
    requestedModel: z.string(),
    previousModel: z.string(),
    actualModel: z.string(),
    firstSeenAt: z.iso.datetime(),
  }),
);
export type ModelDriftDetected = z.infer<typeof modelDriftDetectedEvent.payload>;

// ---------------------------------------------------------------- 配置

export type ModelUseConfig = typeof modelUse.$inferSelect;

export async function loadModelUse(db: DbExecutor, use: ModelUse): Promise<ModelUseConfig> {
  const [row] = await db.select().from(modelUse).where(eq(modelUse.use, use));
  if (!row) throw new Error(`没有用途 ${use} 的模型配置（integration.model_use，迁移 0053 写入）`);
  return row;
}

/** 备用模型能不能用（不看熔断）：配了、这个用途设备用；triage / draft / check 另要这个备用的硬规则层已过（规格 4.6） */
export function fallbackConfigured(config: ModelUseConfig): string | null {
  const fallback = config.fallbackModel;
  if (!fallback) return null;
  if ((noFallbackModelUses as readonly ModelUse[]).includes(config.use)) return null;
  if (isIntentBoundModelUse(config.use)) {
    if (config.fallbackHardRule !== 'passed' || config.fallbackHardRuleModel !== fallback)
      return null;
  }
  return fallback;
}

/** 成本（美元）：没命中缓存的输入、缓存命中的输入、输出各按单价；没有单价或没有用量为 null */
export function modelCost(price: ModelPrice | undefined, usage: ModelUsage): number | null {
  if (!price || usage.inputTokens === null) return null;
  const cached = usage.cachedInputTokens ?? 0;
  const fresh = Math.max(0, usage.inputTokens - cached);
  const output = usage.outputTokens ?? 0;
  return (fresh * price.input + cached * price.cachedInput + output * price.output) / 1_000_000;
}

// ---------------------------------------------------------------- 调用记录

/** 调用的关联对象与上下文清单（ai 给） */
export interface ModelCallContext {
  readonly ticketId?: string;
  readonly messageId?: string;
  readonly draftId?: string;
  readonly aftersalesId?: string;
  readonly pipelineRunId?: string;
  /** 上下文清单：知识条目与版本、订单快照哈希 */
  readonly manifest?: Record<string, unknown>;
  /** 试运行分在哪一侧 */
  readonly trialSide?: string;
}

interface CallRecordInput {
  readonly use: ModelUse;
  readonly tier: ModelCallTier;
  readonly model: string;
  readonly fallback: boolean;
  readonly attempt: number | null;
  readonly retryKind: 'validation' | 'length' | null;
  readonly promptVersion: string | null;
  readonly schemaVersion: string | null;
  readonly thinking: ModelThinking | null;
  readonly startedAt: Date;
  readonly durationMs: number;
  readonly response: ChatResponse | null;
  readonly outcome: ModelCallOutcome;
  readonly httpStatus: number | null;
  readonly error: string | null;
  readonly validation: 'passed' | 'failed' | null;
  readonly breakerSample: boolean;
  readonly price: ModelPrice | undefined;
  readonly context: ModelCallContext;
  readonly requestBody: unknown;
  readonly responseBody: unknown;
  /** 配置里这个模型是主还是备（实际型号变化的事件带它） */
  readonly role: 'primary' | 'fallback';
}

/** 写一次调用的记录（元数据 + 正文）；有实际型号时比对 model_observed，变了发事件（同一事务） */
async function recordCall(tx: Tx, input: CallRecordInput): Promise<string> {
  const usage = input.response?.usage ?? null;
  const cost = usage ? modelCost(input.price, usage) : null;
  const [row] = await tx.db
    .insert(modelCall)
    .values({
      use: input.use,
      tier: input.tier,
      requestedModel: input.model,
      actualModel: input.response?.actualModel ?? null,
      fallback: input.fallback,
      attempt: input.attempt,
      retryKind: input.retryKind,
      promptVersion: input.promptVersion,
      schemaVersion: input.schemaVersion,
      thinking: input.thinking,
      startedAt: input.startedAt,
      firstTokenMs: input.response?.firstTokenMs ?? null,
      durationMs: input.durationMs,
      inputTokens: usage?.inputTokens ?? null,
      outputTokens: usage?.outputTokens ?? null,
      reasoningTokens: usage?.reasoningTokens ?? null,
      cachedInputTokens: usage?.cachedInputTokens ?? null,
      costUsd: cost === null ? null : cost.toFixed(8),
      finishReason: input.response?.finishReason ?? null,
      outcome: input.outcome,
      httpStatus: input.httpStatus,
      error: input.error,
      validation: input.validation,
      breakerSample: input.breakerSample,
      manifest: input.context.manifest ?? null,
      trialSide: input.context.trialSide ?? null,
      ticketId: input.context.ticketId ?? null,
      messageId: input.context.messageId ?? null,
      draftId: input.context.draftId ?? null,
      aftersalesId: input.context.aftersalesId ?? null,
      pipelineRunId: input.context.pipelineRunId ?? null,
    })
    .returning({ id: modelCall.id });
  const id = (row as { id: string }).id;
  await tx.db.insert(modelCallBody).values({
    callId: id,
    startedAt: input.startedAt,
    request: input.requestBody,
    response: input.responseBody ?? null,
  });
  const actual = input.response?.actualModel;
  if (actual) await observeModel(tx, input.use, input.model, actual, input.role);
  return id;
}

/**
 * 比对实际型号：第一次看到时与配置名一致只记下，不一致即算变了（P25 同时标黄「实际 xxx」）；之后与上次看到的不同就更新并发事件
 */
async function observeModel(
  tx: Tx,
  use: ModelUse,
  requestedModel: string,
  actualModel: string,
  role: 'primary' | 'fallback',
): Promise<void> {
  const inserted = await tx.db
    .insert(modelObserved)
    .values({ use, requestedModel, actualModel, firstSeenAt: tx.now, lastSeenAt: tx.now })
    .onConflictDoNothing()
    .returning({ use: modelObserved.use });
  if (inserted.length > 0) {
    if (actualModel !== requestedModel) {
      await tx.publish(modelDriftDetectedEvent, {
        use,
        role,
        requestedModel,
        previousModel: requestedModel,
        actualModel,
        firstSeenAt: tx.now.toISOString(),
      });
    }
    return;
  }
  const [previous] = await tx.db
    .select()
    .from(modelObserved)
    .where(and(eq(modelObserved.use, use), eq(modelObserved.requestedModel, requestedModel)))
    .for('update');
  if (!previous) return;
  if (previous.actualModel === actualModel) {
    await tx.db
      .update(modelObserved)
      .set({ lastSeenAt: tx.now })
      .where(and(eq(modelObserved.use, use), eq(modelObserved.requestedModel, requestedModel)));
    return;
  }
  await tx.db
    .update(modelObserved)
    .set({ actualModel, firstSeenAt: tx.now, lastSeenAt: tx.now })
    .where(and(eq(modelObserved.use, use), eq(modelObserved.requestedModel, requestedModel)));
  await tx.publish(modelDriftDetectedEvent, {
    use,
    role,
    requestedModel,
    previousModel: previous.actualModel,
    actualModel,
    firstSeenAt: tx.now.toISOString(),
  });
}

/** ai 事后补的标记：代码改判、补查、改写（规格 3.2 调用记录字段） */
export async function markModelCalls(
  tx: Tx,
  callIds: readonly string[],
  flags: readonly ('code_override' | 'lookup' | 'rewrite')[],
): Promise<void> {
  if (callIds.length === 0 || flags.length === 0) return;
  await tx.db
    .update(modelCall)
    .set({
      flags: sql`ARRAY(SELECT DISTINCT unnest(${modelCall.flags} || ${sql`ARRAY[${sql.join(
        flags.map((f) => sql`${f}`),
        sql`, `,
      )}]::text[]`}))`,
    })
    .where(inArray(modelCall.id, [...callIds]));
}

/** 正文 30 天清理（integration.purge_call_records 顺带，每批 5,000 行）：只删到期的 */
export async function purgeModelCallBodies(
  runtime: Runtime,
  now: Date,
  options: { readonly batchSize?: number; readonly signal?: AbortSignal } = {},
): Promise<number> {
  const cutoff = new Date(now.getTime() - MODEL_CALL_BODY_RETENTION_DAYS * 86_400_000);
  const batchSize = options.batchSize ?? 5000;
  let purged = 0;
  for (;;) {
    if (options.signal?.aborted) return purged;
    const batch = runtime.db
      .select({ id: modelCallBody.callId })
      .from(modelCallBody)
      .where(lt(modelCallBody.startedAt, cutoff))
      .limit(batchSize);
    const deleted = await runtime.db
      .delete(modelCallBody)
      .where(inArray(modelCallBody.callId, batch))
      .returning({ id: modelCallBody.callId });
    purged += deleted.length;
    if (deleted.length < batchSize) return purged;
  }
}

// ---------------------------------------------------------------- 按用途调用

/** ai 拼好的一次请求：消息与（要结构化输出时）输出模式 */
export interface ModelPrompt<T> {
  readonly messages: readonly ChatMessage[];
  readonly output?: {
    readonly name: string;
    readonly description: string;
    readonly schema: z.ZodType<T>;
  };
}

export interface CallModelOptions<T> {
  /** 按网关读到的在用版本拼消息（调用记录里的版本与实际用的一致） */
  readonly prompt: (versions: {
    readonly promptVersion: string | null;
    readonly schemaVersion: string | null;
  }) => ModelPrompt<T>;
  /** 档位，默认后台 */
  readonly tier?: ModelCallTier;
  /** 本封第几次尝试（E-03，后台一档；不给按第 1 次） */
  readonly attempt?: number;
  /** 单次时限（毫秒）：不给用 P25 的时限；界面一档由调用方给（换一版 30 秒等） */
  readonly timeoutMs?: number;
  /** 调用方的停止信号 */
  readonly signal?: AbortSignal;
  readonly context?: ModelCallContext;
  /** 只打配置里的主模型或备用模型、不看熔断（回归与备用硬规则层，第 48 张） */
  readonly pin?: 'primary' | 'fallback';
  /**
   * 流式调用（界面一档：坐席在等的换一版、让 AI 起草、手写回复的模型项检查，规格 4.6、ADR 0012 修订 2026-12-04）：经客户端的
   * streamChat，收到的文字片段交 onText（结构化输出的检查没有文字片段，只记首字耗时）；结束、出错或停止时照常记一条调用记录
   */
  readonly stream?: { readonly onText?: (delta: string) => void };
}

export type ModelFailureReason = Exclude<ModelCallOutcome, 'ok'> | 'unavailable';

/** 这一次调用里实际打过的一个模型与结果（先主后备；熔断打开的没打，不在其中） */
export interface ModelTry {
  readonly model: string;
  readonly fallback: boolean;
  readonly outcome: ModelCallOutcome;
}

export type ModelOutcome<T> =
  | {
      readonly ok: true;
      readonly output: T;
      readonly text: string;
      readonly model: string;
      readonly actualModel: string | null;
      readonly fallback: boolean;
      readonly callIds: readonly string[];
    }
  | {
      readonly ok: false;
      readonly reason: ModelFailureReason;
      /** 429 带的 Retry-After */
      readonly retryAfterMs: number | null;
      readonly message: string;
      /** 打过哪些模型、各是什么结果（AI 未处理的横幅明细，第 18 张）；一个都没打成为空 */
      readonly tried: readonly ModelTry[];
      readonly callIds: readonly string[];
    };

/** 嵌入与重排的调用选项 */
export interface VectorCallOptions {
  readonly tier?: ModelCallTier;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly context?: ModelCallContext;
}

export type VectorOutcome<V> =
  | {
      readonly ok: true;
      readonly value: V;
      readonly model: string;
      readonly callIds: readonly string[];
    }
  | Extract<ModelOutcome<never>, { ok: false }>;

interface Candidate {
  readonly model: string;
  readonly fallback: boolean;
  readonly probe: boolean;
}

interface ModelStepResult<T> {
  readonly ok: boolean;
  readonly outcome: ModelCallOutcome;
  readonly output?: T;
  readonly text?: string;
  readonly actualModel?: string | null;
  readonly retryAfterMs: number | null;
  readonly message: string;
  readonly callIds: string[];
}

function validationErrorOf(error: z.ZodError): string {
  return error.issues
    .slice(0, 10)
    .map((issue) => `${issue.path.join('.') || '(根)'}：${issue.message}`)
    .join('；');
}

/** 校验不合格时带回去的那条消息（重试 1 次） */
export function validationRetryMessage(toolName: string, error: string): ChatMessage {
  return {
    role: 'user',
    content: `上一次调用 ${toolName} 的参数没有通过校验：${error}。请按工具参数的要求重新调用 ${toolName}，枚举值逐字取给定的值。`,
  };
}

export class ModelGateway {
  readonly #deps: ModelDeps;

  constructor(deps: ModelDeps) {
    this.#deps = deps;
  }

  get #client(): ModelClient {
    return this.#deps.clients.global(modelClient);
  }

  get #now(): Date {
    return this.#deps.runtime.clock.now();
  }

  /** 按用途调用对话模型：选模型、调用、校验、记录、熔断，返回结构化结果或失败原因 */
  async callModel<T = string>(
    use: ChatModelUse,
    options: CallModelOptions<T>,
  ): Promise<ModelOutcome<T>> {
    const { db } = this.#deps.runtime;
    const config = await loadModelUse(db, use);
    const tier = options.tier ?? 'background';
    const attempt = tier === 'background' ? (options.attempt ?? 1) : null;
    const timeoutMs = options.timeoutMs ?? config.timeoutSeconds * 1000;
    const prompt = options.prompt({
      promptVersion: config.promptVersion,
      schemaVersion: config.schemaVersion,
    });
    const callIds: string[] = [];
    const tried: ModelTry[] = [];
    const fallback = fallbackConfigured(config);
    let last: { candidate: Candidate; result: ModelStepResult<T> } | null = null;

    const tryModel = async (candidate: Candidate) => {
      const result = await this.#runOnModel(use, config, candidate, {
        tier,
        attempt,
        timeoutMs,
        prompt,
        signal: options.signal,
        context: options.context ?? {},
        stream: options.stream ?? null,
      });
      callIds.push(...result.callIds);
      tried.push({
        model: candidate.model,
        fallback: candidate.fallback,
        outcome: result.outcome,
      });
      last = { candidate, result };
      return result;
    };

    if (options.pin) {
      const model = options.pin === 'primary' ? config.primaryModel : config.fallbackModel;
      if (!model) return this.#unavailable(use, callIds);
      await tryModel({ model, fallback: options.pin === 'fallback', probe: false });
    } else {
      const primary = await claimBreaker(db, use, config.primaryModel, this.#now, timeoutMs);
      const first = primary
        ? await tryModel({ model: config.primaryModel, fallback: false, probe: primary.probe })
        : null;
      // 主模型熔断打开（第几次都）直接用备用；第 2 次起主模型失败当场改备用（PRD E-03）
      const switchToFallback =
        !first || (!first.ok && first.outcome !== 'aborted' && attempt !== null && attempt >= 2);
      if (switchToFallback && fallback) {
        const claimed = await claimBreaker(db, use, fallback, this.#now, timeoutMs);
        if (claimed) await tryModel({ model: fallback, fallback: true, probe: claimed.probe });
      }
    }
    const done = last as { candidate: Candidate; result: ModelStepResult<T> } | null;
    if (!done) return this.#unavailable(use, callIds);
    const { candidate, result } = done;
    if (result.ok) {
      return {
        ok: true,
        output: result.output as T,
        text: result.text ?? '',
        model: candidate.model,
        actualModel: result.actualModel ?? null,
        fallback: candidate.fallback,
        callIds,
      };
    }
    return {
      ok: false,
      reason: result.outcome as ModelFailureReason,
      retryAfterMs: result.retryAfterMs,
      message: result.message,
      tried,
      callIds,
    };
  }

  /** 嵌入（embed）：知识检索与批量嵌入用；只有主模型，熔断打开时返回 unavailable */
  async embed(
    texts: readonly string[],
    options: VectorCallOptions = {},
  ): Promise<VectorOutcome<{ readonly embeddings: number[][] }>> {
    return this.#runVector('embed', options, async (client, model, signal) => {
      const response = await client.embed({ model, texts, signal });
      return {
        value: { embeddings: response.embeddings },
        inputTokens: response.inputTokens,
        actualModel: response.actualModel,
        request: { model, texts },
        response: {
          count: response.embeddings.length,
          dimensions: response.embeddings[0]?.length ?? 0,
        },
      };
    });
  }

  /** 重排（rerank）：知识检索用；只有主模型，熔断打开时返回 unavailable */
  async rerank(
    query: string,
    documents: readonly string[],
    options: VectorCallOptions & { readonly topN?: number } = {},
  ): Promise<VectorOutcome<{ readonly results: readonly { index: number; score: number }[] }>> {
    return this.#runVector('rerank', options, async (client, model, signal) => {
      const response = await client.rerank({
        model,
        query,
        documents,
        signal,
        ...(options.topN === undefined ? {} : { topN: options.topN }),
      });
      return {
        value: { results: response.results },
        inputTokens: response.inputTokens,
        actualModel: response.actualModel,
        request: { model, query, documents, topN: options.topN ?? null },
        response: { results: response.results },
      };
    });
  }

  /** 嵌入与重排的一次调用：熔断、限速、时限、记录（没有备用、没有校验与重试） */
  async #runVector<V>(
    use: 'embed' | 'rerank',
    options: VectorCallOptions,
    call: (
      client: ModelClient,
      model: string,
      signal: AbortSignal,
    ) => Promise<{
      value: V;
      inputTokens: number | null;
      actualModel: string | null;
      request: unknown;
      response: unknown;
    }>,
  ): Promise<VectorOutcome<V>> {
    const { runtime, clients } = this.#deps;
    const config = await loadModelUse(runtime.db, use);
    const tier = options.tier ?? 'background';
    const timeoutMs = options.timeoutMs ?? config.timeoutSeconds * 1000;
    const model = config.primaryModel;
    const claimed = await claimBreaker(runtime.db, use, model, this.#now, timeoutMs);
    if (!claimed) return this.#unavailable(use, []) as VectorOutcome<V>;
    await clients.modelRateLimiter.acquire(model, tier);
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), timeoutMs);
    const signal = options.signal
      ? AbortSignal.any([options.signal, timeout.signal])
      : timeout.signal;
    const startedAt = runtime.clock.now();
    const started = Date.now();
    let result: Awaited<ReturnType<typeof call>> | null = null;
    let failure: ModelCallError | null = null;
    let requestBody: unknown = { model };
    try {
      result = await call(this.#client, model, signal);
      requestBody = result.request;
    } catch (error) {
      failure =
        error instanceof ModelCallError
          ? error
          : new ModelCallError('network', error instanceof Error ? error.message : String(error));
    } finally {
      clearTimeout(timer);
    }
    if (failure?.kind === 'aborted' && timeout.signal.aborted && !options.signal?.aborted) {
      failure = new ModelCallError('timeout', `超过时限 ${Math.round(timeoutMs / 1000)} 秒`);
    }
    const outcome: ModelCallOutcome = failure ? failure.kind : 'ok';
    const sample = outcome === 'ok' || countsAsBreakerFailure(outcome);
    const id = await transaction(runtime, async (tx) => {
      const callId = await recordCall(tx, {
        use,
        tier,
        model,
        fallback: false,
        attempt: null,
        retryKind: null,
        promptVersion: null,
        schemaVersion: null,
        thinking: null,
        startedAt,
        durationMs: Date.now() - started,
        response: result
          ? {
              text: '',
              toolInput: null,
              actualModel: result.actualModel,
              finishReason: 'stop',
              usage: {
                inputTokens: result.inputTokens,
                outputTokens: null,
                reasoningTokens: null,
                cachedInputTokens: null,
              },
              firstTokenMs: null,
              thinkingApplied: false,
            }
          : null,
        outcome,
        httpStatus: failure ? failure.status : 200,
        error: failure?.message ?? null,
        validation: null,
        breakerSample: sample,
        price: config.prices[model],
        context: options.context ?? {},
        requestBody,
        responseBody: result ? result.response : { error: failure?.message ?? '' },
        role: 'primary',
      });
      // 请求错误与停止不算样本；试探遇到它们放回打开状态，等下一次试探（同对话类）
      if (sample || claimed.probe) {
        await recordBreakerSample(
          tx.db,
          { use, model, failed: outcome !== 'ok', probe: claimed.probe },
          tx.now,
        );
      }
      return callId;
    });
    if (result) return { ok: true, value: result.value, model, callIds: [id] };
    if (outcome === 'request_error') {
      this.#deps.logger.error(
        { use, model, status: failure?.status, error: failure?.message },
        '模型调用的请求错误（4xx，不计熔断；多半是代码或配置问题）',
      );
    }
    return {
      ok: false,
      reason: outcome as ModelFailureReason,
      retryAfterMs: failure?.retryAfterMs ?? null,
      message: failure?.message ?? '',
      tried: [{ model, fallback: false, outcome }],
      callIds: [id],
    };
  }

  /** 流式调用一次：把文字片段交给 onText，返回流结束时的结果（出错、停止时抛 ModelCallError） */
  async #streamed(
    request: ChatRequest,
    onText: ((delta: string) => void) | undefined,
  ): Promise<ChatResponse> {
    const stream = this.#client.streamChat(request);
    // 先接住结果的拒绝：文字流出错时结果也会拒绝，不能留成未处理的拒绝
    const result = stream.result.then(
      (response) => ({ ok: true as const, response }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    for await (const delta of stream.textStream) onText?.(delta);
    const done = await result;
    if (!done.ok) throw done.error;
    return done.response;
  }

  #unavailable<T>(use: ModelUse, callIds: string[]): ModelOutcome<T> {
    return {
      ok: false,
      reason: 'unavailable',
      retryAfterMs: null,
      message: `${use} 的主模型熔断中、没有可用的备用模型`,
      tried: [],
      callIds,
    };
  }

  /** 一次尝试在一个模型上：调用、校验不合格带错误重试 1 次、截断关思考重试 1 次；记录每次调用，最后一次进熔断样本 */
  async #runOnModel<T>(
    use: ModelUse,
    config: ModelUseConfig,
    candidate: Candidate,
    run: {
      tier: ModelCallTier;
      attempt: number | null;
      timeoutMs: number;
      prompt: ModelPrompt<T>;
      signal: AbortSignal | undefined;
      context: ModelCallContext;
      stream: CallModelOptions<T>['stream'] | null;
    },
  ): Promise<ModelStepResult<T>> {
    const { runtime, clients } = this.#deps;
    const role = candidate.fallback ? 'fallback' : 'primary';
    let thinking: ModelThinking =
      run.tier === 'interactive' ? 'off' : (config.thinking ?? 'default');
    let messages = [...run.prompt.messages];
    let retryKind: 'validation' | 'length' | null = null;
    const callIds: string[] = [];
    const output = run.prompt.output;
    const tool = output
      ? {
          name: output.name,
          description: output.description,
          inputSchema: z.toJSONSchema(output.schema, { target: 'draft-07' }) as Record<
            string,
            unknown
          >,
        }
      : undefined;

    for (let round = 0; ; round += 1) {
      await clients.modelRateLimiter.acquire(candidate.model, run.tier);
      const timeout = new AbortController();
      const timer = setTimeout(() => timeout.abort(), run.timeoutMs);
      const signal = run.signal ? AbortSignal.any([run.signal, timeout.signal]) : timeout.signal;
      const request: ChatRequest = {
        model: candidate.model,
        messages,
        ...(tool ? { tool: { ...tool, inputSchema: tool.inputSchema } } : {}),
        thinking,
        maxOutputTokens: config.maxOutputTokens,
        signal,
      };
      const startedAt = runtime.clock.now();
      const started = Date.now();
      let response: ChatResponse | null = null;
      let failure: ModelCallError | null = null;
      try {
        response = run.stream
          ? await this.#streamed(request, run.stream.onText)
          : await this.#client.chat(request);
      } catch (error) {
        failure =
          error instanceof ModelCallError
            ? error
            : new ModelCallError('network', error instanceof Error ? error.message : String(error));
      } finally {
        clearTimeout(timer);
      }
      if (failure?.kind === 'aborted' && timeout.signal.aborted && !run.signal?.aborted) {
        failure = new ModelCallError('timeout', `超过时限 ${Math.round(run.timeoutMs / 1000)} 秒`);
      }

      // 判这一次的结果
      let outcome: ModelCallOutcome;
      let validation: 'passed' | 'failed' | null = null;
      let parsed: T | undefined;
      let message = '';
      let retry: 'validation' | 'length' | null = null;
      if (failure) {
        outcome = failure.kind;
        message = failure.message;
      } else if (response?.finishReason === 'length') {
        outcome = 'length';
        message = '输出被截断（finish_reason=length）';
        if (thinking !== 'off' && round === 0) retry = 'length';
      } else if (output) {
        const input = response?.toolInput;
        const checked = input?.ok ? output.schema.safeParse(input.value) : null;
        if (checked?.success) {
          outcome = 'ok';
          validation = 'passed';
          parsed = checked.data;
        } else {
          outcome = 'invalid_output';
          validation = 'failed';
          message = !input
            ? `模型没有调用 ${output.name}`
            : !input.ok
              ? input.error
              : validationErrorOf((checked as { error: z.ZodError }).error);
          if (retryKind === null) retry = 'validation';
        }
      } else {
        outcome = 'ok';
        parsed = (response?.text ?? '') as T;
      }
      const final = retry === null;
      const sample = final && (outcome === 'ok' || countsAsBreakerFailure(outcome));
      const id = await transaction(runtime, async (tx) => {
        const callId = await recordCall(tx, {
          use,
          tier: run.tier,
          model: candidate.model,
          fallback: candidate.fallback,
          attempt: run.attempt,
          retryKind,
          promptVersion: config.promptVersion,
          schemaVersion: config.schemaVersion,
          thinking,
          startedAt,
          durationMs: Date.now() - started,
          response,
          outcome,
          httpStatus: failure ? failure.status : 200,
          error: message || null,
          validation,
          breakerSample: sample,
          price: config.prices[candidate.model],
          context: run.context,
          requestBody: {
            model: candidate.model,
            messages,
            thinking,
            maxOutputTokens: config.maxOutputTokens,
            ...(tool ? { tool } : {}),
          },
          responseBody: response
            ? {
                text: response.text,
                toolInput: response.toolInput,
                finishReason: response.finishReason,
                thinkingApplied: response.thinkingApplied,
              }
            : { error: message },
          role,
        });
        if (sample) {
          await recordBreakerSample(
            tx.db,
            { use, model: candidate.model, failed: outcome !== 'ok', probe: candidate.probe },
            tx.now,
          );
        } else if (final && candidate.probe) {
          // 试探遇到请求错误或停止：不算样本，放回打开状态等下一次试探（不能卡在半开）
          await recordBreakerSample(
            tx.db,
            { use, model: candidate.model, failed: true, probe: true },
            tx.now,
          );
        }
        return callId;
      });
      callIds.push(id);
      if (outcome === 'request_error') {
        this.#deps.logger.error(
          { use, model: candidate.model, status: failure?.status, error: message },
          '模型调用的请求错误（4xx，不计熔断；多半是代码或配置问题）',
        );
      }

      if (retry === 'validation' && output && response) {
        retryKind = 'validation';
        messages = [
          ...messages,
          {
            role: 'assistant',
            content: JSON.stringify(
              response.toolInput && response.toolInput.ok
                ? response.toolInput.value
                : response.text,
            ),
          },
          validationRetryMessage(output.name, message),
        ];
        continue;
      }
      if (retry === 'length') {
        retryKind = 'length';
        thinking = 'off';
        continue;
      }
      return {
        ok: outcome === 'ok',
        outcome,
        ...(outcome === 'ok' ? { output: parsed as T, text: response?.text ?? '' } : {}),
        actualModel: response?.actualModel ?? null,
        retryAfterMs: failure?.retryAfterMs ?? null,
        message,
        callIds,
      };
    }
  }
}
