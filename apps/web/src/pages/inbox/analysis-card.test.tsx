import {
  inboxTicketSchema,
  type InboxHandoff,
  type InboxTicket,
  type LetterAnalysis,
} from '@forcome/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AnalysisCard } from './analysis-card';
import { MATEO_ANALYSIS, MATEO_HANDOFF, SARAH_ANALYSIS } from './analysis-fixtures';

/*
 * 「✦ AI 分析」卡的结构（R-AI-02；原型 Main 展开、TicketEscalated 折叠；合并期待办 18）：标题前的 ✦ 标识、行的顺序、「改」只给能处理
 * 工单的成员、转人工时分隔线下的「发送方式 · 转人工」。点「改」后的下拉与提交由 e2e inbox-triage.spec.ts 覆盖。
 */

function detailOf(
  analysis: LetterAnalysis | null,
  patch: {
    status?: InboxTicket['ticket']['status'];
    channel?: 'amazon' | 'shopify';
    handoff?: InboxHandoff | null;
  } = {},
): InboxTicket {
  return inboxTicketSchema.parse({
    ticket: {
      id: '00000000-0000-4000-8000-0000000000aa',
      number: 'T-20260910-0192',
      subject: "Tracking hasn't updated since Sep 5",
      source: 'customer',
      channel: patch.channel ?? 'amazon',
      site: 'US',
      store: { id: '00000000-0000-4000-8000-0000000000bb', name: 'Forcome Direct' },
      customer: { name: 'Sarah Mitchell' },
      orderNumber: null,
      status: patch.status ?? 'draft_review',
      closeReason: null,
      lastInboundAt: '2026-09-10T16:00:00+08:00',
      sla: null,
      waiting: null,
      executionFailed: false,
    },
    mailbox: 'amz-direct@forcome.com',
    now: '2026-09-10T16:20:00+08:00',
    autoClose: null,
    messages: [],
    events: [],
    statusFlow: [],
    order: null,
    translations: [],
    summary: null,
    systemTags: [],
    head: { owner: null, priority: 'high', repeatContactCount: 0 },
    orderAdminUrl: null,
    mailboxProviders: {},
    handoff: patch.handoff ?? null,
    analysis,
  });
}

const render = (detail: InboxTicket, canChange = true) =>
  renderToStaticMarkup(
    <AnalysisCard
      detail={detail}
      intentControl={canChange ? { pending: false, onChange: () => undefined } : undefined}
    />,
  );

describe('✦ AI 分析卡', () => {
  it('还没分析的不出卡', () => {
    expect(render(detailOf(null))).toBe('');
  });

  it('P01 默认展开：✦ 标识 +「AI 分析」，右侧「09-10 16:00 · 依据来信与订单」；五行按原型顺序；不是转人工的不写发送方式', () => {
    const html = render(detailOf(SARAH_ANALYSIS));
    expect(html).toContain('data-slot="ai-badge"');
    expect(html).toContain('>AI 分析<');
    expect(html).toContain('>09-10 16:00 · 依据来信与订单<');
    const order = [
      'analysis-intent',
      'analysis-secondary',
      'analysis-sentiment',
      'analysis-risk',
      'analysis-urgency',
    ].map((id) => html.indexOf(`data-testid="${id}"`));
    expect(order.every((at) => at > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).toContain('>未收到与异常<');
    expect(html).toContain('>「Is the package lost?」<');
    expect(html).toContain('>高 · 09-15（周二）前<');
    expect(html).not.toContain('analysis-send');
  });

  it('「改」只给能处理工单的成员', () => {
    expect(render(detailOf(SARAH_ANALYSIS))).toContain('data-testid="analysis-change-intent"');
    expect(render(detailOf(SARAH_ANALYSIS), false)).not.toContain('analysis-change-intent');
  });

  it('P03 默认折叠：标题行「负面 · 平台风险 · 09-10 11:15」，不出各行', () => {
    const html = render(detailOf(MATEO_ANALYSIS, { status: 'handoff', handoff: MATEO_HANDOFF }));
    expect(html).toContain('>负面 · 平台风险 · 09-10 11:15<');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('analysis-intent');
  });

  it('P02（Shopify）也默认折叠', () => {
    const html = render(detailOf(SARAH_ANALYSIS, { channel: 'shopify' }));
    expect(html).toContain('aria-expanded="false"');
  });
});
