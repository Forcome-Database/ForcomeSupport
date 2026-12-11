import { withSignature } from '@forcome/contracts';
import { getDemoFixture } from '@forcome/fixtures';
import { describe, expect, it } from 'vitest';
import {
  checkChannelContent,
  checkInternal,
  checkLanguage,
  detectLanguage,
  NO_INSERTS,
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

  it('亚马逊：链接与站外联系方式不通过；邮件渠道白名单内的链接、表情不拦', () => {
    const body =
      'See www.forcome.com/support for the guide. Or email help@forcome.com. WhatsApp works too.';
    const findings = checkChannelContent(body, AMAZON);
    expect(findings.map((f) => f.reason)).toEqual([
      '亚马逊买家消息不能有链接（www.forcome.com/support）',
      '亚马逊买家消息不能留站外联系方式（邮箱）',
      '亚马逊买家消息不能留站外联系方式（WhatsApp）',
    ]);
    expect(checkChannelContent(body, EMAIL, { ...NO_INSERTS, whitelist: WHITELIST })).toEqual([]);
    expect(checkChannelContent('Thanks :) 😊', EMAIL)).toEqual([]);
  });
});

/*
 * 插入的图片与链接（合并期待办 12；PRD 7.10 R-CC、E-22、AC-AI-06、AC-AI-07）：亚马逊站内信不支持图片和链接；邮件渠道图片只来自
 * 素材库、链接只在白名单（插入的与正文里写的都查）
 */
const WHITELIST = ['forcome.com', 'forcome.mx', 'youtube.com', 'ups.com', 'yuntrack.com'];
const FILTER_IMAGE = { title: '拆下并清洗 HEPA 滤芯' };
const GUIDE = { url: 'https://forcome.com/support/v2-filter', text: 'V2 filter care guide' };

describe('插入的图片与链接（E-22）', () => {
  it('亚马逊：插入了图片或链接就不通过（AC-AI-06）', () => {
    expect(
      checkChannelContent('Hi James, please see below.', AMAZON, {
        images: [FILTER_IMAGE],
        unknownImages: 0,
        imageBytes: 0,
        links: [GUIDE],
        whitelist: WHITELIST,
      }),
    ).toEqual([
      { excerpt: '[图：拆下并清洗 HEPA 滤芯]', reason: '亚马逊站内信不支持图片和链接' },
      { excerpt: 'forcome.com/support/v2-filter', reason: '亚马逊站内信不支持图片和链接' },
    ]);
  });

  it('邮件：插入的链接不在白名单不通过（AC-AI-07）；子域名算在白名单里', () => {
    const inserts = {
      images: [FILTER_IMAGE],
      unknownImages: 0,
      imageBytes: 15 * 1024 * 1024,
      whitelist: WHITELIST,
    };
    expect(
      checkChannelContent('Hi Olivia,', EMAIL, {
        ...inserts,
        links: [GUIDE, { url: 'https://support.forcome.com/v2', text: '' }],
      }),
    ).toEqual([]);
    expect(
      checkChannelContent('Hi Olivia,', EMAIL, {
        ...inserts,
        links: [{ url: 'https://bit.ly/3xYz', text: 'guide' }],
      }),
    ).toEqual([
      {
        excerpt: 'bit.ly/3xYz',
        reason: '链接不在白名单：bit.ly。请从素材库选择或联系客服主管加白',
      },
    ]);
  });

  it('邮件：正文里写的链接（含裸域名）也要在白名单；邮箱地址里的域名不算链接', () => {
    const findings = checkChannelContent(
      'Hi Olivia, the guide is at https://bit.ly/3xYz. Tracking: ups.com/track. Write to help@example.org.',
      EMAIL,
      { ...NO_INSERTS, whitelist: WHITELIST },
    );
    expect(findings).toEqual([
      {
        excerpt: 'Hi Olivia, the guide is at https://bit.ly/3xYz.',
        reason: '链接不在白名单：bit.ly。请从素材库选择或联系客服主管加白',
      },
    ]);
  });

  it('图片不在素材库不通过（任何渠道）', () => {
    expect(
      checkChannelContent('Hi Olivia,', SHOPIFY_MX, { ...NO_INSERTS, unknownImages: 1 }),
    ).toEqual([
      {
        excerpt: '插入的图片',
        reason: '图片不在素材库：只能插入素材库图片；需要新图请联系知识库负责人上传',
      },
    ]);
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

describe('示例数据里我方的回复（design/spec/data.py 的 P1_REPLIES，回放进店铺邮箱「已发送」）', () => {
  const fixture = getDemoFixture();
  const CHANNEL = { 亚马逊: 'amazon', Shopify: 'shopify', 邮件: 'email' } as const;
  const replied = fixture.tickets.filter((ticket) => ticket.reply !== null);

  it('等客户的与因客户未回复关闭的都有回复正文', () => {
    expect(replied.map((ticket) => ticket.no)).toEqual(
      fixture.tickets
        .filter((ticket) => ticket.status === '等客户' || ticket.closeReason === '客户未回复')
        .map((ticket) => ticket.no),
    );
  });

  it.each(replied.map((ticket) => [ticket.no, ticket] as const))(
    '%s：接上店铺签名后过渠道内容能力，用客户的语言，只提自己的订单，亚马逊的不提评价',
    (_, ticket) => {
      const store = fixture.stores.find((s) => s.key === ticket.storeKey)!;
      const body = withSignature(ticket.reply!, store.signature);
      const channel = CHANNEL[ticket.channel];
      expect(checkChannelContent(body, { channel, site: ticket.site })).toEqual([]);
      expect(detectLanguage(ticket.reply!)).toBe(ticket.site === 'MX' ? 'es' : 'en');
      expect(orderNumbersIn(body).filter((n) => n !== ticket.order)).toEqual([]);
      if (channel === 'amazon') {
        expect(body).not.toMatch(/review|feedback|rating|star|reseña|opini[oó]n|calificaci[oó]n/i);
      }
      expect(body.endsWith(`\n\n${store.signature}`)).toBe(true);
    },
  );
});
