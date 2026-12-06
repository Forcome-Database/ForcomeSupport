/*
 * 关键词匹配（PRD 7.4 风险信号的关键词规则，规格 4.1 ②；合并期待办 16）：
 * - 按词边界，不分大小写、不分重音：来信与清单里的词都先归一（NFKD 拆开、去掉附加符号、转小写，全角转半角，弯引号与各种破折号
 *   统一），再在归一后的文字上按「前后不是字母或数字」找；命中的位置映射回原文，片段取原文（保留客户写的大小写与重音）。
 * - 多个词的短语，词与词之间的空白（含换行）与连字符都能对上：「swollen battery」对得上折行的「swollen\nbattery」，
 *   「A-to-Z」对得上「a to z」，「1 star」对得上「1-star」。
 * - 不做词干变化：要匹配的变形（overheat / overheating）在清单里分别列出，清单在代码仓库维护、随发版（risk-keywords.ts）。
 * 不用现成库的原因：要的是「归一后按 Unicode 词边界找，并把位置映射回原文」，标准库的 normalize 与 Unicode 正则就够，
 * 现成的模糊匹配库（fuse.js 等）按相似度打分，不满足「按词边界精确命中」的口径。
 */

/** 归一后的文字与每个字符在原文里的位置 [起, 止) */
export interface NormalizedText {
  readonly text: string;
  readonly start: readonly number[];
  readonly end: readonly number[];
}

const MARKS = /\p{M}/gu;
const APOSTROPHES = /[‘’‛′ʼ]/g;
const DASHES = /[‐-―−]/g;

function normalizeChar(char: string): string {
  return char
    .normalize('NFKD')
    .toLowerCase()
    .normalize('NFKD')
    .replace(MARKS, '')
    .replace(APOSTROPHES, "'")
    .replace(DASHES, '-');
}

/** 归一（见文件头）：逐个码点归一，记下归一后每个字符来自原文的哪一段 */
export function normalizeForMatch(text: string): NormalizedText {
  let normalized = '';
  const start: number[] = [];
  const end: number[] = [];
  let index = 0;
  for (const char of text) {
    const next = index + char.length;
    const out = normalizeChar(char);
    for (let i = 0; i < out.length; i += 1) {
      start.push(index);
      end.push(next);
    }
    normalized += out;
    index = next;
  }
  return { text: normalized, start, end };
}

/** 编译好的关键词（按词边界、归一后匹配的正则） */
export interface CompiledKeyword {
  readonly word: string;
  readonly pattern: RegExp;
}

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 把清单里的一个词编译成正则：归一、按空白与连字符拆成几段，段与段之间允许任意空白与连字符 */
export function compileKeyword(word: string): CompiledKeyword {
  const tokens = normalizeForMatch(word.trim())
    .text.split(/[\s-]+/u)
    .filter((token) => token.length > 0);
  if (tokens.length === 0) throw new Error(`关键词为空：「${word}」`);
  const body = tokens.map(escapeRegExp).join('[\\s-]+');
  return { word, pattern: new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`, 'u') };
}

/** 原文里命中的一段 [起, 止) */
export interface KeywordMatch {
  readonly start: number;
  readonly end: number;
}

/** 在原文里找这个词第一次出现的位置；没有为 null。可传已归一的原文，省得每个词都归一一遍 */
export function findKeyword(
  text: string | NormalizedText,
  keyword: CompiledKeyword,
): KeywordMatch | null {
  const normalized = typeof text === 'string' ? normalizeForMatch(text) : text;
  const match = keyword.pattern.exec(normalized.text);
  if (!match || match[0].length === 0) return null;
  const from = match.index;
  const to = match.index + match[0].length;
  return { start: normalized.start[from]!, end: normalized.end[to - 1]! };
}

// ---------------------------------------------------------------- 原文片段

/** 整句不超过这么多个词时取整句，否则取命中前后各 EXCERPT_CONTEXT_WORDS 个词 */
export const EXCERPT_MAX_SENTENCE_WORDS = 16;
export const EXCERPT_CONTEXT_WORDS = 6;
const ELLIPSIS = '…';

/** 句子的分界：句末标点（后面跟着引号括号也算）之后的空白，或空行 */
const SENTENCE_BREAK = /[.!?…]+["'”’)\]]*\s+|\n[ \t]*\n\s*/gu;
/** 句末：句末标点（含后面的引号括号），或空行 */
const SENTENCE_END = /[.!?…]+["'”’)\]]*(?=\s|$)|\n[ \t]*\n/u;

function sentenceStart(text: string, before: number): number {
  let start = 0;
  for (const match of text.slice(0, before).matchAll(SENTENCE_BREAK)) {
    start = match.index + match[0].length;
  }
  return start;
}

function sentenceEnd(text: string, after: number): number {
  const rest = text.slice(after);
  const match = SENTENCE_END.exec(rest);
  if (!match) return text.length;
  // 句末标点算进这一句；空行不算
  return after + match.index + (match[0].trim().length > 0 ? match[0].length : 0);
}

const words = (value: string) => value.split(/\s+/u).filter((word) => word.length > 0);

/**
 * 命中那一句里的原文片段与命中的位置（横幅里加粗）：整句不超过 16 个词取整句，否则取命中前后各 6 个词、截断处写「…」；
 * 换行与连续空白并成一个空格
 */
export function excerptAround(
  text: string,
  match: KeywordMatch,
): { readonly excerpt: string; readonly highlight: readonly [number, number] } {
  const from = sentenceStart(text, match.start);
  const to = sentenceEnd(text, match.end);
  const beforeText = text.slice(from, match.start);
  const afterText = text.slice(match.end, to);
  const hit = text.slice(match.start, match.end).replace(/\s+/gu, ' ');
  let before = words(beforeText);
  let after = words(afterText);
  let head = '';
  let tail = '';
  if (before.length + words(hit).length + after.length > EXCERPT_MAX_SENTENCE_WORDS) {
    if (before.length > EXCERPT_CONTEXT_WORDS) {
      before = before.slice(-EXCERPT_CONTEXT_WORDS);
      head = ELLIPSIS;
    }
    if (after.length > EXCERPT_CONTEXT_WORDS) {
      after = after.slice(0, EXCERPT_CONTEXT_WORDS);
      tail = ELLIPSIS;
    }
  }
  // 命中的词与前后贴着写（如「(smoke)」）时不加空格
  const gapBefore = before.length > 0 && /\s$/u.test(beforeText) ? ' ' : '';
  const gapAfter = after.length > 0 && /^\s/u.test(afterText) ? ' ' : '';
  const prefix = `${head}${before.join(' ')}${gapBefore}`;
  const excerpt = `${prefix}${hit}${gapAfter}${after.join(' ')}${tail}`;
  return { excerpt, highlight: [prefix.length, prefix.length + hit.length] };
}
