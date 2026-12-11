import { linkMessages, type AssetCard, type ReplyTranslation } from '@forcome/contracts';
import { describe, expect, it } from 'vitest';
import { linkInputError } from '@/components/link-insert-popover';
import { filterAssets } from './asset-picker';
import {
  chineseToggleBlocked,
  contentKey,
  failedFor,
  freshTranslation,
  imageTooLarge,
  replyContentOf,
  translationStatus,
  withImage,
  withLink,
} from './reply-assist-state';

/* 回复辅助的纯函数（PRD R-LG-03、E-22、AC-AI-07、AC-AI-09；合并期待办 12） */

const RESULT: ReplyTranslation = {
  language: 'es',
  translation: 'Estimado Sr. Rivas: hemos recibido su solicitud.',
  backTranslation: 'Rivas 先生您好：我们已收到您的申请。',
  generatedAt: '2026-09-11T02:20:00.000Z',
};
const LAST = { result: RESULT, source: 'Rivas 先生您好，您的申请我们已经受理。' };

const IMAGE: AssetCard = {
  id: '00000000-0000-4000-8000-000000000014',
  code: 'IMG-V2-014',
  kind: 'image',
  title: '拆下并清洗 HEPA 滤芯',
  imageUrl: '/api/knowledge/assets/00000000-0000-4000-8000-000000000014/image',
  url: null,
  topic: '吸力下降',
  bytes: 6 * 1024 * 1024,
};

describe('用中文写：译文对不对得上（AC-AI-09）', () => {
  it('中文稿（去掉首尾空白）与回复语言都对得上才算新的', () => {
    expect(freshTranslation(LAST, `  ${LAST.source}\n`, 'es')).toBe(RESULT);
    expect(freshTranslation(LAST, `${LAST.source}补发的电池仍在运输途中。`, 'es')).toBeNull();
    expect(freshTranslation(LAST, LAST.source, 'en')).toBeNull();
    expect(freshTranslation(null, LAST.source, 'es')).toBeNull();
  });

  it('右栏状态：没写中文、对得上、生成中、没生成出来（同一份稿不自动再试）', () => {
    const failure = { source: '新的一句', language: 'es' as const };
    expect(translationStatus({ chinese: ' ', language: 'es', last: LAST, failure: null })).toBe(
      'empty',
    );
    expect(translationStatus({ chinese: LAST.source, language: 'es', last: LAST, failure })).toBe(
      'fresh',
    );
    expect(translationStatus({ chinese: '新的一句', language: 'es', last: LAST, failure })).toBe(
      'failed',
    );
    expect(failedFor(failure, '新的一句', 'en')).toBe(false);
    expect(translationStatus({ chinese: '又改了', language: 'es', last: LAST, failure })).toBe(
      'pending',
    );
  });

  it('中文写时检查与发送的是对得上的译文；没有时正文为空串（不能发）', () => {
    const base = { body: 'Hola', images: [], links: [] };
    expect(replyContentOf({ ...base, chineseMode: true, translation: RESULT }).body).toBe(
      RESULT.translation,
    );
    expect(replyContentOf({ ...base, chineseMode: true, translation: null }).body).toBe('');
    expect(replyContentOf({ ...base, chineseMode: false, translation: RESULT }).body).toBe('Hola');
  });
});

describe('「用中文写」开关与模型不可用（I4 ②）', () => {
  it('最近一次回复检查说模型不可用：关着的不能打开；开着的保持开着、可以关；没检查过或恢复了照常能开', () => {
    expect(chineseToggleBlocked({ chineseMode: false, modelAvailable: false })).toBe(true);
    expect(chineseToggleBlocked({ chineseMode: true, modelAvailable: false })).toBe(false);
    expect(chineseToggleBlocked({ chineseMode: false, modelAvailable: null })).toBe(false);
    expect(chineseToggleBlocked({ chineseMode: false, modelAvailable: true })).toBe(false);
  });
});

describe('回复内容与插入（E-22）', () => {
  it('正文、图片、链接任一变了内容键就不同（检查结果作废）', () => {
    const link = { url: 'https://forcome.com/support/v2-filter', text: 'V2 filter care guide' };
    const content = { body: 'Hi', assetIds: [IMAGE.id], links: [link] };
    const key = contentKey(content);
    expect(contentKey({ ...content })).toBe(key);
    expect(contentKey({ ...content, assetIds: [] })).not.toBe(key);
    expect(contentKey({ ...content, links: [{ ...link, text: 'guide' }] })).not.toBe(key);
    expect(contentKey({ ...content, links: [{ ...link, text: ' V2 filter care guide ' }] })).toBe(
      key,
    );
  });

  it('同一张图不重复插；同一网址再插换成新的显示文字', () => {
    expect(withImage(withImage([], IMAGE), IMAGE)).toHaveLength(1);
  });

  it('图片合计超过一封信的上限（15 MB）时插不进来（待办 20）', () => {
    const second = { ...IMAGE, id: '00000000-0000-4000-8000-000000000009' };
    const third = { ...IMAGE, id: '00000000-0000-4000-8000-000000000017' };
    expect(imageTooLarge([], IMAGE)).toBe(false);
    expect(imageTooLarge([IMAGE], second)).toBe(false);
    expect(imageTooLarge([IMAGE, second], third)).toBe(true);
    // 已经插过的那张不重复算
    expect(imageTooLarge([IMAGE, second], second)).toBe(false);
    const url = 'https://forcome.com/support';
    const links = withLink(withLink([], { url, text: 'a' }), { url, text: 'b' });
    expect(links).toEqual([{ url, text: 'b' }]);
  });

  it('I13 网址即时校验：不在白名单写域名与出路，写不成链接写格式，没填不报（AC-AI-07）', () => {
    const domains = ['forcome.com', 'ups.com'];
    expect(linkInputError('https://bit.ly/v2-filter', domains)).toBe(
      linkMessages.notWhitelisted('bit.ly'),
    );
    expect(linkInputError('https://support.forcome.com/v2', domains)).toBeNull();
    expect(linkInputError('forcome.com/support', domains)).toBeNull();
    expect(linkInputError('not a url', domains)).toBe(linkMessages.invalidUrl);
    expect(linkInputError('  ', domains)).toBeNull();
    expect(linkInputError('https://bit.ly/x', null)).toBeNull();
  });

  it('K14 搜索：标题、编号、排查主题', () => {
    expect(filterAssets([IMAGE], 'hepa')).toHaveLength(1);
    expect(filterAssets([IMAGE], 'img-v2-014')).toHaveLength(1);
    expect(filterAssets([IMAGE], '吸力')).toHaveLength(1);
    expect(filterAssets([IMAGE], '电池')).toHaveLength(0);
  });
});
