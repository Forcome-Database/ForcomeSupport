import { describe, expect, it } from 'vitest';
import { supplementItems } from './draft-compute';
import type { DraftOutput, DraftVersionOutput } from './prompts/draft';

/*
 * ③f 补查只查 ③e 新列出的（规格 4.1 ③f、N-S5；合并期待办 21）：supplementItems 决定第二段计算前要不要、查哪几条；每封最多一次由
 * 计算 ② 保证（补查后的那次计算不再判补查，见 ai-draft.int.test.ts「补查」）。来信是示例店铺的合成数据。
 */

const LETTER =
  'Hi, I placed order #1063 last week with olivia.turner@buyer.example and also order 113-4567890-1234567. Nothing arrived.';

function version(missingFacts: DraftVersionOutput['missingFacts']): DraftVersionOutput {
  return {
    scheme: '先问订单号',
    replyType: 'request_info',
    commitment: false,
    body: 'Hi Olivia, could you share the order number?',
    sentences: [],
    actions: [],
    missingFacts,
  };
}

function output(...versions: DraftVersionOutput[]): DraftOutput {
  return {
    versions,
    singleReason: versions.length === 1 ? '只有一种答法' : null,
    uncertainty: null,
  };
}

const NO_ORDER = {
  needs: ['order', 'tracking'] as const,
  order: { ok: false, reason: 'order_unlinked' } as const,
  lookups: { requested: [], queried: [], rejected: [] },
};

describe('补查只查 ③e 新列出的（supplementItems）', () => {
  it('新列出的订单号与下单邮箱都在来信里：要补查，各版重复的只算一条', () => {
    const items = supplementItems(
      output(
        version([{ type: 'order_number', excerpt: '#1063' }]),
        version([
          { type: 'order_number', excerpt: '#1063' },
          { type: 'order_email', excerpt: 'olivia.turner@buyer.example' },
        ]),
      ),
      { missingFacts: [] },
      NO_ORDER,
      LETTER,
    );
    expect(items).toEqual([
      { type: 'order_number', excerpt: '#1063' },
      { type: 'order_email', excerpt: 'olivia.turner@buyer.example' },
    ]);
  });

  it('③a 已列过、预取已查过的不再列（只查新列出的）', () => {
    const items = supplementItems(
      output(
        version([
          { type: 'order_number', excerpt: '#1063' },
          { type: 'order_number', excerpt: '113-4567890-1234567' },
        ]),
      ),
      { missingFacts: [{ type: 'order_number', excerpt: '#1063' }] },
      {
        ...NO_ORDER,
        lookups: {
          requested: [{ type: 'order_number', excerpt: '113-4567890-1234567', stage: 'prefetch' }],
          queried: [],
          rejected: [],
        },
      },
      LETTER,
    );
    expect(items).toEqual([]);
  });

  it('原文片段不在来信里的（模型编的）、不能查的类型（运单号、配件 SKU）不查', () => {
    const items = supplementItems(
      output(
        version([
          { type: 'order_number', excerpt: '#2001' },
          { type: 'tracking_number', excerpt: '1Z4R28830358229017' },
          { type: 'part_sku', excerpt: 'FC-ARM-02' },
        ]),
      ),
      { missingFacts: [] },
      NO_ORDER,
      LETTER,
    );
    expect(items).toEqual([]);
  });

  it('已取到订单、或意图不要订单与物流：不补查', () => {
    const draft = output(version([{ type: 'order_number', excerpt: '#1063' }]));
    expect(
      supplementItems(draft, { missingFacts: [] }, { ...NO_ORDER, order: { ok: true } }, LETTER),
    ).toEqual([]);
    expect(
      supplementItems(draft, { missingFacts: [] }, { ...NO_ORDER, needs: ['knowledge'] }, LETTER),
    ).toEqual([]);
  });
});
