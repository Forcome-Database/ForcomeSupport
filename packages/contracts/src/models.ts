import { z } from 'zod';

/*
 * 模型接入层（合并期规格 3.2、4.6，ADR 0001、0012；合并期第 6 片，待办 07）：用途、思考开关、可选的模型、P25「模型」与
 * P26 模型熔断卡的接口输出。网关、熔断与调用记录在后端 integration，提示词与输出模式在后端 ai。
 */

// ---------------------------------------------------------------- 用途

/** 11 个用途，按 P25 表格的行序（原型 MODEL_USES） */
export const modelUses = [
  'translate',
  'summarize',
  'extract',
  'assess',
  'triage',
  'draft',
  'check',
  'knowledge',
  'judge',
  'embed',
  'rerank',
] as const;
export const modelUseSchema = z.enum(modelUses);
export type ModelUse = z.infer<typeof modelUseSchema>;

/** 对话类用途（有备用、思考、提示词与模式版本）；embed、rerank 不是对话 */
export const chatModelUses = [
  'translate',
  'summarize',
  'extract',
  'assess',
  'triage',
  'draft',
  'check',
  'knowledge',
  'judge',
] as const satisfies readonly ModelUse[];
export type ChatModelUse = (typeof chatModelUses)[number];
export function isChatModelUse(use: ModelUse): use is ChatModelUse {
  return (chatModelUses as readonly ModelUse[]).includes(use);
}

/** 用途的中文名（P25「用途」列、K28 抽屉标题、P26 模型熔断卡） */
export const modelUseLabels: Record<ModelUse, string> = {
  translate: '译文',
  summarize: '摘要',
  extract: '抽取',
  assess: '售后评估',
  triage: '分诊',
  draft: '草稿',
  check: '回复检查',
  knowledge: '知识',
  judge: '评测',
  embed: '嵌入',
  rerank: '重排',
};

/**
 * 与意图相关的三个用途（规格 4.4、4.6）：改主模型、思考开关、提示词版本、模式版本会暂停已放开的自动发送与已升档的格；
 * 备用模型要过硬规则层（P25 备用模型旁标「硬规则层已过 · 日期」或「未过 · 已停用」）
 */
export const intentBoundModelUses = [
  'triage',
  'draft',
  'check',
] as const satisfies readonly ModelUse[];
export function isIntentBoundModelUse(use: ModelUse): boolean {
  return (intentBoundModelUses as readonly ModelUse[]).includes(use);
}

/** 不设备用的用途：judge 的主模型就是对话类用途的备用（ADR 0012 第三批修订） */
export const noFallbackModelUses = ['judge'] as const satisfies readonly ModelUse[];

/** 坐席在界面上触发、固定关思考的用途（P25「思考」列下写「界面固定关」） */
export const uiThinkingOffModelUses = ['draft', 'check'] as const satisfies readonly ModelUse[];

// ---------------------------------------------------------------- 思考开关与模型

/** 后台一档的思考开关：模型默认（不透传）、关、开（ADR 0001 修订 2026-12-04） */
export const modelThinkings = ['default', 'off', 'on'] as const;
export const modelThinkingSchema = z.enum(modelThinkings);
export type ModelThinking = z.infer<typeof modelThinkingSchema>;
export const modelThinkingLabels: Record<ModelThinking, string> = {
  default: '模型默认',
  off: '关',
  on: '开',
};

/** 开思考时输出上限的下限（按「推理 + 正文」，ADR 0012 修订 2026-12-04）；没写的用途不限 */
export const MIN_OUTPUT_TOKENS_WITH_THINKING: Partial<Record<ModelUse, number>> = {
  draft: 8000,
  check: 6000,
};

/** 时限（秒）的范围：P25 的「时限」是后台一档的单次时限 */
export const MODEL_TIMEOUT_SECONDS_MIN = 5;
export const MODEL_TIMEOUT_SECONDS_MAX = 600;
export const MODEL_OUTPUT_TOKENS_MIN = 256;
export const MODEL_OUTPUT_TOKENS_MAX = 64000;

/** 模型的种类：对话、嵌入、重排 */
export const modelKinds = ['chat', 'embed', 'rerank'] as const;
export type ModelKind = (typeof modelKinds)[number];
export function modelKindOf(use: ModelUse): ModelKind {
  return use === 'embed' ? 'embed' : use === 'rerank' ? 'rerank' : 'chat';
}

/**
 * 可选的模型（NewAPI 网关上开通的，规格 4.6「映射」）：P25 主备模型的下拉只列这些。
 * 换渠道由网关负责；网关新开模型时在这里加一行（模型名照网关的写法）
 */
export const MODEL_CATALOG: Record<ModelKind, readonly string[]> = {
  chat: ['deepseek-v4.1-flash', 'gemini-3.5-flash', 'Qwen3.5-27B'],
  embed: ['text-embedding-3-small'],
  rerank: ['Qwen/Qwen3-Reranker-8B'],
};

/** 备用模型留空的写法（P25、K28、P26） */
export const NO_FALLBACK_LABEL = '未配置';

/** 备用模型硬规则层的结果（triage、draft、check 三行；由 ai 跑完写回，第 48 张） */
export const fallbackHardRuleResults = ['passed', 'failed'] as const;
export type FallbackHardRuleResult = (typeof fallbackHardRuleResults)[number];

// ---------------------------------------------------------------- 熔断与调用结果

/** 「用途 × 模型」的熔断状态 */
export const modelBreakerStates = ['closed', 'open', 'half_open'] as const;
export const modelBreakerStateSchema = z.enum(modelBreakerStates);
export type ModelBreakerState = z.infer<typeof modelBreakerStateSchema>;

/**
 * 一次模型调用的结果（integration.model_call.outcome）：成功；超时、5xx、网络错误、429 限流、输出被截断（finish_reason=length）、
 * 校验不合格（重试后仍不合格）计熔断失败；请求错误（其余 4xx）与调用方停止不计（规格 4.6）
 */
export const modelCallOutcomes = [
  'ok',
  'timeout',
  'server_error',
  'network',
  'rate_limited',
  'length',
  'invalid_output',
  'request_error',
  'aborted',
] as const;
export const modelCallOutcomeSchema = z.enum(modelCallOutcomes);
export type ModelCallOutcome = z.infer<typeof modelCallOutcomeSchema>;

/** 熔断打开的原因里的叫法（P25 横幅「5 分钟内超时 6 次」） */
export const modelFailureWords: Record<
  Exclude<ModelCallOutcome, 'ok' | 'request_error' | 'aborted'>,
  string
> = {
  timeout: '超时',
  server_error: '报错',
  network: '网络错误',
  rate_limited: '限流',
  length: '输出被截断',
  invalid_output: '校验不合格',
};

/** 调用的档位：后台、界面（关思考、不进重试）、批量（回放评测与批量嵌入，走半额限速） */
export const modelCallTiers = ['background', 'interactive', 'batch'] as const;
export type ModelCallTier = (typeof modelCallTiers)[number];

// ---------------------------------------------------------------- P25 模型（GET / PUT /api/settings/models）

const isoDateTime = z.iso.datetime();

/** 实际型号与配置名不一致（integration.model_observed）：在模型名下写「实际 xxx」并标黄 */
export const modelDriftSchema = z.object({
  actualModel: z.string(),
  firstSeenAt: isoDateTime,
});
export type ModelDrift = z.infer<typeof modelDriftSchema>;

/** 用途的状态列：正常；主模型熔断、已切到备用；主模型熔断、没有可用的备用（排队重试） */
export const modelUseStatusSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('normal') }),
  z.object({ kind: z.literal('fallback'), since: isoDateTime }),
  z.object({ kind: z.literal('open'), since: isoDateTime }),
]);
export type ModelUseStatus = z.infer<typeof modelUseStatusSchema>;

/** 可选的提示词或模式版本（K28 下拉）：版本号、登记时刻与登记人（代码里写的），模式另有叫法 */
export const modelVersionOptionSchema = z.object({
  version: z.string(),
  label: z.string(),
});
export type ModelVersionOption = z.infer<typeof modelVersionOptionSchema>;

/** P25 的一行 */
export const modelUseRowSchema = z.object({
  use: modelUseSchema,
  /** 行版本（乐观并发：保存时带上，别人先保存了返回 409） */
  version: z.number().int(),
  primaryModel: z.string(),
  /** 备用模型；留空为 null（写「未配置」），embed、rerank 没有备用（写「—」） */
  fallbackModel: z.string().nullable(),
  /** 思考开关；embed、rerank 为 null（写「—」） */
  thinking: modelThinkingSchema.nullable(),
  /** 输出上限（tokens）；embed、rerank 为 null */
  maxOutputTokens: z.number().int().nullable(),
  /** 后台一档的单次时限（秒） */
  timeoutSeconds: z.number().int(),
  /** 提示词版本、模式版本；embed、rerank 为 null */
  promptVersion: z.string().nullable(),
  schemaVersion: z.string().nullable(),
  /**
   * 备用模型的硬规则层（只有 triage、draft、check 且配了备用）：过的是现在这个备用才算已过；没跑过、没过、或过的是之前的备用都按
   * 未过（备用停用，规格 4.6「新配的备用跑完之前同样按未过处理」），at 为最近一次跑完的时刻（没跑过为 null）
   */
  fallbackHardRule: z
    .object({ result: z.enum(fallbackHardRuleResults), at: isoDateTime.nullable() })
    .nullable(),
  drift: z.object({
    primary: modelDriftSchema.nullable(),
    fallback: modelDriftSchema.nullable(),
  }),
  status: modelUseStatusSchema,
  /** 主模型熔断打开时：打开时刻、原因（「5 分钟内超时 6 次」）与自动试探时刻 */
  breaker: z.object({ openedAt: isoDateTime, reason: z.string(), probeAt: isoDateTime }).nullable(),
  /** 近 24 小时：调用次数、失败率（0–1）、成本（美元，两位小数的字符串；没有单价的调用不计） */
  last24h: z.object({
    calls: z.number().int().nonnegative(),
    failureRate: z.number().min(0).max(1),
    costUsd: z.string(),
  }),
});
export type ModelUseRow = z.infer<typeof modelUseRowSchema>;

/** GET /api/settings/models：11 行 + 下拉的选项 */
export const modelSettingsSchema = z.object({
  /** 服务端此刻（保存成功浮层写「几点保存」） */
  now: isoDateTime,
  rows: z.array(modelUseRowSchema),
  catalog: z.object({
    chat: z.array(z.string()),
    embed: z.array(z.string()),
    rerank: z.array(z.string()),
  }),
  /** 每个对话类用途可选的提示词版本与模式版本（ai 登记的，新的在前） */
  versions: z.record(
    z.string(),
    z.object({
      prompts: z.array(modelVersionOptionSchema),
      schemas: z.array(modelVersionOptionSchema),
    }),
  ),
});
export type ModelSettings = z.infer<typeof modelSettingsSchema>;

/** K28 抽屉里可改的字段（「确定」后进保存栏） */
export const modelUseEditSchema = z.object({
  use: modelUseSchema,
  version: z.number().int(),
  primaryModel: z.string().min(1),
  fallbackModel: z.string().min(1).nullable(),
  thinking: modelThinkingSchema.nullable(),
  maxOutputTokens: z
    .number()
    .int()
    .min(MODEL_OUTPUT_TOKENS_MIN)
    .max(MODEL_OUTPUT_TOKENS_MAX)
    .nullable(),
  timeoutSeconds: z.number().int().min(MODEL_TIMEOUT_SECONDS_MIN).max(MODEL_TIMEOUT_SECONDS_MAX),
  promptVersion: z.string().min(1).nullable(),
  schemaVersion: z.string().min(1).nullable(),
});
export type ModelUseEdit = z.infer<typeof modelUseEditSchema>;

/** PUT /api/settings/models：保存栏一次保存几行；只记改了的行 */
export const modelSettingsSaveSchema = z.object({
  changes: z.array(modelUseEditSchema).min(1).max(modelUses.length),
});
export type ModelSettingsSave = z.infer<typeof modelSettingsSaveSchema>;

/**
 * K28「会被暂停的意图与格」（第 47、51 张经「暂停对象」接口接上，本张接口先返回空）：POST /api/settings/models/pause-preview
 * 带保存栏里的改动，返回会被暂停的对象；为空时保存不弹二次确认
 */
export const modelPausePreviewSchema = z.object({
  items: z.array(z.object({ kind: z.enum(['intent', 'cell']), label: z.string() })),
});
export type ModelPausePreview = z.infer<typeof modelPausePreviewSchema>;

// ---------------------------------------------------------------- P26 模型熔断卡（GET /api/system/model-breakers）

export const modelBreakerRowSchema = z.object({
  use: modelUseSchema,
  primaryModel: z.string(),
  fallbackModel: z.string().nullable(),
  /** 主模型的熔断状态 */
  state: modelBreakerStateSchema,
  /** 打开（或半开）时：打开时刻与自动试探时刻 */
  openedAt: isoDateTime.nullable(),
  probeAt: isoDateTime.nullable(),
  /** 备用能不能用（没配、硬规则层未过、备用也熔断时为 false：「未配置备用 · 排队重试」） */
  fallbackUsable: z.boolean(),
  /** 近 24 小时熔断打开的次数（「近 24h 切换」） */
  switches24h: z.number().int().nonnegative(),
});
export type ModelBreakerRow = z.infer<typeof modelBreakerRowSchema>;

export const modelBreakerCardSchema = z.object({
  /** 服务端此刻 */
  now: isoDateTime,
  rows: z.array(modelBreakerRowSchema),
  /** 排队等 AI 的来信（第 18 张经端口接上；为空时这一行不显示） */
  backlog: z.object({ count: z.number().int().positive(), earliest: isoDateTime }).nullable(),
});
export type ModelBreakerCard = z.infer<typeof modelBreakerCardSchema>;
