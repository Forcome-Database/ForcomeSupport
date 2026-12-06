import { GLOBAL_CONFIG_SCOPE, type TemplateInput } from '@forcome/contracts';
import { describe, expect, it } from 'vitest';
import { fillTemplate, progressBodyError, templateInputErrors } from './template-rules';

/*
 * 模板保存时的检查（K24「保存时检查」、R-SL-05；合并期待办 12）
 */

const WHITELIST = ['forcome.com', 'forcome.mx', 'youtube.com', 'ups.com', 'yuntrack.com'];

const input = (overrides: Partial<TemplateInput> = {}): TemplateInput => ({
  name: '进展回复 · 英语',
  purpose: 'progress',
  language: 'en',
  scope: GLOBAL_CONFIG_SCOPE,
  body: "Hi {客户名}, thanks for your patience. We've received your message about order {订单号} and are working on it.",
  ...overrides,
});

describe('进展回复不得含承诺、金额与具体时刻（R-SL-05）', () => {
  it('K24 本例：正文含「by Friday」报具体时刻（原型原文）', () => {
    expect(
      templateInputErrors(
        input({
          body: 'Hi {客户名}, thanks for your patience. We are checking order {订单号} with the carrier and will update you by Friday.',
        }),
        WHITELIST,
      ),
    ).toEqual({ body: '进展回复不得含具体时刻：「by Friday」' });
  });

  it('具体时刻的其他写法（英语、西班牙语）', () => {
    expect(progressBodyError("We'll get back to you within 24 hours.")).toBe(
      '进展回复不得含具体时刻：「within 24 hours」',
    );
    expect(progressBodyError('You will hear from us tomorrow.')).toBe(
      '进展回复不得含具体时刻：「tomorrow」',
    );
    expect(progressBodyError('Le responderemos antes del viernes.')).toBe(
      '进展回复不得含具体时刻：「antes del viernes」',
    );
    expect(progressBodyError('It ships at 3 PM.')).toBe('进展回复不得含具体时刻：「3 PM」');
  });

  it('金额与承诺', () => {
    expect(progressBodyError('We will issue MX$889.00 back to you.')).toBe(
      '进展回复不得含金额：「MX$889.00」',
    );
    expect(progressBodyError("We'll refund your order once we hear back.")).toBe(
      "进展回复不得含承诺：「We'll refund」",
    );
    expect(progressBodyError('Le reembolsaremos el importe completo.')).toBe(
      '进展回复不得含承诺：「Le reembolsaremos」',
    );
  });

  it('示例数据的进展回复模板通过；通知不查这一条', () => {
    expect(templateInputErrors(input(), WHITELIST)).toEqual({});
    expect(
      templateInputErrors(
        input({ purpose: 'notice', body: 'Your replacement ships tomorrow by UPS.' }),
        WHITELIST,
      ),
    ).toEqual({});
  });
});

describe('其余校验', () => {
  it('名称与正文必填', () => {
    expect(templateInputErrors(input({ name: ' ', body: '' }), WHITELIST)).toEqual({
      name: '请填写名称',
      body: '请填写正文',
    });
  });

  it('只能用三个变量', () => {
    expect(templateInputErrors(input({ body: 'Hi {姓名}, thanks.' }), WHITELIST)).toEqual({
      body: '不认得的变量 {姓名}：只能用 {客户名}、{订单号}、{店铺名}',
    });
  });

  it('渠道含亚马逊（全部或亚马逊）时只允许纯文字；Shopify 的链接要在白名单', () => {
    const body = 'Hi {客户名}, see forcome.com/support for the guide.';
    expect(templateInputErrors(input({ purpose: 'notice', body }), WHITELIST)).toEqual({
      body: '渠道含亚马逊时只允许纯文字：「forcome.com/support」',
    });
    expect(
      templateInputErrors(
        input({ purpose: 'notice', body, scope: { platform: 'amazon', storeIds: [] } }),
        WHITELIST,
      ),
    ).toEqual({ body: '渠道含亚马逊时只允许纯文字：「forcome.com/support」' });
    const shopify = { platform: 'shopify' as const, storeIds: [] };
    expect(
      templateInputErrors(input({ purpose: 'notice', body, scope: shopify }), WHITELIST),
    ).toEqual({});
    expect(
      templateInputErrors(
        input({ purpose: 'notice', body: 'See https://bit.ly/x', scope: shopify }),
        WHITELIST,
      ),
    ).toEqual({ body: '链接不在白名单：bit.ly。请从素材库选择或联系客服主管加白' });
  });
});

describe('代入变量', () => {
  it('客户名、订单号、店铺名；没有订单号的留着变量', () => {
    const body = 'Hi {客户名}, order {订单号} from {店铺名}.';
    expect(
      fillTemplate(body, { customerName: 'Sarah', orderNumber: '#1063', storeName: 'forcome.com' }),
    ).toBe('Hi Sarah, order #1063 from forcome.com.');
    expect(fillTemplate(body, { customerName: 'Sarah', orderNumber: null, storeName: 'x' })).toBe(
      'Hi Sarah, order {订单号} from x.',
    );
  });
});
