import type { ModelThinking } from '@forcome/contracts';
import type { JSONSchema7 } from 'ai';

/*
 * 模型客户端的接口（合并期第 6 片，规格 3.2、4.6，ADR 0001、0009）：NewAPI 网关的 OpenAI 兼容接口，一次 HTTP 调用。
 * 真实现在 model-client-real.ts，Fake 与客户端定义在 model-client.ts；按用途选模型、校验重试、熔断、限速与调用记录在网关（model-gateway.ts）。
 */

/** 一条消息；客户来信等不可信内容只在 user 消息里（ai 的 definePrompt 保证，ADR 0012 修订第 6 片落地） */
export interface ChatMessage {
  readonly role: 'system' | 'user' | 'assistant';
  readonly content: string;
}

/** 结构化输出用一个工具承载、tool_choice 指定它（ADR 0001 修订 2026-12-04）；参数是输出模式的 JSON Schema */
export interface ChatTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: JSONSchema7;
}

export interface ChatRequest {
  readonly model: string;
  readonly messages: readonly ChatMessage[];
  readonly tool?: ChatTool;
  /** 思考开关：default 不透传 */
  readonly thinking: ModelThinking;
  readonly maxOutputTokens: number | null;
  /** 调用方的停止与时限合在一起的信号 */
  readonly signal: AbortSignal;
}

export interface ModelUsage {
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly reasoningTokens: number | null;
  readonly cachedInputTokens: number | null;
}

/** 工具参数：解析成功（未校验，校验在网关按 zod 做）或解析失败；没调用工具为 null */
export type ToolInput =
  { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly error: string };

export interface ChatResponse {
  readonly text: string;
  readonly toolInput: ToolInput | null;
  /** 响应返回的实际型号 */
  readonly actualModel: string | null;
  /** 停止原因（AI SDK 的写法：stop、length、tool-calls、content-filter、error、other） */
  readonly finishReason: string;
  readonly usage: ModelUsage;
  /** 首字耗时（只有流式调用有） */
  readonly firstTokenMs: number | null;
  /** 思考开关是否透传了（不知道怎么关的模型为 false，调用记录核对用） */
  readonly thinkingApplied: boolean;
}

export interface ChatStream {
  readonly textStream: AsyncIterable<string>;
  /** 流结束（或出错、停止）时的结果；出错时 reject ModelCallError */
  readonly result: Promise<ChatResponse>;
}

export interface EmbedRequest {
  readonly model: string;
  readonly texts: readonly string[];
  readonly signal: AbortSignal;
}

export interface EmbedResponse {
  readonly embeddings: number[][];
  readonly inputTokens: number | null;
  readonly actualModel: string | null;
}

export interface RerankRequest {
  readonly model: string;
  readonly query: string;
  readonly documents: readonly string[];
  readonly topN?: number;
  readonly signal: AbortSignal;
}

export interface RerankResponse {
  /** 按相关度从高到低：原文档的下标与分数 */
  readonly results: readonly { readonly index: number; readonly score: number }[];
  readonly inputTokens: number | null;
  readonly actualModel: string | null;
}

export interface ModelClient {
  chat(request: ChatRequest): Promise<ChatResponse>;
  streamChat(request: ChatRequest): ChatStream;
  embed(request: EmbedRequest): Promise<EmbedResponse>;
  rerank(request: RerankRequest): Promise<RerankResponse>;
}

/**
 * 一次调用失败的种类：超时、5xx、网络错误、429 限流（带 Retry-After）、请求错误（其余 4xx、没配置）、调用方停止。
 * 超时与停止都由信号触发，网关按信号的原因区分（客户端一律报 aborted）
 */
export type ModelErrorKind =
  'timeout' | 'server_error' | 'network' | 'rate_limited' | 'request_error' | 'aborted';

export class ModelCallError extends Error {
  override name = 'ModelCallError';
  readonly kind: ModelErrorKind;
  readonly status: number | null;
  readonly retryAfterMs: number | null;
  constructor(
    kind: ModelErrorKind,
    message: string,
    status: number | null = null,
    retryAfterMs: number | null = null,
  ) {
    super(message);
    this.kind = kind;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}
