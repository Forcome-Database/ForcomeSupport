import type {
  DraftBasis,
  ReplyCheckFinding,
  ReplyLanguage,
  Site,
  TextRange,
  UnsupportedSentence,
} from '@forcome/contracts';
import type { FactEntry } from './draft-facts';
import {
  extractValues,
  mergeValues,
  parseAmount,
  sameAmount,
  sameDate,
  sameOrderNumber,
  type DateValue,
  type TextValues,
} from './draft-values';

/*
 * 依据由代码核对（规格 4.3、4.2 左列；合并期待办 21）：模型给每句事实性陈述标依据（事实编号 F1…、知识条目 K<id>@<版本>）、给动作声明
 * 标动作行（L1…），引的是原句，不给偏移；代码在最终正文（改写之后的）里按句切分、定位原句，再逐句核对：
 * - 标注的编号必须在给出的事实与知识里，动作声明指向的动作行必须存在；
 * - 每句里可比对的值（订单号、运单号、金额、日期，draft-values.ts）要在所标依据的值里：标了事实的比事实的值，标了知识的比条目正文里
 *   写的值；客户在本封来信里自己说的日期与金额不用标依据，订单号、运单号只认事实段的（R-ST-07：来信里提到的别的订单不能照抄）；
 * - 有可比对的值却没标依据是「未标注的事实性陈述」，那句记「无依据」（I30 ③）。没有可比对值的未标注陈述由 check 模型判。
 * 以上每条不过各是「事实有来源」的一条硬伤（verdict 由代码按硬伤推出，draft-check.ts）。
 */

export interface SentenceSpan extends TextRange {
  readonly text: string;
}

/** 按句切分（Intl.Segmenter，按草稿语言），去掉每句首尾空白；空句不要 */
export function segmentSentences(body: string, language: ReplyLanguage): SentenceSpan[] {
  const segmenter = new Intl.Segmenter(language, { granularity: 'sentence' });
  const spans: SentenceSpan[] = [];
  for (const { segment, index } of segmenter.segment(body)) {
    // 段内换行也断开（称呼「Hi Olivia,」自成一行）
    let offset = 0;
    for (const line of segment.split('\n')) {
      const lead = line.length - line.trimStart().length;
      const text = line.trim();
      if (text) {
        const start = index + offset + lead;
        spans.push({ start, end: start + text.length, text });
      }
      offset += line.length + 1;
    }
  }
  return spans;
}

const collapse = (text: string) => text.replace(/\s+/g, ' ').trim();

/** 模型引的原句在正文里的范围：与它重叠的整句（按空白规范化后比）；找不到为 null */
export function locateSentence(
  body: string,
  sentences: readonly SentenceSpan[],
  quote: string,
): TextRange | null {
  const wanted = collapse(quote);
  if (!wanted) return null;
  // 规范化的正文与回到原文下标的对照
  let normalized = '';
  const map: number[] = [];
  let space = false;
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i]!;
    if (/\s/.test(ch)) {
      if (!space && normalized.length > 0) {
        normalized += ' ';
        map.push(i);
      }
      space = true;
    } else {
      normalized += ch;
      map.push(i);
      space = false;
    }
  }
  const at = normalized.indexOf(wanted);
  if (at < 0) return null;
  const start = map[at]!;
  const end = map[at + wanted.length - 1]! + 1;
  const covering = sentences.filter((s) => s.start < end && s.end > start);
  if (covering.length === 0) return { start, end };
  return { start: covering[0]!.start, end: covering.at(-1)!.end };
}

/** 模型给的一条标注：原句、依据（F1 / K<id>@<版本>）、动作声明指向的动作行（L1） */
export interface SentenceAnnotation {
  readonly text: string;
  readonly basis: readonly string[];
  readonly actions: readonly string[];
}

export interface BasisInput {
  readonly body: string;
  readonly language: ReplyLanguage;
  readonly site: Site;
  readonly annotations: readonly SentenceAnnotation[];
  readonly facts: readonly FactEntry[];
  /** 给出的知识条目：键（K<id>@<版本>）与正文 */
  readonly knowledge: readonly { readonly key: string; readonly body: string }[];
  /** 这一版的动作行编号 */
  readonly lineIds: readonly string[];
  /** 本封来信（客户自己说的日期与金额不用标依据） */
  readonly letterText: string;
}

export interface BasisResult {
  readonly basis: DraftBasis[];
  readonly unsupported: UnsupportedSentence[];
  /** 动作行编号 → 正文里声明它的句子 */
  readonly claims: Map<string, TextRange[]>;
  /** 「事实有来源」的硬伤 */
  readonly faults: ReplyCheckFinding[];
}

const KINDS: readonly [keyof TextValues, string][] = [
  ['orderNumbers', '订单号'],
  ['trackingNumbers', '运单号'],
  ['amounts', '金额'],
  ['dates', '日期'],
];

function hasValues(values: TextValues): boolean {
  return KINDS.some(([kind]) => values[kind].length > 0);
}

/** 一个值在不在一组值里 */
function contains(pool: TextValues, kind: keyof TextValues, value: string | number | DateValue) {
  switch (kind) {
    case 'orderNumbers':
      return pool.orderNumbers.some((n) => sameOrderNumber(n, value as string));
    case 'trackingNumbers':
      return pool.trackingNumbers.some((n) => n.toUpperCase() === (value as string).toUpperCase());
    case 'amounts':
      return pool.amounts.some((n) => sameAmount(n, value as number));
    case 'dates':
      return pool.dates.some((d) => sameDate(d, value as DateValue));
  }
}

/** 正文里写的那个值（理由里用原样写法） */
function written(
  kind: keyof TextValues,
  value: string | number | DateValue,
  sentence: string,
): string {
  if (kind === 'amounts') {
    const n = value as number;
    const match = sentence.match(
      /(?:US|MX|CA|C)?\$\s?\d+(?:[.,]\d+)*|\d+(?:[.,]\d+)*\s?(?:USD|MXN|CAD|d[óo]lares|pesos|dollars)/gi,
    );
    const hit = match?.find((m) => {
      const digits = /\d+(?:[.,]\d+)*/.exec(m)?.[0];
      return digits !== undefined && sameAmount(parseAmount(digits), n);
    });
    return hit ?? String(n);
  }
  if (kind === 'dates') {
    const d = value as DateValue;
    return `${d.year ? `${d.year}-` : ''}${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`;
  }
  return value as string;
}

/** 逐句核对（见文件头） */
export function verifyBasis(input: BasisInput): BasisResult {
  const { body } = input;
  const sentences = segmentSentences(body, input.language);
  const factById = new Map(input.facts.map((fact) => [fact.id, fact]));
  const knowledgeByKey = new Map(input.knowledge.map((k) => [k.key, k]));
  const letter = extractValues(input.letterText, input.site);
  const faults: ReplyCheckFinding[] = [];
  const claims = new Map<string, TextRange[]>();

  // 标注落到句子上：同一句的几条合并
  const labelled = new Map<number, { range: TextRange; refs: Set<string>; text: string }>();
  for (const annotation of input.annotations) {
    const range = locateSentence(body, sentences, annotation.text);
    if (!range) continue;
    const excerpt = body.slice(range.start, range.end);
    for (const line of annotation.actions) {
      if (!input.lineIds.includes(line)) {
        faults.push({ excerpt, reason: `动作声明指向的动作行 ${line} 不存在` });
      } else claims.set(line, [...(claims.get(line) ?? []), range]);
    }
    if (annotation.basis.length === 0) continue;
    const entry = labelled.get(range.start) ?? { range, refs: new Set<string>(), text: excerpt };
    for (const ref of annotation.basis) entry.refs.add(ref.trim());
    labelled.set(range.start, entry);
  }

  const basis: DraftBasis[] = [];
  const unsupported: UnsupportedSentence[] = [];
  const checked = new Set<number>();
  for (const entry of [...labelled.values()].sort((a, b) => a.range.start - b.range.start)) {
    const refs = [...entry.refs];
    const unknown = refs.filter((ref) => !factById.has(ref) && !knowledgeByKey.has(ref));
    for (const ref of unknown) {
      faults.push({ excerpt: entry.text, reason: `标注的依据 ${ref} 不在给出的事实与知识里` });
    }
    const known = refs.filter((ref) => !unknown.includes(ref));
    for (const s of sentences) {
      if (s.start >= entry.range.start && s.end <= entry.range.end) checked.add(s.start);
    }
    // 只标了编出来的编号：那一条硬伤已经记下，值无从比对
    if (known.length === 0) continue;
    const pool = mergeValues([
      ...known.flatMap((ref) => {
        const fact = factById.get(ref);
        return fact ? [fact.values] : [];
      }),
      ...known.flatMap((ref) => {
        const k = knowledgeByKey.get(ref);
        return k ? [extractValues(k.body, input.site)] : [];
      }),
      // 客户自己说的日期与金额
      { orderNumbers: [], trackingNumbers: [], amounts: letter.amounts, dates: letter.dates },
    ]);
    const values = extractValues(entry.text, input.site);
    for (const [kind, label] of KINDS) {
      for (const value of values[kind] as readonly (string | number | DateValue)[]) {
        if (!contains(pool, kind, value)) {
          faults.push({
            excerpt: entry.text,
            reason: `${label} ${written(kind, value, entry.text)} 与依据 ${known.join('、')} 不一致`,
          });
        }
      }
    }
    basis.push({ start: entry.range.start, end: entry.range.end, refs: known });
  }

  // 没标依据的句子：有可比对的值（客户自己说的日期与金额除外）就是未标注的事实性陈述
  for (const sentence of sentences) {
    if (checked.has(sentence.start)) continue;
    const values = extractValues(sentence.text, input.site);
    const own: TextValues = {
      orderNumbers: values.orderNumbers,
      trackingNumbers: values.trackingNumbers,
      amounts: values.amounts.filter((a) => !letter.amounts.some((b) => sameAmount(a, b))),
      dates: values.dates.filter((d) => !letter.dates.some((b) => sameDate(d, b))),
    };
    if (!hasValues(own)) continue;
    const kinds = KINDS.filter(([kind]) => own[kind].length > 0).map(([, label]) => label);
    const reason = `有${kinds.join('、')}却没有标依据`;
    faults.push({ excerpt: sentence.text, reason });
    unsupported.push({ start: sentence.start, end: sentence.end, reason });
  }
  return { basis, unsupported, claims, faults };
}
