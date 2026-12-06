import type { DemoFixture } from '@forcome/fixtures';
import type { Clock } from '../core';
import { defineClient, type FakeClient } from './definition';
import { ExternalCallFailedError, FaultInjector } from './faults';
import { fixtureMailsFor, replayShiftMs, shiftedMail, type ReplayMail } from './fixture-mails';
import { buildFakeMail, type FakeMailInput } from './gmail-mime';
import { buildBounceMail, rawHeader } from './mail-compose';
import { createRealGmail, createRealGmailPush } from './gmail-real';

/*
 * Gmail（规格 channel「Gmail 客户端」、ADR 0008 修订；待办 08 是最小形态，09 补健壮性）：
 * - 邮箱（店铺级，gmail）：watch 建立推送并给出增量游标 historyId；history.list 取游标之后新到的消息；
 *   messages.get 取原始邮件（RFC 822）。真实现与 Fake 是同一个接口；
 * - 推送（全局，gmail_push）：Gmail 把「某邮箱有变化」发到 Pub/Sub 主题，worker 从本环境的订阅 pull 后确认。
 *   推送是环境级的（一个订阅服务全部邮箱），所以与按店铺选择的邮箱客户端分开，按 CLIENT_MODE_GMAIL_PUSH 选择；
 *   Fake 邮箱在被 watch 后把通知发进同一进程的 Fake 推送。
 * 真实现（gmail-real.ts，待办 09）：服务账号 + 全域委派以各邮箱身份调 Gmail REST 接口、Pub/Sub 用 REST 的一元 pull，
 * 都经出站 HTTP 客户端工厂（代理、限流、调用记录）。没配置 Google 凭据时调用以「未配置」失败，生产环境不会悄悄退回 Fake。
 */

/** 一封邮件的概要（messages.get format=minimal）：历史邮件回放列清单时按到达时间排序用（待办 26） */
export interface GmailMessageInfo {
  /** Gmail 消息 ID（同一邮箱内唯一，E-15 按「邮箱 + 它」去重） */
  readonly id: string;
  readonly threadId: string;
  /** Gmail 标签，如 INBOX、SENT、DRAFT、SPAM */
  readonly labelIds: readonly string[];
  /** 到达时间（Gmail internalDate），SLA 与「最近来信」都以它为准 */
  readonly internalDate: Date;
}

/** 一封邮件的原始内容（messages.get format=raw） */
export interface GmailRawMessage extends GmailMessageInfo {
  /** RFC 822 原文（真实现把 base64url 解码成字节） */
  readonly raw: Uint8Array;
}

export interface GmailClient {
  /** 建立（或续订）推送，返回此刻的增量游标与推送到期时间（users.watch，不按标签过滤） */
  watch(mailbox: string): Promise<{ historyId: string; expiration: Date }>;
  /** 邮箱此刻的增量游标（users.getProfile 的 historyId）：游标过期补拉前取新游标，「测试连接」也用它探邮箱能不能访问 */
  profile(mailbox: string): Promise<{ historyId: string }>;
  /**
   * 游标之后新到的消息（users.history.list，historyTypes=messageAdded，分页在实现里取完）；
   * 返回新游标。游标过期（404）抛 CursorExpiredError，调用方改按 internalDate 区间补拉（listMessages）
   */
  listHistory(
    mailbox: string,
    startHistoryId: string,
  ): Promise<{ messageIds: string[]; historyId: string }>;
  /**
   * 某个时刻之后（给了 before 时到它之前）到达的全部消息（users.messages.list，q=after:<秒> [before:<秒>]，不按标签过滤、
   * 不含垃圾邮件与已删除，分页在实现里取完）：游标过期后的区间补拉、历史邮件回放列清单（待办 26）用。
   * Gmail 按秒比较，边界上的那一秒由调用方再按 internalDate 筛
   */
  listMessages(mailbox: string, range: { after: Date; before?: Date }): Promise<string[]>;
  /** 一封邮件的概要（users.messages.get，format=minimal，不取原文）；邮件已不存在（404）同 getMessage */
  getMessageInfo(mailbox: string, messageId: string): Promise<GmailMessageInfo>;
  /** 一封邮件的原文（users.messages.get，format=raw）；邮件已不存在（404）抛带状态码 404 的 ExternalCallFailedError */
  getMessage(mailbox: string, messageId: string): Promise<GmailRawMessage>;
  /**
   * 发出一封邮件（users.messages.send，权限 gmail.send；规格 3.5，待办 09）：raw 是完整的 RFC 822 原文（我们生成的 Message-ID 与
   * 两个回复头都在里面，mail-compose.ts），threadId 给了就放进那个 Gmail 线程。真实现发出前对全部收件人过发信白名单
   * （mailRecipientGuard，规格 1.7）。返回 Gmail 消息 ID 与线程 ID
   */
  send(mailbox: string, message: GmailOutgoing): Promise<{ id: string; threadId: string }>;
  /**
   * 发信权限还在不在（不发信）：真实现丢掉缓存、以该邮箱身份换一个 gmail.send 的新访问令牌，全域委派撤了发信授权就换不到。
   * 渠道卡「测试连接」/「重新检测」据此清掉发信一侧的连续失败（待办 09 验收返工，ADR 0015 修订第 8 片）；Fake 与 send 同一个操作名
   * （users.messages.send），往发信里注入的故障没用完时校验也失败
   */
  verifySend(mailbox: string): Promise<void>;
  /**
   * 「已发送」里按 RFC Message-ID 找我方发出的信（messages.list q=in:sent rfc822msgid:）：结果不明时对账用（规格 3.5 M-05，第 11 张）；
   * 找不到为 null
   */
  findSent(mailbox: string, rfcMessageId: string): Promise<string | null>;
}

/** 要发出的一封（Gmail） */
export interface GmailOutgoing {
  readonly raw: Uint8Array;
  /** 全部收件人（过发信白名单用；与原文里的 To 一致） */
  readonly recipients: readonly string[];
  readonly threadId?: string | null;
}

/** Pub/Sub 推来的一条通知：某邮箱有变化（Gmail 推送的 emailAddress 与 historyId） */
export interface GmailNotification {
  readonly ackId: string;
  readonly mailbox: string;
  readonly historyId: string;
}

export interface GmailPushClient {
  /** 从本环境的订阅拉取通知；waitSeconds 为 0 时立即返回，否则最多等这么久（长轮询） */
  pull(options: { maxMessages: number; waitSeconds: number }): Promise<GmailNotification[]>;
  /** 确认已处理；没确认的通知到期后会再次投递（至少一次） */
  acknowledge(ackIds: readonly string[]): Promise<void>;
}

// ---------------------------------------------------------------- Fake

interface StoredMessage extends GmailRawMessage {
  readonly historyId: number;
}

interface FakeMailbox {
  /** 当前的 historyId；每到一封信加 1 */
  historyId: number;
  watched: boolean;
  readonly messages: StoredMessage[];
  /** 回放的示例邮件（来信与「已发送」）：开始监听后才送达（演示环境里它们是系统上线后到达的邮件） */
  pending: ReplayMail[];
}

/** 不在收信范围里的标签（同 Gmail 的 messages.list 默认：不含垃圾邮件与已删除） */
const EXCLUDED_FROM_LIST = new Set(['SPAM', 'TRASH']);

function recipientsOf(mail: FakeMailInput): readonly string[] {
  return typeof mail.to === 'string' ? [mail.to] : mail.to;
}

/** 邮箱的 historyId 从这里起算（Gmail 的 historyId 是不透明的递增数字） */
const HISTORY_START = 1000;
/** Gmail 推送的有效期 */
const WATCH_DAYS = 7;

/**
 * Fake 推送：Fake 邮箱被 watch 后，每到一封信发一条通知进来。拉走但没确认的通知，下次拉取时再次投递
 * （真实 Pub/Sub 在确认期限到了之后重投，这里不等期限）。
 */
export class FakeGmailPush implements FakeClient<GmailPushClient> {
  readonly faults = new FaultInjector('gmail_push');
  #queue: { ackId: string; mailbox: string; historyId: string }[] = [];
  #outstanding = new Map<string, { ackId: string; mailbox: string; historyId: string }>();
  #nextAck = 1;

  publish(mailbox: string, historyId: string): void {
    this.#queue.push({ ackId: `ack-${this.#nextAck++}`, mailbox, historyId });
  }

  /** 还没确认的通知数（包括已拉走未确认的） */
  get unacknowledged(): number {
    return this.#queue.length + this.#outstanding.size;
  }

  client(): GmailPushClient {
    return {
      pull: async ({ maxMessages }) => {
        await this.faults.check('pull');
        // 上次拉走没确认的先重投
        this.#queue.unshift(...this.#outstanding.values());
        this.#outstanding.clear();
        const batch = this.#queue.splice(0, maxMessages);
        for (const n of batch) this.#outstanding.set(n.ackId, n);
        return batch.map((n) => ({ ...n }));
      },
      acknowledge: async (ackIds) => {
        await this.faults.check('acknowledge');
        for (const ackId of ackIds) this.#outstanding.delete(ackId);
      },
    };
  }

  reset(): void {
    this.#queue = [];
    this.#outstanding.clear();
    this.#nextAck = 1;
    this.faults.reset();
  }
}

/**
 * Fake Gmail：按邮箱存放邮件与 history。测试用 deliver 放入来信（发到多个邮箱时每个邮箱各一份，Message-ID 相同），
 * redeliver 让同一封信在 history 里再出现一次（E-15 的重复投递）；被 watch 的邮箱每到一封信发一条推送通知。
 * 进程启动时从示例数据夹具回放来信（replay），这些来信在邮箱开始监听后送达。
 */
export class FakeGmail implements FakeClient<GmailClient> {
  readonly faults = new FaultInjector('gmail');
  readonly #push: () => FakeGmailPush;
  readonly #clock: Clock;
  readonly #mailboxes = new Map<string, FakeMailbox>();
  #nextId = 1;
  /**
   * 发信时改写我们的 Message-ID（规格 6.1 Fake 表「自定义 Message-ID 是否保留可配置」，先决条件 4c）：默认保留；
   * 设为 true 时「已发送」里那封的 Message-ID 换成 Gmail 自己的
   */
  rewriteMessageIds = false;
  /** 注入退信：发往这些地址的信照常进「已发送」，随后发件邮箱的收件箱收到一封退信报告（AC-TK-30） */
  readonly #bouncing = new Map<string, string>();
  /** 发出去的信（按先后）：邮箱、Gmail 消息 ID、原文，测试断言 MIME 用 */
  readonly sentMessages: { mailbox: string; id: string; raw: Uint8Array }[] = [];

  constructor(push: () => FakeGmailPush, clock: Clock) {
    this.#push = push;
    this.#clock = clock;
  }

  #mailbox(address: string): FakeMailbox {
    const key = address.toLowerCase();
    let box = this.#mailboxes.get(key);
    if (!box) {
      box = { historyId: HISTORY_START, watched: false, messages: [], pending: [] };
      this.#mailboxes.set(key, box);
    }
    return box;
  }

  /**
   * 让这个邮箱之后到的信的 historyId 排在 historyId 之后（Fake 的历史号从 HISTORY_START 起数，进程重启就从头数；开发测试环境的库
   * 却记着上一个进程的游标，新到的信历史号比游标小，增量同步取不到。之后投信前先接上库里的游标，待办 24 的验收夹具用）
   */
  continueHistoryFrom(address: string, historyId: number): void {
    const box = this.#mailbox(address);
    box.historyId = Math.max(box.historyId, historyId);
  }

  #append(address: string, message: Omit<StoredMessage, 'historyId'>): void {
    const box = this.#mailbox(address);
    box.historyId += 1;
    box.messages.push({ ...message, historyId: box.historyId });
    if (box.watched) this.#push().publish(address.toLowerCase(), String(box.historyId));
  }

  /** 该邮箱是否已开始监听（watch） */
  isWatched(address: string): boolean {
    return this.#mailbox(address).watched;
  }

  /**
   * 一封邮件到达：发给几个店铺邮箱，每个邮箱各收到一份（Gmail 消息 ID 各不相同，Message-ID 相同），
   * 返回各邮箱里的 Gmail 消息 ID（与 to 同序）。给了 mailbox 时只落在那一个邮箱（寄到它的别名或转发地址）。
   * 每一份像真实 Gmail 一样在最上面写 Delivered-To（实际投递到的地址，见 FakeMailInput.deliveredTo）
   */
  deliver(mail: FakeMailInput): string[] {
    const recipients = mail.mailbox ? [mail.mailbox] : recipientsOf(mail);
    const messageId = `<fake-${this.#nextId}@mail.example.com>`;
    return recipients.map((address) => {
      const built = buildFakeMail(
        mail,
        messageId,
        mail.deliveredTo === undefined ? address : mail.deliveredTo,
      );
      const id = mail.gmailId && recipients.length === 1 ? mail.gmailId : this.#newId();
      this.#append(address, {
        id,
        threadId: (recipients.length === 1 && mail.threadId) || id,
        labelIds: ['INBOX', 'UNREAD'],
        internalDate: built.internalDate,
        raw: built.raw,
      });
      return id;
    });
  }

  /**
   * 店铺邮箱发出一封信（Gmail 标签 SENT，落在发件邮箱的「已发送」里）：from 是店铺邮箱，to 是客户；返回 Gmail 消息 ID。
   * 收件人里有别的店铺邮箱时，它们照常各收到一份来信（deliver）
   */
  send(mail: Omit<FakeMailInput, 'from' | 'to'> & { from: string; to: string }): string {
    const built = buildFakeMail(
      { ...mail, from: { address: mail.from }, to: mail.to },
      `<fake-${this.#nextId}@forcome.example>`,
    );
    const id = mail.gmailId ?? this.#newId();
    this.#append(mail.from, {
      id,
      threadId: mail.threadId ?? id,
      labelIds: ['SENT'],
      internalDate: built.internalDate,
      raw: built.raw,
    });
    return id;
  }

  /** 之后发往这个地址的信被退回（reason 写进退信的 Diagnostic-Code）；stopBouncing 恢复 */
  bounce(
    address: string,
    reason = '550 5.1.1 The email account that you tried to reach does not exist',
  ): void {
    this.#bouncing.set(address.toLowerCase(), reason);
  }

  stopBouncing(address: string): void {
    this.#bouncing.delete(address.toLowerCase());
  }

  /** 一封原文直接落进某邮箱的收件箱（带附件的来信、退信报告等 FakeMailInput 拼不出的），返回 Gmail 消息 ID */
  deliverRaw(
    address: string,
    raw: Uint8Array,
    at: Date,
    labelIds: readonly string[] = ['INBOX', 'UNREAD'],
  ): string {
    const id = this.#newId();
    this.#append(address, { id, threadId: id, labelIds, internalDate: at, raw });
    return id;
  }

  /** 同一封信在该邮箱的 history 里再出现一次（Gmail 与 Pub/Sub 都可能重复投递，E-15） */
  redeliver(address: string, messageId: string): void {
    const found = this.#mailbox(address).messages.find((m) => m.id === messageId);
    if (!found) throw new Error(`${address} 里没有 Gmail 消息 ${messageId}`);
    this.#append(address, found);
  }

  #newId(): string {
    return `fake${String(this.#nextId++).padStart(12, '0')}`;
  }

  client(): GmailClient {
    return {
      watch: async (mailbox) => {
        await this.faults.check('users.watch');
        const box = this.#mailbox(mailbox);
        const historyId = String(box.historyId);
        box.watched = true;
        // 回放的示例邮件在开始监听之后送达
        const pending = box.pending;
        box.pending = [];
        for (const entry of pending) this.#replayOne(entry);
        // Gmail 的推送 7 天后到期，要每天续订（09）；Fake 没有时钟，到期时间只作展示，按到达的最后一封信推算
        const last = box.messages.at(-1)?.internalDate.getTime() ?? 0;
        return { historyId, expiration: new Date(last + WATCH_DAYS * 86_400_000) };
      },
      profile: async (mailbox) => {
        await this.faults.check('users.getProfile');
        return { historyId: String(this.#mailbox(mailbox).historyId) };
      },
      listHistory: async (mailbox, startHistoryId) => {
        await this.faults.check('users.history.list');
        const box = this.#mailbox(mailbox);
        const start = Number(startHistoryId);
        return {
          messageIds: box.messages.filter((m) => m.historyId > start).map((m) => m.id),
          historyId: String(Math.max(box.historyId, start)),
        };
      },
      listMessages: async (mailbox, { after, before }) => {
        await this.faults.check('users.messages.list');
        const seen = new Set<string>();
        return this.#mailbox(mailbox)
          .messages.filter(
            (m) =>
              m.internalDate.getTime() >= after.getTime() &&
              (!before || m.internalDate.getTime() < before.getTime()) &&
              !m.labelIds.some((label) => EXCLUDED_FROM_LIST.has(label)) &&
              !seen.has(m.id) &&
              seen.add(m.id),
          )
          .map((m) => m.id);
      },
      getMessageInfo: async (mailbox, messageId) => {
        await this.faults.check('users.messages.get');
        const found = this.#mailbox(mailbox).messages.find((m) => m.id === messageId);
        if (!found) {
          throw new ExternalCallFailedError('gmail', 'users.messages.get', { status: 404 });
        }
        return {
          id: found.id,
          threadId: found.threadId,
          labelIds: found.labelIds,
          internalDate: found.internalDate,
        };
      },
      verifySend: async () => {
        await this.faults.check('users.messages.send');
      },
      send: async (mailbox, message) => {
        await this.faults.check('users.messages.send');
        const at = this.#clock.now();
        const id = this.#newId();
        const raw = this.rewriteMessageIds
          ? rewriteMessageId(message.raw, `<fake-gmail-${id}@mail.gmail.com>`)
          : message.raw;
        this.#append(mailbox, {
          id,
          threadId: message.threadId ?? id,
          labelIds: ['SENT'],
          internalDate: at,
          raw,
        });
        this.sentMessages.push({ mailbox: mailbox.toLowerCase(), id, raw });
        for (const recipient of message.recipients) {
          const reason = this.#bouncing.get(recipient.toLowerCase());
          if (!reason) continue;
          this.deliverRaw(
            mailbox,
            buildBounceMail({
              mailbox,
              from: 'mailer-daemon@googlemail.com',
              original: {
                messageId: messageIdOf(message.raw),
                to: recipient,
                subject: subjectOf(message.raw),
              },
              reason,
              at: new Date(at.getTime() + 1000),
            }),
            new Date(at.getTime() + 1000),
          );
        }
        // 「调用已生效但响应前断开」：信已发出，调用方拿不到响应（结果不明，第 11 张）
        await this.faults.afterEffect('users.messages.send');
        return { id, threadId: message.threadId ?? id };
      },
      findSent: async (mailbox, rfcMessageId) => {
        await this.faults.check('users.messages.list');
        const found = this.#mailbox(mailbox).messages.find(
          (m) => m.labelIds.includes('SENT') && messageIdOf(m.raw) === rfcMessageId,
        );
        return found?.id ?? null;
      },
      getMessage: async (mailbox, messageId) => {
        await this.faults.check('users.messages.get');
        const found = this.#mailbox(mailbox).messages.find((m) => m.id === messageId);
        if (!found) {
          throw new ExternalCallFailedError('gmail', 'users.messages.get', { status: 404 });
        }
        return {
          id: found.id,
          threadId: found.threadId,
          labelIds: found.labelIds,
          internalDate: found.internalDate,
          raw: found.raw,
        };
      },
    };
  }

  reset(): void {
    this.#mailboxes.clear();
    this.#nextId = 1;
    this.rewriteMessageIds = false;
    this.#bouncing.clear();
    this.sentMessages.length = 0;
    this.faults.reset();
  }

  /** 回放的一封：来信送到店铺邮箱（寄到别名的落在它所属的邮箱，mail.mailbox），我方邮件放进发件邮箱的「已发送」 */
  #replayOne({ mailbox, sent, mail }: ReplayMail): void {
    if (sent) {
      this.send({ ...mail, from: mailbox, to: recipientsOf(mail)[0]! });
    } else {
      this.deliver(mail.mailbox ? mail : { ...mail, to: mailbox });
    }
  }

  /**
   * 从示例数据夹具回放服务商为 Gmail 的邮箱的来信与我方回复（ADR 0009 修订；163 企业邮箱的由 Fake IMAP 回放，待办 35）：
   * 按时间排好、整天平移到当前日期（replayShiftMs），每个邮箱的邮件等开始监听后送达
   */
  replay(fixture: DemoFixture): void {
    const shift = replayShiftMs(fixture, this.#clock.now());
    const mails = fixtureMailsFor(fixture, 'gmail')
      .map((entry) => ({ ...entry, mail: shiftedMail(entry.mail, shift) }))
      .sort((a, b) => new Date(a.mail.at).getTime() - new Date(b.mail.at).getTime());
    for (const entry of mails) {
      const box = this.#mailbox(entry.mailbox);
      if (box.watched) this.#replayOne(entry);
      else box.pending.push(entry);
    }
  }
}

const messageIdOf = (raw: Uint8Array) => rawHeader(raw, 'Message-ID');
const subjectOf = (raw: Uint8Array) => rawHeader(raw, 'Subject');

/** 把原文头部的 Message-ID 换掉（Fake Gmail 模拟「不保留自定义 Message-ID」） */
function rewriteMessageId(raw: Uint8Array, messageId: string): Uint8Array {
  const text = Buffer.from(raw).toString('utf8');
  return new Uint8Array(
    Buffer.from(text.replace(/^Message-ID:.*$/im, `Message-ID: ${messageId}`), 'utf8'),
  );
}

/** Gmail 推送（全局，按 CLIENT_MODE_GMAIL_PUSH 选择） */
export const gmailPushClient = defineClient({
  system: 'gmail_push',
  scope: 'global',
  createReal: createRealGmailPush,
  createFake: () => new FakeGmailPush(),
});

/** Gmail 邮箱（店铺级，按店铺的数据来源选择） */
export const gmailClient = defineClient({
  system: 'gmail',
  scope: 'store',
  createReal: createRealGmail,
  createFake: ({ fake, clock }) => new FakeGmail(() => fake(gmailPushClient), clock),
});
