import { describe, expect, it } from 'vitest';
import {
  callRecordFiltersOf,
  callRecordQueryOf,
  callRecordQuerySchema,
  callRecordsHref,
  callRecordsSearch,
  type CallRecordFilters,
} from './integration';

/*
 * K26 外部调用记录的地址（协调者 2026-12-05 定）：P18 异常卡、P26 外部调用卡、P25「查看调用记录」「查看失败记录」都进
 * /settings/health?calls=1&…，地址只由 callRecordsHref 生成、callRecordFiltersOf 解析回来，参数名同 callRecordQuerySchema。
 */

const STORE = '0190b7a2-3c4d-7e8f-9a0b-1c2d3e4f5a6b';
const FULL: CallRecordFilters = {
  systems: ['sp_api', 'amazon_sqs'],
  storeId: STORE,
  mailbox: 'support@forcome.com',
  uses: ['summarize', 'translate'],
  since: '2026-09-10T02:00:00.000Z',
  until: '2026-09-11T02:00:00.000Z',
  failedOnly: true,
};

const parse = (href: string) => callRecordFiltersOf(new URL(href, 'http://x').searchParams);

describe('callRecordsHref', () => {
  it('P25「查看失败记录」：带用途与只看失败', () => {
    expect(callRecordsHref({ uses: ['summarize'], failedOnly: true })).toBe(
      '/settings/health?calls=1&uses=summarize&failedOnly=true',
    );
  });

  it('P18 邮箱的异常卡（第 09 张）：带渠道与店铺邮箱', () => {
    expect(callRecordsHref({ systems: ['gmail'], mailbox: 'support@forcome.com' })).toBe(
      '/settings/health?calls=1&systems=gmail&mailbox=support%40forcome.com',
    );
  });

  it('「查看调用记录」不带预置筛选（K26 不设「系统」筛选，v2.52 D-42 ⑧）', () => {
    expect(callRecordsHref()).toBe('/settings/health?calls=1');
  });

  it('空的多选与 false 不写进地址', () => {
    expect(callRecordsHref({ systems: [], uses: [], failedOnly: false })).toBe(
      '/settings/health?calls=1',
    );
  });
});

describe('callRecordFiltersOf', () => {
  it('来回转换不丢字段（地址串）', () => {
    expect(parse(callRecordsHref(FULL))).toEqual(FULL);
    expect(parse(callRecordsHref({ uses: ['summarize'], failedOnly: true }))).toEqual({
      uses: ['summarize'],
      failedOnly: true,
    });
    expect(parse(callRecordsHref())).toEqual({});
  });

  it('来回转换不丢字段（路由解析过的 search 对象：calls 为数字、failedOnly 为布尔）', () => {
    expect(callRecordFiltersOf(callRecordsSearch(FULL))).toEqual(FULL);
  });

  it('没有 calls=1 为 null（不打开抽屉）', () => {
    expect(callRecordFiltersOf(new URLSearchParams('uses=summarize'))).toBeNull();
    expect(callRecordFiltersOf({ calls: 0 })).toBeNull();
  });

  it('写错的参数丢掉，其余照用', () => {
    expect(
      parse(
        '/settings/health?calls=1&systems=SP-API,shopify&uses=summarize,gpt&storeId=x&since=昨天&failedOnly=yes',
      ),
    ).toEqual({ systems: ['shopify'], uses: ['summarize'] });
  });
});

describe('callRecordQueryOf', () => {
  it('换成接口的查询参数，过得了 callRecordQuerySchema', () => {
    const query = callRecordQueryOf(FULL);
    expect(query).toEqual({
      systems: 'sp_api,amazon_sqs',
      storeId: STORE,
      mailbox: 'support@forcome.com',
      uses: 'summarize,translate',
      since: FULL.since,
      until: FULL.until,
      failedOnly: 'true',
    });
    expect(callRecordQuerySchema.parse(query)).toEqual(query);
  });
});
