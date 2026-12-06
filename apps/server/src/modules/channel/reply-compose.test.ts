import { describe, expect, it } from 'vitest';
import { composeReply, inlineImageCid, inlineImageFilename } from './reply-compose';

/*
 * 发信组装（合并期待办 12）：正文 → 图片 → 链接 → 签名，图片 CID 内联、纯文本写「[图：标题]」，签名留空不接（R-ST-03、R-ST-04、R-CC）
 */

const image = {
  cid: 'img-v2-014.abc@forcome-support',
  filename: 'IMG-V2-014.png',
  contentType: 'image/png',
  contentHash: 'abc',
  title: '拆下并清洗 HEPA 滤芯',
};

describe('composeReply', () => {
  it('只有正文：纯文本，正文之后空一行接签名，不带 HTML', () => {
    expect(
      composeReply({
        body: 'Hi Olivia,\nThanks.\n',
        images: [],
        links: [],
        signature: 'Forcome Support',
      }),
    ).toEqual({
      text: 'Hi Olivia,\nThanks.\n\nForcome Support',
      html: null,
    });
  });

  it('签名留空不接', () => {
    expect(composeReply({ body: 'Hi', images: [], links: [], signature: null }).text).toBe('Hi');
    expect(composeReply({ body: 'Hi', images: [], links: [], signature: ' ' }).text).toBe('Hi');
  });

  it('有插入：按 正文 → 图片 → 链接 → 签名 拼纯文本与 HTML，图片引用 CID', () => {
    const composed = composeReply({
      body: 'Hi Olivia,\n\nTry this first:\n1. Twist the dust cup off.',
      images: [image],
      links: [{ url: 'https://forcome.com/support/v2-filter', text: 'V2 filter care guide' }],
      signature: 'Forcome Support',
    });
    expect(composed.text).toBe(
      'Hi Olivia,\n\nTry this first:\n1. Twist the dust cup off.\n\n[图：拆下并清洗 HEPA 滤芯]\n\n' +
        'V2 filter care guide: https://forcome.com/support/v2-filter\n\nForcome Support',
    );
    expect(composed.html).toBe(
      '<div>\n<p>Hi Olivia,</p>\n<p>Try this first:<br>1. Twist the dust cup off.</p>\n' +
        '<p><img src="cid:img-v2-014.abc@forcome-support" alt="拆下并清洗 HEPA 滤芯" style="max-width:100%;height:auto"></p>\n' +
        '<p><a href="https://forcome.com/support/v2-filter">V2 filter care guide</a></p>\n' +
        '<p>Forcome Support</p>\n</div>',
    );
  });

  it('HTML 里转义正文；链接没写显示文字时写网址', () => {
    const composed = composeReply({
      body: '<b>Hi</b> & "you"',
      images: [],
      links: [{ url: 'https://ups.com/track?a=1&b=2', text: '' }],
      signature: null,
    });
    expect(composed.text).toBe('<b>Hi</b> & "you"\n\nhttps://ups.com/track?a=1&b=2');
    expect(composed.html).toBe(
      '<div>\n<p>&lt;b&gt;Hi&lt;/b&gt; &amp; &quot;you&quot;</p>\n' +
        '<p><a href="https://ups.com/track?a=1&amp;b=2">https://ups.com/track?a=1&amp;b=2</a></p>\n</div>',
    );
  });

  it('Content-ID 与文件名按素材编号', () => {
    expect(inlineImageCid('IMG-V2-014', '0123456789abcdef')).toBe(
      'img-v2-014.0123456789ab@forcome-support',
    );
    expect(inlineImageFilename('IMG-V2-014', 'image/png')).toBe('IMG-V2-014.png');
  });
});
