import type { Site } from '@forcome/contracts';
import { orderNumbersIn } from './reply-rules';

/*
 * 正文里可比对的值（规格 4.3「数字、日期、单号这类可比对的值与事实段一致」；合并期待办 21）：订单号、运单号、金额、日期由代码取出并
 * 规范化，与依据比对。先取订单号与运单号、在文字里盖掉，里面的数字不再当金额或日期。
 * - 金额：$ / US$ / MX$ / C$ 在前，或 USD、MXN、CAD、dólares、pesos、dollars 在后；同时有逗号与点的取后一个作小数点，只有逗号且后面
 *   恰好两位的按小数（西班牙语写法），否则逗号是千分位。只比数值，不比币种（币种在事实里随订单定，正文写 $ 或 USD 都算）。
 * - 日期：ISO（2026-09-05）、英文月名（September 5th, 2026 / Sep 5 / 5 September）、西班牙语月名（5 de septiembre de 2026）、
 *   数字写法按站点读（美国、加拿大月/日，墨西哥日/月）。没写年的只比月日。
 * 「明天」「3 天内」这类相对说法与时刻不比（R-LG-04 的时区写法由模型检查看）。
 */

export interface DateValue {
  readonly year: number | null;
  readonly month: number;
  readonly day: number;
}

export interface TextValues {
  readonly orderNumbers: readonly string[];
  readonly trackingNumbers: readonly string[];
  readonly amounts: readonly number[];
  readonly dates: readonly DateValue[];
}

export const NO_VALUES: TextValues = {
  orderNumbers: [],
  trackingNumbers: [],
  amounts: [],
  dates: [],
};

/** 运单号：UPS 1Z、万国邮联（2 字母 + 9 位 + 2 字母）、字母前缀加长串数字（云途 YT…）、12–22 位纯数字（FedEx、USPS） */
const TRACKING_PATTERN =
  /\b(?:1Z[0-9A-Z]{16}|[A-Z]{2}\d{9}[A-Z]{2}|[A-Z]{2,4}\d{10,22}|\d{12,22})\b/g;

const AMOUNT_NUMBER = String.raw`\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?`;
const AMOUNT_PATTERN = new RegExp(
  String.raw`(?:US|MX|CA|C)?\$\s?(${AMOUNT_NUMBER})|(${AMOUNT_NUMBER})\s?(?:USD|MXN|CAD|US\$|d[óo]lares|pesos|dollars)\b`,
  'gi',
);

const EN_MONTHS = [
  'jan',
  'feb',
  'mar',
  'apr',
  'may',
  'jun',
  'jul',
  'aug',
  'sep',
  'oct',
  'nov',
  'dec',
] as const;
const ES_MONTHS: Readonly<Record<string, number>> = {
  enero: 1,
  febrero: 2,
  marzo: 3,
  abril: 4,
  mayo: 5,
  junio: 6,
  julio: 7,
  agosto: 8,
  septiembre: 9,
  setiembre: 9,
  octubre: 10,
  noviembre: 11,
  diciembre: 12,
};
const EN_MONTH = String.raw`(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?`;
const ORDINAL = String.raw`(?:st|nd|rd|th)?`;
const DATE_PATTERNS: readonly {
  pattern: RegExp;
  read: (m: RegExpExecArray, site: Site) => DateValue | null;
}[] = [
  {
    pattern: /\b(\d{4})-(\d{1,2})-(\d{1,2})\b/g,
    read: (m) => valid(Number(m[1]), Number(m[2]), Number(m[3])),
  },
  {
    pattern: new RegExp(String.raw`\b${EN_MONTH}\s+(\d{1,2})${ORDINAL}(?:,?\s+(\d{4}))?\b`, 'gi'),
    read: (m) => valid(m[3] ? Number(m[3]) : null, enMonth(m[1]!), Number(m[2])),
  },
  {
    pattern: new RegExp(
      String.raw`\b(\d{1,2})${ORDINAL}\s+(?:of\s+)?${EN_MONTH}(?:,?\s+(\d{4}))?\b`,
      'gi',
    ),
    read: (m) => valid(m[3] ? Number(m[3]) : null, enMonth(m[2]!), Number(m[1])),
  },
  {
    pattern: new RegExp(
      String.raw`\b(\d{1,2})\s+de\s+(${Object.keys(ES_MONTHS).join('|')})(?:\s+(?:de|del)\s+(\d{4}))?\b`,
      'gi',
    ),
    read: (m) => valid(m[3] ? Number(m[3]) : null, ES_MONTHS[m[2]!.toLowerCase()]!, Number(m[1])),
  },
  {
    pattern: /\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/g,
    read: (m, site) => {
      const [a, b] = [Number(m[1]), Number(m[2])];
      const year = m[3] ? (m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3])) : null;
      return site === 'MX' ? valid(year, b, a) : valid(year, a, b);
    },
  },
];

function enMonth(name: string): number {
  return EN_MONTHS.indexOf(name.slice(0, 3).toLowerCase() as (typeof EN_MONTHS)[number]) + 1;
}

function valid(year: number | null, month: number, day: number): DateValue | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return { year, month, day };
}

/** 金额文字转成数（见文件头）：金额最多两位小数，所以点或逗号后面恰好三位的是千分位 */
export function parseAmount(text: string): number {
  const lastDot = text.lastIndexOf('.');
  const lastComma = text.lastIndexOf(',');
  if (lastDot >= 0 && lastComma >= 0) {
    const decimal = lastDot > lastComma ? '.' : ',';
    const thousands = decimal === '.' ? ',' : '.';
    return Number(text.split(thousands).join('').replace(decimal, '.'));
  }
  const separator = lastDot >= 0 ? '.' : lastComma >= 0 ? ',' : null;
  if (!separator) return Number(text);
  const parts = text.split(separator);
  const grouped = parts.length > 1 && parts.slice(1).every((part) => part.length === 3);
  return grouped ? Number(parts.join('')) : Number(text.replace(separator, '.'));
}

/** 用空格盖掉已经取过的值，下标不变 */
function mask(text: string, pattern: RegExp): string {
  return text.replace(pattern, (whole) => ' '.repeat(whole.length));
}

/** 取出一段文字里可比对的值（见文件头），按出现先后 */
export function extractValues(text: string, site: Site): TextValues {
  const orderNumbers = orderNumbersIn(text);
  let rest = mask(text, /\b\d{3}-\d{7}-\d{7}\b|#\d{3,}\b/g);
  const trackingNumbers = [...new Set([...rest.matchAll(TRACKING_PATTERN)].map((m) => m[0]))];
  rest = mask(rest, TRACKING_PATTERN);
  const amounts: number[] = [];
  for (const m of rest.matchAll(AMOUNT_PATTERN)) amounts.push(parseAmount((m[1] ?? m[2])!));
  rest = mask(rest, AMOUNT_PATTERN);
  const found: { at: number; value: DateValue }[] = [];
  for (const { pattern, read } of DATE_PATTERNS) {
    for (const m of rest.matchAll(new RegExp(pattern.source, pattern.flags))) {
      const value = read(m, site);
      if (value) found.push({ at: m.index ?? 0, value });
    }
    rest = mask(rest, new RegExp(pattern.source, pattern.flags));
  }
  return {
    orderNumbers,
    trackingNumbers,
    amounts,
    dates: found.sort((a, b) => a.at - b.at).map((d) => d.value),
  };
}

export function sameAmount(a: number, b: number): boolean {
  return Math.abs(a - b) < 0.005;
}

/** 没写年的只比月日 */
export function sameDate(a: DateValue, b: DateValue): boolean {
  return (
    a.month === b.month &&
    a.day === b.day &&
    (a.year === null || b.year === null || a.year === b.year)
  );
}

/** 订单号比较：去掉 #、大小写与空白 */
export function sameOrderNumber(a: string, b: string): boolean {
  const norm = (s: string) => s.replace(/^#/, '').replace(/\s+/g, '').toLowerCase();
  return norm(a) === norm(b);
}

/** 合并几份值 */
export function mergeValues(list: readonly TextValues[]): TextValues {
  return {
    orderNumbers: list.flatMap((v) => v.orderNumbers),
    trackingNumbers: list.flatMap((v) => v.trackingNumbers),
    amounts: list.flatMap((v) => v.amounts),
    dates: list.flatMap((v) => v.dates),
  };
}
