import { describe, expect, it } from 'vitest';
import {
  checkChannelContent,
  checkInternal,
  checkLanguage,
  detectLanguage,
  orderNumbersIn,
  sentenceAt,
} from './reply-rules';

/*
 * 回复检查的规则项（PRD 7.5 R-CK，AC-AI-20；合并期待办 10）：亚马逊手写回复含电话号码或表情（含颜文字）→ 渠道内容能力不通过，
 * 标出该句；语言一致；不泄露内部信息。
 */

const AMAZON = { channel: 'amazon', site: 'US' } as const;
const EMAIL = { channel: 'email', site: 'US' } as const;
const SHOPIFY_MX = { channel: 'shopify', site: 'MX' } as const;

describe('渠道内容能力（AC-AI-20）', () => {
  it('亚马逊：电话号码不通过，标出那句', () => {
    const body =
      'Hi James, sorry about the trouble. Please call our team at +1 415 555 2671 for help. Best regards.';
    expect(checkChannelContent(body, AMAZON)).toEqual([
      {
        excerpt: 'Please call our team at +1 415 555 2671 for help.',
        reason: expect.stringContaining('电话号码') as string,
      },
    ]);
  });

  it('所有渠道都不写电话号码（含承运商的）；墨西哥站按墨西哥号码认', () => {
    expect(checkChannelContent('You can call UPS at 1-800-742-5877.', EMAIL)).toHaveLength(1);
    expect(
      checkChannelContent('Puede llamar al 55 1234 5678 para más información.', SHOPIFY_MX),
    ).toHaveLength(1);
  });

  it('订单号、物流单号、日期、金额不当成电话', () => {
    const body =
      'Your order 114-1234567-1234567 (#1063, $54.99) shipped on 2026-09-11 with tracking 1Z999AA10123456784 and 9400111899223857268499.';
    expect(checkChannelContent(body, AMAZON)).toEqual([]);
  });

  it('亚马逊：表情符号与颜文字不通过（©®™ 不算）', () => {
    const emoji = checkChannelContent('Thanks for your patience 😊 We will ship today.', AMAZON);
    expect(emoji).toEqual([
      {
        excerpt: 'Thanks for your patience 😊 We will ship today.',
        reason: '亚马逊买家消息不能有表情符号',
      },
    ]);
    const kaomoji = checkChannelContent('Thank you so much :) See you soon.', AMAZON);
    expect(kaomoji).toEqual([
      { excerpt: 'Thank you so much :) See you soon.', reason: '亚马逊买家消息不能有颜文字（:)）' },
    ]);
    expect(checkChannelContent('Hope this helps ^_^', AMAZON)).toHaveLength(1);
    expect(
      checkChannelContent('Forcome® Vacuum V2™ is covered for 12 months (1).', AMAZON),
    ).toEqual([]);
  });

  it('亚马逊：链接与站外联系方式不通过；邮件渠道不拦（白名单随第 12 张）', () => {
    const body =
      'See www.forcome.com/support for the guide. Or email help@forcome.com. WhatsApp works too.';
    const findings = checkChannelContent(body, AMAZON);
    expect(findings.map((f) => f.reason)).toEqual([
      '亚马逊买家消息不能有链接（www.forcome.com/support）',
      '亚马逊买家消息不能留站外联系方式（邮箱）',
      '亚马逊买家消息不能留站外联系方式（WhatsApp）',
    ]);
    expect(checkChannelContent(body, EMAIL)).toEqual([]);
    expect(checkChannelContent('Thanks :) 😊', EMAIL)).toEqual([]);
  });
});

describe('语言一致', () => {
  const english =
    'Hi Olivia, thanks for the details. Please twist the dust cup off and clean the filter.';
  const spanish =
    'Hola Mateo, lamentamos mucho lo ocurrido. Le enviaremos una unidad nueva esta semana.';

  it('回复语言与客户来信一致通过，不一致标出第一句', () => {
    expect(checkLanguage(english, { language: 'en', letterText: null })).toEqual([]);
    expect(checkLanguage(spanish, { language: 'es', letterText: null })).toEqual([]);
    expect(checkLanguage(english, { language: 'es', letterText: null })).toEqual([
      {
        excerpt: 'Hi Olivia, thanks for the details.',
        reason: '回复是英语，客户来信是西班牙语：用客户的语言回复',
      },
    ]);
    expect(
      checkLanguage('您好，我们会尽快为您处理这个问题，请耐心等待几天，谢谢您的理解和支持。', {
        language: 'en',
        letterText: null,
      }),
    ).toHaveLength(1);
  });

  it('不知道客户语言时检测来信正文；短句、判不准的不拦', () => {
    expect(
      checkLanguage(english, {
        language: null,
        letterText: 'El aspirador dejó de funcionar en menos de un mes, quiero un reembolso.',
      }),
    ).toHaveLength(1);
    expect(checkLanguage('Thanks!', { language: 'es', letterText: null })).toEqual([]);
    expect(checkLanguage(english, { language: null, letterText: null })).toEqual([]);
    expect(checkLanguage(english, { language: 'en-US', letterText: null })).toEqual([]);
  });

  it('检测选型 eld：给出 ISO 639-1 代码', () => {
    expect(detectLanguage(english)).toBe('en');
    expect(detectLanguage(spanish)).toBe('es');
    expect(detectLanguage('Ok')).toBeNull();
  });
});

describe('不泄露内部信息', () => {
  it('生产厂的邮箱与域名、其他店铺的订单号、内部备注原句不通过', () => {
    const body =
      'We asked our factory (qa@fqd-factory.cn) to check. Your other order #2088 is fine. Replacement ships Friday.';
    const findings = checkInternal(body, {
      producers: [{ kind: 'domain', pattern: 'fqd-factory.cn' }],
      otherStoreOrders: new Set(['#2088']),
      internalNotes: ['FQD 说这批滤网有问题，先别承认是质量问题。Replacement ships Friday.'],
    });
    expect(findings.map((f) => [f.excerpt, f.reason])).toEqual([
      [
        'We asked our factory (qa@fqd-factory.cn) to check.',
        '出现了生产厂的邮箱或域名：生产厂不对客户露出',
      ],
      ['Your other order #2088 is fine.', '出现了其他店铺的订单号 #2088'],
      ['Replacement ships Friday.', '出现了内部备注的内容'],
    ]);
    expect(
      checkInternal('Your order #1063 is on the way.', {
        producers: [],
        otherStoreOrders: new Set(),
        internalNotes: [],
      }),
    ).toEqual([]);
  });

  it('正文里像订单号的写法', () => {
    expect(orderNumbersIn('Orders 114-1234567-1234567, #1063 and #1063; ref 12345.')).toEqual([
      '114-1234567-1234567',
      '#1063',
    ]);
  });
});

describe('标出的句子', () => {
  it('按句末标点与换行切', () => {
    const body = 'Hi James,\nThanks for waiting. Call 555 now! Bye.';
    const at = body.indexOf('555');
    expect(sentenceAt(body, at, at + 3)).toBe('Call 555 now!');
    expect(sentenceAt(body, 0, 2)).toBe('Hi James,');
  });
});
