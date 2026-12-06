import { eld } from 'eld/small';

/*
 * 要不要翻译（R-LG-01，规格 4.6「其余用途」translate；协调者 2026-12-05 定）：中文来信不翻译。只有汉字占比高、而且没有假名与谚文时
 * 才算中文——日文、韩文里也有汉字，只看汉字会把它们当成中文漏翻。拿不准的交给模型：模型判出的原文语言是 zh 时也不存译文。
 */

/** 汉字在字母类字符里占这么多及以上（且没有假名、谚文）才算中文 */
export const CHINESE_HAN_RATIO = 0.5;

const HAN = /\p{Script=Han}/u;
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
const HANGUL = /\p{Script=Hangul}/u;
const LETTER = /\p{L}/u;

/** 这段文字是否要译成中文：没有文字（只有符号、数字或空）的不翻译 */
export function needsTranslation(text: string): boolean {
  let letters = 0;
  let han = 0;
  for (const char of text) {
    if (KANA.test(char) || HANGUL.test(char)) return true;
    if (!LETTER.test(char)) continue;
    letters += 1;
    if (HAN.test(char)) han += 1;
  }
  if (letters === 0) return false;
  return han / letters < CHINESE_HAN_RATIO;
}

/** 模型判出的原文语言是不是中文（zh、zh-cn、zh-Hant 等） */
export function isChineseLanguage(code: string): boolean {
  return /^zh(?:[-_].*)?$/i.test(code.trim());
}

/*
 * 来信的语言检测（PRD R-LG-02，规格 4.1 ① ②；合并期待办 15，ADR 0014 修订（第 10 片落地））：沿用第 10 张选的 eld（small 数据集，
 * Apache-2.0，纯 JS、不联网）。只在「把握高」时下结论：字母不少于 LETTER_LANGUAGE_MIN_LETTERS 个，且 eld 的 isReliable 按
 * LETTER_LANGUAGE_RELIABLE_RATIO 判可靠（第一名的分数不低于该语言平均分的这个倍数，且与第二名拉开）。默认的 0.75 在短句上会把
 * 「Grazie, perfect!」判成意大利语、「Hola, el tracking no funciona」判成加泰罗尼亚语，英西来信被当成不支持的语言转人工；
 * 提到 1.0 后对照样本里英西没有误判（选型对比与样本见待办 15 Comments）。把握低的不在短路里拦，交分诊（③b「以检测库把握高的
 * 结果为准」，第 18 张）。
 */

/** 首批支持的来信与回复语言（R-LG-02，客户确认 Q-16）：英语、西班牙语 */
export const SUPPORTED_LETTER_LANGUAGES: readonly string[] = ['en', 'es'];

/** 少于这么多个字母不下结论 */
export const LETTER_LANGUAGE_MIN_LETTERS = 12;

/** eld isReliable 的阈值比例（库默认 0.75） */
export const LETTER_LANGUAGE_RELIABLE_RATIO = 1;

export interface LetterLanguage {
  /** eld 判出的第一名（ISO 639-1 小写）；没有文字时为 null */
  readonly language: string | null;
  /** 把握高：可以据此下结论 */
  readonly confident: boolean;
}

export function detectLetterLanguage(text: string): LetterLanguage {
  const letters = [...text].filter((ch) => LETTER.test(ch)).length;
  if (letters === 0) return { language: null, confident: false };
  const result = eld.detect(text);
  const language = result.language ? result.language.toLowerCase() : null;
  if (!language) return { language: null, confident: false };
  // eld 的类型声明没写 isReliable 的阈值参数（实现是实例上的箭头函数 isReliable(thresholdRatio = 0.75)，src/LanguageResult.js）
  const isReliable: (thresholdRatio?: number) => boolean = result.isReliable;
  return {
    language,
    confident: letters >= LETTER_LANGUAGE_MIN_LETTERS && isReliable(LETTER_LANGUAGE_RELIABLE_RATIO),
  };
}
