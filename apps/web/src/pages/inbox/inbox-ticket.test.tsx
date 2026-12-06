import {
  inboxTicketSchema,
  type InboxHandoff,
  type InboxTicket,
  type MessageTranslation,
  type TicketMessage,
} from '@forcome/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { threadParts } from './inbox-words';
import { TooltipProvider } from '@/components/ui/tooltip';
import { InboxTicketPanel, ThreadView } from './inbox-ticket';

/*
 * 中栏会话的历史折叠（PRD P03「历史折叠条」，协调者 2026-12-05：P01–P03 统一）：客户来信不止一封时，最新一封之前的往来默认折起来，
 * 折叠条「本工单 MM-DD 首次来信」+「展开历史」；展开后就地列出；只有一封来信时不出折叠条。
 * 点击与展开后的滚动位置由 e2e inbox.spec.ts 覆盖。
 */

const NOW = '2026-09-10T11:20:00+08:00';

function message(
  id: number,
  direction: 'inbound' | 'outbound',
  arrivedAt: string,
  body: string,
): TicketMessage {
  const inbound = direction === 'inbound';
  return {
    id: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    direction,
    mailbox: 'amz-direct@forcome.com',
    from: inbound
      ? { name: 'Mateo Rivas', address: 'mateo.r.8k3p@marketplace.amazon.com.mx' }
      : { name: 'Forcome Support', address: 'amz-direct@forcome.com' },
    source: inbound ? 'customer' : null,
    channel: 'amazon',
    subject: 'El aspirador dejó de funcionar en menos de una semana',
    arrivedAt,
    alsoSentTo: [],
    autoReply: false,
    autoReplyHeader: null,
    firstReplyAt: null,
    sla: null,
    body,
    noReply: null,
  };
}

function detailWith(
  messages: TicketMessage[],
  translations: MessageTranslation[] = [],
  extra: {
    head?: Partial<InboxTicket['head']>;
    systemTags?: InboxTicket['systemTags'];
    handoff?: InboxHandoff | null;
  } = {},
): InboxTicket {
  return inboxTicketSchema.parse({
    ticket: {
      id: '00000000-0000-4000-8000-0000000000aa',
      number: 'T-20260902-0071',
      subject: 'El aspirador dejó de funcionar en menos de una semana',
      source: 'customer',
      channel: 'amazon',
      site: 'MX',
      store: { id: '00000000-0000-4000-8000-0000000000bb', name: 'Forcome Direct' },
      customer: { name: 'Mateo Rivas' },
      orderNumber: null,
      status: 'handoff',
      closeReason: null,
      lastInboundAt: messages.at(-1)!.arrivedAt,
      sla: null,
    },
    mailbox: 'amz-direct@forcome.com',
    now: NOW,
    autoClose: null,
    messages,
    events: [],
    statusFlow: [],
    order: null,
    translations,
    summary: null,
    systemTags: extra.systemTags ?? [],
    head: {
      owner: null,
      priority: 'urgent',
      repeatContactCount: 0,
      ...extra.head,
    },
    orderAdminUrl: null,
    mailboxProviders: {},
    handoff: extra.handoff ?? null,
  });
}

const FIRST = message(1, 'inbound', '2026-09-02T10:05:00+08:00', 'La batería no carga.');
const REPLY = message(2, 'outbound', '2026-09-02T11:30:00+08:00', 'Le enviamos una batería nueva.');
const LATEST = message(
  3,
  'inbound',
  '2026-09-10T11:15:00+08:00',
  'Quiero que me devuelvan mi dinero.',
);

const panel = (detail: InboxTicket) =>
  renderToStaticMarkup(<InboxTicketPanel detail={detail} now={new Date(NOW)} />);

describe('中栏会话的历史折叠', () => {
  it('多封来信：默认折起最新一封之前的往来，折叠条写首封来信的日子与「展开历史」；最新一封写「第 2 封来信」', () => {
    const html = panel(detailWith([FIRST, REPLY, LATEST]));
    expect(html).toContain('data-testid="inbox-history"');
    expect(html).toContain('本工单 09-02 首次来信');
    expect(html).toContain('展开历史');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('亚马逊买家消息 · 09-10 11:15 · 第 2 封来信');
    expect(html).toContain(LATEST.body);
    expect(html).not.toContain(FIRST.body);
    expect(html).not.toContain(REPLY.body);
  });

  it('展开：折起来的往来按先后就地列出，在最新一封之前；按钮改为「收起历史」', () => {
    const detail = detailWith([FIRST, REPLY, LATEST]);
    const html = renderToStaticMarkup(
      <ThreadView detail={detail} parts={threadParts(detail.messages)} expanded />,
    );
    expect(html).toContain('收起历史');
    expect(html).toContain('aria-expanded="true"');
    const order = [FIRST.body, REPLY.body, LATEST.body].map((body) => html.indexOf(body));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(html.indexOf('收起历史')).toBeLessThan(order[0]!);
    // 首封来信不写序号
    expect(html).toContain('亚马逊买家消息 · 09-02 10:05<');
  });

  it('只有一封来信：不出折叠条，往来全部显示', () => {
    const html = panel(detailWith([FIRST, REPLY]));
    expect(html).not.toContain('data-testid="inbox-history"');
    expect(html).not.toContain('展开历史');
    expect(html).toContain(FIRST.body);
    expect(html).toContain(REPLY.body);
    expect(html).not.toContain('封来信');
  });
});

describe('来信卡的「并排 / 原文 / 译文」切换（待办 07，R-LG-01）', () => {
  const zh = (
    m: TicketMessage,
    sourceLanguage: string | null,
    text: string | null = '我要退款。',
  ): MessageTranslation => ({
    messageId: m.id,
    text,
    sourceLanguage,
    at: '2026-09-10T11:15:30+08:00',
  });
  const view = (html: string, label: string) =>
    new RegExp(`data-state="on"[^>]*>${label}<`).test(html);

  it('西班牙语来信默认并排：原文与 ✦ 中文译文两栏，标注写生成时刻与原文语言', () => {
    const html = panel(detailWith([LATEST], [zh(LATEST, 'es')]));
    expect(view(html, '并排')).toBe(true);
    expect(html).toContain(LATEST.body);
    expect(html).toContain('我要退款。');
    expect(html).toContain('中文译文');
    expect(html).toContain('· 11:15 生成 · 依据西班牙语原文');
  });

  it('英语来信默认原文：出切换，但正文只有原文', () => {
    const english = { ...LATEST, body: 'I want a refund.' };
    const html = panel(detailWith([english], [zh(english, 'en')]));
    expect(view(html, '原文')).toBe(true);
    expect(html).toContain('并排');
    expect(html).toContain('I want a refund.');
    expect(html).not.toContain('我要退款。');
  });

  it('没有译文（中文来信）或译文放弃了（I4，第 18 张）：不出切换', () => {
    expect(panel(detailWith([LATEST]))).not.toContain('并排');
    expect(panel(detailWith([LATEST], [zh(LATEST, 'es', null)]))).not.toContain('并排');
  });

  it('原文语言没判出来：标注写「依据原文」', () => {
    const html = panel(detailWith([LATEST], [zh(LATEST, null)]));
    expect(html).toContain('· 11:15 生成 · 依据原文');
  });
});

describe('转人工原因横幅与系统标签（合并期待办 16：TicketEscalated、I29 ①、AC-AI-36）', () => {
  const safety = detailWith([LATEST], [], {
    systemTags: ['safety_incident'],
    head: { repeatContactCount: 1 },
    handoff: {
      reason: 'risk_signal',
      sender: 'Mateo Rivas',
      at: LATEST.arrivedAt,
      signals: [
        {
          code: 'platform_risk',
          excerpt: '…dejar una reseña negativa',
          highlight: [1, 26],
          source: 'both',
          topic: '差评威胁',
        },
      ],
    },
  });
  const render = (canSupervise: boolean) =>
    renderToStaticMarkup(
      <TooltipProvider>
        <InboxTicketPanel detail={safety} now={new Date(NOW)} canSupervise={canSupervise} />
      </TooltipProvider>,
    );

  it('因风险信号转人工：会话最前出横幅，标题与原因行照 P03 画板，命中的词加粗', () => {
    const html = render(false);
    expect(html).toContain('data-testid="handoff-banner" data-tone="danger"');
    expect(html).toContain('命中风险信号：平台风险 · 差评威胁 · 已转人工');
    expect(html).toContain(
      '原文「…<b class="font-bold">dejar una reseña negativa</b>」· 关键词规则与模型 · 09-10 11:15；另：重复联系 1 次',
    );
    expect(html.indexOf('handoff-banner')).toBeLessThan(html.indexOf(LATEST.body));
  });

  it('没有风险命中：不出横幅、不出标签行', () => {
    const html = panel(detailWith([LATEST]));
    expect(html).not.toContain('handoff-banner');
    expect(html).not.toContain('data-testid="inbox-tags"');
  });

  it('系统标签「安全事故」在标题区第三行：坐席看到的带锁、没有去掉的入口；客服主管的带 ×', () => {
    const agent = render(false);
    expect(agent).toContain('data-testid="inbox-tags"');
    expect(agent).toContain('安全事故');
    expect(agent).toContain('aria-label="系统标签，坐席不能去掉"');
    expect(agent).not.toContain('去掉系统标签「安全事故」');

    const supervisor = render(true);
    expect(supervisor).toContain('aria-label="去掉系统标签「安全事故」"');
    expect(supervisor).not.toContain('系统标签，坐席不能去掉');
  });
});

describe('转人工原因横幅（I29 ①、TicketEscalated，待办 15）', () => {
  it('短路转人工：横幅在会话最前（历史折叠条与来信之前），标题一行、原因一行', () => {
    const html = panel(
      detailWith([FIRST, REPLY, LATEST], [], {
        handoff: { reason: 'producer', sender: 'FQD 品质部', at: null, signals: [] },
      }),
    );
    const banner = html.indexOf('data-testid="handoff-banner"');
    expect(banner).toBeGreaterThan(-1);
    expect(html).toContain('>生产厂来信 · FQD 品质部<');
    expect(html).toContain(
      '>已登记生产厂的邮件，请提醒对方改用工厂工作台；不解析其中的报价与单号<',
    );
    expect(banner).toBeLessThan(html.indexOf('data-testid="inbox-history"'));
    expect(banner).toBeLessThan(html.indexOf(LATEST.body));
  });

  it('不转人工、或原因还没有写法（pipeline_stub，随第 18 张）：不出横幅', () => {
    expect(panel(detailWith([LATEST]))).not.toContain('handoff-banner');
    expect(
      panel(
        detailWith([LATEST], [], {
          handoff: { reason: 'pipeline_stub', sender: 'Mateo Rivas', at: null, signals: [] },
        }),
      ),
    ).not.toContain('handoff-banner');
  });
});
