import {
  inboxTicketSchema,
  type InboxHandoff,
  type InboxTicket,
  type LetterAnalysis,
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
    reply: inbound ? null : { outside: false, sender: null, replyType: null },
    attachments: [],
  };
}

function detailWith(
  messages: TicketMessage[],
  translations: MessageTranslation[] = [],
  extra: {
    head?: Partial<InboxTicket['head']>;
    systemTags?: InboxTicket['systemTags'];
    handoff?: InboxHandoff | null;
    analysis?: LetterAnalysis | null;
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
      waiting: null,
      executionFailed: false,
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
    analysis: extra.analysis ?? null,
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

/*
 * 工单操作在中栏的样子（合并期待办 14；I22 ②、I24 ① ③）：负责人为空时「未分配」后接「认领」、等外部写「等外部 · 在等谁」、
 * 执行失败加红色「执行失败」标；我方回复卡「发送人 · 经〈进线邮箱〉· 时刻 · 回复类型」与「系统外回复」；来信附件条；
 * 有「标记无需回复」能力时未回复来信卡右上出按钮。「更多」菜单与认领的点击、浮层由 e2e inbox.spec.ts 覆盖。
 */
describe('工单操作：标题区、我方回复卡与附件条（待办 14）', () => {
  const withTicket = (patch: Partial<InboxTicket['ticket']>, messages = [LATEST]) => {
    const detail = detailWith(messages);
    return { ...detail, ticket: { ...detail.ticket, ...patch } };
  };

  it('负责人为空：「未分配」后面接 slots.claim（认领按钮）', () => {
    const html = renderToStaticMarkup(
      <InboxTicketPanel
        detail={detailWith([LATEST])}
        now={new Date(NOW)}
        slots={{ claim: <button type="button">认领</button> }}
      />,
    );
    expect(html).toMatch(/data-testid="inbox-owner-empty".*未分配.*认领/);
  });

  it('等外部写「等外部 · 承运商查件」，执行失败加「执行失败」标', () => {
    const html = panel(
      withTicket({
        status: 'awaiting_external',
        waiting: { on: 'carrier_inquiry', since: '2026-09-10T10:41:00+08:00' },
        executionFailed: true,
      }),
    );
    expect(html).toContain('>等外部 · 承运商查件<');
    expect(html).toContain('data-testid="execution-failed"');
    expect(html).toContain('执行失败');
  });

  it('我方回复卡：手写回复写发送人、经进线邮箱、时刻与回复类型；系统外回复写邮箱地址与灰色小标', () => {
    const handwritten = {
      ...REPLY,
      reply: { outside: false, sender: { name: '陈晨' }, replyType: 'progress' as const },
    };
    const outside = {
      ...message(4, 'outbound', '2026-09-03T09:30:00+08:00', 'Hola, ya lo revisamos.'),
      from: { name: '', address: 'support@forcome.mx' },
      reply: { outside: true, sender: null, replyType: null },
    };
    const parts = threadParts([FIRST, handwritten, outside, LATEST]);
    const html = renderToStaticMarkup(
      <ThreadView
        detail={detailWith([FIRST, handwritten, outside, LATEST])}
        parts={parts}
        expanded
      />,
    );
    expect(html).toContain('>陈晨<');
    expect(html).toContain('>经 amz-direct@forcome.com · 09-02 11:30 · 进展回复<');
    expect(html).toContain('>support@forcome.mx<');
    expect(html).toContain('>系统外回复<');
  });

  it('来信附件条：「种类 · 大小」，悬停看原文件名；白名单内的新标签页预览，其余下载', () => {
    const letter: TicketMessage = {
      ...LATEST,
      attachments: [
        {
          position: 0,
          filename: 'IMG_4127.jpg',
          contentType: 'image/jpeg',
          size: 1_258_291,
          kind: 'photo',
          previewable: true,
        },
        {
          position: 1,
          filename: 'receipt.html',
          contentType: 'text/html',
          size: 2048,
          kind: 'file',
          previewable: false,
        },
      ],
    };
    const html = panel(detailWith([letter]));
    expect(html).toContain('>照片 · 1.2 MB<');
    expect(html).toContain('>文件 · 2 KB<');
    expect(html).toContain('title="IMG_4127.jpg"');
    expect(html).toContain(
      `href="/api/tickets/T-20260902-0071/messages/${letter.id}/attachments/0?preview=1" target="_blank"`,
    );
    expect(html).toContain(
      `href="/api/tickets/T-20260902-0071/messages/${letter.id}/attachments/1" download="receipt.html"`,
    );
  });

  it('「标记无需回复」：给了能力才出，只对未回复来信', () => {
    expect(panel(detailWith([LATEST]))).not.toContain('标记无需回复');
    const html = renderToStaticMarkup(
      <InboxTicketPanel
        detail={detailWith([LATEST])}
        now={new Date(NOW)}
        noReply={{ marking: new Set(), onMark: () => undefined }}
      />,
    );
    expect(html).toContain('标记无需回复');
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

  it('不转人工、或原因没有横幅（AI 已分诊的过渡原因 triage_result，待办 18）：不出横幅', () => {
    expect(panel(detailWith([LATEST]))).not.toContain('handoff-banner');
    expect(
      panel(
        detailWith([LATEST], [], {
          handoff: { reason: 'triage_result', sender: 'Mateo Rivas', at: null, signals: [] },
        }),
      ),
    ).not.toContain('handoff-banner');
  });
});

describe('标题区的意图与 AI 暂不可用横幅（合并期待办 18：Main、StatesInbox I4 ①、AC-AI-15）', () => {
  const analysis: LetterAnalysis = {
    messageId: LATEST.id,
    at: LATEST.arrivedAt,
    basis: ['letter'],
    intent: 'return_refund',
    modelIntent: 'return_refund',
    correction: null,
    intentExcerpt: 'Quiero que me devuelvan mi dinero',
    secondaryIntent: null,
    secondaryExcerpt: null,
    sentiment: 'negative',
    language: 'es',
    riskSignals: [],
    urgency: 'low',
    dueDate: null,
    dueExcerpt: null,
  };
  const unprocessed: InboxHandoff = {
    reason: 'ai_unprocessed',
    sender: 'Mateo Rivas',
    at: LATEST.arrivedAt,
    signals: [],
    ai: {
      attempts: [
        { attempt: 1, at: '2026-09-10T11:17:00+08:00', tried: [] },
        { attempt: 2, at: '2026-09-10T11:18:00+08:00', tried: [] },
      ],
      since: '2026-09-10T11:18:00+08:00',
    },
  };

  it('第三行最前是意图（中性徽标），有标签时后面一条竖分隔线；没分析的不出第三行', () => {
    const html = renderToStaticMarkup(
      <TooltipProvider>
        <InboxTicketPanel
          detail={detailWith([LATEST], [], { analysis, systemTags: ['safety_incident'] })}
          now={new Date(NOW)}
        />
      </TooltipProvider>,
    );
    expect(html).toContain('data-testid="inbox-intent"');
    expect(html).toContain('>退货与退款<');
    const tagsOf = (markup: string) =>
      markup.slice(
        markup.indexOf('data-testid="inbox-tags"'),
        markup.indexOf('data-testid="inbox-thread"'),
      );
    expect(tagsOf(html).indexOf('inbox-intent')).toBeLessThan(tagsOf(html).indexOf('h-3 w-px'));
    expect(tagsOf(html).indexOf('h-3 w-px')).toBeLessThan(
      tagsOf(html).indexOf('data-testid="system-tag"'),
    );
    const alone = panel(detailWith([LATEST], [], { analysis }));
    expect(tagsOf(alone)).toContain('>退货与退款<');
    expect(tagsOf(alone)).not.toContain('h-3 w-px');
    expect(panel(detailWith([LATEST]))).not.toContain('data-testid="inbox-tags"');
  });

  it('AI 暂不可用：会话最前出黄色横幅；当前工单是 AI 未处理的，明细接在下面，不再另出「AI 未处理 · 已转人工」', () => {
    const html = renderToStaticMarkup(
      <InboxTicketPanel
        detail={detailWith([LATEST], [], { handoff: unprocessed })}
        now={new Date(NOW)}
        aiUnavailable
      />,
    );
    expect(html).toContain('data-testid="ai-unavailable-banner"');
    expect(html).toContain('AI 暂不可用 · 新来信先排队重试，仍不成功的转人工；恢复后自动补出草稿');
    expect(html).toContain('这封 09-10 11:15 来信起草 2 次都没有成功');
    expect(html).not.toContain('data-testid="handoff-banner"');
  });

  it('模型已恢复、工单仍是 AI 未处理：没有 AI 暂不可用横幅，转人工原因横幅写「AI 未处理 · 已转人工」与明细（警示色）', () => {
    const html = panel(detailWith([LATEST], [], { handoff: unprocessed }));
    expect(html).not.toContain('ai-unavailable-banner');
    expect(html).toContain('data-testid="handoff-banner" data-tone="warning"');
    expect(html).toContain('>AI 未处理 · 已转人工<');
  });

  it('AI 暂不可用、别的原因转人工的工单：只有标题一行的黄色横幅，转人工原因横幅照常', () => {
    const html = renderToStaticMarkup(
      <InboxTicketPanel
        detail={detailWith([LATEST], [], {
          handoff: { reason: 'producer', sender: 'FQD 品质部', at: null, signals: [] },
        })}
        now={new Date(NOW)}
        aiUnavailable
      />,
    );
    expect(html).toContain('data-testid="ai-unavailable-banner"');
    expect(html).toContain('>生产厂来信 · FQD 品质部<');
    expect(html.indexOf('ai-unavailable-banner')).toBeLessThan(html.indexOf('handoff-banner'));
  });
});
