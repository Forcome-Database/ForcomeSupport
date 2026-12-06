import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import {
  APICallError,
  embedMany,
  generateText,
  jsonSchema,
  RetryError,
  streamText,
  tool,
  type JSONValue,
  type LanguageModelUsage,
  type ModelMessage,
  type ToolSet,
} from 'ai';
import { fetch as undiciFetch } from 'undici';
import type { NewApiCredentials } from '../core';
import { outboundDispatcher } from './http';
import {
  ModelCallError,
  type ChatRequest,
  type ChatResponse,
  type ChatStream,
  type EmbedResponse,
  type ModelClient,
  type ModelUsage,
  type RerankResponse,
  type ToolInput,
} from './model-types';

/*
 * 模型客户端的真实现（合并期第 6 片；ADR 0001 及其修订 2026-12-04）：经 NewAPI 的 OpenAI 兼容接口，用 Vercel AI SDK
 * （@ai-sdk/openai-compatible，锁定版本）。
 * - 结构化输出：一个工具承载输出模式，toolChoice 指定这个工具（不用 Output.object：它走 response_format json_schema，主模型不支持）；
 *   工具参数只做 JSON 解析，按 zod 的校验与带错误重试在网关。
 * - 关掉 SDK 自带重试（maxRetries: 0）：重试走 E-03 的时间线（网关与后台任务）；时限由网关的信号控制。
 * - 思考开关经 providerOptions 透传进请求体：deepseek 系 thinking.type、Qwen 系 enable_thinking、gemini 系 reasoning_effort
 *   （见 thinkingBody）；生效与否以调用记录的推理 token 核对（进真实环境验收矩阵）。
 * - 用量：v7 的 inputTokenDetails.cacheReadTokens 只映射 prompt_tokens_details.cached_tokens，DeepSeek 原生的 prompt_cache_hit_tokens
 *   从 usage.raw 补读；实际型号取 response.modelId。
 * - 出站走代理分流（ADR 0003）：fetch 用共用的 undici 分流连接。
 */

const PROVIDER = 'newapi';

/**
 * 思考开关的 providerOptions（K28「模型默认 · 关 · 开」）：模型默认不传；不认识的模型返回 null（不透传）。
 * openai-compatible 把不认识的键原样放进请求体（deepseek 的 thinking、Qwen 的 enable_thinking），reasoningEffort 由 SDK 换成
 * reasoning_effort。
 * - gemini 系（协调者 2026-12-05，依据 Gemini 官方 OpenAI 兼容文档的 Thinking 一节 https://ai.google.dev/gemini-api/docs/openai ）：
 *   思考用 reasoning_effort 控制，自动映射成 Gemini 的 thinking_level；Gemini 3 系 Flash 不能完全关思考，最低一档是 minimal，
 *   所以「关」是最低思考（minimal），不是完全不思考；「开」为 medium；不传时用模型默认（3.x Flash 为 medium）。
 */
export function thinkingBody(
  model: string,
  thinking: ChatRequest['thinking'],
): Record<string, JSONValue> | null {
  if (thinking === 'default') return null;
  const on = thinking === 'on';
  if (/deepseek/i.test(model)) return { thinking: { type: on ? 'enabled' : 'disabled' } };
  if (/qwen/i.test(model)) return { enable_thinking: on };
  if (/gemini/i.test(model)) return { reasoningEffort: on ? 'medium' : 'minimal' };
  return null;
}

function usageOf(usage: LanguageModelUsage | undefined): ModelUsage {
  const raw = (usage?.raw ?? {}) as Record<string, unknown>;
  const deepseekHit =
    typeof raw.prompt_cache_hit_tokens === 'number' ? raw.prompt_cache_hit_tokens : null;
  return {
    inputTokens: usage?.inputTokens ?? null,
    outputTokens: usage?.outputTokens ?? null,
    reasoningTokens: usage?.outputTokenDetails.reasoningTokens ?? null,
    // deepseek 另给 prompt_cache_hit_tokens，此时标准字段常是 0：有 deepseek 的字段先用它
    cachedInputTokens: deepseekHit ?? usage?.inputTokenDetails.cacheReadTokens ?? null,
  };
}

/** Retry-After：秒数或 HTTP 日期 */
export function retryAfterMs(
  headers: Record<string, string> | undefined,
  now = Date.now(),
): number | null {
  const value = headers?.['retry-after'] ?? headers?.['Retry-After'];
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}

/** SDK 的错误换成调用失败的种类（408 记超时，429 限流，5xx，其余 4xx 为请求错误；没有响应为网络错误） */
export function modelErrorOf(error: unknown, signal: AbortSignal): ModelCallError {
  const cause = RetryError.isInstance(error) ? error.lastError : error;
  if (signal.aborted) return new ModelCallError('aborted', '调用已停止或超时');
  if (APICallError.isInstance(cause)) {
    const status = cause.statusCode ?? null;
    const brief = `${status ?? '无状态码'} ${(cause.responseBody ?? cause.message).slice(0, 300)}`;
    if (status === 429) {
      return new ModelCallError(
        'rate_limited',
        `限流：${brief}`,
        429,
        retryAfterMs(cause.responseHeaders),
      );
    }
    if (status === 408) return new ModelCallError('timeout', `上游超时：${brief}`, 408);
    if (status !== null && status >= 500)
      return new ModelCallError('server_error', `上游报错：${brief}`, status);
    if (status !== null) return new ModelCallError('request_error', `请求错误：${brief}`, status);
    return new ModelCallError('network', `网络错误：${cause.message.slice(0, 300)}`);
  }
  if (cause instanceof Error && cause.name === 'AbortError') {
    return new ModelCallError('aborted', '调用已停止或超时');
  }
  const message = cause instanceof Error ? cause.message : String(cause);
  return new ModelCallError('network', `网络错误：${message.slice(0, 300)}`);
}

/**
 * AI SDK 7 不收 messages 里的 system 消息（要放 instructions）：system 的几段按顺序合成 instructions，其余照原样作为 messages。
 * 发到 openai-compatible 时 instructions 仍是第一条 system 消息
 */
function promptOf(request: ChatRequest): { instructions?: string; messages: ModelMessage[] } {
  const system = request.messages.filter((m) => m.role === 'system').map((m) => m.content);
  const messages: ModelMessage[] = request.messages
    .filter((m) => m.role !== 'system')
    .map((m) =>
      m.role === 'user'
        ? { role: 'user', content: m.content }
        : { role: 'assistant', content: m.content },
    );
  return system.length > 0 ? { instructions: system.join('\n\n'), messages } : { messages };
}

function toolsOf(request: ChatRequest): ToolSet | undefined {
  if (!request.tool) return undefined;
  return {
    [request.tool.name]: tool({
      description: request.tool.description,
      inputSchema: jsonSchema(request.tool.inputSchema),
    }),
  };
}

function toolInputOf(
  request: ChatRequest,
  calls: readonly { toolName: string; input: unknown; invalid?: boolean; error?: unknown }[],
): ToolInput | null {
  if (!request.tool) return null;
  const call = calls.find((c) => c.toolName === request.tool?.name) ?? calls[0];
  if (!call) return null;
  if (call.invalid) {
    const error = call.error instanceof Error ? call.error.message : String(call.error);
    return { ok: false, error: error.slice(0, 1000) };
  }
  return { ok: true, value: call.input };
}

const NOT_CONFIGURED = '模型网关 NewAPI 没有配置（NEWAPI_BASE_URL、NEWAPI_API_KEY）';

export function createRealModelClient(
  credentials: NewApiCredentials | null,
  options: { fetch?: typeof globalThis.fetch } = {},
): ModelClient {
  const fetchImpl =
    options.fetch ??
    (((input: Parameters<typeof undiciFetch>[0], init?: Parameters<typeof undiciFetch>[1]) =>
      undiciFetch(input, {
        ...init,
        dispatcher: outboundDispatcher(),
      })) as unknown as typeof globalThis.fetch);
  const provider = credentials
    ? createOpenAICompatible({
        name: PROVIDER,
        baseURL: credentials.baseUrl,
        apiKey: credentials.apiKey,
        includeUsage: true,
        fetch: fetchImpl,
      })
    : null;

  function settings(request: ChatRequest) {
    if (!provider) throw new ModelCallError('request_error', NOT_CONFIGURED);
    const body = thinkingBody(request.model, request.thinking);
    return {
      model: provider.chatModel(request.model),
      ...promptOf(request),
      tools: toolsOf(request),
      ...(request.tool
        ? { toolChoice: { type: 'tool' as const, toolName: request.tool.name } }
        : {}),
      ...(request.maxOutputTokens ? { maxOutputTokens: request.maxOutputTokens } : {}),
      maxRetries: 0,
      abortSignal: request.signal,
      ...(body ? { providerOptions: { [PROVIDER]: body } } : {}),
      thinkingApplied: body !== null,
    };
  }

  return {
    async chat(request): Promise<ChatResponse> {
      const { thinkingApplied, ...call } = settings(request);
      try {
        const result = await generateText(call);
        return {
          text: result.text,
          toolInput: toolInputOf(request, result.toolCalls),
          actualModel: result.response.modelId || null,
          finishReason: result.finishReason,
          usage: usageOf(result.usage),
          firstTokenMs: null,
          thinkingApplied,
        };
      } catch (error) {
        throw modelErrorOf(error, request.signal);
      }
    },

    streamChat(request): ChatStream {
      const { thinkingApplied, ...call } = settings(request);
      const started = Date.now();
      let firstTokenMs: number | null = null;
      let failure: unknown = null;
      const result = streamText({
        ...call,
        onChunk: ({ chunk }) => {
          // 首字：正文的第一个片段，结构化输出（工具参数）的第一个片段也算
          if (
            firstTokenMs === null &&
            (chunk.type === 'text-delta' || chunk.type === 'tool-input-delta')
          )
            firstTokenMs = Date.now() - started;
        },
        onError: ({ error }) => {
          failure = error;
        },
      });
      const textStream = (async function* () {
        try {
          yield* result.textStream;
        } catch (error) {
          throw modelErrorOf(error, request.signal);
        }
        if (failure) throw modelErrorOf(failure, request.signal);
      })();
      const done = (async (): Promise<ChatResponse> => {
        try {
          const [text, toolCalls, finishReason, usage, response] = await Promise.all([
            result.text,
            result.toolCalls,
            result.finishReason,
            result.usage,
            result.response,
          ]);
          if (failure) throw modelErrorOf(failure, request.signal);
          return {
            text,
            toolInput: toolInputOf(request, toolCalls),
            actualModel: response.modelId || null,
            finishReason,
            usage: usageOf(usage),
            firstTokenMs,
            thinkingApplied,
          };
        } catch (error) {
          throw modelErrorOf(error, request.signal);
        }
      })();
      return { textStream, result: done };
    },

    async embed(request): Promise<EmbedResponse> {
      if (!provider) throw new ModelCallError('request_error', NOT_CONFIGURED);
      try {
        const result = await embedMany({
          model: provider.embeddingModel(request.model),
          values: [...request.texts],
          maxRetries: 0,
          abortSignal: request.signal,
        });
        return {
          embeddings: result.embeddings,
          inputTokens: result.usage.tokens,
          actualModel: request.model,
        };
      } catch (error) {
        throw modelErrorOf(error, request.signal);
      }
    },

    /** 重排：openai-compatible 没有重排模型，自写 POST {baseUrl}/rerank（ADR 0012 修订 2026-10-24 实测可用） */
    async rerank(request): Promise<RerankResponse> {
      if (!credentials) throw new ModelCallError('request_error', NOT_CONFIGURED);
      let response: Response;
      try {
        response = await fetchImpl(`${credentials.baseUrl}/rerank`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${credentials.apiKey}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            model: request.model,
            query: request.query,
            documents: request.documents,
            ...(request.topN ? { top_n: request.topN } : {}),
          }),
          signal: request.signal,
        });
      } catch (error) {
        throw modelErrorOf(error, request.signal);
      }
      const text = await response.text();
      if (!response.ok) {
        throw modelErrorOf(
          new APICallError({
            message: text.slice(0, 300),
            url: `${credentials.baseUrl}/rerank`,
            requestBodyValues: {},
            statusCode: response.status,
            responseHeaders: Object.fromEntries(response.headers.entries()),
            responseBody: text,
          }),
          request.signal,
        );
      }
      const body = JSON.parse(text) as {
        model?: string;
        results?: { index: number; relevance_score: number }[];
        usage?: { total_tokens?: number };
      };
      return {
        results: (body.results ?? [])
          .map((r) => ({ index: r.index, score: r.relevance_score }))
          .sort((a, b) => b.score - a.score),
        inputTokens: body.usage?.total_tokens ?? null,
        actualModel: body.model ?? request.model,
      };
    },
  };
}
