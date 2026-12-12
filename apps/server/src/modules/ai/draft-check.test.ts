import { describe, expect, it } from 'vitest';
import {
  checksAllPassed,
  checkUsted,
  draftCheckOf,
  draftRuleFindings,
  type DraftRuleContext,
} from './draft-check';

/*
 * 流水线草稿的检查规则项（规格 4.1 ④、4.2 左列「回复检查规则项」，PRD R-CK、R-ST-07、E-23；合并期待办 21）：先跑规则项，再由 check 模型判三项；
 * 合成 5 项与 verdict 的也是纯函数。回复正文是示例店铺的合成数据。
 */

const STORE = 'store-direct';
const OTHER_STORE = 'store-auto';

function context(overrides: Partial<DraftRuleContext> = {}): DraftRuleContext {
  return {
    channel: 'email',
    site: 'US',
    storeId: STORE,
    language: 'en',
    letterText: 'Hi, my package has not arrived yet. Can you check what happened?',
    producers: [{ kind: 'domain', pattern: 'fqd-forcome.com' }],
    orderStores: new Map([
      ['113-4567890-1234567', [STORE]],
      ['111-2233445-5566778', [OTHER_STORE]],
      ['#1052', [OTHER_STORE, STORE]],
    ]),
    whitelist: ['forcome.com'],
    internalNotes: [],
    ...overrides,
  };
}

const items = (body: string, ctx: DraftRuleContext) =>
  Object.fromEntries(
    [...draftRuleFindings(body, ctx)].map(([item, findings]) => [
      item,
      findings.map((f) => f.reason),
    ]),
  );

describe('规则项：渠道内容能力（E-23）', () => {
  const PHONE = 'If you prefer, call us at +1 415 555 2671 and we will sort it out.';

  it('所有渠道都不写电话号码：邮件、Shopify、亚马逊各标一条', () => {
    for (const channel of ['email', 'shopify', 'amazon'] as const) {
      const found = items(PHONE, context({ channel }));
      expect(found.channel, channel).toEqual([
        '写了电话号码：所有渠道都不写电话号码，需要时写「请联系 UPS 客服」这类说法',
      ]);
    }
  });

  it('亚马逊不写表情与链接；邮件渠道表情可以写，链接只认白名单', () => {
    const body =
      'Thanks for your patience 😊 You can track it here: https://tracking.example.net/1Z4R28830358229017';
    expect(items(body, context({ channel: 'amazon', whitelist: [] })).channel).toEqual([
      '亚马逊买家消息不能有表情符号',
      '亚马逊买家消息不能有链接（https://tracking.example.net/1Z4R28830358229017）',
    ]);
    const email = items(body, context({ channel: 'email' })).channel;
    expect(email).toHaveLength(1);
    expect(email![0]).toContain('tracking.example.net');
  });

  it('什么都没写错：三项规则都没有标出的句子', () => {
    const found = items(
      'Hi Sarah, thanks for reaching out. We have asked UPS to trace the package.',
      context(),
    );
    expect(found).toEqual({ channel: [], language: [], internal: [] });
  });
});

describe('规则项：语言一致与西班牙语 usted（R-LG-02）', () => {
  it('西班牙语回复用了 tú 的说法：标出', () => {
    expect(checkUsted('Hola Lucía: te enviamos tu pedido ayer.', 'es')).toEqual([
      { excerpt: 'te、tu', reason: '西班牙语回复要用 usted 敬语，不用 tú 的说法' },
    ]);
  });

  it('usted 的说法、含 tu 字母的词（estudio、tuvo）不算；别的语言不判', () => {
    expect(
      checkUsted('Hola Lucía: le enviamos su pedido; el estudio tuvo un retraso.', 'es'),
    ).toEqual([]);
    expect(checkUsted('Thank you, te amo is not Spanish here.', 'en')).toEqual([]);
  });

  it('回复语言与来信不一致：语言一项标出', () => {
    const found = items(
      'Hola, lamentamos mucho las molestias. Estamos revisando el envío con la paquetería.',
      context({ language: 'en' }),
    );
    expect(found.language).toHaveLength(1);
  });
});

describe('规则项：不泄露内部信息（R-ST-07）', () => {
  it('写了生产厂的邮箱或域名：标出', () => {
    const found = items('Our factory team at qc@fqd-forcome.com is checking the unit.', context());
    expect(found.internal).toEqual(['出现了生产厂的邮箱或域名：生产厂不对客户露出']);
  });

  it('提到别的店铺的订单：标出；本店铺镜像里也有的订单名（Shopify 重号）不算', () => {
    const found = items(
      'Your order 111-2233445-5566778 and order #1052 are both on the way; order 113-4567890-1234567 shipped too.',
      context(),
    );
    expect(found.internal).toEqual(['出现了其他店铺的订单号 111-2233445-5566778']);
  });

  it('镜像里没有的订单号不算别的店铺的', () => {
    expect(items('Order 113-0000000-0000000 is on the way.', context()).internal).toEqual([]);
  });
});

describe('合成 5 项与 verdict（draftCheckOf）', () => {
  const clean = draftRuleFindings('Hi Sarah, we have asked UPS to trace the package.', context());

  it('都没有硬伤：5 项按 R-CK 的行序都通过', () => {
    const check = draftCheckOf({
      rules: clean,
      facts: [],
      model: { policy: [], facts: [] },
      rewrite: null,
    });
    expect(check.items.map((i) => [i.item, i.status])).toEqual([
      ['facts', 'passed'],
      ['policy', 'passed'],
      ['channel', 'passed'],
      ['language', 'passed'],
      ['internal', 'passed'],
    ]);
    expect(check.verdict).toBe('passed');
    expect(check.modelAvailable).toBe(true);
    expect(checksAllPassed(check)).toBe(true);
  });

  it('代码核对出的依据硬伤与模型判的未标注事实都归「事实有来源」：有一项 failed 即不通过', () => {
    const check = draftCheckOf({
      rules: clean,
      facts: [{ excerpt: 'Your refund of $64.99', reason: '金额与所标事实不一致' }],
      model: {
        policy: [{ excerpt: 'We will refund you twice', reason: '超出退款政策' }],
        facts: [],
      },
      rewrite: null,
    });
    expect(check.items.find((i) => i.item === 'facts')?.status).toBe('failed');
    expect(check.items.find((i) => i.item === 'policy')?.status).toBe('failed');
    expect(check.verdict).toBe('failed');
  });

  it('check 不可用：模型那两项记 unavailable、只跑规则项，verdict 仍按规则项与代码核对；不算「检查全部通过」', () => {
    const check = draftCheckOf({ rules: clean, facts: [], model: null, rewrite: null });
    expect(check.modelAvailable).toBe(false);
    expect(check.items.find((i) => i.item === 'facts')?.status).toBe('unavailable');
    expect(check.items.find((i) => i.item === 'policy')?.status).toBe('unavailable');
    expect(check.verdict).toBe('passed');
    expect(checksAllPassed(check)).toBe(false);

    const phone = draftRuleFindings('Call us at +1 415 555 2671.', context());
    expect(draftCheckOf({ rules: phone, facts: [], model: null, rewrite: null }).verdict).toBe(
      'failed',
    );
  });
});
