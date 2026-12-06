import { z } from 'zod';
import {
  defineAction,
  type ActionCallResult,
  type ActionContext,
  type ActionStoreMailbox,
} from './actions';
import { defineClient, type FakeClient } from './definition';
import {
  ClientNotConfiguredError,
  ExternalCallFailedError,
  MailboxAccessError,
  SmtpRejectedError,
  type MailboxAccessFailure,
} from './faults';
import { gmailClient, type GmailClient } from './gmail';
import { createRealGmail } from './gmail-real';
import { imapClient, type ImapAccount, type ImapClient } from './imap';
import { createRealImap } from './imap-real';
import { composeMail, type OutgoingMail } from './mail-compose';
import { MailRecipientNotAllowedError } from './mail-recipient-guard';
import { smtpClient, type SmtpClient } from './smtp';
import { createRealSmtp } from './smtp-real';

/*
 * 统一动作「回复客户」reply_customer（规格 3.2、3.5「sendReply → integration.runAction('reply_customer', …)」，ADR 0009 修订第 8 片，
 * 待办 09）：按进线邮箱的服务商走 Gmail API（users.messages.send）或 163 企业邮箱 SMTP（465，Nodemailer），两边发同一份原文
 * （mail-compose.ts：我们生成的 Message-ID、In-Reply-To、References、Subject: Re:）。
 * - 幂等键是发信记录的 idempotency_key（channel 生成，E-04 的自动重试复用同一个），输入里有 Date 与 Message-ID，重试原样再发；
 * - 163：SMTP 回 250 后先 markAccepted（独立事务置 accepted，回执带 Message-ID），再查「已发送」有没有这封（网易可能自动存了，
 *   先决条件 4b），没有就 APPEND（\Seen、INTERNALDATE = 发信记录的 Date），之后才算 succeeded；补写没成功留在 accepted，
 *   再运行时 completeAccepted 补写（发信任务 1 分钟后重排；兜底是第 11 张的发信看门狗，5 分钟）；
 * - 失败一律按 E-04 重试（返回 failed_retryable，不用 failed_permanent——那会让同一个键不再调用），只有发信白名单拦下的是
 *   failed_permanent（非生产环境，重试也一样被拦）。登录类失败（MailboxAccessError、Gmail 401/403）在错误前面带
 *   「mailbox_access:原因」，channel 据此同时计入该邮箱的连接失败（E-02、6.9）；
 * - 分不出对方收没收的（超时、事务中途断线、Gmail 没有响应或 504）照框架记 unknown，不自动重发（M-05，第 11 张接上查「已发送」）。
 *   Gmail 500、502、503 按「未处理」重试（PRD I5 原型「Gmail 返回错误（503）… 自动重试」）；
 * - 对账（reconcile）：Gmail 按 rfc822msgid、163 按 SEARCH HEADER Message-ID 查「已发送」，查到即成功；
 * - 输入里只有发件邮箱的地址，服务商与服务器、端口按调用当时的店铺配置取（ctx.store.mailboxes）：重试与待发队列期间管理员可能
 *   改了服务器（E-02 的恢复办法），同一个幂等键的输入不能变。邮箱已不在店铺里的为 failed_permanent（发不出去，通知发送人）。
 * 发信记录的状态与事件在 channel（outbound.ts）。
 */

/** 发信用到的三个客户端：Gmail（发信与查「已发送」）、SMTP（发信）、IMAP（补写与查「已发送」） */
export interface MailTransport {
  readonly gmail: GmailClient;
  readonly smtp: SmtpClient;
  readonly imap: ImapClient;
}

/**
 * 发信的组合客户端（店铺级）：统一动作一个动作只配一个客户端，回复客户按服务商要用到三个，所以组合起来。真实现各自新建
 * （调用记录各按自己的系统写），Fake 取同一进程里那三个的 Fake（测试往 t.clients.fake(gmailClient) 等里注入故障）
 */
export const mailTransportClient = defineClient({
  system: 'mail_transport',
  scope: 'store',
  createReal: (context): MailTransport => ({
    gmail: createRealGmail(context),
    smtp: createRealSmtp(context),
    imap: createRealImap(context),
  }),
  createFake: ({ fake }): FakeClient<MailTransport> => ({
    client: () => ({
      gmail: fake(gmailClient).client(),
      smtp: fake(smtpClient).client(),
      imap: fake(imapClient).client(),
    }),
    // 三个 Fake 各自登记、各自重置
    reset: () => undefined,
  }),
});

/** 回复客户的输入（原样存进意图记录的请求摘要；不带凭证，也不带服务器配置——见文件头） */
export const replyCustomerInputSchema = z.object({
  /** 发件的进线邮箱（小写） */
  mailbox: z.string(),
  /** 发件显示名（店铺名）；没有为 null */
  fromName: z.string().nullable(),
  to: z.array(z.string()).min(1),
  subject: z.string(),
  text: z.string(),
  html: z.string().nullable(),
  messageId: z.string(),
  inReplyTo: z.string().nullable(),
  references: z.array(z.string()),
  /** Date 头（ISO 8601）：发信记录建立的时刻 */
  date: z.iso.datetime(),
  /** Gmail 线程（回复的那封来信所在的线程）；163 没有为 null */
  threadId: z.string().nullable(),
  /**
   * 内联的素材库图片（合并期待办 12）：Content-ID、文件名、类型与内容哈希，发信时按哈希读附件卷里的文件（ctx.readStoredFile）。
   * 没有图片的不带这个键（之前建的发信记录的输入摘要不变）
   */
  inlineImages: z
    .array(
      z.object({
        cid: z.string(),
        filename: z.string(),
        contentType: z.string(),
        contentHash: z.string(),
      }),
    )
    .optional(),
});
export type ReplyCustomerInput = z.infer<typeof replyCustomerInputSchema>;

/** 错误前缀：登录类失败（channel 据此计入邮箱连接失败） */
const MAILBOX_ACCESS = 'mailbox_access:';

/** 发件邮箱已不在店铺里（或 163 企业邮箱缺服务器配置）：发不出去 */
export class ReplyMailboxMissingError extends Error {
  override name = 'ReplyMailboxMissingError';
}

/** 一个 163 企业邮箱的服务器配置（服务器与端口都有） */
interface QiyeServers {
  readonly address: string;
  readonly imapHost: string;
  readonly imapPort: number;
  readonly smtpHost: string;
  readonly smtpPort: number;
}

type SendingMailbox =
  | { readonly provider: 'gmail'; readonly address: string }
  | ({
      readonly provider: 'qiye163';
    } & QiyeServers);

/** 按调用当时的店铺配置取发件邮箱 */
function sendingMailbox(mailboxes: readonly ActionStoreMailbox[], address: string): SendingMailbox {
  const found = mailboxes.find((m) => m.address === address.toLowerCase());
  if (!found)
    throw new ReplyMailboxMissingError(`${address} 已不是这个店铺的进线邮箱，回复发不出去`);
  if (found.provider === 'gmail') return { provider: 'gmail', address: found.address };
  const { imapHost, imapPort, smtpHost, smtpPort } = found;
  if (!imapHost || !imapPort || !smtpHost || !smtpPort) {
    throw new ReplyMailboxMissingError(`${address} 缺 IMAP 或 SMTP 的服务器配置，回复发不出去`);
  }
  return { provider: 'qiye163', address: found.address, imapHost, imapPort, smtpHost, smtpPort };
}

/** 发信失败的说明里认出登录类失败的原因；不是登录类为 null（channel 用） */
export function mailboxAccessFailureOf(error: string | null): MailboxAccessFailure | null {
  if (!error?.startsWith(MAILBOX_ACCESS)) return null;
  const reason = error.slice(MAILBOX_ACCESS.length).split(' ', 1)[0];
  return reason === 'auth_failed' || reason === 'login_denied_ip' || reason === 'unreachable'
    ? reason
    : null;
}

/** Gmail 5xx 里按「未处理」重试的（其余 5xx、没有响应按结果不明） */
const GMAIL_NOT_PROCESSED = new Set([500, 502, 503]);

/**
 * 确定没发出的失败 → 结果（E-04 一律重试）；分不出的返回 null，由框架记 unknown
 */
function definiteFailure(error: unknown): ActionCallResult | null {
  if (error instanceof MailRecipientNotAllowedError || error instanceof ReplyMailboxMissingError) {
    return { status: 'failed_permanent', error: error.message };
  }
  if (error instanceof MailboxAccessError) {
    return {
      status: 'failed_retryable',
      error: `${MAILBOX_ACCESS}${error.reason} ${error.message}`,
    };
  }
  if (error instanceof SmtpRejectedError || error instanceof ClientNotConfiguredError) {
    return { status: 'failed_retryable', error: error.message };
  }
  if (error instanceof ExternalCallFailedError && error.status !== null) {
    if (error.status === 401 || error.status === 403) {
      return { status: 'failed_retryable', error: `${MAILBOX_ACCESS}auth_failed ${error.message}` };
    }
    if (error.status < 500 || GMAIL_NOT_PROCESSED.has(error.status)) {
      return { status: 'failed_retryable', error: error.message };
    }
  }
  return null;
}

async function outgoing(
  ctx: ActionContext<MailTransport>,
  input: ReplyCustomerInput,
): Promise<OutgoingMail> {
  const inlineImages = await Promise.all(
    (input.inlineImages ?? []).map(async (image) => ({
      cid: image.cid,
      filename: image.filename,
      contentType: image.contentType,
      content: await ctx.readStoredFile(image.contentHash),
    })),
  );
  return {
    inlineImages,
    from: { address: input.mailbox, name: input.fromName },
    to: input.to,
    subject: input.subject,
    text: input.text,
    html: input.html,
    messageId: input.messageId,
    inReplyTo: input.inReplyTo,
    references: input.references,
    date: new Date(input.date),
  };
}

function imapAccount(mailbox: QiyeServers): ImapAccount {
  return { address: mailbox.address, host: mailbox.imapHost, port: mailbox.imapPort };
}

/** 163：「已发送」里还没有这封就补写（网易可能已自动存过，先查再写，重复调用无害） */
async function appendIfMissing(
  ctx: ActionContext<MailTransport>,
  input: ReplyCustomerInput,
): Promise<void> {
  const mailbox = sendingMailbox(ctx.store.mailboxes, input.mailbox);
  if (mailbox.provider !== 'qiye163') return;
  const account = imapAccount(mailbox);
  if ((await ctx.client.imap.findSent(account, input.messageId)) !== null) return;
  await ctx.client.imap.appendSent(
    account,
    await composeMail(await outgoing(ctx, input)),
    new Date(input.date),
  );
}

export const replyCustomerAction = defineAction({
  name: 'reply_customer',
  riskLevel: 'by_send_mode',
  // 重发会让客户收到两封
  redo: 'lossy',
  client: mailTransportClient,
  input: replyCustomerInputSchema,
  // Gmail 与 SMTP 一次发信都在一分钟内；SMTP 套接字 60 秒没动静算断（smtp-real.ts）
  callTimeout: { minutes: 2 },
  // 「已发送」是同步写入的，查不到就是没有（第 11 张按它判 unknown）
  reconcileAfter: { minutes: 0 },
  notProcessed: (error) => error.status !== null && GMAIL_NOT_PROCESSED.has(error.status),
  async execute(ctx, input) {
    let mailbox: SendingMailbox;
    try {
      mailbox = sendingMailbox(ctx.store.mailboxes, input.mailbox);
    } catch (error) {
      const failure = definiteFailure(error);
      if (failure) return failure;
      throw error;
    }
    const raw = await composeMail(await outgoing(ctx, input));
    if (mailbox.provider === 'gmail') {
      try {
        const sent = await ctx.client.gmail.send(mailbox.address, {
          raw,
          recipients: input.to,
          threadId: input.threadId,
        });
        return {
          status: 'succeeded',
          receipt: { messageId: input.messageId, gmailId: sent.id, threadId: sent.threadId },
        };
      } catch (error) {
        const failure = definiteFailure(error);
        if (failure) return failure;
        throw error;
      }
    }
    try {
      await ctx.client.smtp.send(
        { address: mailbox.address, host: mailbox.smtpHost, port: mailbox.smtpPort },
        { raw, recipients: input.to },
      );
    } catch (error) {
      const failure = definiteFailure(error);
      if (failure) return failure;
      throw error;
    }
    // 250：先记 accepted（独立事务），再补写「已发送」（规格 3.5 N-S11）
    await ctx.markAccepted({ messageId: input.messageId });
    await appendIfMissing(ctx, input);
    return { status: 'succeeded', receipt: { messageId: input.messageId } };
  },
  async completeAccepted(ctx, input) {
    await appendIfMissing(ctx, input);
  },
  async reconcile(ctx, input) {
    const mailbox = sendingMailbox(ctx.store.mailboxes, input.mailbox);
    const found =
      mailbox.provider === 'gmail'
        ? await ctx.client.gmail.findSent(mailbox.address, input.messageId)
        : await ctx.client.imap.findSent(imapAccount(mailbox), input.messageId);
    return found === null
      ? { found: false }
      : { found: true, result: { status: 'succeeded', receipt: { messageId: input.messageId } } };
  },
});
