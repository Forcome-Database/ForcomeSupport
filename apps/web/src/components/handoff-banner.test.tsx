import { readFileSync } from 'node:fs';
import type { InboxHandoff } from '@forcome/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { HandoffBanner } from './handoff-banner';

/*
 * 转人工原因横幅（共用组件，原型 StatesInboxAI I29 ①、TicketEscalated；合并期待办 15）：短路转人工的几种写法与色调。
 * 原型画了的两种（「生产厂来信 · FQD 品质部」「无法处理的内容 · 已转人工 / 只有附件、没有正文 · 不起草」）直接读原型生成物逐字核对；
 * 原型没画的（其他供应商、乱码、英西以外的语言）协调者 2026-12-06 定，登记在 docs/agents/prototype.md。
 */

const STATES_INBOX_AI = readFileSync(
  new URL('../../../../design/StatesInboxAI.dc.html', import.meta.url),
  'utf8',
);

const render = (handoff: InboxHandoff | null) =>
  renderToStaticMarkup(<HandoffBanner handoff={handoff} />);

/** 横幅的标题与原因（两个元素的完整文本） */
function textsOf(html: string): string[] {
  return [...html.matchAll(/<div class="[^"]*text-1[23][^"]*">([^<]+)<\/div>/g)].map((m) => m[1]!);
}

const unprocessable = (detail: string, language?: string): InboxHandoff => ({
  reason: 'risk_signal',
  sender: 'Claire Dubois',
  at: null,
  signals: [
    {
      code: 'unprocessable',
      excerpt: 'Bonjour…',
      source: 'code',
      detail: detail as never,
      language,
    },
  ],
});

describe('转人工原因横幅', () => {
  it('生产厂来信：信息蓝，标题带发件人，原因提醒改用工厂工作台（与原型逐字一致）', () => {
    const html = render({ reason: 'producer', sender: 'FQD 品质部', at: null, signals: [] });
    expect(html).toContain('data-tone="info"');
    expect(html).toContain('bg-info-banner');
    const [title, detail] = textsOf(html);
    expect(title).toBe('生产厂来信 · FQD 品质部');
    expect(detail).toBe('已登记生产厂的邮件，请提醒对方改用工厂工作台；不解析其中的报价与单号');
    expect(STATES_INBOX_AI).toContain(`>${title}<`);
    expect(STATES_INBOX_AI).toContain(`>${detail}<`);
  });

  it('无法处理的内容 · 只有附件（与原型逐字一致）', () => {
    const [title, detail] = textsOf(render(unprocessable('attachments_only')));
    expect(title).toBe('无法处理的内容 · 已转人工');
    expect(detail).toBe('只有附件、没有正文 · 不起草');
    expect(STATES_INBOX_AI).toContain(`>${title}<`);
    expect(STATES_INBOX_AI).toContain(`>${detail}<`);
  });

  it('无法处理的内容 · 乱码与英西以外的语言；其他供应商来信（原型没画，协调者定的写法）', () => {
    expect(textsOf(render(unprocessable('garbled')))).toEqual([
      '无法处理的内容 · 已转人工',
      '正文无法识别（疑似乱码）· 不起草',
    ]);
    expect(textsOf(render(unprocessable('unsupported_language', 'fr')))).toEqual([
      '无法处理的内容 · 已转人工',
      '来信为法语，只支持英语与西班牙语 · 不起草',
    ]);
    expect(
      textsOf(render({ reason: 'other_supplier', sender: 'Parts Supply', at: null, signals: [] })),
    ).toEqual(['其他供应商来信 · Parts Supply', '已登记其他供应商的邮件，由人工处理']);
  });

  it('风险信号（第 16 张）：原文片段里命中的词加粗，重复联系次数写进「另：」', () => {
    const html = renderToStaticMarkup(
      <HandoffBanner
        handoff={{
          reason: 'risk_signal',
          sender: 'Mateo Rivas',
          at: '2026-09-10T03:15:00.000Z',
          signals: [
            {
              code: 'platform_risk',
              excerpt: '…dejar una reseña negativa',
              highlight: [1, 26],
              source: 'both',
              topic: '差评威胁',
            },
          ],
        }}
        repeatContactCount={1}
      />,
    );
    expect(html).toContain('data-tone="danger"');
    expect(html).toContain('命中风险信号：平台风险 · 差评威胁 · 已转人工');
    expect(html).toContain(
      '原文「…<b class="font-bold">dejar una reseña negativa</b>」· 关键词规则与模型 · 09-10 11:15；另：重复联系 1 次',
    );
  });

  it('没有转人工、或原因没有横幅（AI 已分诊的过渡原因：原因写在 AI 分析卡，第 18 张）：不渲染', () => {
    expect(render(null)).toBe('');
    expect(render({ reason: 'triage_result', sender: 'Mateo Rivas', at: null, signals: [] })).toBe(
      '',
    );
    expect(
      render({ reason: 'customer_request', sender: 'Mateo Rivas', at: null, signals: [] }),
    ).toBe('');
  });
});
