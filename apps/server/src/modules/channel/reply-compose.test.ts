import { describe, expect, it } from 'vitest';
import { composeReply, inlineImageCid, inlineImageFilename } from './reply-compose';

/*
 * 发信组装（合并期待办 12、20）：正文 → 图片 → 链接 → 签名，图片 CID 内联、纯文本写「[图：标题]」，签名留空不接（R-ST-03、R-ST-04、
 * R-CC）；一个素材的每一步都带上、按先后（协调者 2026-12-11 定）：回复是英文时图下写那一步的文字，不是英文时只放图、文字放进替代文本
 */

const step = (n: number, text: string) => ({
  cid: `img-v2-014.${n}.abc@forcome-support`,
  filename: `IMG-V2-014-${n}.png`,
  contentType: 'image/png',
  contentHash: `abc${n}`,
  text,
});
const asset = {
  title: '拆下并清洗 HEPA 滤芯',
  steps: [
    step(1, 'Twist the dust cup counterclockwise and lift it off.'),
    step(2, 'Pull the HEPA filter straight out.'),
  ],
};

describe('composeReply', () => {
  it('只有正文：纯文本，正文之后空一行接签名，不带 HTML', () => {
    expect(
      composeReply({
        body: 'Hi Olivia,\nThanks.\n',
        assets: [],
        links: [],
        signature: 'Forcome Support',
        language: 'en',
      }),
    ).toEqual({
      text: 'Hi Olivia,\nThanks.\n\nForcome Support',
      html: null,
    });
  });

  it('签名留空不接', () => {
    expect(
      composeReply({ body: 'Hi', assets: [], links: [], signature: null, language: null }).text,
    ).toBe('Hi');
    expect(
      composeReply({ body: 'Hi', assets: [], links: [], signature: ' ', language: null }).text,
    ).toBe('Hi');
  });

  it('有插入：按 正文 → 图片 → 链接 → 签名 拼纯文本与 HTML，图片引用 CID', () => {
    const composed = composeReply({
      body: 'Hi Olivia,\n\nTry this first:\n1. Twist the dust cup off.',
      assets: [asset],
      links: [{ url: 'https://forcome.com/support/v2-filter', text: 'V2 filter care guide' }],
      signature: 'Forcome Support',
      language: 'en',
    });
    expect(composed.text).toBe(
      'Hi Olivia,\n\nTry this first:\n1. Twist the dust cup off.\n\n[图：拆下并清洗 HEPA 滤芯]\n' +
        '1. Twist the dust cup counterclockwise and lift it off.\n2. Pull the HEPA filter straight out.\n\n' +
        'V2 filter care guide: https://forcome.com/support/v2-filter\n\nForcome Support',
    );
    expect(composed.html).toBe(
      '<div>\n<p>Hi Olivia,</p>\n<p>Try this first:<br>1. Twist the dust cup off.</p>\n' +
        '<p><img src="cid:img-v2-014.1.abc@forcome-support" alt="Twist the dust cup counterclockwise and lift it off." style="max-width:100%;height:auto"></p>\n' +
        '<p>1. Twist the dust cup counterclockwise and lift it off.</p>\n' +
        '<p><img src="cid:img-v2-014.2.abc@forcome-support" alt="Pull the HEPA filter straight out." style="max-width:100%;height:auto"></p>\n' +
        '<p>2. Pull the HEPA filter straight out.</p>\n' +
        '<p><a href="https://forcome.com/support/v2-filter">V2 filter care guide</a></p>\n' +
        '<p>Forcome Support</p>\n</div>',
    );
  });

  it('回复不是英文（或判不准）：按顺序只放图，英文的步骤不出现在可见正文里，写进替代文本', () => {
    for (const language of ['es', null]) {
      const composed = composeReply({
        body: 'Hola Ana, por favor pruebe esto.',
        assets: [asset],
        links: [],
        signature: null,
        language,
      });
      expect(composed.text).toBe('Hola Ana, por favor pruebe esto.\n\n[图：拆下并清洗 HEPA 滤芯]');
      expect(composed.html).toBe(
        '<div>\n<p>Hola Ana, por favor pruebe esto.</p>\n' +
          '<p><img src="cid:img-v2-014.1.abc@forcome-support" alt="Twist the dust cup counterclockwise and lift it off." style="max-width:100%;height:auto"></p>\n' +
          '<p><img src="cid:img-v2-014.2.abc@forcome-support" alt="Pull the HEPA filter straight out." style="max-width:100%;height:auto"></p>\n</div>',
      );
    }
  });

  it('HTML 里转义正文；链接没写显示文字时写网址', () => {
    const composed = composeReply({
      body: '<b>Hi</b> & "you"',
      assets: [],
      links: [{ url: 'https://ups.com/track?a=1&b=2', text: '' }],
      signature: null,
      language: 'en',
    });
    expect(composed.text).toBe('<b>Hi</b> & "you"\n\nhttps://ups.com/track?a=1&b=2');
    expect(composed.html).toBe(
      '<div>\n<p>&lt;b&gt;Hi&lt;/b&gt; &amp; &quot;you&quot;</p>\n' +
        '<p><a href="https://ups.com/track?a=1&amp;b=2">https://ups.com/track?a=1&amp;b=2</a></p>\n</div>',
    );
  });

  it('Content-ID 与文件名按素材编号与第几步（同一张图用在两步里也不重）', () => {
    expect(inlineImageCid('IMG-V2-014', 2, '0123456789abcdef')).toBe(
      'img-v2-014.2.0123456789ab@forcome-support',
    );
    expect(inlineImageFilename('IMG-V2-014', 2, 'image/png')).toBe('IMG-V2-014-2.png');
  });
});
