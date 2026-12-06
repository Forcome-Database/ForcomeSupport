import {
  apiErrorSchema,
  loginDeniedSchema,
  loginFailedSchema,
  mailboxTestFailureSchema,
  mailboxTestResultSchema,
  outOfScopeErrorSchema,
  type FieldErrors,
  type LoginDenialReason,
  type LoginFailureReason,
  type MailboxTestResult,
} from '@forcome/contracts';

/*
 * 发请求与接口错误（主应用 lib/api.ts 与公网入口 portal/ 共用，待办 36 从 api.ts 拆出）：fetch 失败是 NetworkError，
 * 非 2xx 按 contracts 的错误形状换成 ApiRequestError 及其子类（登录被拒、登录失败、店铺范围外、按行测试连接没通过）。
 * 这里不写任何接口路径：公网入口的产物只带它自己调的接口（portal/isolation.test.ts 核对）。
 */

/** 接口返回了错误（status 为 HTTP 状态码，code 为 contracts 约定的错误码） */
export class ApiRequestError extends Error {
  override name = 'ApiRequestError';
  readonly status: number;
  readonly code: string;
  /** 表单字段填错时（400 invalid_request）每个字段的错误，键为字段路径（如 mailboxes.2） */
  readonly fields: FieldErrors | undefined;

  constructor(status: number, code: string, message: string, fields?: FieldErrors) {
    super(message);
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

/** 连不上服务器（断网、服务未启动）：fetch 本身失败，没有拿到响应；原始错误在 cause 里 */
export class NetworkError extends ApiRequestError {
  override name = 'NetworkError';

  constructor(cause: unknown) {
    super(0, 'network', '网络不可用');
    this.cause = cause;
  }
}

/** 失败的原因，接在「保存失败：」之类的标题后面：接口错误取后端的中文说明，连不上写「网络不可用」 */
export function failureReason(error: unknown): string {
  return error instanceof ApiRequestError ? error.message : '请稍后再试';
}

/** 登录被拒（G12）：reason 决定显示哪一种被拒画面（后端另给的「被拒的是谁」只记录与排查用，画面上不显示） */
export class LoginDeniedError extends ApiRequestError {
  override name = 'LoginDeniedError';
  readonly reason: LoginDenialReason;

  constructor(reason: LoginDenialReason, message: string) {
    super(403, 'login_denied', message);
    this.reason = reason;
  }
}

/** 扫码登录失败（不是被拒）：授权码已失效、这次登录的 state 对不上、连不上钉钉；界面回到二维码并弹失败浮层 */
export class LoginFailedError extends ApiRequestError {
  override name = 'LoginFailedError';
  readonly reason: LoginFailureReason;

  constructor(status: number, reason: LoginFailureReason, message: string) {
    super(status, 'login_failed', message);
    this.reason = reason;
  }
}

/**
 * 打开的对象不在店铺范围内（403，带对象所属店铺的名字）：界面出 G7 数据范围横幅「工单属于店铺 ……」，不当作错误页（合并期待办 05）
 */
export class OutOfScopeError extends ApiRequestError {
  override name = 'OutOfScopeError';
  readonly storeName: string;

  constructor(message: string, storeName: string) {
    super(403, 'forbidden', message);
    this.storeName = storeName;
  }
}

/**
 * 按行测试连接没通过（502 connection_test_failed，K8 完整版，待办 09）：IMAP、SMTP 两行结果都在 result 里（同通过时的 200）；
 * message 为没通过的那几行接起来，当普通接口错误用时也看得懂
 */
export class MailboxTestFailedError extends ApiRequestError {
  override name = 'MailboxTestFailedError';
  readonly result: MailboxTestResult;

  constructor(result: MailboxTestResult) {
    super(
      502,
      'connection_test_failed',
      [result.imap, result.smtp]
        .filter((line) => !line.ok)
        .map((line) => line.message)
        .join('；'),
    );
    this.result = result;
  }
}

/** 发请求：带 accept: application/json；连不上抛 NetworkError，非 2xx 抛 ApiRequestError（或子类） */
export async function send(path: string, init?: RequestInit): Promise<Response> {
  const response = await fetch(path, {
    ...init,
    headers: { accept: 'application/json', ...init?.headers },
  }).catch((error: unknown) => {
    // 主动中止的请求（页面离开、查询取消）不是断网，原样抛出
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new NetworkError(error);
  });
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);
    const denied = loginDeniedSchema.safeParse(body);
    if (denied.success) {
      throw new LoginDeniedError(denied.data.reason, denied.data.message);
    }
    const failed = loginFailedSchema.safeParse(body);
    if (failed.success) {
      throw new LoginFailedError(response.status, failed.data.reason, failed.data.message);
    }
    const outOfScope = outOfScopeErrorSchema.safeParse(body);
    if (response.status === 403 && outOfScope.success) {
      throw new OutOfScopeError(outOfScope.data.message, outOfScope.data.store.name);
    }
    const testFailed = mailboxTestFailureSchema.safeParse(body);
    if (response.status === 502 && testFailed.success) {
      // 去掉错误码，只留两行结果（zod 对象默认丢掉多出来的键）
      throw new MailboxTestFailedError(mailboxTestResultSchema.parse(testFailed.data));
    }
    const error = apiErrorSchema.safeParse(body);
    throw new ApiRequestError(
      response.status,
      error.success ? error.data.error : 'http_error',
      error.success ? error.data.message : `请求失败（${response.status}）`,
      error.success ? error.data.fields : undefined,
    );
  }
  return response;
}

/** JSON 请求体 */
export function jsonBody(method: string, body: unknown): RequestInit {
  return { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
}
