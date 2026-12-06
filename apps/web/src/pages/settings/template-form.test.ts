import type { StoreOption, Template } from '@forcome/contracts';
import { describe, expect, it } from 'vitest';
import {
  changedTemplateFields,
  emptyTemplateForm,
  insertAtCursor,
  plainTextOnly,
  storeChoicesFor,
  storeIdsAfterPlatform,
  templateBodyMarks,
  templateFieldOf,
  templateFormOf,
  templateInputOf,
  templateLinkText,
  templatesForStore,
} from './template-form';

/* K24 模板抽屉的表单换算、插入变量与链接、冲突字段、P18 点进来的店铺筛选（合并期待办 12） */

const COM = '00000000-0000-4000-8000-000000000001';
const MX = '00000000-0000-4000-8000-000000000002';
const AMZ = '00000000-0000-4000-8000-000000000003';

const STORES: StoreOption[] = [
  { id: COM, name: 'forcome.com', platform: 'shopify', sites: ['US'], defaultSite: 'US' },
  { id: MX, name: 'forcome.mx', platform: 'shopify', sites: ['MX'], defaultSite: 'MX' },
  { id: AMZ, name: 'Forcome Direct', platform: 'amazon', sites: ['US'], defaultSite: 'US' },
];

const TEMPLATE: Template = {
  id: '00000000-0000-4000-8000-0000000000aa',
  name: '进展回复 · 英语',
  purpose: 'progress',
  language: 'en',
  scope: { platform: null, storeIds: [] },
  body: 'Hi {客户名}, we are checking order {订单号}.',
  version: 3,
  updatedAt: '2026-09-02T02:00:00.000Z',
  updatedBy: null,
};

describe('表单与接口的换算', () => {
  it('新建的默认值：进展回复、英语、全部渠道、全部店铺', () => {
    expect(templateInputOf(emptyTemplateForm())).toEqual({
      name: '',
      purpose: 'progress',
      language: 'en',
      scope: { platform: null, storeIds: [] },
      body: '',
    });
  });

  it('编辑：渠道「全部」对应平台 null，来回换算不变', () => {
    const form = templateFormOf({ ...TEMPLATE, scope: { platform: 'shopify', storeIds: [MX] } });
    expect(form.platform).toBe('shopify');
    expect(templateInputOf(form).scope).toEqual({ platform: 'shopify', storeIds: [MX] });
    expect(templateFormOf(TEMPLATE).platform).toBe('all');
  });

  it('渠道含亚马逊（全部或亚马逊）时只允许纯文字', () => {
    expect(plainTextOnly('all')).toBe(true);
    expect(plainTextOnly('amazon')).toBe(true);
    expect(plainTextOnly('shopify')).toBe(false);
  });

  it('适用店铺：渠道限定平台时只列该平台的店铺，改渠道去掉不属于它的', () => {
    expect(storeChoicesFor(STORES, 'shopify').map((s) => s.id)).toEqual([COM, MX]);
    expect(storeChoicesFor(STORES, 'all')).toHaveLength(3);
    expect(storeIdsAfterPlatform([COM, AMZ], 'shopify', STORES)).toEqual([COM]);
    expect(storeIdsAfterPlatform([COM, AMZ], 'all', STORES)).toEqual([COM, AMZ]);
  });

  it('接口的字段错误落到表单字段上', () => {
    expect(templateFieldOf('name')).toBe('name');
    expect(templateFieldOf('body')).toBe('body');
    expect(templateFieldOf('scope.platform')).toBe('platform');
    expect(templateFieldOf('scope.storeIds.0')).toBe('storeIds');
    expect(templateFieldOf('version')).toBeNull();
  });
});

describe('插入变量与链接', () => {
  it('插在光标处，替换选中的文字；没有光标时接在末尾', () => {
    expect(insertAtCursor('Hi , thanks', { start: 3, end: 3 }, '{客户名}')).toEqual({
      text: 'Hi {客户名}, thanks',
      caret: 8,
    });
    expect(insertAtCursor('Hi NAME', { start: 3, end: 7 }, '{客户名}').text).toBe('Hi {客户名}');
    expect(insertAtCursor('Hi', null, ' {店铺名}')).toEqual({ text: 'Hi {店铺名}', caret: 8 });
  });

  it('链接在模板正文里的写法：有显示文字写「文字 (网址)」', () => {
    const url = 'https://forcome.com/support/v2-filter';
    expect(templateLinkText({ url, text: 'V2 filter care guide' })).toBe(
      `V2 filter care guide (${url})`,
    );
    expect(templateLinkText({ url, text: '' })).toBe(url);
  });
});

describe('正文里的标注（K24：变量浅主色，报错片段红色波浪线）', () => {
  const body =
    'Hi {客户名}, we are checking order {订单号} and will update you by Friday. Thanks, {客户名}';

  it('每个变量每次出现都标出，按位置排', () => {
    expect(templateBodyMarks(body, undefined)).toEqual([
      { start: 3, end: 8, tone: 'variable' },
      { start: 32, end: 37, tone: 'variable' },
      { start: 77, end: 82, tone: 'variable' },
    ]);
  });

  it('保存被拒时标出报错里「」引着的片段（第一次出现处）', () => {
    const marks = templateBodyMarks(body, '进展回复不得含具体时刻：「by Friday」');
    expect(marks).toContainEqual({ start: 58, end: 67, tone: 'error' });
    expect(body.slice(58, 67)).toBe('by Friday');
    expect(marks.map((mark) => mark.start)).toEqual([3, 32, 58, 77]);
  });

  it('报错没有引着的片段、片段不在正文里、与变量重叠时不标', () => {
    expect(templateBodyMarks(body, '请填写正文')).toHaveLength(3);
    expect(templateBodyMarks(body, '进展回复不得含金额：「$20」')).toHaveLength(3);
    expect(templateBodyMarks(body, '进展回复不得含承诺：「{客户名}」')).toHaveLength(3);
  });
});

describe('编辑冲突与店铺筛选', () => {
  it('对方改了哪些项写字段名；适用店铺只比集合', () => {
    const latest: Template = {
      ...TEMPLATE,
      body: 'Hi {客户名}.',
      scope: { platform: null, storeIds: [MX, COM] },
    };
    expect(changedTemplateFields(TEMPLATE, latest)).toEqual(['适用店铺', '正文']);
    expect(
      changedTemplateFields(
        { ...TEMPLATE, scope: { platform: null, storeIds: [COM, MX] } },
        { ...TEMPLATE, scope: { platform: null, storeIds: [MX, COM] } },
      ),
    ).toEqual([]);
  });

  it('P18「模板 N」点进来：只列适用店铺里有这个店铺的模板', () => {
    const mx: Template = { ...TEMPLATE, id: 'mx', scope: { platform: null, storeIds: [COM, MX] } };
    expect(templatesForStore([TEMPLATE, mx], MX)).toEqual([mx]);
    expect(templatesForStore([TEMPLATE, mx], undefined)).toHaveLength(2);
  });
});
