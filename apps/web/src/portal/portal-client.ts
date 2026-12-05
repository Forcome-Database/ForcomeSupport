import type { z } from 'zod';
import { ApiRequestError, jsonBody } from '@/lib/http';
import { SESSION_RENEWED } from './portal-copy';

/*
 * 公网页面调接口（/api/factory/*、/api/mobile/*，待办 37、42 的页面用它）：会话在 httpOnly 的 forcome_portal_session 里，
 * 同源请求自动带上。遇到 401（24 小时无操作过期、会话被换掉）静默重新免登（协调者 2026-12-05 问 2 d）：
 * - 成功后 GET 自动重发一次；带 request_id 的写请求（请求体里有 requestId，04 的 runClientRequest，服务端幂等）也自动重发一次；
 * - 其余写请求不自动重发，抛 SessionRenewedError 并弹 G5 失败浮层「<动作>失败：登录已续期」「请再提交一次」：
 *   页面与已填的内容原样保留（门在重新免登期间一直是 ready，页面不被换掉），用户再点一次提交；
 * - 重新免登失败：门已换成相应的卡（失败卡、G12、G2），这里抛 SessionLostError，页面不用再提示。
 * 同时几个请求遇到 401 只重新免登一次。
 */

/** 会话已静默续上，但这次的写请求不能自动重发：请用户再提交一次（页面照 G5 已弹浮层，不用再提示） */
export class SessionRenewedError extends ApiRequestError {
  override name = 'SessionRenewedError';

  constructor() {
    super(401, 'session_renewed', SESSION_RENEWED.reason);
  }
}

/** 重新免登失败：门已换成相应的卡 */
export class SessionLostError extends ApiRequestError {
  override name = 'SessionLostError';

  constructor() {
    super(401, 'session_lost', '登录失败');
  }
}

export interface PortalClientDeps {
  /** 发请求（lib/http.ts 的 send）：连不上抛 NetworkError，非 2xx 抛 ApiRequestError */
  send(path: string, init?: RequestInit): Promise<Response>;
  /** 静默重新免登（门的 relogin）：成功 true，失败 false（门已换成相应的卡） */
  relogin(): Promise<boolean>;
  /** 弹「<动作>失败：登录已续期」「请再提交一次」 */
  showRenewed(action: string, error: SessionRenewedError): void;
}

export interface PortalRequestOptions {
  readonly method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** JSON 请求体；带 requestId 的（客户端提交类，服务端幂等）遇到 401 续期后自动重发 */
  readonly body?: unknown;
  /** 失败浮层写的动作（「批准」「驳回」「提交报价」），默认「提交」 */
  readonly action?: string;
}

function idempotent(body: unknown): boolean {
  return (
    typeof body === 'object' &&
    body !== null &&
    'requestId' in body &&
    typeof body.requestId === 'string'
  );
}

export function createPortalClient(deps: PortalClientDeps) {
  let relogging: Promise<boolean> | null = null;
  const reloginOnce = () =>
    (relogging ??= deps.relogin().finally(() => {
      relogging = null;
    }));

  return {
    /** 调一个公网接口，按 schema 解析响应（schema 为 null 时不读响应体，如 204） */
    async request<T>(
      path: string,
      schema: z.ZodType<T> | null,
      options: PortalRequestOptions = {},
    ): Promise<T> {
      const method = options.method ?? 'GET';
      const init = options.body === undefined ? { method } : jsonBody(method, options.body);
      const attempt = async (): Promise<T> => {
        const response = await deps.send(path, init);
        return schema ? schema.parse(await response.json()) : (undefined as T);
      };
      try {
        return await attempt();
      } catch (error) {
        if (!(error instanceof ApiRequestError && error.status === 401)) throw error;
      }
      if (!(await reloginOnce())) throw new SessionLostError();
      if (method === 'GET' || idempotent(options.body)) return attempt();
      const renewed = new SessionRenewedError();
      deps.showRenewed(options.action ?? '提交', renewed);
      throw renewed;
    },
  };
}

export type PortalClient = ReturnType<typeof createPortalClient>;
