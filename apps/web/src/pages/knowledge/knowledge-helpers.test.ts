import { describe, expect, it } from 'vitest';
import { renewDefault } from './entry-actions';
import { numberedItems } from './entry-preview';
import {
  entriesFilterOf,
  hasEntryFilters,
  knowledgeSearchSchema,
  tabOf,
  withFilter,
  withoutFilters,
} from './knowledge-search';
import { reviewDraftDefaults, sentencesOf } from './review-tab';

/* P16 的纯函数：地址栏条件、续期默认日、正文分条、「现有 vs 建议」的切句（合并期待办 20） */

const STORE = '0b6f8a52-5c1e-4c55-9d4f-6f0a3c1b2d11';
const REVIEW = '7d1b9c2e-3f4a-4b5c-8d6e-9f0a1b2c3d4e';

describe('地址栏条件（knowledge-search）', () => {
  it('写对的留下，写错的丢掉；页码从地址里的字符串转成数', () => {
    expect(
      knowledgeSearchSchema.parse({
        tab: 'gaps',
        layer: 'policy',
        q: '  电池  ',
        store: STORE,
        language: 'es',
        channel: 'amazon',
        intents: ['order_status'],
        state: 'expiring',
        page: '3',
        review: REVIEW,
      }),
    ).toEqual({
      tab: 'gaps',
      layer: 'policy',
      q: '电池',
      store: STORE,
      language: 'es',
      channel: 'amazon',
      intents: ['order_status'],
      state: 'expiring',
      page: 3,
      review: REVIEW,
    });
    expect(
      knowledgeSearchSchema.parse({
        tab: 'entries',
        layer: 'nope',
        q: '   ',
        store: 'x',
        intents: [],
        page: '1',
        review: 'x',
      }),
    ).toEqual({});
  });

  it('页签默认「条目」；通知落点（?entry=…、?tab=review、?tab=gaps）读得出来', () => {
    expect(tabOf({})).toBe('entries');
    expect(tabOf(knowledgeSearchSchema.parse({ tab: 'review' }))).toBe('review');
    expect(knowledgeSearchSchema.parse({ entry: 'e-1' })).toEqual({ entry: 'e-1' });
  });

  it('条目表的查询条件：单选转成数组交给接口', () => {
    expect(
      entriesFilterOf({ layer: 'faq', store: STORE, language: 'en', state: 'expired', page: 2 }),
    ).toEqual({
      layer: 'faq',
      q: undefined,
      stores: [STORE],
      languages: ['en'],
      channels: undefined,
      intents: undefined,
      states: ['expired'],
      page: 2,
    });
  });

  it('换筛选回到第 1 页、取消选中；清除筛选只留页签与分类', () => {
    const search = { tab: undefined, layer: 'faq' as const, q: '电池', page: 3, entry: 'e-1' };
    expect(withFilter(search, { language: 'es' })).toEqual({
      layer: 'faq',
      q: '电池',
      language: 'es',
      tab: undefined,
      page: undefined,
      entry: undefined,
    });
    expect(hasEntryFilters(search)).toBe(true);
    expect(withoutFilters(search)).toEqual({ tab: undefined, layer: 'faq' });
    expect(hasEntryFilters(withoutFilters(search))).toBe(false);
  });
});

describe('续期的默认到期日（renewDefault）', () => {
  it('原到期日还没到：从原到期日起 1 年', () => {
    expect(renewDefault('2026-12-15', '2026-12-11')).toBe('2027-12-15');
  });
  it('已过期或长期有效：从今天起 1 年', () => {
    expect(renewDefault('2026-09-15', '2026-12-11')).toBe('2027-12-11');
    expect(renewDefault(null, '2026-12-11')).toBe('2027-12-11');
  });
  it('2-29 落到下一年的 2-28', () => {
    expect(renewDefault('2028-02-29', '2027-12-11')).toBe('2029-02-28');
  });
});

describe('正文分条（numberedItems）', () => {
  it('每行都是「1. …」的拆成条', () => {
    expect(numberedItems('1. 先换插座\n2、查保险丝\n\n3) 换线测试')).toEqual([
      '先换插座',
      '查保险丝',
      '换线测试',
    ]);
  });
  it('多行没写编号的一行一条（原型「物流停滞或超预计送达处理流程」的正文摘要）', () => {
    expect(
      numberedItems(
        '轨迹停滞满 5 天，视为物流异常。\n先向承运商发起查件。\n1. 补发，报备快递费用。',
      ),
    ).toEqual(['轨迹停滞满 5 天，视为物流异常。', '先向承运商发起查件。', '补发，报备快递费用。']);
  });
  it('只有一行且不是「1. …」的整段照写（null）', () => {
    expect(numberedItems('线长 5 米，适用 12V 点烟器插座。')).toBeNull();
    expect(numberedItems('1. 先换插座')).toEqual(['先换插座']);
    expect(numberedItems('')).toBeNull();
  });
});

describe('「现有 vs 建议」的切句（sentencesOf）', () => {
  it('中文句末标点与换行切开，标点留在句子里', () => {
    expect(sentencesOf('先换插座。再查保险丝；仍不充电\n换线。')).toEqual([
      '先换插座。',
      '再查保险丝；',
      '仍不充电\n',
      '换线。',
    ]);
  });
  it('英文句点后面跟空白或结尾才切；小数、版本号不切', () => {
    expect(sentencesOf('Use a 1.5 m cable. It fits v2.3 sockets.')).toEqual([
      'Use a 1.5 m cable.',
      ' It fits v2.3 sockets.',
    ]);
  });
  it('切开再拼回去与原文一样', () => {
    const text =
      '锂电池随机寄往墨西哥只能走陆运或海运，不能空运；补发电池预计 10–15 个工作日送达。';
    expect(sentencesOf(text).join('')).toBe(text);
  });
});

describe('审核面板的初值（reviewDraftDefaults，K12 ①）', () => {
  const faq = {
    layer: 'faq' as const,
    title: '充电线插上没反应怎么办？',
    body: '先换一个 12V 插座。',
    storeIds: [],
    languages: ['en' as const, 'es' as const],
    channels: [],
    intents: ['product_issue' as const],
    ownerId: null,
    validUntil: null,
  };
  const owners = [{ id: 'zhaoqian' }, { id: 'zhoumin' }];

  it('新的候选没定负责人与有效期：负责人填审核人自己，有效期今天起 1 年', () => {
    expect(
      reviewDraftDefaults(faq, {
        existing: false,
        today: '2026-12-11',
        memberId: 'zhaoqian',
        owners,
      }),
    ).toEqual({ ...faq, ownerId: 'zhaoqian', validUntil: '2027-12-11' });
  });
  it('审核人不在可选负责人里时负责人留空；已经定了的不改', () => {
    expect(
      reviewDraftDefaults(
        { ...faq, ownerId: 'zhoumin', validUntil: '2027-03-31' },
        { existing: false, today: '2026-12-11', memberId: 'zhaoqian', owners },
      ),
    ).toEqual({ ...faq, ownerId: 'zhoumin', validUntil: '2027-03-31' });
    expect(
      reviewDraftDefaults(faq, { existing: false, today: '2026-12-11', memberId: 'liting', owners })
        .ownerId,
    ).toBeNull();
  });
  it('改已有条目的（建议修改）：长期有效的照旧是长期', () => {
    expect(
      reviewDraftDefaults(
        { ...faq, ownerId: 'zhaoqian' },
        { existing: true, today: '2026-12-11', memberId: 'zhaoqian', owners },
      ).validUntil,
    ).toBeNull();
  });
});
