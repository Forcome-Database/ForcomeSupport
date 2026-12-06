import { z } from 'zod';
import { intentSchema } from './intents';
import { ticketPrioritySchema, type TicketPriority } from './ticket';

/*
 * 风险信号（PRD 7.4 R-RS；规格 4.1 ②、③b、3.8 ai.risk_signal_config；合并期待办 16）：
 * - 7 个信号的键、中文名、优先级与 P19「风险信号」页签（K15）上的写法。顺序照原型 K15（data.RISK_SIGNALS），中文名与优先级照
 *   PRD 7.4 表（重复联系 v2.54 改「紧急」）。键一旦落库（ticket_message.risk_signals、审计）不改名。
 * - 「锁定」的信号不能关（17-6）；只有重复联系、高价值可关（关闭二次确认、记审计）；高价值阈值可改（默认 $300）。
 * - 平台风险、重复联系、高价值、要求真人四类有「命中后预先起草」开关（默认开）；其余三类不起草（参考草稿随第 21 张）。
 * - 命中记录（riskSignalHitSchema）记在来信上（ticket.ticket_message.risk_signals）：信号、原文片段、命中来源；关键词命中另带
 *   命中的那段在片段里的位置（横幅加粗）与类别（平台风险的「差评威胁」等）；重复联系、高价值由代码判，带判定用的数；无法处理的内容
 *   （第 15 张，① 短路判）带是哪种情形与判出的语言。来信上的风险信号只有这一种写法（第 15、16 张合并时统一；「无法处理的内容」的键
 *   沿用第 15 张先落库的 unprocessable）。
 */

/** 7 个风险信号的键，顺序照原型 K15 */
export const riskSignalCodes = [
  'safety_incident',
  'platform_risk',
  'injection_suspected',
  'repeat_contact',
  'high_value',
  'human_requested',
  'unprocessable',
] as const;
export const riskSignalCodeSchema = z.enum(riskSignalCodes);
export type RiskSignalCode = z.infer<typeof riskSignalCodeSchema>;

/** 风险信号「无法处理的内容」的键（① 短路判，第 15 张） */
export const UNPROCESSABLE_SIGNAL = 'unprocessable' satisfies RiskSignalCode;

/** 「无法处理的内容」的三种情形（PRD 7.4、E-16、R-LG-02） */
export const unprocessableKinds = ['attachments_only', 'garbled', 'unsupported_language'] as const;
export const unprocessableKindSchema = z.enum(unprocessableKinds);
export type UnprocessableKind = z.infer<typeof unprocessableKindSchema>;

/** 中文名（PRD 7.4「信号」列） */
export const riskSignalLabels: Record<RiskSignalCode, string> = {
  safety_incident: '安全事故',
  platform_risk: '平台风险',
  injection_suspected: '疑似提示注入',
  repeat_contact: '重复联系',
  high_value: '高价值',
  human_requested: '要求真人',
  unprocessable: '无法处理的内容',
};

/** 命中后的优先级（PRD 7.4「优先级」列；重复联系 v2.54 由「高」改「紧急」） */
export const riskSignalPriorities: Record<RiskSignalCode, TicketPriority> = {
  safety_incident: 'urgent',
  platform_risk: 'urgent',
  injection_suspected: 'high',
  repeat_contact: 'urgent',
  high_value: 'high',
  human_requested: 'high',
  unprocessable: 'normal',
};

/** 可以关的信号（二次确认、记审计）；其余锁定，写「不可关闭」（17-6） */
export const switchableRiskSignals = [
  'repeat_contact',
  'high_value',
] as const satisfies readonly RiskSignalCode[];
export type SwitchableRiskSignal = (typeof switchableRiskSignals)[number];

/** 有「命中后预先起草」开关的四类（默认开）；其余三类写「不起草」 */
export const predraftRiskSignals = [
  'platform_risk',
  'repeat_contact',
  'high_value',
  'human_requested',
] as const satisfies readonly RiskSignalCode[];
export type PredraftRiskSignal = (typeof predraftRiskSignals)[number];

/** 高价值阈值的默认值（美元，PRD 7.4、Q-10） */
export const DEFAULT_HIGH_VALUE_USD = 300;
/** 高价值阈值能填的范围（整美元） */
export const HIGH_VALUE_USD_RANGE = { min: 1, max: 100_000 } as const;

/** 优先级的高低（比较用）：紧急 > 高 > 普通 */
const PRIORITY_RANK: Record<TicketPriority, number> = { normal: 0, high: 1, urgent: 2 };

/** 两个优先级取高的 */
export function higherPriority(a: TicketPriority, b: TicketPriority): TicketPriority {
  return PRIORITY_RANK[a] >= PRIORITY_RANK[b] ? a : b;
}

/** 升一级（普通 → 高 → 紧急；紧急不变） */
export function raisePriority(priority: TicketPriority): TicketPriority {
  return priority === 'normal' ? 'high' : 'urgent';
}

/** 优先级的高低（排序用，数大的高） */
export function priorityRank(priority: TicketPriority): number {
  return PRIORITY_RANK[priority];
}

// ---------------------------------------------------------------- 命中记录

/**
 * 命中来源（PRD 7.4「命中来源（关键词规则、模型，或两者）」）：keyword 关键词规则；model 模型（第 18 张）；both 两者都命中；
 * code 重复联系、高价值由代码按数判；rule 无法处理的内容由规则判（第 15 张）
 */
export const riskHitSources = ['keyword', 'model', 'both', 'code', 'rule'] as const;
export const riskHitSourceSchema = z.enum(riskHitSources);
export type RiskHitSource = z.infer<typeof riskHitSourceSchema>;

/** 命中来源的写法（横幅「· 关键词规则与模型 ·」）；由代码按数判的不写 */
export const riskHitSourceLabels: Record<RiskHitSource, string | null> = {
  keyword: '关键词规则',
  model: '模型',
  both: '关键词规则与模型',
  code: null,
  rule: null,
};

/** 高价值按什么判的：这一单的订单金额，或客户累计消费 */
export const highValueBases = ['order', 'lifetime'] as const;
export type HighValueBasis = (typeof highValueBases)[number];

/** 一条命中记录（写在来信上，P03 转人工横幅与审计读它） */
export const riskSignalHitSchema = z.object({
  code: riskSignalCodeSchema,
  /** 原文片段（剥掉引用后的正文里命中的那一句的一段；代码判的为空串） */
  excerpt: z.string(),
  /** 命中来源；第 15 张先落库的「无法处理的内容」没有这一项，读时按代码判的算 */
  source: riskHitSourceSchema.default('code'),
  /** 命中的那段在片段里的位置 [起, 止)（横幅里加粗）；模型给的片段没有 */
  highlight: z.tuple([z.int().nonnegative(), z.int().nonnegative()]).nullable().optional(),
  /** 关键词的类别（平台风险的「A-to-Z」「差评威胁」等，横幅标题里写）；没有为空 */
  topic: z.string().nullable().optional(),
  /** 重复联系：判定时的次数 */
  repeatCount: z.int().nonnegative().optional(),
  /** 高价值：按订单金额还是累计消费、那个数（美元）与当时的阈值 */
  highValue: z
    .object({
      basis: z.enum(highValueBases),
      amountUsd: z.string(),
      thresholdUsd: z.int(),
    })
    .optional(),
  /** 无法处理的内容：是哪种情形 */
  detail: unprocessableKindSchema.optional(),
  /** 无法处理的内容：判出的语言（英西以外的语言时，ISO 639-1） */
  language: z.string().optional(),
});
export type RiskSignalHit = z.infer<typeof riskSignalHitSchema>;

// ---------------------------------------------------------------- P19「风险信号」页签（K15）

/** 关键词清单里的一个词（只读展开；在代码仓库维护，随发版） */
export const riskKeywordSchema = z.object({
  language: z.enum(['en', 'es']),
  word: z.string(),
  /** 带意图标注的词（③b「意图判断与关键词规则冲突」用）；没有为空 */
  intent: intentSchema.nullable(),
});
export type RiskKeyword = z.infer<typeof riskKeywordSchema>;

/** 页签里的一行信号 */
export const riskSignalRowSchema = z.object({
  code: riskSignalCodeSchema,
  priority: ticketPrioritySchema,
  /** 锁定、不可关闭 */
  locked: z.boolean(),
  enabled: z.boolean(),
  /** 命中后预先起草；没有这个开关的三类为空（「不起草」） */
  predraft: z.boolean().nullable(),
  /** 关键词清单；不按关键词判的（重复联系、高价值、无法处理的内容）为空 */
  keywords: z.array(riskKeywordSchema).nullable(),
  /** 关闭影响：近 30 天按这个信号转人工的来信封数（只给可关的两类）；其余为空 */
  handoffs30d: z.int().nonnegative().nullable(),
});
export type RiskSignalRow = z.infer<typeof riskSignalRowSchema>;

/** GET /api/settings/rules/risk-signals */
export const riskSignalSettingsSchema = z.object({
  /** 配置版本（保存时带上，别人先保存过时 409，G7） */
  version: z.int().positive(),
  /** 服务器时刻（保存成功浮层的「（周敏 10:24）」） */
  now: z.iso.datetime(),
  highValueThresholdUsd: z.int(),
  /**
   * 改高价值阈值的影响要用的：近 30 天高价值判定所依据的金额（美元，每封来信取订单金额与累计消费中较大的那个；没有为空），
   * 前端按新阈值数出「约少 / 约多转人工 N 封」
   */
  highValueAmounts30d: z.array(z.number()),
  signals: z.array(riskSignalRowSchema),
});
export type RiskSignalSettings = z.infer<typeof riskSignalSettingsSchema>;

/** PUT /api/settings/rules/risk-signals：可改的几项，整份提交 */
export const riskSignalSettingsUpdateSchema = z.object({
  version: z.int().positive(),
  repeatContactEnabled: z.boolean(),
  highValueEnabled: z.boolean(),
  highValueThresholdUsd: z.int().min(HIGH_VALUE_USD_RANGE.min).max(HIGH_VALUE_USD_RANGE.max),
  predraft: z.object({
    platform_risk: z.boolean(),
    repeat_contact: z.boolean(),
    high_value: z.boolean(),
    human_requested: z.boolean(),
  } satisfies Record<PredraftRiskSignal, z.ZodBoolean>),
});
export type RiskSignalSettingsUpdate = z.infer<typeof riskSignalSettingsUpdateSchema>;

/** 近 30 天按新阈值会多或少转人工几封（K15 改阈值的二次确认）：正数为多、负数为少 */
export function highValueThresholdImpact(
  amounts: readonly number[],
  from: number,
  to: number,
): number {
  const over = (threshold: number) => amounts.filter((amount) => amount > threshold).length;
  return over(to) - over(from);
}

// ---------------------------------------------------------------- 系统标签

/** 系统标签（不占 R-TG-01 的 5 个名额，坐席不能去掉）：目前只有「安全事故」（18-7） */
export const systemTagCodes = ['safety_incident'] as const;
export const systemTagCodeSchema = z.enum(systemTagCodes);
export type SystemTagCode = z.infer<typeof systemTagCodeSchema>;
export const systemTagLabels: Record<SystemTagCode, string> = { safety_incident: '安全事故' };

/** 去掉系统标签「安全事故」（AC-AI-36）：原因必填 */
export const removeSafetyTagRequestSchema = z.object({
  reason: z.string().trim().min(1, '请填写去掉的原因').max(500),
});
export type RemoveSafetyTagRequest = z.infer<typeof removeSafetyTagRequestSchema>;

/** 去掉安全事故标签被拒的说法 */
export const safetyTagMessages = {
  reasonRequired: '请填写去掉的原因',
  notTagged: '这张工单没有「安全事故」标签',
} as const;
