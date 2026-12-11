import { inboxQueueSchema, type InboxQueueItem } from '@forcome/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { InboxQueuePanel } from './inbox-queue';

/*
 * 队列行第三行（PRD P01「第三行意图 · 状态，只在负面时加『负面』」；原型 Main、StatesInbox I4 ①；合并期待办 18）：
 * 意图 · 状态 ·「AI 未处理」· 负面；在排队等模型重试的写转圈与「分诊中 · 16:25 重试」。示例取 I4 ① 的两行。
 */

const NOW = '2026-09-10T16:20:00+08:00';

function item(patch: Partial<InboxQueueItem>): InboxQueueItem {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    number: 'T-20260910-0192',
    subject: "Tracking hasn't updated since Sep 5",
    channel: 'amazon',
    site: 'US',
    store: { id: '00000000-0000-4000-8000-0000000000bb', name: 'Forcome Direct' },
    customer: { name: 'Sarah Mitchell' },
    status: 'handoff',
    owner: null,
    lastInboundAt: '2026-09-10T16:00:00+08:00',
    sla: { target: 'platform', dueAt: '2026-09-11T16:00:00+08:00' },
    waitingOn: null,
    executionFailed: false,
    intent: 'not_received',
    sentiment: 'negative',
    aiUnprocessed: true,
    aiRetryAt: null,
    ...patch,
  };
}

function render(items: InboxQueueItem[]) {
  const queue = inboxQueueSchema.parse({
    segment: 'all',
    mine: false,
    counts: { needs_action: 1, draft_review: 0, handoff: 1, approval: 0, waiting: 0, all: 2 },
    items,
    aiUnavailable: true,
    now: NOW,
  });
  return renderToStaticMarkup(
    <InboxQueuePanel
      segment="all"
      mine={false}
      queue={queue}
      stale={false}
      slow={false}
      failed={false}
      now={new Date(NOW)}
      selected={undefined}
      onRetry={() => undefined}
      onSegment={() => undefined}
      onMine={() => undefined}
      onSelect={() => undefined}
    />,
  );
}

const metaOf = (html: string, from = 0) => {
  const start = html.indexOf('data-testid="inbox-row-meta"', from);
  return html.slice(start, html.indexOf('</button>', start));
};

describe('队列行第三行（I4 ①）', () => {
  it('AI 未处理的转人工：「未收到与异常｜转人工｜AI 未处理｜负面」按这个顺序', () => {
    const meta = metaOf(render([item({})]));
    const order = ['>未收到与异常<', '转人工', 'inbox-row-ai-unprocessed', '>负面<'].map((t) =>
      meta.indexOf(t),
    );
    expect(order.every((at) => at > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('分诊中、在排队等模型重试：状态的位置写「分诊中 · 16:25 重试」，没有状态徽标', () => {
    const meta = metaOf(
      render([
        item({
          number: 'T-20260910-0201',
          customer: { name: 'Marcus Lee' },
          status: 'triage',
          intent: 'arrival_issue',
          aiUnprocessed: false,
          aiRetryAt: '2026-09-10T16:25:00+08:00',
        }),
      ]),
    );
    expect(meta).toContain('>到货问题<');
    expect(meta).toContain('>分诊中 · 16:25 重试<');
    expect(meta).not.toContain('data-slot="badge"');
    expect(meta).toContain('>负面<');
  });

  it('还没分析的：只有状态；不是负面的不写「负面」', () => {
    const meta = metaOf(
      render([item({ intent: null, sentiment: null, aiUnprocessed: false, status: 'triage' })]),
    );
    expect(meta).toContain('>分诊中<');
    expect(meta).not.toContain('负面');
    const neutral = metaOf(render([item({ sentiment: 'neutral', aiUnprocessed: false })]));
    expect(neutral).not.toContain('负面');
  });
});
