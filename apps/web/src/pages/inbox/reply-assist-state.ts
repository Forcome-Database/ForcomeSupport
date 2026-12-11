import {
  REPLY_IMAGES_MAX_BYTES,
  type AssetCard,
  type ReplyContent,
  type ReplyLanguage,
  type ReplyLink,
  type ReplyTranslation,
} from '@forcome/contracts';

/*
 * 回复辅助的纯函数（合并期待办 12；回复框 reply-composer.tsx 用）：
 * - 中文写的译文是否对得上当前的中文稿与回复语言（对不上就是过期：停输约 1.5 秒或失焦重新生成；点「发送」时先生成、展开回译、
 *   不发出，协调者 2026-12-06 定）；模型不可用时「用中文写」能不能打开（I4 ②）；
 * - 要检查、发送的回复内容（中文写时正文是译文），与检查结果对应的内容键（正文、插入的图片与链接任一变了都要重新检查）；
 * - 插入图片与链接（不重复、不超上限）。
 */

/** 生成过的一份译文与它依据的中文稿（去掉首尾空白） */
export interface TranslationRecord {
  readonly result: ReplyTranslation;
  readonly source: string;
}

/** 某份中文稿与语言没生成出来（就地写「AI 暂时没有生成出来」，不自动再试，点「重试」） */
export interface TranslationFailure {
  readonly source: string;
  readonly language: ReplyLanguage;
}

/** 译文对得上当前中文稿与回复语言时返回它，否则为 null（过期或还没有） */
export function freshTranslation(
  last: TranslationRecord | null,
  chinese: string,
  language: ReplyLanguage,
): ReplyTranslation | null {
  if (!last) return null;
  return last.source === chinese.trim() && last.result.language === language ? last.result : null;
}

/** 当前中文稿与语言是不是刚生成失败过 */
export function failedFor(
  failure: TranslationFailure | null,
  chinese: string,
  language: ReplyLanguage,
): boolean {
  return failure !== null && failure.source === chinese.trim() && failure.language === language;
}

/**
 * 「用中文写」开关能不能打开（I4 ②，协调者 2026-12-06 定）：「模型不可用」用第 10 张回复检查的同一个信号——最近一次检查结果的
 * modelAvailable（还没检查过为 null，按可用算），不另做判断。不可用时关着的不能打开（悬停写原因）；已经开着的保持开着、可以关，
 * 中文稿不丢，生成译文没成走 I32 的失败与重试；之后哪次检查说可用了就恢复。
 */
export function chineseToggleBlocked(input: {
  readonly chineseMode: boolean;
  readonly modelAvailable: boolean | null;
}): boolean {
  return !input.chineseMode && input.modelAvailable === false;
}

/** 右栏的状态：没写中文、译文对得上、生成中（含等停输）、没生成出来 */
export type TranslationStatus = 'empty' | 'fresh' | 'pending' | 'failed';

export function translationStatus(input: {
  readonly chinese: string;
  readonly language: ReplyLanguage;
  readonly last: TranslationRecord | null;
  readonly failure: TranslationFailure | null;
}): TranslationStatus {
  if (!input.chinese.trim()) return 'empty';
  if (freshTranslation(input.last, input.chinese, input.language)) return 'fresh';
  if (failedFor(input.failure, input.chinese, input.language)) return 'failed';
  return 'pending';
}

/** 要检查与发送的回复内容：中文写时正文是对得上的译文（没有为空串，不能发） */
export function replyContentOf(input: {
  readonly body: string;
  readonly chineseMode: boolean;
  readonly translation: ReplyTranslation | null;
  readonly images: readonly AssetCard[];
  readonly links: readonly ReplyLink[];
}): ReplyContent {
  return {
    body: input.chineseMode ? (input.translation?.translation ?? '') : input.body,
    assetIds: input.images.map((image) => image.id),
    links: [...input.links],
  };
}

/** 检查结果对应的内容键：正文、图片、链接（网址与显示文字）任一不同就要重新检查 */
export function contentKey(content: ReplyContent): string {
  return JSON.stringify([
    content.body,
    content.assetIds,
    content.links.map((link) => [link.url, link.text.trim()]),
  ]);
}

/** 插入一张图（已插过的不重复插） */
export function withImage(images: readonly AssetCard[], asset: AssetCard): AssetCard[] {
  return images.some((image) => image.id === asset.id) ? [...images] : [...images, asset];
}

/** 再插这张图，一封信的图片合计会不会超过上限（每一步的图都算，待办 20） */
export function imageTooLarge(images: readonly AssetCard[], asset: AssetCard): boolean {
  return (
    withImage(images, asset).reduce((sum, image) => sum + image.bytes, 0) > REPLY_IMAGES_MAX_BYTES
  );
}

/** 插入一个链接（同一网址再插时换成新的显示文字） */
export function withLink(links: readonly ReplyLink[], link: ReplyLink): ReplyLink[] {
  const index = links.findIndex((item) => item.url === link.url);
  if (index === -1) return [...links, link];
  return links.map((item, i) => (i === index ? link : item));
}
