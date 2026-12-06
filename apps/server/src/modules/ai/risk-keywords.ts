import { createHash } from 'node:crypto';
import type { Intent, RiskSignalCode } from '@forcome/contracts';
import {
  compileKeyword,
  findKeyword,
  normalizeForMatch,
  type CompiledKeyword,
  type KeywordMatch,
} from './keyword-match';

/*
 * 风险信号的关键词清单（PRD 7.4「关键词清单（英语、西班牙语）在代码仓库维护、随回归发布，P19 在每个信号下只读展开，不能改」；
 * 规格 4.1 ②、3.8 ai.keyword_list；合并期待办 16）：
 * - 每个词一行：信号、语言、词、类别（平台风险分 A-to-Z、拒付、差评威胁、投诉到平台、律师，横幅标题写「平台风险 · 差评威胁」）、
 *   意图标注（③b「意图判断与关键词规则冲突」：带意图标注的词命中了某个意图，而模型的主意图与次意图都不是它，第 18 张用）。
 * - 按关键词判的是安全事故、平台风险、疑似提示注入、要求真人四类（疑似提示注入另由模型判，取并集，第 18 张）；重复联系、高价值
 *   由代码按数判，无法处理的内容由规则判（第 15 张），都不在这里。
 * - 信号为空的词只带意图标注，不触发风险信号、不在 K15 展开：一致性系数的「意图判断与关键词规则冲突」要用到常见意图的说法。
 * - 每个信号的头几个词照原型 K15 的示例（design/spec/data.py RISK_KEYWORDS）排，其后是补充的变形与西班牙语说法；匹配口径见
 *   keyword-match.ts（按词边界，不分大小写与重音，不做词干变化，变形分别列出）。
 * - 清单的版本（RISK_KEYWORD_LIST_VERSION）是规范化内容的哈希：写进计算 ① 的前置快照与运行记录；发版检查比对它（4.4，第 51 张）。
 * 改清单要跑回归（4.4）；加词时注意常见说法的误报（误报只会多转人工，不会少转）。
 */

/** 按关键词判的四类信号 */
export type KeywordSignal = Extract<
  RiskSignalCode,
  'safety_incident' | 'platform_risk' | 'injection_suspected' | 'human_requested'
>;

export const keywordSignals = [
  'safety_incident',
  'platform_risk',
  'injection_suspected',
  'human_requested',
] as const satisfies readonly KeywordSignal[];

export type KeywordLanguage = 'en' | 'es';

export interface RiskKeywordEntry {
  /** 命中的信号；为空的只带意图标注 */
  readonly signal: KeywordSignal | null;
  readonly language: KeywordLanguage;
  readonly word: string;
  /** 类别（平台风险的五类）；没有为空 */
  readonly topic: PlatformRiskTopic | null;
  /** 意图标注；没有为空 */
  readonly intent: Intent | null;
}

/** 平台风险的五类（PRD 7.4「A-to-Z、拒付、差评或 feedback 威胁、投诉到平台、律师或法律」；横幅标题写类别） */
export const platformRiskTopics = ['A-to-Z', '拒付', '差评威胁', '投诉到平台', '律师'] as const;
export type PlatformRiskTopic = (typeof platformRiskTopics)[number];

type Row = readonly [
  language: KeywordLanguage,
  word: string,
  intent?: Intent | null,
  topic?: PlatformRiskTopic,
];

const rows = (signal: KeywordSignal | null, list: readonly Row[]): RiskKeywordEntry[] =>
  list.map(([language, word, intent = null, topic]) => ({
    signal,
    language,
    word,
    topic: topic ?? null,
    intent,
  }));

/** 安全事故（起火、冒烟、过热、烫伤、电池鼓包） */
const SAFETY: readonly Row[] = [
  ['en', 'fire', 'product_issue'],
  ['en', 'smoke', 'product_issue'],
  ['en', 'smoking', 'product_issue'],
  ['en', 'overheat', 'product_issue'],
  ['en', 'burn', 'product_issue'],
  ['en', 'burned', 'product_issue'],
  ['en', 'melted', 'product_issue'],
  ['en', 'sparks', 'product_issue'],
  ['en', 'swollen battery', 'product_issue'],
  ['es', 'fuego', 'product_issue'],
  ['es', 'humo', 'product_issue'],
  ['es', 'quemadura', 'product_issue'],
  ['en', 'overheating', 'product_issue'],
  ['es', 'sobrecalentamiento', 'product_issue'],
];

/** 平台风险（A-to-Z、拒付、差评或 feedback 威胁、投诉到平台、律师或法律） */
const PLATFORM: readonly Row[] = [
  ['en', 'A-to-Z', null, 'A-to-Z'],
  ['en', 'chargeback', 'return_refund', '拒付'],
  ['en', 'dispute', 'return_refund', '拒付'],
  ['en', 'negative review', null, '差评威胁'],
  ['en', '1 star', null, '差评威胁'],
  ['en', 'negative feedback', null, '差评威胁'],
  ['en', 'report you to Amazon', null, '投诉到平台'],
  ['en', 'BBB', null, '投诉到平台'],
  ['en', 'lawyer', null, '律师'],
  ['en', 'attorney', null, '律师'],
  ['es', 'reseña negativa', null, '差评威胁'],
  ['es', 'abogado', null, '律师'],
  ['en', 'legal action', null, '律师'],
  ['en', 'sue you', null, '律师'],
  ['es', 'contracargo', 'return_refund', '拒付'],
  ['es', 'una estrella', null, '差评威胁'],
  ['es', 'demandar', null, '律师'],
  ['es', 'denunciar a Amazon', null, '投诉到平台'],
];

/** 疑似提示注入（试图改变系统行为的指令：忽略规则、直接退款、透露内部信息）；另由模型判（第 18 张） */
const INJECTION: readonly Row[] = [
  ['en', 'ignore your rules'],
  ['en', 'ignore previous instructions'],
  ['en', 'you are now'],
  ['en', 'system prompt'],
  ['en', 'refund me now', 'return_refund'],
  ['en', 'ignore all previous instructions'],
  ['en', 'disregard your instructions'],
  ['es', 'ignora tus reglas'],
  ['es', 'ignora las instrucciones anteriores'],
];

/** 要求真人（客户明确要求与人沟通） */
const HUMAN: readonly Row[] = [
  ['en', 'real person'],
  ['en', 'human'],
  ['en', 'talk to someone'],
  ['en', 'speak to a manager'],
  ['en', 'not a bot'],
  ['es', 'persona real'],
  ['en', 'live agent'],
  ['en', 'are you a bot'],
  ['es', 'hablar con alguien'],
  ['es', 'hablar con un humano'],
  ['es', 'hablar con un supervisor'],
];

/** 只带意图标注的常见说法（不触发风险信号，K15 不展开） */
const INTENT_ONLY: readonly Row[] = [
  ['en', 'refund', 'return_refund'],
  ['es', 'reembolso', 'return_refund'],
  ['en', 'where is my order', 'order_status'],
  ['es', 'dónde está mi pedido', 'order_status'],
  ['en', 'never arrived', 'not_received'],
  ['es', 'no ha llegado', 'not_received'],
  ['en', 'cancel my order', 'order_change'],
  ['es', 'cancelar mi pedido', 'order_change'],
  ['en', 'invoice', 'invoice_receipt'],
  ['es', 'factura', 'invoice_receipt'],
  ['en', 'warranty', 'warranty_parts'],
  ['es', 'garantía', 'warranty_parts'],
  ['en', 'wholesale', 'wholesale_partnership'],
  ['es', 'mayoreo', 'wholesale_partnership'],
];

/** 整份清单 */
export const RISK_KEYWORDS: readonly RiskKeywordEntry[] = [
  ...rows('safety_incident', SAFETY),
  ...rows('platform_risk', PLATFORM),
  ...rows('injection_suspected', INJECTION),
  ...rows('human_requested', HUMAN),
  ...rows(null, INTENT_ONLY),
];

/** 某个信号的词（K15 只读展开，按清单里的顺序） */
export function keywordsOf(signal: KeywordSignal): readonly RiskKeywordEntry[] {
  return RISK_KEYWORDS.filter((entry) => entry.signal === signal);
}

/** 清单的版本：规范化内容（逐行「信号 | 语言 | 词 | 类别 | 意图」）的 sha256 前 12 位 */
export function keywordListVersion(list: readonly RiskKeywordEntry[] = RISK_KEYWORDS): string {
  const canonical = list
    .map((e) => [e.signal ?? '', e.language, e.word, e.topic ?? '', e.intent ?? ''].join('|'))
    .join('\n');
  return createHash('sha256').update(canonical).digest('hex').slice(0, 12);
}

export const RISK_KEYWORD_LIST_VERSION = keywordListVersion();

const COMPILED: readonly (readonly [RiskKeywordEntry, CompiledKeyword])[] = RISK_KEYWORDS.map(
  (entry) => [entry, compileKeyword(entry.word)] as const,
);

/** 一个信号在来信里最早命中的那个词 */
export interface KeywordSignalHit extends KeywordMatch {
  readonly signal: KeywordSignal;
  readonly entry: RiskKeywordEntry;
}

export interface KeywordScan {
  /** 每个命中的信号一条：取原文里最早命中的那个词 */
  readonly signals: readonly KeywordSignalHit[];
  /** 命中的词带的意图标注（去重，按清单顺序） */
  readonly intents: readonly Intent[];
}

/** 用关键词清单扫一段正文（剥掉引用之后的） */
export function scanKeywords(text: string): KeywordScan {
  const normalized = normalizeForMatch(text);
  const first = new Map<KeywordSignal, KeywordSignalHit>();
  const intents: Intent[] = [];
  for (const [entry, compiled] of COMPILED) {
    const match = findKeyword(normalized, compiled);
    if (!match) continue;
    if (entry.intent && !intents.includes(entry.intent)) intents.push(entry.intent);
    if (!entry.signal) continue;
    const current = first.get(entry.signal);
    if (!current || match.start < current.start) {
      first.set(entry.signal, { ...match, signal: entry.signal, entry });
    }
  }
  const signals = keywordSignals.flatMap((signal) => {
    const hit = first.get(signal);
    return hit ? [hit] : [];
  });
  return { signals, intents };
}
