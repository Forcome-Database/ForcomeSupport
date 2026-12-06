import { describe, expect, it } from 'vitest';
import {
  adoptionOf,
  defaultReplyLanguage,
  hostAllowed,
  linkDisplay,
  linkInsertError,
  normalizeDomain,
  parseLinkUrl,
  scopePlatformLabel,
  scopeStoresLabel,
  whitelistDomainError,
} from './reply-assist';
import { replyContentSchema, withSignature } from './reply';

/*
 * 回复辅助的纯函数（合并期待办 12）：链接白名单与插入校验（E-22、I13、K16）、用中文写的采纳口径（R-LG-03）、回复语言默认值（R-LG-02）、
 * 签名的接法（R-ST-03）与适用范围的写法（R-ST-04、K24）
 */

const WHITELIST = ['forcome.com', 'forcome.mx', 'youtube.com', 'ups.com', 'yuntrack.com'];

describe('插入链接：只收白名单域名（E-22、AC-AI-07、I13）', () => {
  it('不在白名单的报错写明域名与出路（I13 原型原文）', () => {
    expect(linkInsertError('https://bit.ly/v2-filter', WHITELIST)).toBe(
      '链接不在白名单：bit.ly。请从素材库选择或联系客服主管加白',
    );
  });

  it('白名单域名与它的子域名都可插入；没写协议的补 https', () => {
    expect(linkInsertError('https://forcome.com/support/v2-filter', WHITELIST)).toBeNull();
    expect(linkInsertError('forcome.com/support/v2-filter', WHITELIST)).toBeNull();
    expect(linkInsertError('https://www.ups.com/track?num=1Z', WHITELIST)).toBeNull();
    expect(linkInsertError('https://help.forcome.mx/es', WHITELIST)).toBeNull();
    expect(parseLinkUrl('forcome.com/support')?.href).toBe('https://forcome.com/support');
  });

  it('只是后缀相同的域名不算（evilforcome.com 不归 forcome.com）', () => {
    expect(hostAllowed('evilforcome.com', WHITELIST)).toBe(false);
    expect(linkInsertError('https://evilforcome.com/x', WHITELIST)).toBe(
      '链接不在白名单：evilforcome.com。请从素材库选择或联系客服主管加白',
    );
  });

  it('写不成链接的（空、带空格、别的协议）报网址不完整', () => {
    for (const input of ['', 'forcome', 'not a url', 'javascript:alert(1)', 'mailto:a@b.com']) {
      expect(linkInsertError(input, WHITELIST)).toBe(
        '请填写完整网址，例如 https://forcome.com/support',
      );
    }
  });

  it('链接卡上去掉协议与末尾斜杠', () => {
    expect(linkDisplay('https://forcome.com/support/v2-filter')).toBe(
      'forcome.com/support/v2-filter',
    );
    expect(linkDisplay('https://ups.com/')).toBe('ups.com');
  });
});

describe('K16「添加域名」', () => {
  it('只收域名（K16 原型原文），规范成小写', () => {
    expect(whitelistDomainError('https://bit.ly', WHITELIST)).toBe('请只填域名，例如 forcome.com');
    expect(whitelistDomainError('forcome.com/support', WHITELIST)).toBe(
      '请只填域名，例如 forcome.com',
    );
    expect(whitelistDomainError('localhost', WHITELIST)).toBe('请只填域名，例如 forcome.com');
    expect(normalizeDomain(' Manuals.Forcome.COM ')).toBe('manuals.forcome.com');
  });

  it('重复的写明域名（K16 原型原文）', () => {
    expect(whitelistDomainError('UPS.com', WHITELIST)).toBe('ups.com 已在白名单里');
    expect(whitelistDomainError('fedex.com', WHITELIST)).toBeNull();
  });
});

describe('用中文写回复：采纳一律记「修改后」（R-LG-03、I32）', () => {
  it('用中文写或改过的，哪怕发出的外文与原草稿一字不差，也记修改后', () => {
    expect(
      adoptionOf({ draftBody: 'Hi Sarah,', sentBody: 'Hi Sarah,', writtenInChinese: true }),
    ).toBe('edited');
  });

  it('没用中文写的，以发出的外文与原草稿比较（只差空白算原样）', () => {
    expect(
      adoptionOf({
        draftBody: 'Hi Sarah,\r\nThanks.  ',
        sentBody: 'Hi Sarah,\nThanks.',
        writtenInChinese: false,
      }),
    ).toBe('as_is');
    expect(
      adoptionOf({ draftBody: 'Hi Sarah,', sentBody: 'Hi Sarah!', writtenInChinese: false }),
    ).toBe('edited');
  });
});

describe('回复语言默认等于来信语言（R-LG-02）', () => {
  it('来信是英语或西班牙语时取它（带地区的取主语言）', () => {
    expect(defaultReplyLanguage('es', 'US')).toBe('es');
    expect(defaultReplyLanguage('en-US', 'MX')).toBe('en');
    expect(defaultReplyLanguage('ES_mx', 'US')).toBe('es');
  });

  it('没有来信语言或英西以外的，按站点：墨西哥站西班牙语，其余英语', () => {
    expect(defaultReplyLanguage(null, 'MX')).toBe('es');
    expect(defaultReplyLanguage(null, 'CA')).toBe('en');
    expect(defaultReplyLanguage('zh', 'US')).toBe('en');
  });
});

describe('签名：正文之后空一行接店铺签名（R-ST-03）', () => {
  it('留空不接签名', () => {
    expect(withSignature('Hi Sarah,\nThanks.', null)).toBe('Hi Sarah,\nThanks.');
    expect(withSignature('Hi Sarah,\nThanks.', '  ')).toBe('Hi Sarah,\nThanks.');
  });

  it('正文末尾的空白去掉后空一行接上', () => {
    expect(withSignature('Hi Sarah,\nThanks.\n\n', 'Forcome Support')).toBe(
      'Hi Sarah,\nThanks.\n\nForcome Support',
    );
  });
});

describe('回复内容（正文、素材、链接）', () => {
  it('只有正文的旧请求照样能读（素材与链接默认空）', () => {
    expect(replyContentSchema.parse({ body: 'Hi' })).toEqual({
      body: 'Hi',
      assetIds: [],
      links: [],
    });
  });

  it('链接只收 http 与 https', () => {
    expect(
      replyContentSchema.safeParse({
        body: 'Hi',
        links: [{ url: 'javascript:alert(1)', text: '' }],
      }).success,
    ).toBe(false);
  });
});

describe('适用范围的写法（K24「渠道」「适用店铺」）', () => {
  const names = new Map([
    ['a', 'Forcome Direct'],
    ['b', 'forcome.mx'],
  ]);

  it('没限定写「全部」「全部店铺」，指定店铺用顿号连起', () => {
    expect(scopePlatformLabel(null)).toBe('全部');
    expect(scopePlatformLabel('amazon')).toBe('亚马逊');
    expect(scopeStoresLabel([], names)).toBe('全部店铺');
    expect(scopeStoresLabel(['a', 'b'], names)).toBe('Forcome Direct、forcome.mx');
  });
});
