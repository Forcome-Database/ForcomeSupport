import { randomUUID } from 'node:crypto';
import nodemailer from 'nodemailer';

/*
 * 发信的邮件原文（规格 3.5「发信规则」，ADR 0015，待办 09）：Gmail（users.messages.send 的 raw）与 163 SMTP 发同一份 RFC 822 原文，
 * SMTP 发完补写「已发送」（IMAP APPEND）的也是这一份，所以 Message-ID、日期与两个回复头只在这里生成一次。
 * 用 Nodemailer 的 MailComposer 拼（ADR 0015「第二期发信用 Nodemailer」）：头字段编码、正文的传输编码、纯文本 + HTML 的
 * multipart/alternative 都由它处理。回复不带附件（规格 3.5、票 20 Answer：本期不做）；只有素材库图片以 CID 内联（合并期待办 12，
 * 协调者 2026-12-06 定）：照 Nodemailer 的 attachments（带 cid），HTML 引用 cid: 时它拼成 multipart/related。
 * 另有测试与 Fake 用的退信报告（DSN，RFC 3464）的构造：AC-TK-30 的「我方回复被退信」。
 */

/** 一封要发出的回复 */
export interface OutgoingMail {
  /** 发件：店铺进线邮箱（R-ST-03：从来信的同一店铺身份发出）；name 为显示名，没有为 null */
  readonly from: { readonly address: string; readonly name: string | null };
  /** 收件人（客户渠道身份：亚马逊中转地址、联系表单的回复邮箱或客户邮箱） */
  readonly to: readonly string[];
  readonly subject: string;
  readonly text: string;
  readonly html?: string | null;
  /** 内联图片（素材库图片，HTML 里 <img src="cid:…">）；没有为空 */
  readonly inlineImages?: readonly InlineImage[];
  /** 我们生成的 Message-ID（带尖括号，域名取进线邮箱的域名） */
  readonly messageId: string;
  /** In-Reply-To：客户最近一封来信的 Message-ID（带尖括号）；来信没有 Message-ID 时为 null */
  readonly inReplyTo: string | null;
  /** References：整条链（来信的 References + 来信的 Message-ID），按出现顺序 */
  readonly references: readonly string[];
  /** Date 头：发信记录建立的时刻（重试时不变，同一个幂等键的输入不变） */
  readonly date: Date;
}

/** 一张内联图片：Content-ID（不带尖括号）、文件名、类型与内容 */
export interface InlineImage {
  readonly cid: string;
  readonly filename: string;
  readonly contentType: string;
  readonly content: Uint8Array;
}

/** 生成我方的 Message-ID：随机 UUID @ 进线邮箱的域名（规格 3.5） */
export function newMessageId(mailbox: string): string {
  const domain = mailbox.slice(mailbox.lastIndexOf('@') + 1).toLowerCase();
  return `<${randomUUID()}@${domain}>`;
}

/** 回复的主题：「Re: 原主题」，原主题已以 Re: 开头（不分大小写）的不再加 */
export function replySubject(subject: string): string {
  const trimmed = subject.trim();
  return /^re\s*:/i.test(trimmed) ? trimmed : `Re: ${trimmed}`;
}

/** 只拼原文、不发出的 Nodemailer 传输（streamTransport + buffer：sendMail 返回整封原文） */
const composer = nodemailer.createTransport({
  streamTransport: true,
  buffer: true,
  newline: 'windows',
});

/** 拼出原文（RFC 822，CRLF 换行） */
export async function composeMail(mail: OutgoingMail): Promise<Uint8Array> {
  const info = await composer.sendMail({
    from: mail.from.name ? { name: mail.from.name, address: mail.from.address } : mail.from.address,
    to: [...mail.to],
    subject: mail.subject,
    text: mail.text,
    ...(mail.html ? { html: mail.html } : {}),
    messageId: mail.messageId,
    date: mail.date,
    ...(mail.inReplyTo ? { inReplyTo: mail.inReplyTo } : {}),
    ...(mail.references.length > 0 ? { references: [...mail.references] } : {}),
    ...(mail.inlineImages && mail.inlineImages.length > 0
      ? {
          attachments: mail.inlineImages.map((image) => ({
            filename: image.filename,
            content: Buffer.from(image.content),
            contentType: image.contentType,
            cid: image.cid,
            contentDisposition: 'inline' as const,
          })),
        }
      : {}),
    // 不让 Nodemailer 另加 X-Mailer 识别头
    xMailer: false,
  });
  return new Uint8Array(info.message as Buffer);
}

/** 开发投信的一封（客户来信或店铺邮箱「已发送」里的系统外回复，可带附件；只给非生产环境的开发接口用） */
export interface DevMail {
  readonly from: { readonly name?: string; readonly address: string };
  readonly to: readonly string[];
  readonly subject: string;
  readonly text: string;
  /** Message-ID（带尖括号） */
  readonly messageId: string;
  readonly inReplyTo?: string;
  readonly references?: readonly string[];
  /** 另加的头字段（如 Auto-Submitted、List-Unsubscribe），值为原文 */
  readonly headers?: Readonly<Record<string, string>>;
  readonly attachments?: readonly {
    readonly filename: string;
    readonly contentType: string;
    readonly content: Uint8Array;
  }[];
  readonly date: Date;
}

/**
 * 拼开发投信的原文（RFC 822，CRLF 换行；同 composeMail 用 MailComposer）：带附件时为 multipart/mixed。
 * 只给开发接口 POST /api/dev/fake-mail 用（channel/dev-fake-mail.ts，合并期待办 14），把信投进 Fake 邮箱
 */
export async function composeDevMail(mail: DevMail): Promise<Uint8Array> {
  const info = await composer.sendMail({
    from: mail.from.name ? { name: mail.from.name, address: mail.from.address } : mail.from.address,
    to: [...mail.to],
    subject: mail.subject,
    text: mail.text,
    messageId: mail.messageId,
    date: mail.date,
    ...(mail.inReplyTo ? { inReplyTo: mail.inReplyTo } : {}),
    ...(mail.references?.length ? { references: [...mail.references] } : {}),
    ...(mail.headers ? { headers: { ...mail.headers } } : {}),
    ...(mail.attachments?.length
      ? {
          attachments: mail.attachments.map((a) => ({
            filename: a.filename,
            contentType: a.contentType,
            content: Buffer.from(a.content),
          })),
        }
      : {}),
    xMailer: false,
  });
  return new Uint8Array(info.message as Buffer);
}

/** 退信报告的写法（Gmail 与网易的退信都是 multipart/report; report-type=delivery-status） */
export interface BounceMailInput {
  /** 退信落进的邮箱（发信的店铺邮箱） */
  readonly mailbox: string;
  /** 退信方：Gmail 为 mailer-daemon@googlemail.com，网易为 postmaster@qiye.163.com 一类 */
  readonly from: string;
  /** 被退回的那封：Message-ID、收件人、主题 */
  readonly original: { readonly messageId: string; readonly to: string; readonly subject: string };
  /** 拒收原因（Diagnostic-Code 与正文里写的那句） */
  readonly reason: string;
  readonly at: Date;
  /**
   * 退信自己的头里带不带 In-Reply-To / References 指向原信（Gmail 的退信带，有的服务商不带，只在附带的原信头里有）；默认带
   */
  readonly threaded?: boolean;
}

/**
 * 拼一封退信报告（DSN，RFC 3464）：人看的说明、message/delivery-status、被退回那封的头（text/rfc822-headers）。
 * Fake Gmail 与 Fake SMTP 的「注入退信」用它，AC-TK-30 的测试也用它
 */
export function buildBounceMail(input: BounceMailInput): Uint8Array {
  const boundary = `bounce-${randomUUID()}`;
  const threaded = input.threaded ?? true;
  const lines = [
    `Delivered-To: ${input.mailbox}`,
    `Message-ID: <${randomUUID()}@bounce.example>`,
    `Date: ${input.at.toUTCString()}`,
    `From: Mail Delivery Subsystem <${input.from}>`,
    `To: ${input.mailbox}`,
    'Subject: Delivery Status Notification (Failure)',
    ...(threaded
      ? [`In-Reply-To: ${input.original.messageId}`, `References: ${input.original.messageId}`]
      : []),
    'Auto-Submitted: auto-replied',
    'MIME-Version: 1.0',
    `Content-Type: multipart/report; report-type=delivery-status; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=utf-8',
    '',
    `Your message wasn't delivered to ${input.original.to} because: ${input.reason}`,
    '',
    `--${boundary}`,
    'Content-Type: message/delivery-status',
    '',
    `Reporting-MTA: dns; ${input.from.slice(input.from.indexOf('@') + 1)}`,
    '',
    `Final-Recipient: rfc822; ${input.original.to}`,
    'Action: failed',
    'Status: 5.0.0',
    `Diagnostic-Code: smtp; ${input.reason}`,
    '',
    `--${boundary}`,
    'Content-Type: text/rfc822-headers',
    '',
    `Message-ID: ${input.original.messageId}`,
    `From: ${input.mailbox}`,
    `To: ${input.original.to}`,
    `Subject: ${input.original.subject}`,
    '',
    `--${boundary}--`,
    '',
  ];
  return new Uint8Array(Buffer.from(lines.join('\r\n'), 'utf8'));
}

/** 原文头部里某个头的值（第一处；折行接上）；没有为空串 */
export function rawHeader(raw: Uint8Array, name: string): string {
  const text = Buffer.from(raw).toString('utf8');
  const head = text.split(/\r?\n\r?\n/, 1)[0] ?? '';
  const unfolded = head.replace(/\r?\n[ \t]+/g, ' ');
  const line = unfolded
    .split(/\r?\n/)
    .find((l) => l.toLowerCase().startsWith(`${name.toLowerCase()}:`));
  return line ? line.slice(name.length + 1).trim() : '';
}
