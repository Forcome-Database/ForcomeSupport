import { inboxTicketSchema, type InboxTicket, type TicketMessage } from '@forcome/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { threadParts } from './inbox-words';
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

function detailWith(messages: TicketMessage[]): InboxTicket {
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
    head: { owner: null, priority: 'urgent' },
    orderAdminUrl: null,
    mailboxProviders: {},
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
