import type { JSONSchema7 } from 'ai';
import { defineClient, type FakeClient } from './definition';
import { createRealModelClient } from './model-client-real';
import {
  ModelCallError,
  type ChatRequest,
  type ChatResponse,
  type ChatStream,
  type EmbedRequest,
  type EmbedResponse,
  type ModelClient,
  type ModelErrorKind,
  type ModelUsage,
  type RerankRequest,
  type RerankResponse,
  type ToolInput,
} from './model-types';

/*
 * 模型客户端（合并期第 6 片，规格 3.2、4.6，ADR 0001、0009）：NewAPI 网关的 OpenAI 兼容接口。真实现用 Vercel AI SDK（model-client-real.ts），
 * Fake 按脚本返回（测试注入超时、5xx、校验不合格、finish_reason=length、429、实际型号变化）。它只管一次 HTTP 调用：按用途选模型、
 * 校验重试、熔断、限速与调用记录在网关（model-gateway.ts），业务模块只经网关调用。
 */

// ---------------------------------------------------------------- Fake

/** Fake 的一步：一次成功的响应，或一种失败 */
export type FakeModelStep =
  | {
      readonly text?: string;
      /** 结构化输出（工具参数）；给了 invalidJson 时模拟解析失败 */
      readonly output?: unknown;
      readonly invalidJson?: string;
      readonly finishReason?: string;
      /** 实际型号；默认就是请求的模型（另可用 reportModel 设成别的） */
      readonly actualModel?: string;
      readonly usage?: Partial<ModelUsage>;
    }
  | {
      readonly error: ModelErrorKind;
      readonly status?: number;
      readonly retryAfterMs?: number;
      /** 等它兑现了才报这个失败（期间被停止的照停止报）：测「还没返回时别的调用怎么办」，由测试放行、不靠时限掐时间。只用于 chat */
      readonly until?: Promise<void>;
    }
  /** 一直不返回，直到请求被停止（网关的时限到了或调用方停止）：测网关自己的计时 */
  | { readonly hang: true };

/** Fake 的应答函数：返回 undefined 表示不管这个请求，交给下一层 */
export type FakeModelResponder = (request: ChatRequest) => FakeModelStep | undefined;

/** 嵌入与重排的 Fake 给定值：每段文本一个向量（默认按文本长度造一个 8 维的）；重排默认按原顺序 */
export interface FakeModelOptions {
  readonly dimensions?: number;
}

/**
 * Fake 模型（规格 Testing「模型网关」）：按模型名排脚本（先进先出），没排的依次问测试设的 respondWith、组装根装上的默认应答
 * （answerByDefault），都不管的按默认应答——不要结构化输出时回「（模拟）」+ 最后一条 user 消息的开头，要的按 JSON Schema 造一个
 * 最小的合法值（开发环境与端到端用）。每次请求都记下来（calls），测试据此核对选了哪个模型、思考开关与重试带的校验错误
 */
export class FakeModels implements FakeClient<ModelClient> {
  readonly calls: ChatRequest[] = [];
  readonly embedCalls: EmbedRequest[] = [];
  readonly rerankCalls: RerankRequest[] = [];
  #scripts = new Map<string, FakeModelStep[]>();
  #reported = new Map<string, string>();
  #handler: FakeModelResponder | null = null;
  #defaults: FakeModelResponder | null = null;

  /** 给某个模型（或任何模型 '*'）排几步应答 */
  script(model: string, ...steps: FakeModelStep[]): this {
    const queue = this.#scripts.get(model) ?? [];
    queue.push(...steps);
    this.#scripts.set(model, queue);
    return this;
  }

  /** 某个模型连续失败 n 次（如 'timeout'、'server_error'） */
  failTimes(
    model: string,
    times: number,
    error: ModelErrorKind,
    extra: { status?: number; retryAfterMs?: number } = {},
  ): this {
    return this.script(model, ...Array.from({ length: times }, () => ({ error, ...extra })));
  }

  /** 这个模型之后的响应返回另一个实际型号（上游换了型号） */
  reportModel(model: string, actualModel: string): this {
    this.#reported.set(model, actualModel);
    return this;
  }

  /** 没排脚本时的应答（返回 undefined 用默认） */
  respondWith(handler: FakeModelResponder | null): this {
    this.#handler = handler;
    return this;
  }

  /**
   * 进程级的默认应答：排在脚本与 respondWith 之后、按 JSON Schema 造值之前。由组装根装上（api、worker 与测试工具，见
   * `src/fake-models.ts`），装的是上层模块才知道的写法（如 ai 的 translate 按正文判原文语言）——integration 只依赖 core，不能反过来
   * 引用 ai（ADR 0005）。它是进程的配置，不是测试留下的状态，reset 不清
   */
  answerByDefault(responder: FakeModelResponder | null): this {
    this.#defaults = responder;
    return this;
  }

  /** 某个模型还没用掉的脚本步数 */
  pending(model: string): number {
    return this.#scripts.get(model)?.length ?? 0;
  }

  client(): ModelClient {
    return {
      chat: (request) => this.#chat(request),
      streamChat: (request) => this.#stream(request),
      embed: (request) => this.#embed(request),
      rerank: (request) => this.#rerank(request),
    };
  }

  reset(): void {
    this.calls.length = 0;
    this.embedCalls.length = 0;
    this.rerankCalls.length = 0;
    this.#scripts.clear();
    this.#reported.clear();
    this.#handler = null;
  }

  #next(request: ChatRequest): FakeModelStep {
    for (const key of [request.model, '*']) {
      const queue = this.#scripts.get(key);
      const step = queue?.shift();
      if (step) return step;
    }
    return this.#handler?.(request) ?? this.#defaults?.(request) ?? {};
  }

  #respond(request: ChatRequest, step: Exclude<FakeModelStep, { hang: true }>): ChatResponse {
    if (request.signal.aborted) throw new ModelCallError('aborted', '调用已停止');
    if ('error' in step) {
      throw new ModelCallError(
        step.error,
        `模拟的失败：${step.error}`,
        step.status ?? defaultStatus(step.error),
        step.retryAfterMs ?? null,
      );
    }
    const toolInput: ToolInput | null = !request.tool
      ? null
      : step.invalidJson !== undefined
        ? { ok: false, error: `工具参数不是合法的 JSON：${step.invalidJson}` }
        : { ok: true, value: step.output ?? sampleOf(request.tool.inputSchema) };
    const lastUser = [...request.messages].reverse().find((m) => m.role === 'user');
    return {
      text: step.text ?? (request.tool ? '' : `（模拟）${(lastUser?.content ?? '').slice(0, 80)}`),
      toolInput,
      actualModel: step.actualModel ?? this.#reported.get(request.model) ?? request.model,
      finishReason: step.finishReason ?? (request.tool ? 'tool-calls' : 'stop'),
      usage: {
        inputTokens: step.usage?.inputTokens ?? 100,
        outputTokens: step.usage?.outputTokens ?? 20,
        reasoningTokens: step.usage?.reasoningTokens ?? 0,
        cachedInputTokens: step.usage?.cachedInputTokens ?? 0,
      },
      firstTokenMs: null,
      thinkingApplied: request.thinking !== 'default',
    };
  }

  #chat(request: ChatRequest): Promise<ChatResponse> {
    this.calls.push(request);
    const step = this.#next(request);
    if ('hang' in step) return hangUntilAborted(request.signal);
    if ('error' in step && step.until) {
      const released = step.until.then(() => this.#respond(request, step));
      return Promise.race([released, hangUntilAborted(request.signal)]);
    }
    try {
      return Promise.resolve(this.#respond(request, step));
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  #stream(request: ChatRequest): ChatStream {
    this.calls.push(request);
    let response: ChatResponse | null = null;
    let failure: Error | null = null;
    let hang = false;
    try {
      const step = this.#next(request);
      if ('hang' in step) hang = true;
      else response = this.#respond(request, step);
    } catch (error) {
      failure = error instanceof Error ? error : new Error(String(error));
    }
    // 一直不返回：等到请求被停止（网关的时限到了或调用方停止）才报停止
    const stopped = hang ? hangUntilAborted(request.signal) : null;
    const chunks = response ? chunk(response.text) : [];
    return {
      textStream: (async function* () {
        await Promise.resolve();
        if (stopped) await stopped;
        if (failure) throw failure;
        yield* chunks;
      })(),
      result: stopped
        ? stopped
        : failure
          ? Promise.reject(failure)
          : Promise.resolve({ ...(response as ChatResponse), firstTokenMs: 0 }),
    };
  }

  #embed(request: EmbedRequest): Promise<EmbedResponse> {
    this.embedCalls.push(request);
    const step = this.#scripts.get(request.model)?.shift();
    if (step && 'error' in step) {
      return Promise.reject(
        new ModelCallError(
          step.error,
          `模拟的失败：${step.error}`,
          step.status ?? defaultStatus(step.error),
        ),
      );
    }
    return Promise.resolve({
      embeddings: request.texts.map((text) => fakeVector(text)),
      inputTokens: request.texts.reduce((sum, text) => sum + Math.ceil(text.length / 4), 0),
      actualModel: this.#reported.get(request.model) ?? request.model,
    });
  }

  #rerank(request: RerankRequest): Promise<RerankResponse> {
    this.rerankCalls.push(request);
    const step = this.#scripts.get(request.model)?.shift();
    if (step && 'error' in step) {
      return Promise.reject(
        new ModelCallError(
          step.error,
          `模拟的失败：${step.error}`,
          step.status ?? defaultStatus(step.error),
        ),
      );
    }
    const results = request.documents
      .map((_, index) => ({ index, score: 1 - index / (request.documents.length + 1) }))
      .slice(0, request.topN ?? request.documents.length);
    return Promise.resolve({
      results,
      inputTokens: null,
      actualModel: this.#reported.get(request.model) ?? request.model,
    });
  }
}

function defaultStatus(kind: ModelErrorKind): number | null {
  switch (kind) {
    case 'server_error':
      return 502;
    case 'rate_limited':
      return 429;
    case 'request_error':
      return 400;
    default:
      return null;
  }
}

function chunk(text: string): string[] {
  const parts: string[] = [];
  for (let i = 0; i < text.length; i += 8) parts.push(text.slice(i, i + 8));
  return parts;
}

/** Fake 嵌入的维数：与默认模型 text-embedding-3-small 一样（ADR 0014：向量列按它建） */
const FAKE_EMBEDDING_DIMENSIONS = 1536;

/**
 * Fake 的嵌入：词袋（字母文字按词、汉字按相邻两字）散列到各维再归一。说同一件事、用词差不多的文字相近（一字不差为 1），
 * 用词不同的接近 0——相近合并、聚类与召回的测试和演示靠它就能跑，不用真的模型
 */
function fakeVector(text: string): number[] {
  const vector = new Array<number>(FAKE_EMBEDDING_DIMENSIONS).fill(0);
  const tokens: string[] = [];
  for (const run of text.toLowerCase().match(/\p{Script=Han}+|[\p{L}\p{N}]+/gu) ?? []) {
    if (!/\p{Script=Han}/u.test(run) || run.length === 1) tokens.push(run);
    else for (let i = 0; i + 1 < run.length; i += 1) tokens.push(run.slice(i, i + 2));
  }
  for (const token of tokens) {
    // FNV-1a
    let hash = 0x811c9dc5;
    for (let i = 0; i < token.length; i += 1) {
      hash = Math.imul(hash ^ token.charCodeAt(i), 0x01000193) >>> 0;
    }
    vector[hash % FAKE_EMBEDDING_DIMENSIONS]! += 1;
  }
  const norm = Math.hypot(...vector);
  // 没有词的文字（空、只有标点）给一个固定方向，免得是零向量
  if (norm === 0) vector[0] = 1;
  return norm === 0 ? vector : vector.map((v) => v / norm);
}

/** 按 JSON Schema 造一个最小的合法值（Fake 的默认应答）：枚举取第一个，字符串写「（模拟）」，对象只填必填的键 */
/** 等到请求被停止再报 aborted（网关按信号的原因判超时还是停止） */
function hangUntilAborted(signal: AbortSignal): Promise<never> {
  return new Promise((_resolve, reject) => {
    const abort = () => reject(new ModelCallError('aborted', '调用已停止'));
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  });
}

export function sampleOf(schema: JSONSchema7 | boolean | undefined): unknown {
  if (!schema || typeof schema === 'boolean') return null;
  if (schema.const !== undefined) return schema.const;
  // 模式里给了示例（zod 的 .meta({ examples })）或默认值的取它：带格式要求（pattern）的字段靠它出合格的值
  if (Array.isArray(schema.examples) && schema.examples.length > 0) return schema.examples[0];
  if (schema.default !== undefined) return schema.default;
  if (schema.enum && schema.enum.length > 0) return schema.enum[0];
  const variants = schema.anyOf ?? schema.oneOf;
  if (variants && variants.length > 0) return sampleOf(variants[0]);
  const type = Array.isArray(schema.type) ? schema.type.find((t) => t !== 'null') : schema.type;
  switch (type) {
    case 'object': {
      const value: Record<string, unknown> = {};
      for (const key of schema.required ?? []) {
        value[key] = sampleOf(schema.properties?.[key]);
      }
      return value;
    }
    case 'array': {
      const min = schema.minItems ?? 0;
      return Array.from({ length: min }, () => sampleOf(schema.items as JSONSchema7 | undefined));
    }
    case 'string':
      return '（模拟）'.padEnd(schema.minLength ?? 0, '。');
    case 'integer':
    case 'number':
      return schema.minimum ?? 0;
    case 'boolean':
      return false;
    default:
      return null;
  }
}

/** 模型网关的外部客户端（全局，CLIENT_MODE_NEWAPI 选择；生产默认真实接口） */
export const modelClient = defineClient<ModelClient, FakeModels>({
  system: 'newapi',
  scope: 'global',
  createReal: (context) => createRealModelClient(context.newApi ?? null),
  createFake: () => new FakeModels(),
});
