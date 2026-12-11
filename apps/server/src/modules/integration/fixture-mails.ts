import {
  amazonDomains,
  roleByLabel,
  SHOPIFY_CONTACT_FORM_SENDER,
  withSignature,
  type MailProvider,
  type Role,
} from '@forcome/contracts';
import type { DemoFixture, FixtureStore, FixtureTicket } from '@forcome/fixtures';
import { toMilliseconds } from '../core';
import { fixtureCustomerAddress } from './fixture-customers';
import type { FakeMailInput } from './gmail-mime';

/*
 * 示例数据夹具 → Fake 邮箱的邮件（开发测试环境、本机开发与 Playwright 的 worker 启动时回放，ADR 0009 修订）。与服务商无关（待办 35，
 * ADR 0015）：按信落到的邮箱的服务商分给 Fake Gmail 或 Fake IMAP（fixtureMailsFor），示例里 Forcome Auto 的 amz-auto@forcome.com
 * 是 163 企业邮箱，它的信由 Fake IMAP 回放，回放出的工单与原型一致。
 * 来信（待办 08）：每张示例工单一封（到达时间取「最近来信」，留言是主题，直邮的两张取夹具的正文）；P05 时间线那张工单（P1_OLIVER）按时间线里的各封来信回放。
 * 有订单号的照平台的写法带上（14 按订单归并要用；P05 只显示留言，待办 17）：亚马逊买家消息把留言夹在「Begin message」「End message」
 * 两行之间、后面写「Order ID」，Shopify 联系表单多一栏「Order number」，直邮在留言后另起一行写订单号。
 * 我方回复（「已发送」，待办 16）：店铺邮箱发出，In-Reply-To 指向它回复的来信、References 列出之前的来信、同一个 Gmail 线程——
 * - P05 时间线那张按时间线里的我方回复；
 * - 等客户、因「客户未回复」关闭的示例工单，在最后一封来信 10 分钟后回复它（原型没画回复时刻；演示时刻 09-11 10:20 之前都已回复，
 *   P04 显示「已回复」，客户未回复的那张 7 天后按时关闭）；
 * - 那张生产厂工单的来信 1 分钟后有一封自动回复（I18 的 P1_AUTO_REPLY，带 Auto-Submitted，不算回复）。
 * 标记无需回复（已解决的两张，待办 17）：不是邮件，由 ticket 在这封来信归并后以标记人的身份标记（fixtureNoReplyMarks 给出是哪封信、谁、
 *   到达后多久，jobs.ts 注入 ticket）。
 * 未归属店铺来信（I17，待办 15）：data.py 的 UNASSIGNED_MAIL 两封，落在同步的店铺邮箱里，收件地址是没登记的别名或转发地址
 * （Tom Harris 的 Delivered-To 与 To 都是 amz-ca2@forcome.com；Lucía Herrera 只有 To: info@forcome.mx），进未归属店铺队列。
 * 夹具里没有客户邮箱：亚马逊来信用按站点的买家消息中转域名、其余用 example.com，地址由客户名推出（fixture-customers.ts，
 * 与 Fake Shopify 订单上的邮箱一致）；夹具写明发件地址的（如生产厂来信）照用。渠道为 Shopify 的来信做成 Shopify 联系表单通知的
 * 样子（R-TK-08，待办 10）：mailer@shopify.com 代发、Reply-To 是客户邮箱、正文是表单各栏；主题沿用原型的主题。
 * Message-ID 与 Gmail 消息 ID 由工单号推出，重启后回放的是同样的信（Gmail 按「邮箱 + 服务商消息标识」去重；Fake IMAP 重启后
 * UIDVALIDITY 与 UID 从头编，按「同一邮箱 + 方向 + Message-ID」认出已收过的信，ADR 0015）。
 * 时间按夹具写（9 月的演示时刻）；回放时由 Fake 邮箱整天平移到当前日期（replayShiftMs）。
 */

/** 回放的一封邮件：寄到店铺邮箱的来信，或店铺邮箱「已发送」里的我方邮件（mail.from 是店铺邮箱，mail.to 是客户） */
export interface ReplayMail {
  readonly mailbox: string;
  readonly sent: boolean;
  readonly mail: FakeMailInput;
}

/** 等客户与客户未回复的示例工单，我方在最后一封来信之后多久回复 */
const REPLY_AFTER_MS = 10 * 60_000;

/** Shopify 联系表单通知的正文（默认模板的各栏；店铺在表单里加了订单号一栏，有订单号的写上） */
function contactFormText(
  customer: { name: string; address: string },
  site: string,
  body: string,
  order: string | null,
) {
  return [
    "You received a new message from your online store's contact form.",
    `Country Code: ${site}`,
    `Name: ${customer.name}`,
    `Email: ${customer.address}`,
    'Phone Number:',
    ...(order ? [`Order number: ${order}`] : []),
    'Body:',
    body,
  ].join('\n');
}

/** 亚马逊买家消息的正文：留言夹在「Begin message」「End message」两行之间，后面是订单号（真实写法待办 29 核对） */
function amazonRelayText(body: string, order: string | null) {
  return [
    '------------- Begin message -------------',
    '',
    body,
    '',
    '------------- End message -------------',
    ...(order ? ['', `Order ID: ${order}`] : []),
  ].join('\n');
}

const messageIdOf = (ticket: string, part: string) => `<${ticket}.${part}@demo.forcome.invalid>`;

/** 示例工单里我方回复了客户（P04 写「已回复」）：等客户，与因「客户未回复」关闭的 */
function repliedOf(ticket: FixtureTicket): boolean {
  return ticket.status === '等客户' || ticket.closeReason === '客户未回复';
}

/** 已回复的示例工单的回复正文（夹具的 reply，生成时已核对过每张都有） */
function replyOf(ticket: FixtureTicket): string {
  if (!ticket.reply) throw new Error(`示例工单 ${ticket.no} 已回复，夹具里却没有回复正文`);
  return ticket.reply;
}

/** 未归属店铺来信：落在 mailbox 里，收件地址 to 没登记；识别依据是 Delivered-To 时这个头写 to，是 To 时信里没有 Delivered-To */
function unassignedMails(fixture: DemoFixture): ReplayMail[] {
  return fixture.unassignedMail.map((m, index) => ({
    mailbox: m.mailbox,
    sent: false,
    mail: {
      to: m.to,
      mailbox: m.mailbox,
      deliveredTo: m.toHeader === 'Delivered-To' ? m.to : null,
      from: { name: m.customer, address: fixtureCustomerAddress(m.customer, m.fromDomain) },
      subject: m.subject,
      text: m.subject,
      at: m.at,
      messageId: `<unassigned-${index + 1}@demo.forcome.invalid>`,
      gmailId: `demo-unassigned-${index + 1}`,
    },
  }));
}

/** 示例数据里被「标记无需回复」的一封来信（待办 17）：回放时它的 Message-ID、标记人与标记在来信到达之后多久（整天平移时跟着平移） */
export interface ReplayNoReplyMark {
  readonly messageId: string;
  readonly member: { readonly id: string; readonly name: string; readonly roles: readonly Role[] };
  readonly afterMs: number;
}

/** 被标记的示例来信：P05 时间线那张按时间线里的第几封来信，其余示例工单只回放一封来信（同 ticketMails 的编号） */
export function fixtureNoReplyMarks(fixture: DemoFixture): ReplayNoReplyMark[] {
  const timeline = fixture.ticketTimeline;
  return fixture.noReplyMarks.map((mark) => {
    const letters =
      mark.ticket === timeline.ticket
        ? timeline.entries.filter((e) => e.direction === 'inbound').map((e) => e.at)
        : fixture.tickets.filter((t) => t.no === mark.ticket).map((t) => t.lastInboundAt);
    const index = letters.findIndex((at) => Date.parse(at) === Date.parse(mark.inboundAt));
    const member = fixture.members.find((m) => m.key === mark.byKey);
    const role = member && roleByLabel(member.role);
    if (index < 0 || !member || !role) {
      throw new Error(`示例数据的标记无需回复找不到来信或标记人：${mark.ticket} ${mark.inboundAt}`);
    }
    return {
      messageId: messageIdOf(mark.ticket, String(index + 1)),
      member: { id: member.id, name: member.name, roles: [role] },
      afterMs: Date.parse(mark.at) - Date.parse(mark.inboundAt),
    };
  });
}

export function fixtureMails(fixture: DemoFixture): ReplayMail[] {
  return [...ticketMails(fixture), ...unassignedMails(fixture)];
}

/** 示例邮箱的服务商（按地址，小写）：夹具店铺的进线邮箱；没登记的按 Gmail */
export function fixtureMailboxProvider(fixture: DemoFixture, mailbox: string): MailProvider {
  const address = mailbox.toLowerCase();
  return (
    fixture.stores.find((store) => store.mailbox.toLowerCase() === address)?.provider ?? 'gmail'
  );
}

/** 落到某种服务商的邮箱的示例邮件（Fake Gmail 与 Fake IMAP 各回放各的） */
export function fixtureMailsFor(fixture: DemoFixture, provider: MailProvider): ReplayMail[] {
  return fixtureMails(fixture).filter(
    (entry) => fixtureMailboxProvider(fixture, entry.mailbox) === provider,
  );
}

const DAY_MS = toMilliseconds({ days: 1 });

/**
 * 示例邮件平移几天（待办 16）：夹具的时间在 9 月的演示时刻附近，开发测试环境与 Playwright 用真实时钟，原样回放的话
 * 时限扫描一上来就把它们按 7 天、14 天关闭（与归并交错时还会重开、另建工单）。回放时按整天平移到当前日期：
 * 演示时刻落在「现在」之前不到一天，时分不变（北京时间没有夏令时），原型画面的状态在当下重现，之后照规则随时间推进。
 * 时钟在演示时刻（本机截图的 CLOCK_START、集成测试）或更早时不平移
 */
export function replayShiftMs(fixture: DemoFixture, now: Date): number {
  const ahead = now.getTime() - new Date(fixture.meta.now).getTime();
  return ahead > 0 ? Math.floor(ahead / DAY_MS) * DAY_MS : 0;
}

export function shiftedMail(mail: FakeMailInput, ms: number): FakeMailInput {
  return ms === 0 ? mail : { ...mail, at: new Date(new Date(mail.at).getTime() + ms) };
}

/** 示例工单的店铺 */
function ticketStore(fixture: DemoFixture, ticket: FixtureTicket): FixtureStore {
  const store = fixture.stores.find((s) => s.key === ticket.storeKey);
  if (!store) throw new Error(`示例工单 ${ticket.no} 的店铺 ${ticket.storeKey} 不在夹具里`);
  return store;
}

/** 示例工单的客户：夹具写明发件地址的照用，否则由客户名推出（亚马逊用站点的买家消息中转域名，其余用 example.com） */
function ticketCustomer(ticket: FixtureTicket): { name: string; address: string } {
  const domain = ticket.channel === '亚马逊' ? amazonDomains[ticket.site].relay : 'example.com';
  return {
    name: ticket.customer,
    address: ticket.from ?? fixtureCustomerAddress(ticket.customer, domain),
  };
}

/** 一张工单的邮件在店铺邮箱里是同一个 Gmail 线程 */
const threadIdOf = (ticket: FixtureTicket) => `demo-${ticket.no}`;

/**
 * 示例工单的一封客户来信（见文件头）：正文按渠道照平台的写法带上订单号（P05 时间线那张的每封来信都带，按订单归并到同一张，14）；
 * 渠道为 Shopify 的做成联系表单通知
 */
function ticketLetter(
  store: FixtureStore,
  ticket: FixtureTicket,
  letter: {
    readonly subject: string;
    readonly body: string;
    readonly at: string | Date;
    readonly messageId: string;
    readonly gmailId: string;
  },
): ReplayMail {
  const from = ticketCustomer(ticket);
  const { body, ...rest } = letter;
  return {
    mailbox: store.mailbox,
    sent: false,
    mail: {
      to: store.mailbox,
      ...(ticket.channel === 'Shopify'
        ? {
            from: { name: store.name, address: SHOPIFY_CONTACT_FORM_SENDER },
            headers: { 'Reply-To': from.address },
            text: contactFormText(from, ticket.site, body, ticket.order),
          }
        : {
            from,
            text:
              ticket.channel === '亚马逊'
                ? amazonRelayText(body, ticket.order)
                : ticket.order
                  ? `${body}\n\nOrder: ${ticket.order}`
                  : body,
          }),
      ...rest,
      threadId: threadIdOf(ticket),
    },
  };
}

function ticketMails(fixture: DemoFixture): ReplayMail[] {
  const timeline = fixture.ticketTimeline;
  return fixture.tickets.flatMap((ticket) => {
    const store = ticketStore(fixture, ticket);
    const from = ticketCustomer(ticket);
    const entries =
      ticket.no === timeline.ticket
        ? timeline.entries.map((e) => ({ at: e.at, direction: e.direction, body: e.body }))
        : [
            {
              at: ticket.lastInboundAt,
              direction: 'inbound' as const,
              body: ticket.body ?? ticket.subject,
            },
            ...(repliedOf(ticket)
              ? [
                  {
                    at: new Date(new Date(ticket.lastInboundAt).getTime() + REPLY_AFTER_MS),
                    direction: 'outbound' as const,
                    // 示例数据里这张工单的回复（用客户的语言、回应来信），正文之后接店铺签名，同真的发出
                    body: withSignature(replyOf(ticket), store.signature),
                  },
                ]
              : []),
          ];
    const threadId = threadIdOf(ticket);
    const letters: string[] = [];
    const mails: ReplayMail[] = [];
    /** 店铺邮箱「已发送」里的一封：回复到此为止的最后一封来信，References 列出之前的来信，同一线程 */
    const reply = (
      mailbox: string,
      part: string,
      at: string | Date,
      text: string,
      headers: Readonly<Record<string, string>> = {},
    ): ReplayMail => ({
      mailbox,
      sent: true,
      mail: {
        to: from.address,
        from: { address: mailbox },
        subject: `Re: ${ticket.subject}`,
        text,
        at,
        messageId: messageIdOf(ticket.no, part),
        headers: { ...headers, 'In-Reply-To': letters.at(-1)!, References: letters.join(' ') },
        gmailId: `demo-${ticket.no}-${part}`,
        threadId,
      },
    });
    for (const entry of entries) {
      if (entry.direction === 'inbound') {
        const index = letters.length + 1;
        const messageId = messageIdOf(ticket.no, String(index));
        mails.push(
          ticketLetter(store, ticket, {
            subject: index === 1 ? ticket.subject : `Re: ${ticket.subject}`,
            body: entry.body,
            at: entry.at,
            messageId,
            gmailId: `demo-${ticket.no}-${index}`,
          }),
        );
        letters.push(messageId);
      } else {
        const index = mails.filter((m) => m.sent).length + 1;
        mails.push(reply(store.mailbox, `r${index}`, entry.at, entry.body));
      }
    }
    // I18 的自动回复：我方邮箱对这张工单的来信自动回复，带 Auto-Submitted
    const auto = fixture.autoReply;
    if (auto.ticket === ticket.no) {
      mails.push(reply(auto.from, 'auto', auto.at, auto.body, auto.headers));
    }
    return mails;
  });
}

/** 验收日的来信从当天几点开始、每封隔几分钟（73 封落在 09:00–17:24，都在同一个北京时间的日子里） */
const ACCEPTANCE_START = 'T09:00:00+08:00';
const ACCEPTANCE_STEP_MS = 7 * 60_000;

/**
 * AC-P1-14 的验收夹具（待办 24）：在验收日（fixture.reportAcceptance，示例的 09-10）构造亚马逊 52、Shopify 与邮件 21 封客户来信，
 * 每封来自不同的客户、不带订单号，归并后各新建一张工单——当天客户来信触发的新建正好 73 次，没有同一工单的重复重开。
 * 亚马逊的轮流寄到两个亚马逊店铺（Forcome Direct 按 US / CA / MX 三个站点的中转域，Forcome Auto 只有 US）；其余的一半做成
 * Shopify 联系表单通知、一半是直邮，轮流寄到两个 Shopify 店铺。客户邮箱、Message-ID 与 Gmail 消息 ID 都带验收日，
 * 重复投递按 Gmail 消息 ID 去重（开发测试环境的冒烟每次部署都会投一次），也不会与示例来信的客户撞上
 */
export function reportAcceptanceMails(fixture: DemoFixture): ReplayMail[] {
  const { date, amazon, shopifyEmail } = fixture.reportAcceptance;
  const storeOf = (key: string) => {
    const store = fixture.stores.find((s) => s.key === key);
    if (!store) throw new Error(`验收夹具要的店铺 ${key} 不在夹具里`);
    return store;
  };
  const amazonStores = [storeOf('amz-direct'), storeOf('amz-auto')];
  const shopifyStores = [storeOf('shop-com'), storeOf('shop-mx')];
  const tag = date.replaceAll('-', '');
  const start = Date.parse(`${date}${ACCEPTANCE_START}`);
  return Array.from({ length: amazon + shopifyEmail }, (_, i): ReplayMail => {
    const n = String(i + 1).padStart(2, '0');
    const name = `Acceptance ${tag} Buyer ${n}`;
    const at = new Date(start + i * ACCEPTANCE_STEP_MS).toISOString();
    const ids = {
      messageId: `<report-acceptance-${tag}-${n}@demo.forcome.invalid>`,
      gmailId: `report-acceptance-${tag}-${n}`,
    };
    if (i < amazon) {
      const store = amazonStores[i % amazonStores.length]!;
      const site = store.sites[Math.floor(i / amazonStores.length) % store.sites.length]!;
      const from = { name, address: fixtureCustomerAddress(name, amazonDomains[site].relay) };
      return {
        mailbox: store.mailbox,
        sent: false,
        mail: {
          to: store.mailbox,
          from,
          subject: `Question about my vacuum (${n})`,
          text: amazonRelayText('Hello, I have a question about my vacuum.', null),
          at,
          ...ids,
        },
      };
    }
    const j = i - amazon;
    const store = shopifyStores[j % shopifyStores.length]!;
    const from = { name, address: fixtureCustomerAddress(name) };
    const body = 'Hello, I have a question about my vacuum.';
    return {
      mailbox: store.mailbox,
      sent: false,
      mail: {
        to: store.mailbox,
        ...(j % 2 === 0
          ? {
              from: { name: store.name, address: SHOPIFY_CONTACT_FORM_SENDER },
              headers: { 'Reply-To': from.address },
              text: contactFormText(from, store.defaultSite, body, null),
            }
          : { from, text: body }),
        subject: `Question about my vacuum (${n})`,
        at,
        ...ids,
      },
    };
  });
}

/** 风险样例来信的种类（合并期待办 16）：平台风险、安全事故、高价值各一封 */
export const riskSampleKinds = ['platform_risk', 'safety_incident', 'high_value'] as const;
export type RiskSampleKind = (typeof riskSampleKinds)[number];

/**
 * 风险样例来信（合并期待办 16，P03 转人工原因横幅与系统标签的验收、截图）：示例来信的留言是主题，不含风险关键词，所以给三张转人工的
 * 示例工单各补一封客户的跟进来信，照原工单的写法（同一发件人、同一线程、带订单号），按订单归并进原工单、进分诊中、照常走一遍流水线：
 * - 平台风险：Mateo Rivas 的工单（原型 TicketEscalated），正文是原型里他的来信（data.py mateo_in_es），含「dejar una reseña negativa」；
 * - 安全事故：Olivia Turner 的工单（吸力变弱），按原型 I29 ① 与 AC-AI-35 写「it started to smoke」；
 * - 高价值：Marcus Lee 的工单（发错颜色），正文不含关键词；示例订单都不到 $300，用的人先把 K15 阈值改到订单金额以下再投。
 * Message-ID 与 Gmail 消息 ID 按种类固定，重复投递去重；到达时间取投递时刻。
 */
const RISK_SAMPLES: Record<RiskSampleKind, { readonly ticket: string; readonly body: string }> = {
  platform_risk: {
    ticket: 'T-20260902-0071',
    body:
      'El aspirador dejó de funcionar en menos de una semana. Me prometieron una batería de repuesto y lleva más de una ' +
      'semana sin llegar. Quiero que me devuelvan mi dinero; si no, voy a dejar una reseña negativa.',
  },
  safety_incident: {
    ticket: 'T-20260911-0031',
    body: 'I cleaned the filter like you suggested, but when I turned the vacuum back on it started to smoke. I unplugged it right away.',
  },
  high_value: {
    ticket: 'T-20260910-0195',
    body: 'Just checking in: I still have the grey one here. When will the black V2 ship?',
  },
};

/** 一种风险样例来信：落到原工单店铺邮箱的跟进来信，与原工单的客户名 */
export function riskSampleMail(
  fixture: DemoFixture,
  kind: RiskSampleKind,
  at: Date,
): { readonly customer: string; readonly mail: ReplayMail } {
  const sample = RISK_SAMPLES[kind];
  const ticket = fixture.tickets.find((t) => t.no === sample.ticket);
  if (!ticket) throw new Error(`风险样例来信的示例工单 ${sample.ticket} 不在夹具里`);
  return {
    customer: ticket.customer,
    mail: ticketLetter(ticketStore(fixture, ticket), ticket, {
      subject: `Re: ${ticket.subject}`,
      body: sample.body,
      at,
      messageId: `<risk-sample-${kind}@demo.forcome.invalid>`,
      gmailId: `risk-sample-${kind}`,
    }),
  };
}
