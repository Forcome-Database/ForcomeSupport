import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { modelCost, nextModelAttemptAt, MODEL_MAX_ATTEMPTS } from './model-gateway';
import { createModelRateLimiter, modelRateBudget } from './model-rate-limit';
import { breakerReasonWords } from './model-settings';
import { sampleOf } from './model-client';
import {
  createRealModelClient,
  modelErrorOf,
  retryAfterMs,
  thinkingBody,
} from './model-client-real';
import { ModelCallError } from './model-types';

/*
 * 模型接入层的纯函数与真实客户端（合并期第 6 片，待办 07；PRD E-03、R-LG-01，规格 4.6，ADR 0001、0012）。
 * 网关整条路径（选主备、熔断、调用记录、通知）在 test/model-gateway.int.test.ts；这里测不需要数据库的部分。
 */

const at = (iso: string) => new Date(iso);

describe('E-03 时间线：nextModelAttemptAt', () => {
  const first = at('2026-09-11T16:02:00+08:00');

  it('从第一次失败起 +1、+5、+15 分钟（I4「16:03 / 16:07 / 16:17」）；第 4 次仍失败即用尽', () => {
    const next = (failedAttempt: number, now: Date) =>
      nextModelAttemptAt({ firstFailureAt: first, failedAttempt, now });
    expect(next(1, first)).toEqual(at('2026-09-11T16:03:00+08:00'));
    expect(next(2, at('2026-09-11T16:03:20+08:00'))).toEqual(at('2026-09-11T16:07:00+08:00'));
    expect(next(3, at('2026-09-11T16:07:30+08:00'))).toEqual(at('2026-09-11T16:17:00+08:00'));
    expect(next(4, at('2026-09-11T16:17:10+08:00'))).toBeNull();
    expect(MODEL_MAX_ATTEMPTS).toBe(4);
  });

  it('429 带 Retry-After：取时间线与「现在 + Retry-After」较晚的', () => {
    const now = at('2026-09-11T16:02:05+08:00');
    expect(
      nextModelAttemptAt({ firstFailureAt: first, failedAttempt: 1, now, retryAfterMs: 10_000 }),
    ).toEqual(at('2026-09-11T16:03:00+08:00'));
    expect(
      nextModelAttemptAt({ firstFailureAt: first, failedAttempt: 1, now, retryAfterMs: 600_000 }),
    ).toEqual(at('2026-09-11T16:12:05+08:00'));
  });

  it('任务晚到了：不早于现在', () => {
    const now = at('2026-09-11T16:20:00+08:00');
    expect(nextModelAttemptAt({ firstFailureAt: first, failedAttempt: 2, now })).toEqual(now);
  });
});

describe('成本：modelCost', () => {
  const price = { input: 0.27, cachedInput: 0.07, output: 1.1 };

  it('没命中缓存的输入、缓存命中的输入、输出各按单价（每百万 token）', () => {
    expect(
      modelCost(price, {
        inputTokens: 1_000_000,
        cachedInputTokens: 400_000,
        outputTokens: 100_000,
        reasoningTokens: null,
      }),
    ).toBeCloseTo(0.6 * 0.27 + 0.4 * 0.07 + 0.1 * 1.1, 10);
  });

  it('没有单价或没有用量为 null', () => {
    const usage = {
      inputTokens: 10,
      cachedInputTokens: null,
      outputTokens: 5,
      reasoningTokens: null,
    };
    expect(modelCost(undefined, usage)).toBeNull();
    expect(modelCost(price, { ...usage, inputTokens: null })).toBeNull();
  });
});

describe('渠道限速：按进程分份额（协调者 2026-12-05；ADR 0012 修订第 6 片落地）', () => {
  const settings = { perMinute: 120, apiShare: 0.25, workerShare: 0.75, batchShare: 0.5 };

  it('api 拿 1/4、worker 拿 3/4，批量最多占 worker 份额的一半；两个进程合计不超过渠道总额', () => {
    expect(modelRateBudget(settings, 'api')).toEqual({ perMinute: 30, batchPerMinute: 15 });
    expect(modelRateBudget(settings, 'worker')).toEqual({ perMinute: 90, batchPerMinute: 45 });
    const api = modelRateBudget(settings, 'api').perMinute;
    const worker = modelRateBudget(settings, 'worker').perMinute;
    expect(api + worker).toBeLessThanOrEqual(settings.perMinute);
  });

  it('额度很小时每个桶至少 1 次', () => {
    expect(modelRateBudget({ ...settings, perMinute: 2 }, 'api')).toEqual({
      perMinute: 1,
      batchPerMinute: 1,
    });
  });

  describe('令牌桶', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('同一个模型一分钟内用完额度后等到下一分钟；别的模型各有各的桶', async () => {
      vi.useFakeTimers();
      const limiter = createModelRateLimiter({ ...settings, perMinute: 8 }, 'api'); // 每分钟 2 次
      const done: string[] = [];
      const take = (model: string, label: string) =>
        limiter.acquire(model, 'interactive').then(() => done.push(label));
      void take('deepseek', 'a1');
      void take('deepseek', 'a2');
      void take('deepseek', 'a3');
      void take('gemini', 'b1');
      await vi.advanceTimersByTimeAsync(10);
      expect(done.sort()).toEqual(['a1', 'a2', 'b1']);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(done).toContain('a3');
    });
  });
});

describe('P25 横幅的熔断原因：breakerReasonWords', () => {
  it('只有一种失败写它的叫法，几种混着写「失败 n 次」', () => {
    expect(breakerReasonWords({ failures: 6, total: 7, byOutcome: { timeout: 6 } })).toBe(
      '5 分钟内超时 6 次',
    );
    expect(
      breakerReasonWords({ failures: 5, total: 5, byOutcome: { timeout: 2, server_error: 3 } }),
    ).toBe('5 分钟内失败 5 次');
    expect(breakerReasonWords(null)).toBe('');
  });
});

describe('Fake 模型的默认输出：sampleOf', () => {
  it('按输出模式造合格的值：示例与默认值优先，其次枚举、类型的最小值', () => {
    const schema = z.toJSONSchema(
      z.object({
        sourceLanguage: z
          .string()
          .regex(/^[a-z]{2,3}$/)
          .meta({ examples: ['en'] }),
        intent: z.enum(['refund', 'other']),
        count: z.number().int().min(2),
        tags: z.array(z.string().min(3)).min(1),
        note: z.string().default('无'),
        optional: z.string().optional(),
      }),
      { target: 'draft-07' },
    );
    expect(sampleOf(schema as Parameters<typeof sampleOf>[0])).toEqual({
      sourceLanguage: 'en',
      intent: 'refund',
      count: 2,
      tags: ['（模拟）'],
      note: '无',
    });
  });
});

describe('真实客户端：思考开关、Retry-After 与错误分类', () => {
  it('思考开关：deepseek、Qwen、gemini 各按自己的写法透传；default 与不认识的模型不透传', () => {
    expect(thinkingBody('deepseek-v4.1-flash', 'off')).toEqual({ thinking: { type: 'disabled' } });
    expect(thinkingBody('deepseek-v4.1-flash', 'on')).toEqual({ thinking: { type: 'enabled' } });
    expect(thinkingBody('Qwen3.5-27B', 'off')).toEqual({ enable_thinking: false });
    // Gemini 3 系 Flash 不能完全关思考：「关」是最低一档 minimal
    expect(thinkingBody('gemini-3.5-flash', 'off')).toEqual({ reasoningEffort: 'minimal' });
    expect(thinkingBody('gemini-3.5-flash', 'on')).toEqual({ reasoningEffort: 'medium' });
    expect(thinkingBody('deepseek-v4.1-flash', 'default')).toBeNull();
    expect(thinkingBody('gemini-3.5-flash', 'default')).toBeNull();
    expect(thinkingBody('text-embedding-3-small', 'off')).toBeNull();
  });

  it('Retry-After 可以是秒数或 HTTP 日期', () => {
    const now = Date.parse('2026-09-11T08:00:00Z');
    expect(retryAfterMs({ 'retry-after': '30' }, now)).toBe(30_000);
    expect(retryAfterMs({ 'retry-after': 'Fri, 11 Sep 2026 08:02:00 GMT' }, now)).toBe(120_000);
    expect(retryAfterMs({}, now)).toBeNull();
    expect(retryAfterMs({ 'retry-after': '不是时间' }, now)).toBeNull();
  });

  it('调用方停了一律记 aborted；没有响应记网络错误', () => {
    const controller = new AbortController();
    controller.abort();
    expect(modelErrorOf(new Error('x'), controller.signal).kind).toBe('aborted');
    expect(modelErrorOf(new Error('ECONNRESET'), new AbortController().signal).kind).toBe(
      'network',
    );
  });
});

describe('真实客户端（openai-compatible，NewAPI）：用替身 fetch 验请求与响应的换算', () => {
  const credentials = { baseUrl: 'https://newapi.example.test/v1', apiKey: 'test-key' };

  function stubFetch(respond: (url: string, body: unknown) => Response) {
    const requests: { url: string; body: unknown; headers: Headers }[] = [];
    const fetch = vi.fn((input: string | URL | Request, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null;
      requests.push({ url, body, headers: new Headers(init?.headers) });
      return Promise.resolve(respond(url, body));
    });
    return { fetch: fetch as unknown as typeof globalThis.fetch, requests };
  }

  const json = (value: unknown, init: ResponseInit = {}) =>
    new Response(JSON.stringify(value), {
      status: 200,
      ...init,
      headers: { 'content-type': 'application/json', ...(init.headers ?? {}) },
    });

  const request = {
    model: 'deepseek-v4.1-flash',
    messages: [
      { role: 'system' as const, content: '你是翻译' },
      { role: 'user' as const, content: 'Hello' },
    ],
    tool: {
      name: 'submit_translation',
      description: '提交译文',
      inputSchema: {
        type: 'object' as const,
        properties: { translation: { type: 'string' as const } },
        required: ['translation'],
      },
    },
    thinking: 'off' as const,
    maxOutputTokens: 8000,
    signal: new AbortController().signal,
  };

  it('单个工具强制调用、思考开关与输出上限透传；实际型号、用量（含缓存命中）、工具参数换算回来', async () => {
    const { fetch, requests } = stubFetch(() =>
      json({
        id: 'chatcmpl-1',
        object: 'chat.completion',
        created: 1_789_000_000,
        model: 'deepseek-v4.1-flash-0901',
        choices: [
          {
            index: 0,
            finish_reason: 'tool_calls',
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [
                {
                  id: 'call_1',
                  type: 'function',
                  function: { name: 'submit_translation', arguments: '{"translation":"你好"}' },
                },
              ],
            },
          },
        ],
        usage: {
          prompt_tokens: 120,
          completion_tokens: 20,
          total_tokens: 140,
          prompt_cache_hit_tokens: 100,
        },
      }),
    );
    const client = createRealModelClient(credentials, { fetch });
    const response = await client.chat(request);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe('https://newapi.example.test/v1/chat/completions');
    expect(requests[0]?.headers.get('authorization')).toBe('Bearer test-key');
    expect(requests[0]?.body).toMatchObject({
      model: 'deepseek-v4.1-flash',
      max_tokens: 8000,
      tool_choice: { type: 'function', function: { name: 'submit_translation' } },
      thinking: { type: 'disabled' },
    });
    expect(response).toMatchObject({
      actualModel: 'deepseek-v4.1-flash-0901',
      finishReason: 'tool-calls',
      toolInput: { ok: true, value: { translation: '你好' } },
      thinkingApplied: true,
      usage: { inputTokens: 120, outputTokens: 20, cachedInputTokens: 100 },
    });
  });

  it('思考三态（K28「模型默认 · 关 · 开」，v2.60）：模型默认不传思考参数，关与开显式传', async () => {
    const bodies: unknown[] = [];
    for (const [model, thinking] of [
      ['deepseek-v4.1-flash', 'default'],
      ['deepseek-v4.1-flash', 'off'],
      ['deepseek-v4.1-flash', 'on'],
      ['Qwen3.5-27B', 'default'],
      ['Qwen3.5-27B', 'off'],
      ['Qwen3.5-27B', 'on'],
      ['gemini-3.5-flash', 'default'],
      ['gemini-3.5-flash', 'off'],
      ['gemini-3.5-flash', 'on'],
    ] as const) {
      const { fetch, requests } = stubFetch(() =>
        json({
          id: 'chatcmpl-2',
          object: 'chat.completion',
          created: 1_789_000_000,
          model,
          choices: [
            { index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '好' } },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
      );
      const client = createRealModelClient(credentials, { fetch });
      const response = await client.chat({ ...request, model, thinking, tool: undefined });
      const body = requests[0]?.body as Record<string, unknown>;
      bodies.push({
        thinking: body.thinking,
        enable_thinking: body.enable_thinking,
        reasoning_effort: body.reasoning_effort,
      });
      expect(response.thinkingApplied).toBe(thinking !== 'default');
    }
    const none = { thinking: undefined, enable_thinking: undefined, reasoning_effort: undefined };
    expect(bodies).toEqual([
      none,
      { ...none, thinking: { type: 'disabled' } },
      { ...none, thinking: { type: 'enabled' } },
      none,
      { ...none, enable_thinking: false },
      { ...none, enable_thinking: true },
      // gemini 系：reasoning_effort（Gemini 官方 OpenAI 兼容文档的 Thinking 一节）；「关」是最低思考 minimal
      none,
      { ...none, reasoning_effort: 'minimal' },
      { ...none, reasoning_effort: 'medium' },
    ]);
  });

  it('429 记限流并带 Retry-After；5xx 记 server_error；其余 4xx 记请求错误（不计熔断失败）', async () => {
    const cases: [number, Record<string, string>, string, number | null][] = [
      [429, { 'retry-after': '20' }, 'rate_limited', 20_000],
      [503, {}, 'server_error', null],
      [400, {}, 'request_error', null],
      [408, {}, 'timeout', null],
    ];
    for (const [status, headers, kind, retryAfter] of cases) {
      const { fetch } = stubFetch(() => json({ error: { message: 'boom' } }, { status, headers }));
      const client = createRealModelClient(credentials, { fetch });
      const error = await client.chat(request).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ModelCallError);
      expect(error).toMatchObject({ kind, status, retryAfterMs: retryAfter });
    }
  });

  it('没配 NewAPI：请求错误，不发请求', async () => {
    const client = createRealModelClient(null);
    await expect(client.chat(request)).rejects.toMatchObject({ kind: 'request_error' });
  });

  it('重排走 POST {baseUrl}/rerank，结果按相关度排好', async () => {
    const { fetch, requests } = stubFetch(() =>
      json({
        model: 'Qwen/Qwen3-Reranker-8B',
        results: [
          { index: 1, relevance_score: 0.9 },
          { index: 0, relevance_score: 0.2 },
        ],
        usage: { total_tokens: 30 },
      }),
    );
    const client = createRealModelClient(credentials, { fetch });
    const result = await client.rerank({
      model: 'Qwen/Qwen3-Reranker-8B',
      query: '退款',
      documents: ['物流', '退款政策'],
      topN: 2,
      signal: new AbortController().signal,
    });
    expect(requests[0]?.url).toBe('https://newapi.example.test/v1/rerank');
    expect(requests[0]?.body).toMatchObject({ query: '退款', top_n: 2 });
    expect(result.results).toEqual([
      { index: 1, score: 0.9 },
      { index: 0, score: 0.2 },
    ]);
  });
});
