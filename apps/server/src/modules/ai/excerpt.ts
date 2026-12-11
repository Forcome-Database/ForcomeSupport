import { normalizeForMatch } from './keyword-match';

/*
 * 核对模型给的原文片段（合并期待办 18，ADR 0014 修订（第 12 片落地））：模型列出的每一处片段（意图、截止日期、风险信号、缺少的事实）
 * 都由代码在来信里找一遍，找到的返回来信里的那一段（保留客户写的大小写与重音，换行与连续空白并成一个空格），找不到的为 null——
 * 编出来的原文不显示、不作依据。
 * 比对按 keyword-match.ts 的归一（大小写、重音、全角、弯引号与破折号）、空白随意、首尾的引号与省略号不算；前后得是词的边界；
 * 少于 EXCERPT_MIN_CHARS 个字母或数字的不算（「is」这样的片段到处都有）。
 */
export const EXCERPT_MIN_CHARS = 3;

/** 首尾的引号、省略号、空白：模型常给片段加上 */
const EDGES = /^[\s"'`.…]+|[\s"'`.…]+$/gu;
const DOUBLE_QUOTES = /[“”„«»「」]/g;
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 归一（长度不变，位置映射不动）：在 normalizeForMatch 之上把各种双引号统一 */
const fold = (text: string) => text.replace(DOUBLE_QUOTES, '"');

export function locateExcerpt(source: string, excerpt: string): string | null {
  const wanted = fold(normalizeForMatch(excerpt).text).replace(EDGES, '');
  if ((wanted.match(/[\p{L}\p{N}]/gu) ?? []).length < EXCERPT_MIN_CHARS) return null;
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}])${wanted.split(/\s+/u).map(escapeRegExp).join('\\s+')}(?![\\p{L}\\p{N}])`,
    'u',
  );
  const normalized = normalizeForMatch(source);
  const match = pattern.exec(fold(normalized.text));
  if (!match) return null;
  const start = normalized.start[match.index]!;
  const end = normalized.end[match.index + match[0].length - 1]!;
  return source.slice(start, end).replace(/\s+/gu, ' ').trim();
}
