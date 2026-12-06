import nodemailer from 'nodemailer';
import { summarize, type CallRecordEntry } from './call-records';
import type { RealClientContext } from './definition';
import {
  ClientNotConfiguredError,
  ConnectionLostError,
  ExternalServiceError,
  ExternalTimeoutError,
  MailboxAccessError,
  SmtpRejectedError,
} from './faults';
import type { SmtpAccount, SmtpClient } from './smtp';

/*
 * 163 企业邮箱 SMTP 的真实现（规格 3.5、ADR 0015，待办 09）：Nodemailer 直连（境内，不走代理），465 端口 SSL、其余端口 STARTTLS；
 * 每次发信新建一个连接、发完即关（量小，不开连接池）。发出前对全部收件人过发信白名单（规格 1.7），原文原样发出（raw），
 * 信封发件为邮箱本身。每次调用写一条调用记录（系统 qiye163，操作 smtp.verify / smtp.send，带邮箱，K26 按邮箱筛）。
 * 错误归类：Nodemailer 的错误带 code（EAUTH、ECONNECTION、ETIMEDOUT、ESOCKET、EENVELOPE、EMESSAGE…）、command（出错时在执行的
 * SMTP 命令，连接阶段为 CONN）与 responseCode：
 * - 登录被拒（EAUTH、535 等）为 MailboxAccessError：网易的 IP 限制为 login_denied_ip，其余 auth_failed；
 * - 连接阶段（command 为 CONN 或空，DNS、拒绝连接、TLS、问候超时）为 unreachable——信肯定没发出；
 * - 事务里服务器回了码（4xx、5xx）为 SmtpRejectedError（没被接受，E-04 重试）；
 * - 事务中途断线或超时（DATA 之后没等到回复）为 ConnectionLostError / ExternalTimeoutError：分不出服务器收没收，结果不明（第 11 张）。
 * 真实环境的验收（授权码登录、是否自动存「已发送」、单邮箱每日上限）随先决条件 5、6 的验收矩阵。
 */

const SYSTEM = 'qiye163';

/** 连接、问候、空闲各自的时限：问候 16 秒同 IMAP；一封回复的事务很短，套接字 60 秒没动静就算断 */
const TIMEOUTS = { connectionTimeout: 30_000, greetingTimeout: 16_000, socketTimeout: 60_000 };

/** 网易的登录 IP 限制（同 imap-real.ts） */
const IP_DENIED = /IPDENY|IP[\s_.-]*DEN(Y|IED)|IP\s*限制|登录\s*IP/i;

interface NodemailerError {
  readonly code?: string;
  readonly command?: string;
  readonly responseCode?: number;
  readonly response?: string;
  readonly message?: string;
}

/** 连接阶段的命令（还没开始发信） */
const BEFORE_TRANSACTION = new Set([
  'CONN',
  'EHLO',
  'HELO',
  'STARTTLS',
  'AUTH PLAIN',
  'AUTH LOGIN',
]);

/** Nodemailer 的错误翻译成 integration 的错误（见文件头） */
export function classifySmtpError(error: unknown, operation: string): ExternalServiceError {
  if (error instanceof ExternalServiceError) return error;
  const e = (error ?? {}) as NodemailerError;
  const text = [e.message, e.response].filter(Boolean).join(' ');
  if (e.code === 'EAUTH' || (e.command?.startsWith('AUTH') && e.responseCode)) {
    return new MailboxAccessError(
      SYSTEM,
      operation,
      IP_DENIED.test(text) ? 'login_denied_ip' : 'auth_failed',
      error,
    );
  }
  const beforeTransaction = !e.command || BEFORE_TRANSACTION.has(e.command);
  if (
    e.code === 'ECONNECTION' ||
    e.code === 'EDNS' ||
    e.code === 'ETLS' ||
    ((e.code === 'ETIMEDOUT' || e.code === 'ESOCKET') && beforeTransaction)
  ) {
    return new MailboxAccessError(SYSTEM, operation, 'unreachable', error);
  }
  if (typeof e.responseCode === 'number' && e.responseCode >= 400) {
    return new SmtpRejectedError(operation, e.responseCode, text || '服务器拒收', error);
  }
  if (e.code === 'ETIMEDOUT') return new ExternalTimeoutError(SYSTEM, operation);
  return new ConnectionLostError(SYSTEM, operation);
}

function outcomeOf(error: ExternalServiceError): CallRecordEntry['outcome'] {
  if (error instanceof ExternalTimeoutError) return 'timeout';
  if (error instanceof ConnectionLostError) return 'network';
  if (error instanceof MailboxAccessError && error.reason === 'unreachable') return 'network';
  return 'failed';
}

export function createRealSmtp(context: RealClientContext): SmtpClient {
  const storeId = context.storeId ?? null;

  async function passwordOf(account: SmtpAccount, operation: string): Promise<string> {
    if (account.authCode) return account.authCode;
    if (!context.credentialVault) {
      throw new ClientNotConfiguredError(
        SYSTEM,
        operation,
        '没有配置主密钥 CREDENTIAL_MASTER_KEY，读不到客户端授权码',
      );
    }
    const saved = await context.credentialVault.readMailboxAuthCode(account.address);
    if (!saved) {
      throw new ClientNotConfiguredError(
        SYSTEM,
        operation,
        `${account.address} 没有保存客户端授权码（或解不开），请在 P18 重新填写`,
      );
    }
    return saved;
  }

  async function recorded<T>(
    account: SmtpAccount,
    operation: string,
    run: () => Promise<T>,
  ): Promise<T> {
    const startedAt = context.clock.now();
    const started = performance.now();
    const request = `SMTP ${account.host}:${account.port} ${operation} ${account.address}`;
    try {
      const result = await run();
      await context.callRecorder.record({
        system: SYSTEM,
        operation,
        storeId,
        startedAt,
        durationMs: performance.now() - started,
        outcome: 'ok',
        status: null,
        request,
        response: null,
        mailbox: account.address,
      });
      return result;
    } catch (error) {
      const translated = classifySmtpError(error, operation);
      await context.callRecorder.record({
        system: SYSTEM,
        operation,
        storeId,
        startedAt,
        durationMs: performance.now() - started,
        outcome: outcomeOf(translated),
        status: translated instanceof SmtpRejectedError ? translated.code : null,
        request,
        response: summarize(translated.message),
        mailbox: account.address,
      });
      throw translated;
    }
  }

  async function transport(account: SmtpAccount, operation: string) {
    return nodemailer.createTransport({
      host: account.host,
      port: account.port,
      secure: account.port === 465,
      auth: { user: account.address, pass: await passwordOf(account, operation) },
      ...TIMEOUTS,
      logger: false,
    });
  }

  return {
    async verify(account) {
      const smtp = await transport(account, 'smtp.verify');
      try {
        await recorded(account, 'smtp.verify', () => smtp.verify());
      } finally {
        smtp.close();
      }
    },
    async send(account, message) {
      // 非生产环境只发往白名单（规格 1.7、ADR 0013 修订）
      context.mailRecipientGuard.assertAllowed(message.recipients);
      const smtp = await transport(account, 'smtp.send');
      try {
        const info = await recorded(account, 'smtp.send', () =>
          smtp.sendMail({
            envelope: { from: account.address, to: [...message.recipients] },
            raw: Buffer.from(message.raw),
          }),
        );
        return { response: String(info.response ?? '250') };
      } finally {
        smtp.close();
      }
    },
  };
}
