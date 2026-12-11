import {
  hostAllowed,
  linkDisplay,
  linkHost,
  linkMessages,
  parseLinkUrl,
  REPLY_IMAGES_MAX_BYTES,
  type ReplyCheckFinding,
  type ReplyLink,
  type Site,
  type TicketChannel,
} from '@forcome/contracts';
import { eld } from 'eld/small';
import { findNumbers, type CountryCode } from 'libphonenumber-js/max';

/*
 * 回复检查的规则项（PRD 7.5 R-CK「能用规则判的」、规格 4.2「代码强制」；合并期待办 10 手写回复部分）：不通过就禁用发送并标出那句。
 * - 渠道内容能力：所有渠道都不写电话号码（含承运商与生产厂的；libphonenumber-js 的号码查找，默认只认有效号码（leniency VALID），免得把物流单号当电话）；
 *   亚马逊买家消息另不能有链接（含裸域名）、站外联系方式（邮箱、WhatsApp 等）、表情符号（Unicode Extended_Pictographic，©®™ 除外）
 *   与颜文字（清单）。营销在纯文本里判不了。
 * - 插入的图片与链接（合并期待办 12，PRD 7.10 R-CC、E-22）：亚马逊站内信不支持图片和链接，插入了就不通过；邮件渠道图片只能来自
 *   素材库（按 id 查过素材库，查不到、不是图片或范围盖不住店铺的不通过），链接——插入的与正文里写的（含裸域名，邮箱地址里的不算）——
 *   只能是对工单店铺生效的白名单域名（含子域名），不在的报「链接不在白名单：xxx.com。请从素材库选择或联系客服主管加白」。
 *   图片合计超过一封信的上限（15 MB）也不通过，选择器里插入时先报（待办 20）。
 * - 语言一致：回复的语言（eld 语言检测，见下）与客户来信的语言一致；判不准（太短、检测不可靠）或不知道客户语言时不拦。
 *   西班牙语的 usted 敬语规则判不了（tú / usted 的动词变位与代词要看上下文），手写回复不在规则项里判，交第 21 张的模型检查。
 * - 不泄露内部信息：生产厂的邮箱与发件域（来源规则里来源为生产厂的）、其他店铺的订单号、工单内部备注里的原句（第 55 张建内部备注表，
 *   这里先留参数）。成本判不了，不在规则项里。
 * 语言检测选型（规格 4.2「语言检测用成熟库」；本张先用到，第 15 张沿用）：eld（Efficient Language Detector，Apache-2.0，纯 JS、
 * 不联网、维护活跃），用 small 数据集（约 60 种语言，ISO 639-1 代码，与译文的 sourceLanguage 同一写法），isReliable() 判可靠与否。
 * 规则变了要把 REPLY_RULES_VERSION 加一：检查凭证带着它，旧凭证随之作废（规格 3.8 N-S4）。
 */

/** 规则项的版本（检查凭证里带；规则或清单改了加一） */
export const REPLY_RULES_VERSION = 'rules-3';

/** 一条规则命中：在正文里的位置与理由 */
interface Hit {
  readonly start: number;
  readonly end: number;
  readonly reason: string;
}

const SENTENCE_END = /[.!?。！？]/;

/** 命中位置所在的那句（按句末标点与换行切），去掉首尾空白 */
export function sentenceAt(body: string, start: number, end: number): string {
  let from = start;
  while (from > 0) {
    const prev = body[from - 1]!;
    if (prev === '\n' || (SENTENCE_END.test(prev) && /\s/.test(body[from] ?? ''))) break;
    from -= 1;
  }
  let to = Math.max(end, start);
  while (to < body.length) {
    const ch = body[to]!;
    if (ch === '\n') break;
    to += 1;
    if (SENTENCE_END.test(ch) && (to >= body.length || /\s/.test(body[to]!))) break;
  }
  return body.slice(from, to).trim();
}

/** 命中转成标出的句子：同一句同一理由只标一次 */
function findingsOf(body: string, hits: readonly Hit[]): ReplyCheckFinding[] {
  const seen = new Set<string>();
  const findings: ReplyCheckFinding[] = [];
  for (const hit of [...hits].sort((a, b) => a.start - b.start)) {
    const excerpt = sentenceAt(body, hit.start, hit.end);
    const key = `${excerpt}\u0000${hit.reason}`;
    if (seen.has(key)) continue;
    seen.add(key);
    findings.push({ excerpt, reason: hit.reason });
  }
  return findings;
}

function matchAll(body: string, pattern: RegExp, reason: (match: string) => string): Hit[] {
  return [...body.matchAll(pattern)].map((m) => ({
    start: m.index,
    end: m.index + m[0].length,
    reason: reason(m[0]),
  }));
}

// ---------------------------------------------------------------- 渠道内容能力

/** 站点对应的默认国家（找没写国家码的号码）；另总带上美国 */
const SITE_COUNTRIES: Record<Site, CountryCode> = { US: 'US', CA: 'CA', MX: 'MX' };

/** 电话号码（所有渠道）：只认有效号码 */
function phoneHits(body: string, site: Site): Hit[] {
  const countries = [...new Set<CountryCode>([SITE_COUNTRIES[site], 'US'])];
  const hits = new Map<string, Hit>();
  for (const defaultCountry of countries) {
    for (const found of findNumbers(body, { defaultCountry, v2: true })) {
      hits.set(`${found.startsAt}`, {
        start: found.startsAt,
        end: found.endsAt,
        reason: '写了电话号码：所有渠道都不写电话号码，需要时写「请联系 UPS 客服」这类说法',
      });
    }
  }
  return [...hits.values()];
}

/** 正文里的有效电话号码（知识沉淀的问答里不许有，待办 20） */
export function phoneNumbersIn(body: string, site: Site): string[] {
  return phoneHits(body, site).map((hit) => body.slice(hit.start, hit.end));
}

const URL_PATTERN =
  /\b(?:https?:\/\/|www\.)[^\s<>()]+|\b(?:[a-z0-9-]+\.)+(?:com|net|org|io|co|us|mx|ca|info|shop|store|me|ly|link)\b(?:\/[^\s<>()]*)?/gi;
const EMAIL_PATTERN = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const OFFSITE_APPS =
  /\b(?:whats\s?app|wechat|telegram|skype|line\s+id|facebook|instagram|messenger|signal)\b|微信/gi;
/** Extended_Pictographic 里的 ©®™ 是商标符号，不算表情 */
const EMOJI_PATTERN = /(?![©®™])\p{Extended_Pictographic}/gu;
/**
 * 颜文字清单（西文与日式的常见写法）。只认两侧不是字母数字的，免得把「3:00」「(1)」这类当成颜文字
 */
const KAOMOJI = [
  ':-)',
  ':)',
  ':-(',
  ':(',
  ':-D',
  ':D',
  ';-)',
  ';)',
  ':-P',
  ':P',
  ':p',
  ':-p',
  'XD',
  'xD',
  '<3',
  '^_^',
  '^^',
  '^.^',
  '^o^',
  '-_-',
  'T_T',
  'T.T',
  '>_<',
  'o_O',
  'O_o',
  '=)',
  '(:',
  '¯\\_(ツ)_/¯',
  '(╯°□°）╯',
  '(＾▽＾)',
  '(≧▽≦)',
  '(｡◕‿◕｡)',
  '(◕‿◕)',
  '(*^_^*)',
  '(^_^)',
  '(^o^)',
  '(T_T)',
  '(>_<)',
  '(ㆆ_ㆆ)',
  'ʕ•ᴥ•ʔ',
  '( ´ ▽ ` )',
  '(´・ω・`)',
] as const;
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const KAOMOJI_PATTERN = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:${[...KAOMOJI]
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join('|')})(?![\\p{L}\\p{N}])`,
  'gu',
);

/** 回复里插入的图片与链接（见文件头），与对工单店铺生效的白名单域名 */
export interface ChannelInserts {
  /** 插入的素材库图片（在素材库、是图片、范围盖得住店铺的），按插入先后 */
  readonly images: readonly { readonly title: string }[];
  /** 插入了但不在素材库的张数（查不到、不是图片或范围盖不住店铺） */
  readonly unknownImages: number;
  /** 插入的图片（各步的图）合计的字节数；一封信装不下的不通过（contracts REPLY_IMAGES_MAX_BYTES，待办 20） */
  readonly imageBytes: number;
  readonly links: readonly ReplyLink[];
  /** 对工单店铺生效的白名单域名（亚马逊工单用不到） */
  readonly whitelist: readonly string[];
}

/** 没有插入、也没有白名单（邮件正文里的链接一律不通过） */
export const NO_INSERTS: ChannelInserts = {
  images: [],
  unknownImages: 0,
  imageBytes: 0,
  links: [],
  whitelist: [],
};

/** 插入的图片在检查结果里的写法（同发信纯文本里的「[图：标题]」） */
const imageExcerpt = (title: string) => `[图：${title}]`;

/** 正文里不在白名单的链接（邮件渠道）：写不成链接的照原样报主机 */
function whitelistHits(body: string, urls: readonly Hit[], whitelist: readonly string[]): Hit[] {
  return urls.flatMap((hit) => {
    const text = body.slice(hit.start, hit.end).replace(/[.,;:!?'"]+$/, '');
    const url = parseLinkUrl(text);
    if (url && hostAllowed(url.hostname, whitelist)) return [];
    // 句末的标点不算链接（标出那句时按句末断句）
    const end = hit.start + text.length;
    return [
      { start: hit.start, end, reason: linkMessages.notWhitelisted(url ? linkHost(url) : text) },
    ];
  });
}

/** 插入的图片与链接（见文件头）：标出的是「[图：标题]」与链接的写法 */
function insertFindings(channel: TicketChannel, inserts: ChannelInserts): ReplyCheckFinding[] {
  const findings: ReplyCheckFinding[] = [];
  if (inserts.unknownImages > 0) {
    findings.push({ excerpt: '插入的图片', reason: linkMessages.notInLibrary });
  }
  if (channel === 'amazon') {
    for (const image of inserts.images) {
      findings.push({ excerpt: imageExcerpt(image.title), reason: linkMessages.amazonUnsupported });
    }
    for (const link of inserts.links) {
      findings.push({ excerpt: linkDisplay(link.url), reason: linkMessages.amazonUnsupported });
    }
    return findings;
  }
  if (inserts.imageBytes > REPLY_IMAGES_MAX_BYTES) {
    findings.push({ excerpt: '插入的图片', reason: linkMessages.imagesTooLarge });
  }
  for (const link of inserts.links) {
    const url = parseLinkUrl(link.url);
    if (url && hostAllowed(url.hostname, inserts.whitelist)) continue;
    findings.push({
      excerpt: linkDisplay(link.url),
      reason: linkMessages.notWhitelisted(url ? linkHost(url) : link.url),
    });
  }
  return findings;
}

/** 渠道内容能力（规则项）：返回标出的句子（正文的在前，插入的图片与链接在后），空为通过 */
export function checkChannelContent(
  body: string,
  ticket: { readonly channel: TicketChannel; readonly site: Site },
  inserts: ChannelInserts = NO_INSERTS,
): ReplyCheckFinding[] {
  const hits: Hit[] = [...phoneHits(body, ticket.site)];
  const emails = matchAll(body, EMAIL_PATTERN, () => '亚马逊买家消息不能留站外联系方式（邮箱）');
  const inEmail = (hit: Hit) => emails.some((e) => hit.start >= e.start && hit.end <= e.end);
  const urls = matchAll(body, URL_PATTERN, (url) => `亚马逊买家消息不能有链接（${url}）`).filter(
    (hit) => !inEmail(hit),
  );
  if (ticket.channel === 'amazon') {
    hits.push(
      ...emails,
      ...urls,
      ...matchAll(body, OFFSITE_APPS, (app) => `亚马逊买家消息不能留站外联系方式（${app}）`),
      ...matchAll(body, EMOJI_PATTERN, () => '亚马逊买家消息不能有表情符号'),
      ...matchAll(body, KAOMOJI_PATTERN, (k) => `亚马逊买家消息不能有颜文字（${k}）`),
    );
  } else {
    hits.push(...whitelistHits(body, urls, inserts.whitelist));
  }
  return [...findingsOf(body, hits), ...insertFindings(ticket.channel, inserts)];
}

// ---------------------------------------------------------------- 语言一致

/** 语言的中文名（理由里用）；没列的写代码 */
const LANGUAGE_NAMES: Record<string, string> = {
  en: '英语',
  es: '西班牙语',
  fr: '法语',
  de: '德语',
  it: '意大利语',
  pt: '葡萄牙语',
  nl: '荷兰语',
  zh: '中文',
  ja: '日语',
  ko: '韩语',
  ru: '俄语',
  ar: '阿拉伯语',
};
const languageName = (code: string) => LANGUAGE_NAMES[code] ?? code;

/** 少于这么多个字母的不判（短句检测不准） */
const MIN_LETTERS = 20;

/** 文字的主要语言（ISO 639-1 小写）；太短或检测不可靠为 null */
export function detectLanguage(text: string): string | null {
  const letters = [...text].filter((ch) => /\p{L}/u.test(ch)).length;
  if (letters < MIN_LETTERS) return null;
  const result = eld.detect(text);
  if (!result.language || !result.isReliable()) return null;
  return result.language.toLowerCase();
}

/** zh-CN、zh_Hant 这类统一成主语言代码 */
function baseLanguage(code: string): string {
  return code.trim().toLowerCase().split(/[-_]/)[0]!;
}

/** 正文的第一句（语言不一致时标它） */
function firstSentence(body: string): string {
  const trimmed = body.trimStart();
  const offset = body.length - trimmed.length;
  return sentenceAt(body, offset, offset);
}

/**
 * 语言一致（规则项）：回复与客户来信的语言一致。客户语言用来信的原文语言（译文依据的），没有时检测来信正文；
 * 任何一方判不准就不拦
 */
export function checkLanguage(
  body: string,
  customer: { readonly language: string | null; readonly letterText: string | null },
): ReplyCheckFinding[] {
  const expected = customer.language
    ? baseLanguage(customer.language)
    : customer.letterText
      ? detectLanguage(customer.letterText)
      : null;
  if (!expected) return [];
  const actual = detectLanguage(body);
  if (!actual || actual === expected) return [];
  return [
    {
      excerpt: firstSentence(body),
      reason: `回复是${languageName(actual)}，客户来信是${languageName(expected)}：用客户的语言回复`,
    },
  ];
}

// ---------------------------------------------------------------- 不泄露内部信息

/** 正文里像订单号的：亚马逊 3-7-7 位数字，Shopify 订单名 #数字 */
const ORDER_NUMBER_PATTERN = /\b\d{3}-\d{7}-\d{7}\b|#\d{3,}\b/g;

/** 正文里像订单号的写法（去重，按出现先后） */
export function orderNumbersIn(body: string): string[] {
  return [...new Set([...body.matchAll(ORDER_NUMBER_PATTERN)].map((m) => m[0]))];
}

/** 生产厂的邮箱或发件域（来源规则里来源为生产厂的，小写） */
export interface ProducerPattern {
  readonly kind: 'address' | 'domain';
  readonly pattern: string;
}

/** 内部备注的原句至少这么长才比（太短的常用语会误判） */
const MIN_NOTE_SENTENCE = 20;

/**
 * 不泄露内部信息（规则项）：生产厂的邮箱与发件域、其他店铺的订单号（调用方按 orderNumbersIn 查过订单镜像，只在别的店铺有的传进来）、
 * 内部备注里的原句（第 55 张建表后传入）
 */
export function checkInternal(
  body: string,
  context: {
    readonly producers: readonly ProducerPattern[];
    readonly otherStoreOrders: ReadonlySet<string>;
    readonly internalNotes: readonly string[];
  },
): ReplyCheckFinding[] {
  const lower = body.toLowerCase();
  const hits: Hit[] = [];
  for (const producer of context.producers) {
    const needle = producer.pattern.toLowerCase();
    if (!needle) continue;
    for (let at = lower.indexOf(needle); at >= 0; at = lower.indexOf(needle, at + 1)) {
      hits.push({
        start: at,
        end: at + needle.length,
        reason: '出现了生产厂的邮箱或域名：生产厂不对客户露出',
      });
    }
  }
  for (const number of context.otherStoreOrders) {
    for (let at = body.indexOf(number); at >= 0; at = body.indexOf(number, at + 1)) {
      hits.push({
        start: at,
        end: at + number.length,
        reason: `出现了其他店铺的订单号 ${number}`,
      });
    }
  }
  for (const note of context.internalNotes) {
    for (const sentence of note.split(/(?<=[.!?])\s+|(?<=[。！？])|\n+/)) {
      const text = sentence.trim();
      if (text.length < MIN_NOTE_SENTENCE) continue;
      const at = body.indexOf(text);
      if (at >= 0) hits.push({ start: at, end: at + text.length, reason: '出现了内部备注的内容' });
    }
  }
  return findingsOf(body, hits);
}
