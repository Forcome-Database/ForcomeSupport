import pThrottle from 'p-throttle';
import { EnvHttpProxyAgent, fetch, type Dispatcher, type Headers } from 'undici';
import { currentCallContext, noCallRecords, summarize, type CallRecorder } from './call-records';
import { ExternalCallFailedError, ExternalTimeoutError } from './faults';
import type { WriteGuard } from './write-guard';

/*
 * 出站 HTTP 客户端工厂（规格 integration 一节、ADR 0003、0009 修订）：所有外部 HTTP 调用经这里——
 * - 代理：undici 的 EnvHttpProxyAgent 读 HTTPS_PROXY / HTTP_PROXY / NO_PROXY（大小写都认），境外经固定代理、
 *   NO_PROXY 里的境内域名直连；整个进程共用一个（钉钉 Stream 的 WebSocket 也经它，同样遵守 NO_PROXY）；
 * - 超时：每次调用有上限，到点以 ExternalTimeoutError 结束；
 * - 错误：非 2xx 抛 ExternalCallFailedError（带状态码；429 与 5xx 可重试），网络错误抛不带状态码、可重试的
 *   ExternalCallFailedError——业务代码只处理 faults.ts 的这一套错误（同 Fake）；
 * - 限流（待办 09）：按「系统 × 接口」，各系统在建客户端时给出每个接口（或 '*' 为每个接口各自）每秒最多几次，
 *   超出的调用排队等（p-throttle）；限流器整个进程共用，同一系统的几个客户端实例（如按店铺新建的 Gmail）一起算；
 * - 调用记录（待办 09）：每次调用（含失败、超时）交给 CallRecorder 一条：系统、动作、店铺、耗时、状态码、请求与响应摘要
 *   （请求写方法与地址，查询参数里像凭证的值换成 ***；换令牌这类 secretResponse 的响应体不记）；在统一动作里发的调用
 *   另带幂等键、工单与审批项（call-records.ts 的调用上下文，规格 3.2，第 7 片）；
 * - 写操作守卫（规格 1.7，ADR 0013 修订第 7 片）：发往平台写接口所在主机（PLATFORM_WRITE_HOSTS）的非 GET 请求一律当写操作，
 *   发出前过 WriteGuard；只有显式标了 readOnly 的放过。不放行的不发请求，记一条结果为 blocked 的调用记录，抛 WriteNotAllowedError。
 *   这类请求的客户端没带守卫时直接拒绝（编程错误），不会因为忘了接守卫而放行。
 */

/**
 * 平台写接口所在的主机：Shopify Admin API（店铺域名 *.myshopify.com）、SP-API（含沙箱）、积加开放平台网关（*.gerpgo.com，
 * 待办 23：建补单会让易仓真的发货）。发往这些主机的非 GET 请求没标 readOnly 的，一律按写操作过守卫。
 * 17TRACK 不在其中：注册单号只占额度、不改任何平台或客户的数据
 */
export const PLATFORM_WRITE_HOSTS: readonly RegExp[] = [
  /(^|\.)myshopify\.com$/i,
  /^(sandbox\.)?sellingpartnerapi-(na|eu|fe)\.amazon\.com$/i,
  /(^|\.)gerpgo\.com$/i,
];

function isPlatformWriteHost(url: string): boolean {
  const host = new URL(url).hostname;
  return PLATFORM_WRITE_HOSTS.some((pattern) => pattern.test(host));
}

let sharedDispatcher: Dispatcher | undefined;

/** 本进程共用的出站连接（按代理环境变量分流）；HTTP 调用与钉钉 Stream 的 WebSocket 共用 */
export function outboundDispatcher(): Dispatcher {
  sharedDispatcher ??= new EnvHttpProxyAgent();
  return sharedDispatcher;
}

/** 默认超时 30 秒；大文件（欧洲央行全量历史）与长轮询调用方另给 */
const DEFAULT_TIMEOUT_MS = 30_000;

export interface HttpRequestOptions {
  /** 操作名（写进错误与调用记录，也是限流的接口，如 users.history.list） */
  readonly operation: string;
  readonly timeoutMs?: number;
  readonly headers?: Readonly<Record<string, string>>;
  /** 成功的响应体是凭证（换令牌）：调用记录里不留 */
  readonly secretResponse?: boolean;
  /**
   * 收到响应（不论状态码）时交给调用方状态码与响应头：SP-API 的配额以响应头 x-amzn-RateLimit-Limit 为准（待办 12）。
   * 网络错误与超时没有响应，不调用
   */
  readonly onResponse?: (status: number, headers: Headers) => void;
  /**
   * 发往平台写接口主机的非 GET 请求其实只读（Shopify GraphQL 的查询、换令牌）：不过写操作守卫。只在确实不改平台数据时标
   */
  readonly readOnly?: boolean;
  /** 写请求针对的平台订单号：写操作白名单可以细到订单（「平台标识/平台订单号」）；不带时只按店铺级白名单判断 */
  readonly orderId?: string;
  /**
   * 写请求针对的店铺平台标识：全局客户端（积加）一个实例服务全部店铺，按这次写的是哪个店铺的单判断白名单；
   * 不带时取客户端的 writeGuard.storePlatformId
   */
  readonly storePlatformId?: string | null;
  /** 店铺邮箱的调用（Gmail）：写进调用记录的邮箱一列（K26 按邮箱筛，第 09 张） */
  readonly mailbox?: string;
}

export interface HttpClient {
  /** GET 并读成文本 */
  getText(url: string, options: HttpRequestOptions): Promise<string>;
  /** GET 并按 JSON 解析（解析结果由调用方用 zod 校验） */
  getJson(url: string, options: HttpRequestOptions): Promise<unknown>;
  /** POST JSON 并按 JSON 解析返回（解析结果由调用方用 zod 校验） */
  postJson(url: string, body: unknown, options: HttpRequestOptions): Promise<unknown>;
  /** POST 表单（application/x-www-form-urlencoded，OAuth 换令牌）并按 JSON 解析返回 */
  postForm(
    url: string,
    form: Readonly<Record<string, string>>,
    options: HttpRequestOptions,
  ): Promise<unknown>;
  /** PUT 文本（SP-API Feeds 把 feed 文档上传到预签名地址，待办 23）；返回响应体文本 */
  putText(
    url: string,
    body: string,
    contentType: string,
    options: HttpRequestOptions,
  ): Promise<string>;
  /** GET 并读成字节（压缩的报告文档） */
  getBytes(url: string, options: HttpRequestOptions): Promise<Buffer>;
}

/** 一个接口每秒最多几次 */
export interface RateLimit {
  readonly perSecond: number;
}

export interface HttpClientOptions {
  /** 只给测试用（undici 的 MockAgent）；生产与开发都走共用的代理分流连接 */
  readonly dispatcher?: Dispatcher;
  /** 调用记录写到哪里；不给不记 */
  readonly recorder?: CallRecorder;
  /** 店铺级客户端的店铺（写进调用记录） */
  readonly storeId?: string;
  /** 按接口限流：键为操作名，'*' 为没单独写的每个接口各自的上限；不给不限 */
  readonly rateLimits?: Readonly<Record<string, RateLimit>>;
  /**
   * 写操作守卫与店铺的平台标识（RealClientContext.writeGuard、storePlatformId）：发往平台写接口主机的客户端必须给，
   * 不给时这类非 GET 请求一律拒绝
   */
  readonly writeGuard?: { readonly guard: WriteGuard; readonly storePlatformId: string | null };
}

/** 进程共用的限流器：键为「系统 × 接口」 */
const throttles = new Map<string, <T>(call: () => Promise<T>) => Promise<T>>();

function throttled(
  system: string,
  operation: string,
  limits: Readonly<Record<string, RateLimit>> | undefined,
): (<T>(call: () => Promise<T>) => Promise<T>) | null {
  const limit = limits?.[operation] ?? limits?.['*'];
  if (!limit) return null;
  const key = `${system} × ${operation}`;
  let throttle = throttles.get(key);
  if (!throttle) {
    const run = pThrottle({ limit: limit.perSecond, interval: 1000 })(
      (call: () => Promise<unknown>) => call(),
    );
    throttle = <T>(call: () => Promise<T>) => run(call) as Promise<T>;
    throttles.set(key, throttle);
  }
  return throttle;
}

type Body =
  | { readonly kind: 'none' }
  | { readonly kind: 'json'; readonly value: unknown }
  | { readonly kind: 'form'; readonly value: Readonly<Record<string, string>> }
  | { readonly kind: 'put'; readonly value: string; readonly contentType: string };

/** 查询参数里像凭证的（access_token、appsecret、appkey、授权码、分页令牌等）：调用记录里写成 *** */
const SECRET_PARAM = /token|secret|key|password|assertion|code|ticket|signature|sig/i;

/** 调用记录里的请求：方法与地址，查询参数照写（排错要看 startHistoryId 这类参数），像凭证的值换成 *** */
function requestSummary(method: string, url: string): string {
  const parsed = new URL(url);
  for (const name of new Set(parsed.searchParams.keys())) {
    if (SECRET_PARAM.test(name)) parsed.searchParams.set(name, '***');
  }
  let search = parsed.search;
  try {
    search = decodeURIComponent(search);
  } catch {
    // 不合法的 % 编码：照原样写，不让调用记录盖掉调用本身的结果
  }
  return `${method} ${parsed.origin}${parsed.pathname}${search}`;
}

/**
 * 某个外部系统的 HTTP 客户端。dispatcher 只给测试用（undici 的 MockAgent），生产与开发都走共用的代理分流连接
 */
export function createHttpClient(system: string, options: HttpClientOptions = {}): HttpClient {
  const recorder = options.recorder ?? noCallRecords;

  function translate(error: unknown, operation: string, signal: AbortSignal): Error {
    if (signal.aborted) return new ExternalTimeoutError(system, operation);
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
    return new ExternalCallFailedError(system, operation, {
      message: `网络错误：${cause instanceof Error ? cause.message : String(cause)}`,
      cause: error,
    });
  }

  /** 调用记录里随调用上下文带上的关联（统一动作里发的调用：幂等键、工单、审批项） */
  function related() {
    const context = currentCallContext();
    return {
      idempotencyKey: context?.idempotencyKey ?? null,
      ticketId: context?.ticketId ?? null,
      approvalItemId: context?.approvalItemId ?? null,
    };
  }

  /** 写操作守卫：发往平台写接口主机、没标 readOnly 的非 GET 请求，不放行就记一条 blocked 的调用记录并抛错，不发请求 */
  async function guardWrite(url: string, method: string, request: HttpRequestOptions) {
    if (method === 'GET' || request.readOnly || !isPlatformWriteHost(url)) return;
    if (!options.writeGuard) {
      throw new Error(
        `${system} ${request.operation}：发往平台写接口主机的写请求，客户端没有带写操作守卫（createHttpClient 的 writeGuard）`,
      );
    }
    const target = {
      storePlatformId:
        request.storePlatformId === undefined
          ? options.writeGuard.storePlatformId
          : request.storePlatformId,
      ...(request.orderId === undefined ? {} : { orderId: request.orderId }),
    };
    const error = options.writeGuard.guard.check(system, request.operation, target);
    if (!error) return;
    await recorder.record({
      system,
      operation: request.operation,
      storeId: options.storeId ?? null,
      startedAt: new Date(),
      durationMs: 0,
      outcome: 'blocked',
      status: null,
      request: requestSummary(method, url),
      response: summarize(error.message),
      mailbox: request.mailbox ?? null,
      ...related(),
    });
    throw error;
  }

  /** 发一次请求并把响应体读成文本（bytes 时为字节）；非 2xx、超时、网络错误翻译成 faults.ts 的错误。每次都写一条调用记录 */
  async function exchange(
    url: string,
    request: HttpRequestOptions,
    body: Body,
    bytes = false,
  ): Promise<string | Buffer> {
    const method = body.kind === 'none' ? 'GET' : body.kind === 'put' ? 'PUT' : 'POST';
    await guardWrite(url, method, request);
    const startedAt = new Date();
    const began = performance.now();
    const signal = AbortSignal.timeout(request.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    let status: number | null = null;
    let outcome: 'ok' | 'failed' | 'timeout' | 'network' = 'ok';
    let response: string | null = null;
    try {
      let res: Awaited<ReturnType<typeof fetch>>;
      try {
        res = await fetch(url, {
          method,
          dispatcher: options.dispatcher ?? outboundDispatcher(),
          signal,
          headers: {
            ...(body.kind === 'json'
              ? { 'content-type': 'application/json', accept: 'application/json' }
              : body.kind === 'form'
                ? {
                    'content-type': 'application/x-www-form-urlencoded',
                    accept: 'application/json',
                  }
                : body.kind === 'put'
                  ? { 'content-type': body.contentType }
                  : {}),
            ...request.headers,
          },
          body:
            body.kind === 'json'
              ? JSON.stringify(body.value)
              : body.kind === 'form'
                ? new URLSearchParams(body.value).toString()
                : body.kind === 'put'
                  ? body.value
                  : undefined,
        });
      } catch (error) {
        throw translate(error, request.operation, signal);
      }
      status = res.status;
      request.onResponse?.(res.status, res.headers);
      let text: string;
      let buffer: Buffer | null = null;
      try {
        if (bytes && res.ok) {
          buffer = Buffer.from(await res.arrayBuffer());
          text = `（${buffer.length} 字节）`;
        } else {
          text = await res.text();
        }
      } catch (error) {
        throw translate(error, request.operation, signal);
      }
      response = text;
      if (!res.ok) {
        throw new ExternalCallFailedError(system, request.operation, {
          status: res.status,
          message: `调用失败（${res.status}）：${summarize(text) ?? ''}`,
        });
      }
      if (request.secretResponse) response = '（凭证，不记录）';
      return buffer ?? text;
    } catch (error) {
      outcome =
        error instanceof ExternalTimeoutError ? 'timeout' : status === null ? 'network' : 'failed';
      response ??= error instanceof Error ? error.message : String(error);
      throw error;
    } finally {
      await recorder.record({
        system,
        operation: request.operation,
        storeId: options.storeId ?? null,
        startedAt,
        durationMs: performance.now() - began,
        outcome,
        status,
        request: requestSummary(method, url),
        response: summarize(response),
        mailbox: request.mailbox ?? null,
        ...related(),
      });
    }
  }

  function send(url: string, request: HttpRequestOptions, body: Body): Promise<string> {
    const throttle = throttled(system, request.operation, options.rateLimits);
    const run = async () => String(await exchange(url, request, body));
    return throttle ? throttle(run) : run();
  }

  function sendBytes(url: string, request: HttpRequestOptions): Promise<Buffer> {
    const throttle = throttled(system, request.operation, options.rateLimits);
    const run = async () => {
      const result = await exchange(url, request, { kind: 'none' }, true);
      return Buffer.isBuffer(result) ? result : Buffer.from(result);
    };
    return throttle ? throttle(run) : run();
  }

  function parseJson(text: string, request: HttpRequestOptions): unknown {
    try {
      return JSON.parse(text) as unknown;
    } catch (error) {
      throw new ExternalCallFailedError(system, request.operation, {
        message: `返回的不是 JSON：${error instanceof Error ? error.message : String(error)}`,
        retryable: false,
        cause: error,
      });
    }
  }

  return {
    getText: (url, request) => send(url, request, { kind: 'none' }),
    async getJson(url, request) {
      return parseJson(await send(url, request, { kind: 'none' }), request);
    },
    async postJson(url, body, request) {
      return parseJson(await send(url, request, { kind: 'json', value: body }), request);
    },
    async postForm(url, form, request) {
      return parseJson(await send(url, request, { kind: 'form', value: form }), request);
    },
    putText: (url, body, contentType, request) =>
      send(url, request, { kind: 'put', value: body, contentType }),
    getBytes: (url, request) => sendBytes(url, request),
  };
}
