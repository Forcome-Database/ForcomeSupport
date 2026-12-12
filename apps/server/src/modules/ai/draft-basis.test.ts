import { describe, expect, it } from 'vitest';
import { locateSentence, segmentSentences, verifyBasis, type BasisInput } from './draft-basis';
import { extractValues, sameAmount, sameDate } from './draft-values';
import type { FactEntry } from './draft-facts';

/*
 * 依据由代码核对（规格 4.3、4.2 左列「依据标注指向的事实与条目存在」；合并期待办 21）：标注的编号必须在事实段与知识段里，
 * 正文里的金额、日期、订单号、运单号由代码取出、与所标依据的值比对（币种与日期写法先规范化），编造的编号、值对不上、
 * 有可比对的值却没标依据，各是「事实有来源」的一条硬伤；依据的句子范围由代码在最终正文里定位，不用模型给的偏移。
 */

const order: FactEntry = {
  id: 'F1',
  source: 'order',
  objectId: '#1063',
  at: '2026-08-05T15:00:00.000Z',
  chip: '订单 #1063 · 平台镜像 10:12',
  text: '订单 #1063：2026-08-05 下单，金额 54.99 USD',
  supplementary: false,
  values: {
    orderNumbers: ['#1063'],
    trackingNumbers: [],
    amounts: [54.99],
    dates: [{ year: 2026, month: 8, day: 5 }],
  },
};
const tracking: FactEntry = {
  id: 'F2',
  source: 'tracking',
  objectId: '1Z999AA10123456784',
  at: '2026-09-05T14:00:00.000Z',
  chip: '物流 · UPS 09-05 起无扫描',
  text: '物流 1Z999AA10123456784（UPS）：最后一条轨迹 2026-09-05',
  supplementary: false,
  values: {
    orderNumbers: [],
    trackingNumbers: ['1Z999AA10123456784'],
    amounts: [],
    dates: [{ year: 2026, month: 9, day: 5 }],
  },
};

function input(body: string, annotations: BasisInput['annotations']): BasisInput {
  return {
    body,
    language: 'en',
    site: 'US',
    annotations,
    facts: [order, tracking],
    knowledge: [
      { key: 'K7f1c@2', body: 'Refunds are issued within 5 business days. Restocking fee $10.' },
    ],
    lineIds: ['L1'],
    letterText: 'Hi, I ordered on Aug 5 and paid $54.99. Where is my package?',
  };
}

describe('取值与规范化（draft-values）', () => {
  it('金额：$、US$、MX$、币种在后、西班牙语小数逗号都规范成数', () => {
    const values = extractValues(
      'Total $54.99, refund US$20 and MX$889.00 or 1.234,50 MXN; 54,99 dólares',
      'US',
    );
    expect(values.amounts).toEqual([54.99, 20, 889, 1234.5, 54.99]);
    expect(sameAmount(54.99, 54.990001)).toBe(true);
  });

  it('日期：ISO、英文月名、西班牙语月名、按站点读数字日期（美国月/日，墨西哥日/月）', () => {
    expect(extractValues('on 2026-09-05 and September 5th, 2026 or Sep 5', 'US').dates).toEqual([
      { year: 2026, month: 9, day: 5 },
      { year: 2026, month: 9, day: 5 },
      { year: null, month: 9, day: 5 },
    ]);
    expect(extractValues('el 5 de septiembre y el 05/09', 'MX').dates).toEqual([
      { year: null, month: 9, day: 5 },
      { year: null, month: 9, day: 5 },
    ]);
    expect(extractValues('by 09/05', 'US').dates).toEqual([{ year: null, month: 9, day: 5 }]);
    expect(sameDate({ year: null, month: 9, day: 5 }, { year: 2026, month: 9, day: 5 })).toBe(true);
    expect(sameDate({ year: 2025, month: 9, day: 5 }, { year: 2026, month: 9, day: 5 })).toBe(
      false,
    );
  });

  it('订单号与运单号先取出，里面的数字不再当金额或日期', () => {
    const values = extractValues(
      'Order #1063 shipped with UPS 1Z999AA10123456784 and YT2625100012340921.',
      'US',
    );
    expect(values.orderNumbers).toEqual(['#1063']);
    expect(values.trackingNumbers).toEqual(['1Z999AA10123456784', 'YT2625100012340921']);
    expect(values.amounts).toEqual([]);
    expect(values.dates).toEqual([]);
  });
});

describe('句子切分与定位', () => {
  it('按句切、带下标；模型引的句子按空白规范化后在最终正文里定位', () => {
    const body = 'Hi Olivia,\n\nYour order #1063 was placed on August 5.  We will check it.';
    const sentences = segmentSentences(body, 'en');
    expect(sentences.map((s) => body.slice(s.start, s.end))).toEqual([
      'Hi Olivia,',
      'Your order #1063 was placed on August 5.',
      'We will check it.',
    ]);
    const range = locateSentence(body, sentences, 'Your order #1063 was placed   on August 5.');
    expect(range && body.slice(range.start, range.end)).toBe(
      'Your order #1063 was placed on August 5.',
    );
    expect(locateSentence(body, sentences, 'A sentence that is not in the reply.')).toBeNull();
  });
});

describe('依据核对（verifyBasis）', () => {
  const body =
    'Your order #1063 was placed on August 5 for $54.99. The UPS package 1Z999AA10123456784 has had no scan since September 5. Refunds are issued within 5 business days. We will ask UPS to trace it.';

  const good: BasisInput['annotations'] = [
    { text: 'Your order #1063 was placed on August 5 for $54.99.', basis: ['F1'], actions: [] },
    {
      text: 'The UPS package 1Z999AA10123456784 has had no scan since September 5.',
      basis: ['F2'],
      actions: [],
    },
    { text: 'Refunds are issued within 5 business days.', basis: ['K7f1c@2'], actions: [] },
    { text: 'We will ask UPS to trace it.', basis: [], actions: ['L1'] },
  ];

  it('标注齐全、值对得上：没有硬伤，依据与动作声明的范围由代码在正文里定位', () => {
    const result = verifyBasis(input(body, good));
    expect(result.faults).toEqual([]);
    expect(result.basis.map((b) => [body.slice(b.start, b.end), b.refs])).toEqual([
      ['Your order #1063 was placed on August 5 for $54.99.', ['F1']],
      ['The UPS package 1Z999AA10123456784 has had no scan since September 5.', ['F2']],
      ['Refunds are issued within 5 business days.', ['K7f1c@2']],
    ]);
    expect(result.claims.get('L1')?.map((r) => body.slice(r.start, r.end))).toEqual([
      'We will ask UPS to trace it.',
    ]);
    expect(result.unsupported).toEqual([]);
  });

  it('编造的事实编号：一条硬伤', () => {
    const annotations = good.map((a, i) => (i === 0 ? { ...a, basis: ['F9'] } : a));
    const result = verifyBasis(input(body, annotations));
    expect(result.faults).toEqual([
      {
        excerpt: 'Your order #1063 was placed on August 5 for $54.99.',
        reason: '标注的依据 F9 不在给出的事实与知识里',
      },
    ]);
  });

  it('金额与所标事实不一致：一条硬伤', () => {
    const wrong = body.replace('$54.99', '$64.99');
    const annotations = good.map((a, i) =>
      i === 0 ? { ...a, text: a.text.replace('$54.99', '$64.99') } : a,
    );
    const result = verifyBasis(input(wrong, annotations));
    expect(result.faults).toEqual([
      {
        excerpt: 'Your order #1063 was placed on August 5 for $64.99.',
        reason: '金额 $64.99 与依据 F1 不一致',
      },
    ]);
  });

  it('删掉标注（有可比对的值却没标依据）：一条硬伤，那句记「无依据」', () => {
    const annotations = good.filter((_, i) => i !== 1);
    const result = verifyBasis(input(body, annotations));
    expect(result.faults).toEqual([
      {
        excerpt: 'The UPS package 1Z999AA10123456784 has had no scan since September 5.',
        reason: '有运单号、日期却没有标依据',
      },
    ]);
    expect(result.unsupported.map((u) => body.slice(u.start, u.end))).toEqual([
      'The UPS package 1Z999AA10123456784 has had no scan since September 5.',
    ]);
  });

  it('动作声明指向不存在的动作行：一条硬伤', () => {
    const annotations = good.map((a, i) => (i === 3 ? { ...a, actions: ['L4'] } : a));
    const result = verifyBasis(input(body, annotations));
    expect(result.faults).toEqual([
      { excerpt: 'We will ask UPS to trace it.', reason: '动作声明指向的动作行 L4 不存在' },
    ]);
  });

  it('引用客户来信里说的日期与金额不用标依据；来信里的订单号不算（R-ST-07：订单号只认事实段的）', () => {
    const echo = 'You mentioned you paid $54.99 on Aug 5. You also mentioned order #2001.';
    const result = verifyBasis({
      ...input(echo, []),
      letterText: 'I paid $54.99 on Aug 5. My other order is #2001.',
    });
    expect(result.faults).toEqual([
      { excerpt: 'You also mentioned order #2001.', reason: '有订单号却没有标依据' },
    ]);
  });

  it('引用知识的句子：金额要在条目正文里', () => {
    const text = 'A restocking fee of $15 applies.';
    const result = verifyBasis(input(text, [{ text, basis: ['K7f1c@2'], actions: [] }]));
    expect(result.faults).toEqual([{ excerpt: text, reason: '金额 $15 与依据 K7f1c@2 不一致' }]);
  });

  it('模型引的句子不在最终正文里（改写后删了）：那条标注不算', () => {
    const result = verifyBasis(
      input('We will ask UPS to trace it.', [
        { text: 'Your order #1063 was placed on August 5 for $54.99.', basis: ['F1'], actions: [] },
        { text: 'We will ask UPS to trace it.', basis: [], actions: ['L1'] },
      ]),
    );
    expect(result.faults).toEqual([]);
    expect(result.basis).toEqual([]);
  });
});
