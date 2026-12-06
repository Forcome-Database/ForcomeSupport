import type { Clock } from '../core';
import { defineClient, type FakeClient, type FakeContext } from './definition';
import {
  ConnectionLostError,
  ExternalCallFailedError,
  FaultInjector,
  MailboxAccessError,
  SmtpRejectedError,
} from './faults';
export { SmtpRejectedError } from './faults';
import { FAKE_IMAP_REJECTED_AUTH_CODES, imapClient, type FakeImap } from './imap';
import { buildBounceMail, rawHeader } from './mail-compose';
import { createRealSmtp } from './smtp-real';

/*
 * 163 企业邮箱的 SMTP 发信（规格 3.5「163 SMTP 465，Nodemailer，境内直连」、ADR 0015，待办 09）：店铺级客户端，按店铺的数据来源选
 * 真实现或 Fake。用邮箱地址与同一个客户端授权码登录（授权码只有真实现从凭据保管读，ADR 0013）。
 * - verify：只登录不发信（P18 抽屉按行「测试连接」的 SMTP 一行）；
 * - send：按给的原文发出（我们生成的 Message-ID 与两个回复头都在原文里），返回服务器的 250 回复。真实现发出前对全部收件人过
 *   发信白名单（mailRecipientGuard，规格 1.7）。
 * 错误：登录前（连不上、TLS、登录失败、IP 限制）抛 MailboxAccessError——信肯定没发出，同时计入该邮箱的连接失败（E-02）；
 * 服务器在事务里回 4xx、5xx 抛带回复码的 SmtpRejectedError（信没被接受，E-04 重试）；事务中途断线、超时抛 ConnectionLostError /
 * ExternalTimeoutError（分不出服务器收没收，结果不明，第 11 张）。
 * 真实现在 smtp-real.ts（nodemailer）；Fake 在下面：rejectLogin / acceptLogin、bounce（发往该地址的信随后退回一封退信报告）、
 * savesToSent（模拟网易自动把 SMTP 发出的信存进「已发送」，先决条件 4b 实测前两种都要验），一次性的故障用 faults
 * （操作名 smtp.connect、smtp.verify、smtp.send；disconnect 在 smtp.connect 处当作连不上）。
 */

/** 要登录的邮箱：地址（也是登录名）、SMTP 服务器与端口；authCode 给了用它（按行测试连接），不给用该地址已保存的 */
export interface SmtpAccount {
  readonly address: string;
  readonly host: string;
  readonly port: number;
  readonly authCode?: string;
}

/** 要发出的一封（SMTP 信封：发件为邮箱本身，收件为全部收件人；原文原样发） */
export interface SmtpOutgoing {
  readonly raw: Uint8Array;
  readonly recipients: readonly string[];
}

export interface SmtpClient {
  /** 只登录、不发信（AUTH 通过即止） */
  verify(account: SmtpAccount): Promise<void>;
  /** 发出一封；返回服务器的回复（250 …） */
  send(account: SmtpAccount, message: SmtpOutgoing): Promise<{ response: string }>;
}

// ---------------------------------------------------------------- Fake

/**
 * Fake SMTP：发出的信记在 sentMessages；savesToSent 为 true 时像网易那样自动存进同一进程 Fake IMAP 的「已发送」，
 * 发往 bounce 过的地址的信随后在发件邮箱的收件箱收到一封退信报告（AC-TK-30）。登录同 Fake IMAP 的约定写法
 * （授权码 fake-auth-failed / fake-ip-denied、服务器以 .invalid 结尾为连不上），另可 rejectLogin 到 acceptLogin 为止
 */
export class FakeSmtp implements FakeClient<SmtpClient> {
  readonly faults = new FaultInjector('qiye163');
  readonly #imap: () => FakeImap;
  readonly #clock: Clock;
  readonly #rejected = new Map<string, MailboxAccessError['reason']>();
  readonly #bouncing = new Map<string, string>();
  /** 网易是否自动把 SMTP 发出的信存进「已发送」（规格 6.1 Fake 表「Sent 自动保存可配置」）；默认不存，系统补写 APPEND */
  savesToSent = false;
  /** 发出去的信（按先后） */
  readonly sentMessages: { address: string; raw: Uint8Array; recipients: readonly string[] }[] = [];

  constructor(imap: () => FakeImap, clock: Clock) {
    this.#imap = imap;
    this.#clock = clock;
  }

  rejectLogin(address: string, reason: MailboxAccessError['reason'] = 'auth_failed'): void {
    this.#rejected.set(address.toLowerCase(), reason);
  }

  acceptLogin(address: string): void {
    this.#rejected.delete(address.toLowerCase());
  }

  bounce(address: string, reason = '550 User not found: mailbox unavailable'): void {
    this.#bouncing.set(address.toLowerCase(), reason);
  }

  stopBouncing(address: string): void {
    this.#bouncing.delete(address.toLowerCase());
  }

  async #login(account: SmtpAccount, operation: string): Promise<void> {
    try {
      await this.faults.check(operation);
    } catch (error) {
      // 连接阶段断线：信还没开始发，就是连不上
      if (error instanceof ConnectionLostError) {
        throw new MailboxAccessError('qiye163', operation, 'unreachable', error);
      }
      throw error;
    }
    const rejected =
      this.#rejected.get(account.address.toLowerCase()) ??
      (account.authCode ? FAKE_IMAP_REJECTED_AUTH_CODES[account.authCode] : undefined) ??
      (account.host.endsWith('.invalid') ? 'unreachable' : undefined);
    if (rejected) throw new MailboxAccessError('qiye163', operation, rejected);
  }

  client(): SmtpClient {
    return {
      verify: (account) => this.#login(account, 'smtp.verify'),
      send: async (account, message) => {
        await this.#login(account, 'smtp.connect');
        try {
          await this.faults.check('smtp.send');
        } catch (error) {
          // 注入的带状态码的错误就是服务器在事务里回的码（4xx、5xx）
          if (error instanceof ExternalCallFailedError && error.status !== null) {
            throw new SmtpRejectedError('smtp.send', error.status, error.message, error);
          }
          throw error;
        }
        const at = this.#clock.now();
        this.sentMessages.push({
          address: account.address.toLowerCase(),
          raw: message.raw,
          recipients: message.recipients,
        });
        if (this.savesToSent) this.#imap().deliverRaw(account.address, message.raw, at, 'sent');
        for (const recipient of message.recipients) {
          const reason = this.#bouncing.get(recipient.toLowerCase());
          if (!reason) continue;
          const bouncedAt = new Date(at.getTime() + 1000);
          this.#imap().deliverRaw(
            account.address,
            buildBounceMail({
              mailbox: account.address,
              from: 'postmaster@qiye.163.com',
              original: {
                messageId: rawHeader(message.raw, 'Message-ID'),
                to: recipient,
                subject: rawHeader(message.raw, 'Subject'),
              },
              reason,
              at: bouncedAt,
              threaded: false,
            }),
            bouncedAt,
          );
        }
        // 「已被接受但响应前断开」：信已发出，调用方拿不到 250（结果不明，第 11 张）
        await this.faults.afterEffect('smtp.send');
        return { response: `250 Mail OK queued as fake-${this.sentMessages.length}` };
      },
    };
  }

  reset(): void {
    this.#rejected.clear();
    this.#bouncing.clear();
    this.sentMessages.length = 0;
    this.savesToSent = false;
    this.faults.reset();
  }
}

/** 163 企业邮箱 SMTP（店铺级，按店铺的数据来源选择） */
export const smtpClient = defineClient({
  system: 'qiye163_smtp',
  scope: 'store',
  createReal: createRealSmtp,
  createFake: ({ fake, clock }: FakeContext) => new FakeSmtp(() => fake(imapClient), clock),
});
