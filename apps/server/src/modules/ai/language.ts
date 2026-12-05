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
