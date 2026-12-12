import { z } from 'zod';
import { platformSchema } from './channel';
import { intentLabels, intentSchema, type Intent } from './intents';

/*
 * 处理说明（P19「处理说明」页签，原型 StatesAdmin K21；PRD P19、R-ST-04、R-KB-05；规格 3.8 ai.intent_flow_version、4.4；合并期待办 43）：
 * - 每个意图五段说明（适用与不适用、处理步骤、何时给哪种方案、3 版草稿如何区分、语气与禁忌）与正反例（各最多 2 条），按「意图 × 范围」
 *   各自编号成版本：草稿 → 发布 → 被取代，版本只增不改；回滚是用选中那一版的内容再发布一个新版本。
 * - 范围照 ConfigScope（全局 → 平台 → 店铺）；写入只收全局与店铺两种，平台范围拒绝（协调者 2026-12-11 定，以后要开平台层界面与接口一起加）。
 * - 「适用与不适用」与正反例决定分诊判到哪个意图，属于意图本身（R-ST-04「意图只能全局配置」），只能全局；店铺只能覆盖其余四段。
 *   店铺覆盖是写在全局那段之后的一段本店铺口径（按段补充，不是替换），起草时拼成「全局正文 + 本店铺（店铺名）的口径，与上文冲突时以此为准：……」。
 * - 结构化部分（需要的信息、预取、允许的动作与前置条件、能不能放开自动发送）在代码里，随发版，这里只读展示。
 * - 本周修改建议（R-KB-05、19-8）：每周一按上周坐席修改、拒绝与意图纠正 ✦ 起草，每条写改哪一段、改成什么、依据哪几张工单；
 *   客服主管逐条采纳（写进该意图的全局草稿，照常过发布门）或忽略（记审计）。
 * 键一旦落库（版本、审计、建议）不改名。
 */

/** 五段的键，顺序照原型 K21 */
export const instructionSections = [
  'applicability',
  'steps',
  'schemes',
  'versions',
  'tone',
] as const;
export const instructionSectionSchema = z.enum(instructionSections);
export type InstructionSection = z.infer<typeof instructionSectionSchema>;

/** 段名（原型 K21 逐字） */
export const instructionSectionLabels: Record<InstructionSection, string> = {
  applicability: '适用与不适用',
  steps: '处理步骤',
  schemes: '何时给哪种方案',
  versions: '3 版草稿如何区分',
  tone: '语气与禁忌',
};

/** 店铺可以覆盖的四段（「适用与不适用」只能全局） */
export const storeOverridableSections = ['steps', 'schemes', 'versions', 'tone'] as const;
export const storeOverridableSectionSchema = z.enum(storeOverridableSections);
export type StoreOverridableSection = z.infer<typeof storeOverridableSectionSchema>;

export function isStoreOverridable(
  section: InstructionSection,
): section is StoreOverridableSection {
  return (storeOverridableSections as readonly string[]).includes(section);
}

/** 一段的字数上限 */
export const INSTRUCTION_SECTION_MAX = 2000;
/** 正例、反例各最多几条（原型 K21、规格 3.8「正反例（各 2 条）」） */
export const INSTRUCTION_EXAMPLES_PER_KIND = 2;
/** 正反例的来信原文上限 */
export const INSTRUCTION_EXAMPLE_MAX = 500;
/** 正反例的补充说明上限（正例的情形「轨迹停滞」、反例的次意图） */
export const INSTRUCTION_EXAMPLE_NOTE_MAX = 60;

const sectionText = z.string().max(INSTRUCTION_SECTION_MAX);

/** 全局五段（空串 = 这一段没写；「适用与不适用」发布时必填） */
export const instructionSectionsSchema = z.object({
  applicability: sectionText,
  steps: sectionText,
  schemes: sectionText,
  versions: sectionText,
  tone: sectionText,
});
export type InstructionSections = z.infer<typeof instructionSectionsSchema>;

/** 店铺（或平台）的覆盖：四段各一段补充，null = 这一段不覆盖 */
export const instructionOverridesSchema = z.object({
  steps: sectionText.nullable(),
  schemes: sectionText.nullable(),
  versions: sectionText.nullable(),
  tone: sectionText.nullable(),
});
export type InstructionOverrides = z.infer<typeof instructionOverridesSchema>;

export const NO_INSTRUCTION_OVERRIDES: InstructionOverrides = {
  steps: null,
  schemes: null,
  versions: null,
  tone: null,
};

/** 覆盖了几段（P18「覆盖项」的「处理说明 N」按段计） */
export function overriddenSectionCount(overrides: InstructionOverrides): number {
  return storeOverridableSections.filter((section) => overrides[section] !== null).length;
}

export const instructionExampleKinds = ['positive', 'negative'] as const;
export const instructionExampleKindSchema = z.enum(instructionExampleKinds);
export type InstructionExampleKind = z.infer<typeof instructionExampleKindSchema>;
export const instructionExampleKindLabels: Record<InstructionExampleKind, string> = {
  positive: '正例',
  negative: '反例',
};

/** 一条正例或反例：来信原文与判到哪个意图（正例是本意图，反例是该归的意图） */
export const instructionExampleSchema = z.object({
  kind: instructionExampleKindSchema,
  text: z.string().trim().min(1).max(INSTRUCTION_EXAMPLE_MAX),
  intent: intentSchema,
  /** 补充说明：正例的情形（如「轨迹停滞」），反例的次意图等；没有为 null */
  note: z.string().trim().min(1).max(INSTRUCTION_EXAMPLE_NOTE_MAX).nullable(),
  /** 「从工单添加」的来源工单号；手写的为 null */
  ticketNumber: z.string().nullable(),
});
export type InstructionExample = z.infer<typeof instructionExampleSchema>;

/** 正反例的校验：正例判到本意图、反例判到别的意图，各最多 2 条；不对时返回报错 */
export function instructionExamplesError(
  intent: Intent,
  examples: readonly InstructionExample[],
): string | null {
  for (const kind of instructionExampleKinds) {
    if (examples.filter((e) => e.kind === kind).length > INSTRUCTION_EXAMPLES_PER_KIND) {
      return `${instructionExampleKindLabels[kind]}最多 ${INSTRUCTION_EXAMPLES_PER_KIND} 条`;
    }
  }
  if (examples.some((e) => e.kind === 'positive' && e.intent !== intent)) {
    return `正例要判到本意图「${intentLabels[intent]}」`;
  }
  if (examples.some((e) => e.kind === 'negative' && e.intent === intent)) {
    return '反例要判到别的意图';
  }
  return null;
}

/** 正反例的判定写法：「本意图 · 轨迹停滞」「到货问题」 */
export function instructionExampleVerdict(example: InstructionExample): string {
  const head = example.kind === 'positive' ? '本意图' : intentLabels[example.intent];
  return example.note ? `${head} · ${example.note}` : head;
}

// ---------------------------------------------------------------- 范围与版本

/**
 * 处理说明的范围：全局（两者都空）、平台或店铺。写入接口只收全局与店铺（platform 不为空的拒绝）；读与取值照三层
 */
export const instructionScopeSchema = z.object({
  platform: platformSchema.nullable(),
  storeId: z.uuid().nullable(),
});
export type InstructionScope = z.infer<typeof instructionScopeSchema>;

export const GLOBAL_INSTRUCTION_SCOPE: InstructionScope = { platform: null, storeId: null };

export const instructionVersionStatuses = ['draft', 'published', 'superseded'] as const;
export const instructionVersionStatusSchema = z.enum(instructionVersionStatuses);
export type InstructionVersionStatus = z.infer<typeof instructionVersionStatusSchema>;
export const instructionVersionStatusLabels: Record<InstructionVersionStatus, string> = {
  draft: '草稿',
  published: '发布中',
  superseded: '已被取代',
};

/** 版本从哪来：编辑、回滚（取某一版的内容再发布）、采纳修改建议后的草稿 */
export const instructionVersionSources = ['edit', 'rollback', 'suggestion'] as const;
export const instructionVersionSourceSchema = z.enum(instructionVersionSources);
export type InstructionVersionSource = z.infer<typeof instructionVersionSourceSchema>;

/** 一个版本的头（不带正文） */
export const instructionVersionMetaSchema = z.object({
  id: z.uuid(),
  versionNo: z.int().positive(),
  status: instructionVersionStatusSchema,
  source: instructionVersionSourceSchema,
  /** 回滚出的版本：取的是哪一版的内容 */
  rolledBackFromNo: z.int().positive().nullable(),
  createdAt: z.iso.datetime({ offset: true }),
  /** 建草稿的人（姓名快照） */
  createdBy: z.string(),
  updatedAt: z.iso.datetime({ offset: true }),
  updatedBy: z.string(),
  publishedAt: z.iso.datetime({ offset: true }).nullable(),
  publishedBy: z.string().nullable(),
  /** 发布时的回归 run id（发布门给的；Fake 门与没接上的为 null） */
  regressionRunId: z.string().nullable(),
  /** 乐观锁（草稿保存、发布带上） */
  version: z.int().positive(),
});
export type InstructionVersionMeta = z.infer<typeof instructionVersionMetaSchema>;

/** 历史版本与对比：一个版本的头与正文（全局为五段与正反例，店铺为四段覆盖） */
export const instructionVersionSchema = instructionVersionMetaSchema.extend({
  sections: instructionSectionsSchema.nullable(),
  overrides: instructionOverridesSchema.nullable(),
  examples: z.array(instructionExampleSchema),
});
export type InstructionVersion = z.infer<typeof instructionVersionSchema>;

export const instructionVersionsSchema = z.object({
  intent: intentSchema,
  storeId: z.uuid().nullable(),
  /** 新的在前 */
  items: z.array(instructionVersionSchema),
});
export type InstructionVersions = z.infer<typeof instructionVersionsSchema>;

// ---------------------------------------------------------------- 页签的读接口

/** 左栏一个意图：全局的发布版本与草稿 */
export const instructionIntentItemSchema = z.object({
  intent: intentSchema,
  publishedNo: z.int().positive().nullable(),
  draftNo: z.int().positive().nullable(),
});
export type InstructionIntentItem = z.infer<typeof instructionIntentItemSchema>;

export const instructionIntentListSchema = z.object({
  items: z.array(instructionIntentItemSchema),
});
export type InstructionIntentList = z.infer<typeof instructionIntentListSchema>;

/** 结构化部分的一行（只读，代码执行） */
export const instructionStructuredRowSchema = z.object({
  label: z.string(),
  value: z.string(),
});
export type InstructionStructuredRow = z.infer<typeof instructionStructuredRowSchema>;

/**
 * 一个意图在所选范围的处理说明：
 * - 全局：sections 与 examples 是正在编辑的内容（草稿 → 发布版本 → 代码初稿）；
 * - 店铺：sections 与 examples 是全局在用的（发布版本 → 代码初稿，灰字作参照），overrides 是本店铺的覆盖（草稿 → 发布版本，没有为全 null）
 */
export const instructionDetailSchema = z.object({
  intent: intentSchema,
  storeId: z.uuid().nullable(),
  storeName: z.string().nullable(),
  published: instructionVersionMetaSchema.nullable(),
  draft: instructionVersionMetaSchema.nullable(),
  sections: instructionSectionsSchema,
  examples: z.array(instructionExampleSchema),
  overrides: instructionOverridesSchema.nullable(),
  /** 全局还没有发布过：正文是代码里的初稿 */
  initial: z.boolean(),
  structured: z.array(instructionStructuredRowSchema),
});
export type InstructionDetail = z.infer<typeof instructionDetailSchema>;

// ---------------------------------------------------------------- 写接口

/**
 * 存草稿（段落旁 ✎ 改完「保存」、正反例的增删）：只带改了的部分；还没有草稿时由发布版本（没有就是代码初稿）建一个，draftVersion 为 null；
 * 已有草稿时带它的 version，别人先存过 409
 */
export const instructionDraftSaveSchema = z.object({
  scope: instructionScopeSchema,
  draftVersion: z.int().positive().nullable(),
  sections: instructionSectionsSchema.partial().optional(),
  /** 只认四段：多给「适用与不适用」等只能全局的段落 400（不静默丢掉） */
  overrides: instructionOverridesSchema.partial().strict().optional(),
  examples: z.array(instructionExampleSchema).optional(),
});
export type InstructionDraftSave = z.infer<typeof instructionDraftSaveSchema>;

/** 发布草稿：带草稿的 id 与 version */
export const instructionPublishSchema = z.object({
  scope: instructionScopeSchema,
  draftId: z.uuid(),
  draftVersion: z.int().positive(),
});
export type InstructionPublish = z.infer<typeof instructionPublishSchema>;

/** 回滚到某一版：带当前发布版本的 id（别人刚发布过 409） */
export const instructionRollbackSchema = z.object({
  scope: instructionScopeSchema,
  toVersionId: z.uuid(),
  publishedId: z.uuid(),
});
export type InstructionRollback = z.infer<typeof instructionRollbackSchema>;

/** 写接口的报错（400 / 409） */
export const instructionMessages = {
  platformScope: '处理说明只能全局或按店铺配置，不能按平台覆盖',
  globalOnly: '「适用与不适用」与正反例只能全局配置，店铺只能覆盖其余四段',
  storeOnlyOverrides: '全局的处理说明改五段与正反例，不带店铺覆盖',
  applicabilityRequired: '「适用与不适用」不能为空',
  stale: '处理说明已被他人修改，请刷新后再改',
  noDraft: '没有要发布的草稿',
  noRollbackTarget: '只能回滚到本范围已发布过的版本',
  sameAsPublished: '这一版就是当前发布的版本',
  emptyOverride: '店铺覆盖不能是空白；不覆盖这一段请留空保存（取消本店铺对这一段的覆盖）',
  gateUnavailable: '回归还没接上，暂时不能发布',
} as const;

// ---------------------------------------------------------------- 发布门

/** 发布门的四项（代码逐条判定，原型 K21「意图 · 方案与审批项 · 发送方式 · 硬规则」） */
export const publishGateItemKeys = ['intent', 'scheme_items', 'send_mode', 'hard_rules'] as const;
export const publishGateItemKeySchema = z.enum(publishGateItemKeys);
export type PublishGateItemKey = z.infer<typeof publishGateItemKeySchema>;
export const publishGateItemLabels: Record<PublishGateItemKey, string> = {
  intent: '意图',
  scheme_items: '方案与审批项',
  send_mode: '发送方式',
  hard_rules: '硬规则',
};

/**
 * 发布门的判定（规格 4.4；回归样例跑 1 次，四项代码判定全过才能发布，judge 质量分只作对比、不拦）：
 * passed 才能发布；unavailable 是门还没接上（第 44 张之前的非 Fake 环境）
 */
export const publishGateVerdictSchema = z.object({
  outcome: z.enum(['passed', 'failed', 'unavailable']),
  runId: z.string().nullable(),
  items: z.array(
    z.object({
      key: publishGateItemKeySchema,
      passed: z.int().min(0),
      total: z.int().min(0),
    }),
  ),
  /** 没过的样例数 */
  failedCases: z.int().min(0),
  /** judge 质量分（5 分制，只作对比）：本版与上一版；没有为 null */
  judge: z
    .object({
      score: z.number(),
      previousNo: z.int().positive().nullable(),
      previous: z.number().nullable(),
    })
    .nullable(),
  /** 不能发布的原因（悬停在置灰的「发布」上） */
  reason: z.string().nullable(),
});
export type PublishGateVerdict = z.infer<typeof publishGateVerdictSchema>;

/** 置灰「发布」的悬停说明（原型 K21） */
export function publishBlockedReason(failedCases: number): string {
  return `还有 ${failedCases} 条回归样例的代码判定项未通过，全部通过后才能发布`;
}

/** 发布的影响（自动发送暂停、一步确认的格转审批，第 45、47、51 张）：发布确认弹窗的警示框；没有为 null */
export const publishImpactSchema = z.object({ title: z.string(), detail: z.string() }).nullable();
export type PublishImpact = z.infer<typeof publishImpactSchema>;

/** 发布前的核对（发布确认弹窗）：发布门的判定与发布的影响 */
export const instructionPublishCheckSchema = z.object({
  gate: publishGateVerdictSchema,
  impact: publishImpactSchema,
});
export type InstructionPublishCheck = z.infer<typeof instructionPublishCheckSchema>;

// ---------------------------------------------------------------- 本周修改建议（R-KB-05）

/** 建议的类别（卡上的芯片）：坐席修改的五类（PRD 6.2「修改类别」）、拒绝、意图纠正 */
export const instructionSuggestionCategories = [
  'fact',
  'commitment',
  'tone',
  'action',
  'language',
  'rejection',
  'intent_correction',
] as const;
export const instructionSuggestionCategorySchema = z.enum(instructionSuggestionCategories);
export type InstructionSuggestionCategory = z.infer<typeof instructionSuggestionCategorySchema>;
export const instructionSuggestionCategoryLabels: Record<InstructionSuggestionCategory, string> = {
  fact: '改事实',
  commitment: '改承诺',
  tone: '改语气',
  action: '改动作',
  language: '改语言',
  rejection: '拒绝',
  intent_correction: '意图纠正',
};

/** 芯片：「改承诺 3 封」「意图纠正 2 次」 */
export function instructionSuggestionChip(
  category: InstructionSuggestionCategory,
  count: number,
): string {
  const unit = category === 'intent_correction' ? '次' : '封';
  return `${instructionSuggestionCategoryLabels[category]} ${count} ${unit}`;
}

/** 依据工单的写法：前两张写号，其余写「另 N 张」 */
export function instructionSuggestionTickets(numbers: readonly string[]): string {
  const shown = numbers.slice(0, 2);
  const rest = numbers.length - shown.length;
  return [...shown, ...(rest > 0 ? [`另 ${rest} 张`] : [])].join('、');
}

/** 卡头的依据：「上周 6 封修改、2 封拒绝、2 次意图纠正」（都没有的项不写） */
export function instructionSuggestionBasis(counts: {
  readonly modified: number;
  readonly rejected: number;
  readonly corrected: number;
}): string {
  const parts = [
    counts.modified > 0 ? `${counts.modified} 封修改` : null,
    counts.rejected > 0 ? `${counts.rejected} 封拒绝` : null,
    counts.corrected > 0 ? `${counts.corrected} 次意图纠正` : null,
  ].filter((part): part is string => part !== null);
  return `上周 ${parts.join('、') || '没有修改、拒绝与意图纠正'}`;
}

export const instructionSuggestionStatuses = ['pending', 'adopted', 'ignored'] as const;
export const instructionSuggestionStatusSchema = z.enum(instructionSuggestionStatuses);
export type InstructionSuggestionStatus = z.infer<typeof instructionSuggestionStatusSchema>;

export const instructionSuggestionSchema = z.object({
  id: z.uuid(),
  section: instructionSectionSchema,
  category: instructionSuggestionCategorySchema,
  /** 改成什么（卡上的一句） */
  change: z.string(),
  /** 采纳后这一段的全文 */
  revisedText: z.string(),
  /** 依据的工单号（代码核对过确在模型输入里） */
  tickets: z.array(z.string()),
  status: instructionSuggestionStatusSchema,
  decidedBy: z.string().nullable(),
  decidedAt: z.iso.datetime({ offset: true }).nullable(),
});
export type InstructionSuggestion = z.infer<typeof instructionSuggestionSchema>;

/** 一个意图本周的修改建议（P19 右栏「本周修改建议」卡） */
export const instructionSuggestionsSchema = z.object({
  intent: intentSchema,
  generatedAt: z.iso.datetime({ offset: true }),
  basis: z.object({
    modified: z.int().min(0),
    rejected: z.int().min(0),
    corrected: z.int().min(0),
  }),
  items: z.array(instructionSuggestionSchema),
});
export type InstructionSuggestions = z.infer<typeof instructionSuggestionsSchema>;

export const instructionSuggestionsResponseSchema = z.object({
  suggestions: instructionSuggestionsSchema.nullable(),
});
export type InstructionSuggestionsResponse = z.infer<typeof instructionSuggestionsResponseSchema>;

export const instructionSuggestionMessages = {
  decided: '这条建议已处理过',
  sectionChanged: '这一段在建议生成后改过，请对照建议手动修改',
} as const;

// ---------------------------------------------------------------- 审计快照

/**
 * 处理说明的审计（发布、回滚、修改建议的采纳与忽略）：对象为「设置」，对象名「处理规则 · 处理说明 · 意图名（店铺名）」。
 * 前后值为版本号与正文（全局五段与正反例，店铺四段覆盖）；建议的采纳、忽略带段与建议
 */
export const instructionAuditSnapshotSchema = z.object({
  intent: intentSchema,
  storeId: z.string().nullable(),
  versionNo: z.int().nullable(),
  sections: instructionSectionsSchema.nullable(),
  overrides: instructionOverridesSchema.nullable(),
  examples: z.array(instructionExampleSchema),
  rolledBackFromNo: z.int().nullable().default(null),
  regressionRunId: z.string().nullable().default(null),
});
export type InstructionAuditSnapshot = z.infer<typeof instructionAuditSnapshotSchema>;

export const instructionSuggestionAuditSnapshotSchema = z.object({
  intent: intentSchema,
  section: instructionSectionSchema,
  change: z.string(),
  tickets: z.array(z.string()),
  status: instructionSuggestionStatusSchema,
  /** 采纳写进的草稿版本号 */
  draftNo: z.int().nullable(),
});
export type InstructionSuggestionAuditSnapshot = z.infer<
  typeof instructionSuggestionAuditSnapshotSchema
>;

/** 审计的对象名：「处理规则 · 处理说明 · 未收到与异常」「…（Forcome Direct）」 */
export function instructionAuditLabel(intent: Intent, storeName: string | null): string {
  const base = `处理规则 · 处理说明 · ${intentLabels[intent]}`;
  return storeName ? `${base}（${storeName}）` : base;
}
