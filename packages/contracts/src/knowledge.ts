import { z } from 'zod';
import type { Platform } from './channel';
import { siteSchema } from './channel';
import { intentSchema } from './intents';
import { roleSchema, type Role } from './roles';
import {
  ALL_PLATFORMS_LABEL,
  ALL_STORES_LABEL,
  configScopeSchema,
  replyLanguageSchema,
  type ReplyLanguage,
} from './reply-assist';
import { ticketStatusSchema, type HandoffReason, type TicketChannel } from './ticket';

/*
 * 知识库（合并期第 14 片，待办 20；PRD P16、R-KB-01～04、11.1 知识条目，原型 P16、K2、K11–K13、K29）：条目、待审核、知识缺口、素材管理，
 * 与谁能做什么（10.1「维护知识条目、素材库；审核「待审核」」一行按层分派）。前后端共用一套写法与判断。
 */

// ---------------------------------------------------------------- 层、适用范围

/** 四层知识与沉淀问答（R-KB-01），顺序照 P16 左栏分类 */
export const knowledgeLayers = [
  'product_facts',
  'policy',
  'troubleshooting',
  'template',
  'faq',
] as const;
export const knowledgeLayerSchema = z.enum(knowledgeLayers);
export type KnowledgeLayer = z.infer<typeof knowledgeLayerSchema>;
export const knowledgeLayerLabels: Record<KnowledgeLayer, string> = {
  product_facts: '产品事实表',
  policy: '政策规则',
  troubleshooting: '故障排查树',
  template: '模板与素材',
  faq: '沉淀问答',
};

/** 适用语言：首批支持的回复语言（R-LG-02）。条目表与预览写一个字（「英 · 西」），缺口簇写「英语」「西语」 */
export const knowledgeLanguageLabels: Record<ReplyLanguage, string> = { en: '英', es: '西' };
export const gapLanguageLabels: Record<ReplyLanguage, string> = { en: '英语', es: '西语' };

/** 适用渠道（R-CC 的两类）：邮件（Shopify 店铺邮箱与直邮）、亚马逊站内信；没限定为「全部」 */
export const knowledgeChannels = ['email', 'amazon'] as const;
export const knowledgeChannelSchema = z.enum(knowledgeChannels);
export type KnowledgeChannel = z.infer<typeof knowledgeChannelSchema>;
export const knowledgeChannelLabels: Record<KnowledgeChannel, string> = {
  email: '邮件',
  amazon: '亚马逊',
};

/** 工单的渠道归到知识的哪个渠道 */
export function knowledgeChannelOf(channel: TicketChannel): KnowledgeChannel {
  return channel === 'amazon' ? 'amazon' : 'email';
}

/** 「适用意图」没限定时的写法（K29 ②：默认全部意图） */
export const ALL_INTENTS_LABEL = '全部意图';

export const KNOWLEDGE_TITLE_MAX = 120;
export const KNOWLEDGE_BODY_MAX = 6000;
/** 退回原因的字数上限（K12「0 / 200」） */
export const KNOWLEDGE_RETURN_REASON_MAX = 200;
/** 条目表每页条数（P16「共 272 条 · 1 / 14」） */
export const KNOWLEDGE_PAGE_SIZE = 20;
/** 到期前几天提醒负责人、算「即将过期」（R-KB-02） */
export const KNOWLEDGE_EXPIRING_DAYS = 7;
/** 新建与导入的有效期默认 1 年（R-KB-01） */
export const KNOWLEDGE_DEFAULT_VALID_YEARS = 1;
/** 知识缺口每周自动起草的上限（R-KB-04） */
export const KNOWLEDGE_GAP_DRAFTS_PER_WEEK = 10;

/** 适用范围：店铺（空为全部店铺）、语言（至少一种）、渠道（空为全部）、意图（空为全部意图） */
export const knowledgeScopeSchema = z.object({
  storeIds: z.array(z.uuid()),
  languages: z.array(replyLanguageSchema),
  channels: z.array(knowledgeChannelSchema),
  intents: z.array(intentSchema),
});
export type KnowledgeScope = z.infer<typeof knowledgeScopeSchema>;

/** 一条条目的内容（新建与编辑抽屉 K29 ②、审核抽屉 K12 的全部字段） */
export const knowledgeDraftSchema = knowledgeScopeSchema.extend({
  layer: knowledgeLayerSchema,
  title: z.string(),
  body: z.string(),
  /** 负责人（成员 id）；✦ 起草的由审核人在通过前定，为空 */
  ownerId: z.uuid().nullable(),
  /** 有效期（到期日，北京时间；当天仍有效）；空为长期有效。政策规则必填 */
  validUntil: z.iso.date().nullable(),
});
export type KnowledgeDraft = z.infer<typeof knowledgeDraftSchema>;

// ---------------------------------------------------------------- 状态

/**
 * 条目存的状态（规格 3.7）：待审核、有效、退回、已过期（每天的扫描置上）、已停用。待审核、退回、已过期、已停用的一律不参与检索；
 * 有效的还要没过有效期——过期按当前时刻判，不只靠那次扫描
 */
export const knowledgeEntryStatuses = [
  'pending_review',
  'active',
  'returned',
  'expired',
  'archived',
] as const;
export type KnowledgeEntryStatus = (typeof knowledgeEntryStatuses)[number];
/** 审计里的写法 */
export const knowledgeEntryStatusLabels: Record<KnowledgeEntryStatus, string> = {
  pending_review: '待审核',
  active: '有效',
  returned: '退回',
  expired: '已过期',
  archived: '已停用',
};

/** 界面上的状态（条目表「状态」列与筛选）：待审核与退回的不进条目表 */
export const knowledgeStates = ['active', 'expiring', 'expired', 'archived'] as const;
export const knowledgeStateSchema = z.enum(knowledgeStates);
export type KnowledgeState = z.infer<typeof knowledgeStateSchema>;
export const knowledgeStateLabels: Record<KnowledgeState, string> = {
  active: '有效',
  expiring: '即将过期',
  expired: '已过期',
  archived: '已停用',
};

/** 有效期还有几天（到期日当天为 0，过了为负）；长期有效为 null */
export function daysUntilExpiry(validUntil: string | null, today: string): number | null {
  if (validUntil === null) return null;
  return Math.round(
    (Date.parse(`${validUntil}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000,
  );
}

/** 界面上的状态（today 为北京时间的今天）：停用的先写停用；过了到期日为已过期；7 天内到期为即将过期 */
export function knowledgeStateOf(
  entry: { readonly status: KnowledgeEntryStatus; readonly validUntil: string | null },
  today: string,
): KnowledgeState {
  if (entry.status === 'archived') return 'archived';
  const days = daysUntilExpiry(entry.validUntil, today);
  if (entry.status === 'expired' || (days !== null && days < 0)) return 'expired';
  return days !== null && days <= KNOWLEDGE_EXPIRING_DAYS ? 'expiring' : 'active';
}

// ---------------------------------------------------------------- 谁能做什么（10.1、R-KB-01、R-KB-03、K29 ③）

export const knowledgeTabs = ['entries', 'assets', 'review', 'gaps'] as const;
export type KnowledgeTab = (typeof knowledgeTabs)[number];

/** 一层由谁审核（R-KB-01）：政策规则 → 客服主管，故障排查树 → 售后负责人，其余 → 知识库负责人 */
export function reviewerRoleOf(layer: KnowledgeLayer): Role {
  if (layer === 'policy') return 'supervisor';
  if (layer === 'troubleshooting') return 'aftersales_owner';
  return 'knowledge_owner';
}

export interface KnowledgeAccess {
  /** 看得到的页签：坐席只有 条目 · 素材库 */
  readonly tabs: readonly KnowledgeTab[];
  /** 能新建的层 */
  readonly create: readonly KnowledgeLayer[];
  /** 能编辑、续期、停用与重新启用的层 */
  readonly edit: readonly KnowledgeLayer[];
  /** 分给自己审核的层 */
  readonly review: readonly KnowledgeLayer[];
  /** 上传与编辑素材 */
  readonly assets: boolean;
  /** 处理知识缺口（起草、关联、无需处理） */
  readonly gaps: boolean;
}

/**
 * 这些角色在知识库能做什么（多角色取并集）：
 * - 坐席只读：条目与素材库，没有新建与待审核；
 * - 客服主管：看得到四个页签；政策规则层可编辑（保存后照样进待审核）、续期、停用与重新启用（P16 示例里政策规则的负责人就是他们，
 *   到期通知发给他们），不能新建；审核政策规则；其余只读（协调者 2026-12-11 定，PRD v2.65）；
 * - 售后负责人：只能新建与编辑故障排查树、审核排查树；
 * - 知识库负责人：全部（审核产品事实表、模板与素材、沉淀问答）。
 */
export function knowledgeAccessOf(memberRoles: readonly Role[]): KnowledgeAccess {
  const has = (role: Role) => memberRoles.includes(role);
  const owner = has('knowledge_owner');
  const all = owner || has('supervisor') || has('aftersales_owner');
  const layersOf = (flags: Partial<Record<KnowledgeLayer, boolean>>) =>
    knowledgeLayers.filter((layer) => owner || flags[layer] === true);
  return {
    tabs: all ? knowledgeTabs : has('agent') ? ['entries', 'assets'] : [],
    create: layersOf({ troubleshooting: has('aftersales_owner') }),
    edit: layersOf({
      troubleshooting: has('aftersales_owner'),
      policy: has('supervisor'),
    }),
    review: knowledgeLayers.filter((layer) => has(reviewerRoleOf(layer))),
    assets: owner,
    gaps: owner,
  };
}

// ---------------------------------------------------------------- 显示

export interface KnowledgeStoreOption {
  readonly id: string;
  readonly name: string;
  readonly platform: Platform;
}

/** 「适用店铺」里恰好是某个平台全部店铺时的写法（P16「亚马逊店铺」） */
const PLATFORM_STORES_LABELS: Record<Platform, string> = {
  amazon: '亚马逊店铺',
  shopify: 'Shopify 店铺',
};

/**
 * 「适用店铺」的写法：全部店铺；恰好是某个平台的全部店铺写「亚马逊店铺」；否则写店铺名（「、」相连）。政策规则限定到店铺的是店铺覆盖
 * （R-ST-04），后面加「（覆盖）」（P16「forcome.com（覆盖）」）
 */
export function knowledgeStoresLabel(
  entry: { readonly layer: KnowledgeLayer; readonly storeIds: readonly string[] },
  stores: readonly KnowledgeStoreOption[],
): string {
  if (entry.storeIds.length === 0) return ALL_STORES_LABEL;
  for (const platform of ['amazon', 'shopify'] as const) {
    const ids = stores.filter((s) => s.platform === platform).map((s) => s.id);
    if (
      ids.length > 1 &&
      ids.length === entry.storeIds.length &&
      ids.every((id) => entry.storeIds.includes(id))
    ) {
      return PLATFORM_STORES_LABELS[platform];
    }
  }
  const names = stores.filter((s) => entry.storeIds.includes(s.id)).map((s) => s.name);
  return `${names.join('、')}${entry.layer === 'policy' ? '（覆盖）' : ''}`;
}

/** 「语言」的写法：英 · 西 */
export function knowledgeLanguagesLabel(languages: readonly ReplyLanguage[]): string {
  return (['en', 'es'] as const)
    .filter((language) => languages.includes(language))
    .map((language) => knowledgeLanguageLabels[language])
    .join(' · ');
}

/** 「渠道」的写法：全部，或「邮件」「亚马逊」 */
export function knowledgeChannelsLabel(channels: readonly KnowledgeChannel[]): string {
  if (channels.length === 0 || channels.length === knowledgeChannels.length)
    return ALL_PLATFORMS_LABEL;
  return channels.map((channel) => knowledgeChannelLabels[channel]).join('、');
}

/** 「有效期」没填（长期有效）时的写法 */
export const NO_EXPIRY_LABEL = '长期';

// ---------------------------------------------------------------- 条目

const personSchema = z.object({ id: z.uuid(), name: z.string() });

/** 条目表的一行 */
export const knowledgeEntryRowSchema = knowledgeScopeSchema.extend({
  id: z.uuid(),
  layer: knowledgeLayerSchema,
  title: z.string(),
  owner: personSchema.nullable(),
  validUntil: z.iso.date().nullable(),
  /** 近 30 天命中（被多少封草稿引用） */
  hits: z.int().min(0),
  state: knowledgeStateSchema,
  version: z.int().positive(),
});
export type KnowledgeEntryRow = z.infer<typeof knowledgeEntryRowSchema>;

/** 预览里「引用它的最近工单」的一张 */
export const knowledgeCitationSchema = z.object({
  ticketNumber: z.string(),
  customerName: z.string(),
  status: ticketStatusSchema,
});
export type KnowledgeCitation = z.infer<typeof knowledgeCitationSchema>;

/** 一条条目（预览、全文与编辑抽屉） */
export const knowledgeEntrySchema = knowledgeEntryRowSchema.extend({
  body: z.string(),
  updatedAt: z.iso.datetime({ offset: true }),
  /** 这一版的修改人（姓名快照；示例数据与导入写「系统」「批量导入」）：G7 冲突横幅写「谁改的」 */
  updatedBy: z.string(),
  /** 引用它的最近工单（在查看者的店铺范围内，最多 3 张） */
  citations: z.array(knowledgeCitationSchema),
  /** 有一版修改在待审核（政策规则人工修改、建议修改）：审核前旧版继续生效 */
  pendingReview: z.boolean(),
  /** 被知识缺口关联（「被缺口引用」，K29 ④） */
  linkedByGap: z.boolean(),
});
export type KnowledgeEntry = z.infer<typeof knowledgeEntrySchema>;

/** 查询串里用逗号相连的多选 */
const csv = <T extends z.ZodType<string, string>>(item: T) =>
  z
    .string()
    .transform((value) => value.split(',').filter((part) => part.length > 0))
    .pipe(z.array(item));

/** 条目表的筛选（P16：分类、有效期、搜索、店铺、语言、渠道、意图、状态；多选用逗号相连） */
export const knowledgeEntriesQuerySchema = z.object({
  layer: knowledgeLayerSchema.optional(),
  q: z.string().trim().max(100).optional(),
  stores: csv(z.uuid()).optional(),
  languages: csv(replyLanguageSchema).optional(),
  channels: csv(knowledgeChannelSchema).optional(),
  intents: csv(intentSchema).optional(),
  states: csv(knowledgeStateSchema).optional(),
  page: z.coerce.number().int().min(1).default(1),
});
export type KnowledgeEntriesQuery = z.infer<typeof knowledgeEntriesQuerySchema>;

export const knowledgeEntriesSchema = z.object({
  entries: z.array(knowledgeEntryRowSchema),
  total: z.int().min(0),
  page: z.int().min(1),
  pageSize: z.int().min(1),
});
export type KnowledgeEntries = z.infer<typeof knowledgeEntriesSchema>;

/** 新建条目（K29 ②） */
export const knowledgeEntryInputSchema = knowledgeDraftSchema.extend({
  title: z.string().max(KNOWLEDGE_TITLE_MAX * 2),
  body: z.string().max(KNOWLEDGE_BODY_MAX * 2),
});
export type KnowledgeEntryInput = z.infer<typeof knowledgeEntryInputSchema>;
/** 编辑条目：另带打开抽屉时的版本（冲突 409，G7） */
export const knowledgeEntryUpdateSchema = knowledgeEntryInputSchema.extend({
  version: z.int().positive(),
});
export type KnowledgeEntryUpdate = z.infer<typeof knowledgeEntryUpdateSchema>;
/** 续期：新的到期日 */
export const knowledgeRenewSchema = z.object({
  version: z.int().positive(),
  validUntil: z.iso.date(),
});
/** 停用、重新启用 */
export const knowledgeToggleSchema = z.object({ version: z.int().positive() });

/** 保存的结果：直接生效，或（政策规则）进了待审核、旧版继续生效 */
export const knowledgeSaveResultSchema = z.object({
  id: z.uuid(),
  outcome: z.enum(['saved', 'submitted']),
});
export type KnowledgeSaveResult = z.infer<typeof knowledgeSaveResultSchema>;

/** 条目字段的校验（K29 ②、K12、导入共用）：字段 → 写在字段下方的中文 */
export const knowledgeFieldMessages = {
  title: '请填写标题',
  titleTooLong: `标题最多 ${KNOWLEDGE_TITLE_MAX} 字`,
  body: '请填写正文',
  bodyTooLong: `正文最多 ${KNOWLEDGE_BODY_MAX} 字`,
  owner: '请选择负责人',
  languages: '请至少选择一种语言',
  validUntil: '政策规则必须填写有效期',
  validUntilPast: '有效期不能早于今天',
} as const;

export function knowledgeDraftErrors(
  draft: KnowledgeDraft,
  options: { readonly today: string },
): Record<string, string> {
  const errors: Record<string, string> = {};
  const title = draft.title.trim();
  const body = draft.body.trim();
  if (!title) errors.title = knowledgeFieldMessages.title;
  else if (title.length > KNOWLEDGE_TITLE_MAX) errors.title = knowledgeFieldMessages.titleTooLong;
  if (!body) errors.body = knowledgeFieldMessages.body;
  else if (body.length > KNOWLEDGE_BODY_MAX) errors.body = knowledgeFieldMessages.bodyTooLong;
  if (draft.ownerId === null) errors.ownerId = knowledgeFieldMessages.owner;
  if (draft.languages.length === 0) errors.languages = knowledgeFieldMessages.languages;
  if (draft.validUntil === null) {
    if (draft.layer === 'policy') errors.validUntil = knowledgeFieldMessages.validUntil;
  } else if (draft.validUntil < options.today) {
    errors.validUntil = knowledgeFieldMessages.validUntilPast;
  }
  return errors;
}

// ---------------------------------------------------------------- 待审核（R-KB-03、K12）

/** 待审核的来源标签（K12） */
export const knowledgeReviewSources = [
  'faq_candidate',
  'gap_draft',
  'seed_draft',
  'suggestion',
  'manual',
] as const;
export const knowledgeReviewSourceSchema = z.enum(knowledgeReviewSources);
export type KnowledgeReviewSource = z.infer<typeof knowledgeReviewSourceSchema>;
export const knowledgeReviewSourceLabels: Record<KnowledgeReviewSource, string> = {
  faq_candidate: 'FAQ 候选',
  gap_draft: '✦ 缺口起草',
  seed_draft: '✦ 种子起草',
  suggestion: '建议修改',
  manual: '人工修改',
};

/** 来源标签的写法：系统提议的 FAQ 候选写「FAQ 候选 · 系统提议」 */
export function knowledgeReviewTag(review: {
  readonly source: KnowledgeReviewSource;
  readonly systemProposed: boolean;
}): string {
  const label = knowledgeReviewSourceLabels[review.source];
  return review.systemProposed ? `${label} · 系统提议` : label;
}

/** 待审核的状态：非终态只有 pending；撤下（客户又来信）、被新草稿替换（重新起草）的不再显示 */
export const knowledgeReviewStatuses = [
  'pending',
  'approved',
  'approved_edited',
  'returned',
  'withdrawn',
  'superseded',
] as const;
export type KnowledgeReviewStatus = (typeof knowledgeReviewStatuses)[number];

/** 待审核的一条（K12 左侧列表与右侧抽屉） */
export const knowledgeReviewSchema = z.object({
  id: z.uuid(),
  version: z.int().positive(),
  source: knowledgeReviewSourceSchema,
  systemProposed: z.boolean(),
  /** 待审的内容（抽屉里可改） */
  draft: knowledgeDraftSchema,
  /** 来源工单（FAQ 候选）；查看者打不开的工单只有编号、没有状态 */
  ticket: z.object({ number: z.string(), status: ticketStatusSchema.nullable() }).nullable(),
  /** 来源的写法（列表里灰字前的那段）：工单号、「缺口「…」」「回放 · 来信 23 封与回信」、「新建」「v3 → v4」 */
  reference: z.string(),
  /** 提交人：成员姓名；系统提议写「系统」；✦ 起草的为 null（界面写「✦」） */
  submitter: z.string().nullable(),
  submittedAt: z.iso.datetime({ offset: true }),
  /** ✦ 起草：生成时刻与依据（R-AI-01）；人工的为 null */
  ai: z.object({ at: z.iso.datetime({ offset: true }), basis: z.string() }).nullable(),
  /** 改的是哪一条已有条目（建议修改、人工修改已有的政策规则）：现有内容与版本；新条目为 null */
  existing: z
    .object({
      id: z.uuid(),
      title: z.string(),
      body: z.string(),
      version: z.int().positive(),
      ownerName: z.string().nullable(),
    })
    .nullable(),
  /** 知识缺口的来源工单（✦ 缺口起草） */
  gapTickets: z.array(z.string()),
});
export type KnowledgeReview = z.infer<typeof knowledgeReviewSchema>;

export const knowledgeReviewsSchema = z.object({ reviews: z.array(knowledgeReviewSchema) });
export type KnowledgeReviews = z.infer<typeof knowledgeReviewsSchema>;

/** 通过或改后通过：带抽屉里此刻的内容（正文与待审的不同即改后通过） */
export const knowledgeApproveSchema = knowledgeEntryInputSchema.extend({
  version: z.int().positive(),
  /** 改已有条目的：抽屉里看到的现有版本（期间有人改过 409）；新条目为 null */
  existingVersion: z.int().positive().nullable(),
});
/** 退回：原因必填（R-KB-03） */
export const knowledgeReturnSchema = z.object({
  version: z.int().positive(),
  reason: z.string().max(KNOWLEDGE_RETURN_REASON_MAX),
});
/** 退回没填原因（K12 ①） */
export const KNOWLEDGE_RETURN_REASON_REQUIRED = '退回需要填写原因';

/** 正文改过没有（换行与首尾空白不算）：改过的主按钮由「通过」变「改后通过」 */
export function knowledgeBodyEdited(original: string, current: string): boolean {
  const normalize = (text: string) => text.replace(/\r\n?/g, '\n').trim();
  return normalize(original) !== normalize(current);
}

// ---------------------------------------------------------------- 知识缺口（R-KB-04、K13）

/** 知识缺口的来源（R-KB-04 的六种；转人工分三种） */
export const gapReasons = [
  'intent_unknown',
  'check_failed',
  'knowledge_gap',
  'rejected_knowledge_error',
  'sampled_knowledge_error',
  'low_confidence',
  'edited_facts',
] as const;
export const gapReasonSchema = z.enum(gapReasons);
export type GapReason = z.infer<typeof gapReasonSchema>;
export const gapReasonLabels: Record<GapReason, string> = {
  intent_unknown: '转人工 · 无法识别意图',
  check_failed: '转人工 · 检查不通过',
  knowledge_gap: '转人工 · AI 知识不足',
  rejected_knowledge_error: '拒绝原因：知识错误',
  sampled_knowledge_error: '抽检原因：知识错误',
  low_confidence: '置信度低于 60%',
  edited_facts: '修改归为改事实',
};

/**
 * 转人工计不计知识缺口（R-KB-04、AC-AI-39）：只计三种——无法识别意图、检查不通过且置信度极低、坐席在待审草稿上选「AI 知识不足」；
 * 风险信号、意图规则为转人工、AI 未处理、上线前来信等都不计
 */
export function gapReasonOfHandoff(reason: HandoffReason | null): GapReason | null {
  switch (reason) {
    case 'intent_unknown':
    case 'check_failed':
    case 'knowledge_gap':
      return reason;
    default:
      return null;
  }
}

/** 缺口簇的状态：开着、已关联条目（含草稿审核通过）、无需处理 */
export const gapClusterStatuses = ['open', 'linked', 'dismissed'] as const;
export type GapClusterStatus = (typeof gapClusterStatuses)[number];

/**
 * 簇的草稿走到哪：还没有（超出每周上限，或草稿被退回）、起草中、没生成出来、已起草待审核
 */
export const gapDraftStates = ['none', 'drafting', 'failed', 'pending'] as const;
export const gapDraftStateSchema = z.enum(gapDraftStates);
export type GapDraftState = z.infer<typeof gapDraftStateSchema>;

export const knowledgeGapSchema = z.object({
  id: z.uuid(),
  question: z.string(),
  ticketNumber: z.string(),
  reason: gapReasonSchema,
  at: z.iso.datetime({ offset: true }),
});
export type KnowledgeGap = z.infer<typeof knowledgeGapSchema>;

export const knowledgeGapClusterSchema = z.object({
  id: z.uuid(),
  version: z.int().positive(),
  name: z.string(),
  site: siteSchema,
  language: replyLanguageSchema,
  gaps: z.array(knowledgeGapSchema),
  draftState: gapDraftStateSchema,
  /** 已起草的草稿：自动还是手点的、什么时候、归入哪一层、正文与适用范围（K13 的「✦ 已自动起草」块） */
  draft: z
    .object({
      automatic: z.boolean(),
      at: z.iso.datetime({ offset: true }),
      /** 依据：「2 条缺口来信与「FBM 补发标准」」 */
      basis: z.string(),
      layer: knowledgeLayerSchema,
      body: z.string(),
      storeIds: z.array(z.uuid()),
      languages: z.array(replyLanguageSchema),
    })
    .nullable(),
});
export type KnowledgeGapCluster = z.infer<typeof knowledgeGapClusterSchema>;

/** 知识缺口页签（K13） */
export const knowledgeGapsSchema = z.object({
  /** 最近一次聚类：时刻、几个缺口聚成几类（含并进已有簇的）、新出现几类、其中自动起草了几类；还没聚过为 null */
  week: z
    .object({
      at: z.iso.datetime({ offset: true }),
      gaps: z.int().min(0),
      clusters: z.int().min(0),
      newClusters: z.int().min(0),
      drafted: z.int().min(0),
    })
    .nullable(),
  /** 上次聚类之后新增、等下周一聚类的缺口数 */
  waiting: z.int().min(0),
  clusters: z.array(knowledgeGapClusterSchema),
});
export type KnowledgeGaps = z.infer<typeof knowledgeGapsSchema>;

/** 缺口簇关联已有条目（K29 ④） */
export const gapLinkSchema = z.object({
  version: z.int().positive(),
  entryIds: z.array(z.uuid()).min(1).max(5),
});
/** 缺口簇「无需处理」（5 秒撤销，不留痕迹：窗口结束后才提交） */
export const gapDismissSchema = z.object({ requestId: z.uuid(), memberId: z.uuid() });
export const gapDismissResultSchema = z.object({ dismissed: z.boolean() });

// ---------------------------------------------------------------- P16 的总览

/** P16 打开时要的：分类与有效期的计数、即将过期的条目、分给我的待审核与缺口的数、筛选与抽屉的选项 */
export const knowledgeOverviewSchema = z.object({
  /** 北京时间的今天 */
  today: z.iso.date(),
  counts: z.object({
    total: z.int().min(0),
    layers: z.record(knowledgeLayerSchema, z.int().min(0)),
    expiring: z.int().min(0),
    expired: z.int().min(0),
    /** 每个意图适用的条目数（全部意图的条目在每个意图下都算，K29 ①） */
    intents: z.record(intentSchema, z.int().min(0)),
  }),
  /** 7 天内到期的条目（横幅），最早到期的在前 */
  expiring: z.array(
    z.object({
      id: z.uuid(),
      title: z.string(),
      layer: knowledgeLayerSchema,
      validUntil: z.iso.date(),
      ownerName: z.string().nullable(),
      version: z.int().positive(),
    }),
  ),
  /** 分给我的待审核条数 */
  reviews: z.int().min(0),
  /** 开着的簇里的缺口数 */
  gaps: z.int().min(0),
  stores: z.array(
    z.object({ id: z.uuid(), name: z.string(), platform: z.enum(['amazon', 'shopify']) }),
  ),
  /** 可选的负责人：客服主管、售后负责人、知识库负责人里在职的；带角色，P05「标记为 FAQ 候选」据此写审核人（「分给知识库负责人赵倩」） */
  owners: z.array(personSchema.extend({ roles: z.array(roleSchema) })),
});
export type KnowledgeOverview = z.infer<typeof knowledgeOverviewSchema>;

// ---------------------------------------------------------------- 标记为 FAQ 候选（P05，K29 ⑤）

/** ✦ 起草的问答 */
export const faqDraftSchema = z.object({
  question: z.string(),
  answer: z.string(),
  intents: z.array(intentSchema),
  generatedAt: z.iso.datetime({ offset: true }),
  /** 依据：「本工单来信与李婷的回复」 */
  basis: z.string(),
});
export type FaqDraft = z.infer<typeof faqDraftSchema>;

/** 提交 FAQ 候选（坐席可改后提交） */
export const faqCandidateInputSchema = z.object({
  requestId: z.uuid(),
  memberId: z.uuid(),
  question: z.string(),
  answer: z.string(),
  layer: knowledgeLayerSchema,
  intents: z.array(intentSchema),
  /** ✦ 起草的原稿（没起草出来、坐席自己写的为 null） */
  ai: faqDraftSchema.nullable(),
});
export type FaqCandidateInput = z.infer<typeof faqCandidateInputSchema>;

export const faqCandidateResultSchema = z.object({
  reviewId: z.uuid(),
  /** 与已有条目相近、合并为建议修改的那一条的标题；新候选为 null */
  mergedInto: z.string().nullable(),
});
export type FaqCandidateResult = z.infer<typeof faqCandidateResultSchema>;

/** FAQ 候选的填写错误 */
export const faqMessages = {
  question: '请填写问题',
  answer: '请填写答案',
  /** 起草没有生成出来（503）：抽屉就地提示，带「重试」，也可以自己写 */
  draftFailed: 'AI 暂时没有生成出来',
  notResolved: '只有已解决、已关闭的工单可以标记为 FAQ 候选',
  /** 问答里带了客户的个人信息（协调者 2026-12-11：问答正文不许带客户姓名、订单号、地址、邮箱） */
  personalInfo: (field: '问题' | '答案', found: string) =>
    `${field}里有客户的${found}，沉淀的问答不能带个人信息，请改成通用的写法`,
} as const;
/** FAQ 候选的问题、答案字数上限 */
export const FAQ_QUESTION_MAX = 200;
export const FAQ_ANSWER_MAX = 2000;
/** 起草问答是界面一档的一次 knowledge 调用（坐席在等）：30 秒、关思考，同「用中文写」 */
export const FAQ_DRAFT_TIMEOUT_MS = 30_000;

/** 起草没有生成出来（503） */
export const faqDraftFailureSchema = z.object({
  error: z.literal('draft_unavailable'),
  message: z.string(),
});

// ---------------------------------------------------------------- 素材管理（K11、K29 ⑥）

/** 上传的图片：类型与单张大小上限 */
export const assetImageTypes = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;
export type AssetImageType = (typeof assetImageTypes)[number];
export const ASSET_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
/** 一个素材最多几步 */
export const ASSET_STEPS_MAX = 20;
export const ASSET_TITLE_MAX = 60;

/** 上传一张步骤图的结果 */
export const assetImageUploadSchema = z.object({
  imageHash: z.string(),
  fileName: z.string(),
});
export type AssetImageUpload = z.infer<typeof assetImageUploadSchema>;

/** 素材库里的一个素材（K11 的卡片与编辑抽屉）：逐步的图与纯文字版 */
export const libraryAssetSchema = z.object({
  id: z.uuid(),
  code: z.string(),
  title: z.string(),
  steps: z.array(z.object({ imageHash: z.string(), fileName: z.string(), text: z.string() })),
  scope: configScopeSchema,
  /** 近 30 天引用次数（发出的回复里插了它的封数） */
  uses: z.int().min(0),
  /** 最后修改人与时刻（G7 冲突横幅）；示例数据为 null */
  updatedBy: z.string().nullable(),
  updatedAt: z.iso.datetime({ offset: true }),
  version: z.int().positive(),
});
export type LibraryAsset = z.infer<typeof libraryAssetSchema>;
export const libraryAssetsSchema = z.object({ assets: z.array(libraryAssetSchema) });
export type LibraryAssets = z.infer<typeof libraryAssetsSchema>;

/** 上传与编辑素材：每一步一张图（还没传的为 null）加一句文字 */
export const assetInputSchema = z.object({
  title: z.string().max(ASSET_TITLE_MAX * 2),
  steps: z
    .array(
      z.object({
        imageHash: z.string().nullable(),
        /** 上传时的文件名（「已上传 step1.jpg」） */
        fileName: z.string().max(200).optional(),
        text: z.string().max(500),
      }),
    )
    .max(ASSET_STEPS_MAX),
  scope: configScopeSchema,
});
export type AssetInput = z.infer<typeof assetInputSchema>;
export const assetUpdateSchema = assetInputSchema.extend({ version: z.int().positive() });
export type AssetUpdate = z.infer<typeof assetUpdateSchema>;

export const assetMessages = {
  title: '请填写名称',
  titleTooLong: `名称最多 ${ASSET_TITLE_MAX} 字`,
  noSteps: '请至少添加一步',
  /** K29 ⑥ */
  missingImage: (step: number) => `第 ${step} 步还没有图片：图文版每一步都要有图，保存时报错`,
  missingText: (step: number) => `第 ${step} 步还没有文字：纯文字版每一步都要有一句`,
  badImage: '只能上传 PNG、JPG、GIF 或 WebP 图片',
  imageTooLarge: '图片不能超过 5 MB',
} as const;

/** 素材的校验（K29 ⑥）：步骤的错误写在 steps 下，从第 1 步起写第一个有问题的 */
export function assetInputErrors(input: AssetInput): Record<string, string> {
  const errors: Record<string, string> = {};
  const title = input.title.trim();
  if (!title) errors.title = assetMessages.title;
  else if (title.length > ASSET_TITLE_MAX) errors.title = assetMessages.titleTooLong;
  if (input.steps.length === 0) errors.steps = assetMessages.noSteps;
  const noImage = input.steps.findIndex((step) => !step.imageHash);
  const noText = input.steps.findIndex((step) => step.text.trim() === '');
  if (noImage >= 0) errors.steps = assetMessages.missingImage(noImage + 1);
  else if (noText >= 0) errors.steps = assetMessages.missingText(noText + 1);
  return errors;
}
