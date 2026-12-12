import { z } from 'zod';
import type { UnifiedAction } from './actions';
import { replyTypeSchema } from './channel';
import { intentLabels, type Intent } from './intents';
import {
  replyCheckFindingSchema,
  replyCheckItemLabels,
  replyCheckItemResultSchema,
  replyCheckItemSchema,
  replyLinkSchema,
  type ReplyCheckItem,
} from './reply';
import { replyLanguageSchema } from './reply-assist';

/*
 * AI 草稿（合并期第 15 片「起草与检查」，待办 21；PRD 6.2、11.1 草稿、R-DF-01、R-IN、R-CK、R-SD、R-AI-02；规格 2.4、3.8、4.1 ③c–⑤、4.3）：
 * 草稿的状态与来源、动作行、依据与事实、检查结果、发送方式的判定理由，以及草稿的读接口（GET /api/ai/tickets/{number}/drafts）。
 * 读接口的形状由第 21 张定、第 22 张照着渲染 P01 / P02 的草稿区（版本页签、推荐理由、依据芯片、I30 ①–④、I31 检查展开），
 * 不再改后端（协调者 2026-12-11 定）；本张的界面只用参考草稿那一部分（I29 ②）。置信度只用于发送方式判定与知识缺口，界面不显示
 * （R-SD-05），所以不在读接口里。
 */

// ---------------------------------------------------------------- 状态与来源（规格 2.4）

/** 草稿状态（6.2）：生成中 · 待审 · 已提交审批 · 已采纳 · 未采纳 · 已拒绝 · 已失效 */
export const draftStatuses = [
  'generating',
  'pending_review',
  'submitted',
  'adopted',
  'not_adopted',
  'rejected',
  'invalidated',
] as const;
export const draftStatusSchema = z.enum(draftStatuses);
export type DraftStatus = z.infer<typeof draftStatusSchema>;
export const draftStatusLabels: Record<DraftStatus, string> = {
  generating: '生成中',
  pending_review: '待审',
  submitted: '已提交审批',
  adopted: '已采纳',
  not_adopted: '未采纳',
  rejected: '已拒绝',
  invalidated: '已失效',
};

/** 草稿来源（6.2、11.1）：坐席发起、风险工单、备用模型三类的采纳结果单独记，不进放开与熔断统计（R-SD-04） */
export const draftSources = [
  'pipeline',
  'tracking_return',
  'progress_fallback',
  'progress_with_approval',
  'agent_requested',
  'recovery_rerun',
  'launch_rerun',
  'risk_ticket',
  'fallback_model',
] as const;
export const draftSourceSchema = z.enum(draftSources);
export type DraftSource = z.infer<typeof draftSourceSchema>;
export const draftSourceLabels: Record<DraftSource, string> = {
  pipeline: '流水线',
  tracking_return: '单号回传',
  progress_fallback: '进展回复 · 兜底起草',
  progress_with_approval: '进展回复 · 随审批发出',
  agent_requested: '坐席发起',
  recovery_rerun: '恢复补跑',
  launch_rerun: '上线补跑',
  risk_ticket: '风险工单',
  fallback_model: '备用模型',
};

/** 采纳结果单独记的来源（R-SD-04：不进放开与熔断统计） */
export const separatelyCountedSources: readonly DraftSource[] = [
  'agent_requested',
  'risk_ticket',
  'fallback_model',
];

/** 同一封来信最多几版（R-DF-01：流水线 3 版，「换一版」每次加 1 版，合计不超过 5 版） */
export const DRAFT_VERSIONS_MAX = 5;
/** 版本页签的字母（A、B、C；换一版的接着排） */
export const draftVersionLabels = ['A', 'B', 'C', 'D', 'E'] as const;
export const draftVersionLabel = (versionNo: number) =>
  draftVersionLabels[versionNo - 1] ?? String(versionNo);

// ---------------------------------------------------------------- 动作行（R-IN「允许的动作」与三层原则）

/**
 * 草稿能带的动作（PRD 7.3 各意图「允许的动作」逐项一码；哪个意图允许哪几个在服务端 ai/intent-flow.ts）：查件、补发、部分补偿、部分退款、
 * 退款、免退货退款、改地址、取消，与两个系统内动作——转售后确认、转销售
 */
export const draftActions = [
  'trace_request',
  'reship',
  'compensation',
  'partial_refund',
  'refund',
  'refund_no_return',
  'change_address',
  'cancel',
  'aftersales_confirm',
  'transfer_sales',
] as const;
export const draftActionSchema = z.enum(draftActions);
export type DraftAction = z.infer<typeof draftActionSchema>;
export const draftActionLabels: Record<DraftAction, string> = {
  trace_request: '查件',
  reship: '补发',
  compensation: '部分补偿',
  partial_refund: '部分退款',
  refund: '退款',
  refund_no_return: '免退货退款',
  change_address: '改地址',
  cancel: '取消',
  aftersales_confirm: '转售后确认',
  transfer_sales: '转销售',
};

/** 动作落到哪个统一动作（P22，R-IN 三层原则第 2 条）；部分补偿是额外赔偿报备、两个系统内动作不是统一动作，为 null */
export const draftActionUnified: Record<DraftAction, UnifiedAction | null> = {
  trace_request: 'trace_request',
  reship: 'create_outbound',
  compensation: null,
  partial_refund: 'refund',
  refund: 'refund',
  refund_no_return: 'refund',
  change_address: 'change_address',
  cancel: 'cancel',
  aftersales_confirm: null,
  transfer_sales: null,
};

/** 动作行的组：审批项，或「发出后 · 不需审批」 */
export const actionLineGroups = ['approval', 'after_send'] as const;
export const actionLineGroupSchema = z.enum(actionLineGroups);
export type ActionLineGroup = z.infer<typeof actionLineGroupSchema>;

/** 「发出后 · 不需审批」谁做：系统在发出时执行（转售后确认、转销售），或要人去做（查件：发出时生成人工操作清单，指派给发送人） */
export const afterSendExecutors = ['system', 'agent'] as const;
export const afterSendExecutorSchema = z.enum(afterSendExecutors);
export type AfterSendExecutor = z.infer<typeof afterSendExecutorSchema>;

/** 正文里的一段 [起, 止)（按 UTF-16 下标，代码在最终正文里定位，不用模型给的偏移） */
export const textRangeSchema = z.object({ start: z.int().min(0), end: z.int().min(0) });
export type TextRange = z.infer<typeof textRangeSchema>;

const moneySchema = z.object({ amount: z.string(), currency: z.string() });

/** 一行动作（审批项或「发出后 · 不需审批」的一行）：对象（订单号、运单号）、金额，正文里声明它的句子（联动高亮） */
export const draftActionLineSchema = z.object({
  /** L1、L2…：动作声明的出处标注指向它 */
  id: z.string(),
  action: draftActionSchema,
  group: actionLineGroupSchema,
  /** 「发出后 · 不需审批」谁做；审批项为 null */
  executor: afterSendExecutorSchema.nullable(),
  /** 对象：订单号、运单号；没有为 null */
  target: z.string().nullable(),
  amount: moneySchema.nullable(),
  /** 正文里声明这个动作的句子（动作声明的出处标注，代码核对过原句在正文里） */
  claims: z.array(textRangeSchema),
});
export type DraftActionLine = z.infer<typeof draftActionLineSchema>;

// ---------------------------------------------------------------- 依据（规格 4.3）

/** 事实的来源（4.3）：订单、履约、退款、取消、改地址、物流（轨迹）、预计送达 */
export const draftFactSources = [
  'order',
  'fulfillment',
  'refund',
  'cancellation',
  'address_change',
  'tracking',
  'expected_delivery',
] as const;
export const draftFactSourceSchema = z.enum(draftFactSources);
export type DraftFactSource = z.infer<typeof draftFactSourceSchema>;
export const draftFactSourceLabels: Record<DraftFactSource, string> = {
  order: '订单',
  fulfillment: '履约',
  refund: '退款',
  cancellation: '取消',
  address_change: '改地址',
  tracking: '物流',
  expected_delivery: '预计送达',
};

/** 事实段里的一条（F1、F2…，代码编号）：来源、对象 id、时刻；芯片上的写法与点开看到的那句 */
export const draftFactSchema = z.object({
  id: z.string(),
  source: draftFactSourceSchema,
  objectId: z.string(),
  /** 这条事实的时刻（下单、发货、轨迹事件、镜像写入）；没有为 null */
  at: z.iso.datetime({ offset: true }).nullable(),
  /** 芯片（「订单 #1063 · 平台镜像 10:12」「物流 · UPS 09-05 起无扫描」） */
  chip: z.string(),
  /** 点开看到的事实（中文） */
  text: z.string(),
  /** 补查取到的（R-AI-02「补查」） */
  supplementary: z.boolean(),
});
export type DraftFact = z.infer<typeof draftFactSchema>;

/** 草稿用到的知识条目（K<id>@<版本>） */
export const draftKnowledgeSchema = z.object({
  key: z.string(),
  id: z.uuid(),
  version: z.int().min(1),
  title: z.string(),
});
export type DraftKnowledge = z.infer<typeof draftKnowledgeSchema>;

/** 依据齐全度的「需要的信息」（R-SD-05；各意图要哪几项见服务端 ai/intent-flow.ts） */
export const draftNeeds = ['order', 'tracking', 'knowledge'] as const;
export const draftNeedSchema = z.enum(draftNeeds);
export type DraftNeed = z.infer<typeof draftNeedSchema>;

/** 取不到的原因（依据行标黄，I30 ②、E-14、E-33） */
export const missingBasisReasons = [
  'order_unlinked',
  'order_unrecoverable',
  'tracking_unavailable',
  'tracking_querying',
  'no_knowledge',
] as const;
export const missingBasisReasonSchema = z.enum(missingBasisReasons);
export type MissingBasisReason = z.infer<typeof missingBasisReasonSchema>;
export const missingBasisLabels: Record<MissingBasisReason, string> = {
  order_unlinked: '未关联订单',
  order_unrecoverable: '订单信息取不到',
  tracking_unavailable: '物流轨迹暂不可用',
  tracking_querying: '物流轨迹查询中',
  no_knowledge: '没有可用的知识条目',
};

export const missingBasisSchema = z.object({
  need: draftNeedSchema,
  reason: missingBasisReasonSchema,
});
export type MissingBasis = z.infer<typeof missingBasisSchema>;

/** 正文里一句的依据：句子范围 → 事实编号（F1）或知识条目（K<id>@<版本>） */
export const draftBasisSchema = textRangeSchema.extend({ refs: z.array(z.string()).min(1) });
export type DraftBasis = z.infer<typeof draftBasisSchema>;

/** 没有依据的句子（I30 ③「无依据」）与理由 */
export const unsupportedSentenceSchema = textRangeSchema.extend({ reason: z.string() });
export type UnsupportedSentence = z.infer<typeof unsupportedSentenceSchema>;

// ---------------------------------------------------------------- 检查结果（R-CK、4.1 ④）

/** 改写一次的记录：改写前的正文、按哪几项改的与当时标出的句子 */
export const draftRewriteSchema = z.object({
  before: z.string(),
  items: z.array(replyCheckItemSchema),
  findings: z.array(replyCheckFindingSchema),
});
export type DraftRewrite = z.infer<typeof draftRewriteSchema>;

/**
 * 一版的检查结果：5 项逐项（AI 草稿的模型项不过记 failed，改写一次后仍不过禁用发送；check 不可用时模型项记 unavailable，
 * 坐席勾选确认）、verdict（代码按硬伤推出）、改写记录与检查规则的版本（N-S4）
 */
export const draftCheckSchema = z.object({
  items: z.array(replyCheckItemResultSchema),
  modelAvailable: z.boolean(),
  verdict: z.enum(['passed', 'failed']),
  rewrite: draftRewriteSchema.nullable(),
  ruleVersion: z.string(),
});
export type DraftCheck = z.infer<typeof draftCheckSchema>;

/** 没通过的检查项（按 R-CK 的行序） */
export function failedCheckItems(check: Pick<DraftCheck, 'items'>): ReplyCheckItem[] {
  return check.items.filter((item) => item.status === 'failed').map((item) => item.item);
}

// ---------------------------------------------------------------- 发送方式（PRD 5.2、R-SD-01、R-AI-02）

export const draftSendModes = ['auto_send', 'pending_review', 'handoff'] as const;
export const draftSendModeSchema = z.enum(draftSendModes);
export type DraftSendMode = z.infer<typeof draftSendModeSchema>;

/**
 * 判定理由（R-AI-02「待审草稿时写为什么没有自动发送」）：命中的那一条（第 2、3 条）与第 4 条没满足的各项，按 5.2 的顺序
 * - 第 2 条：check_failed_low_confidence；
 * - 第 3 条：approval_items 含审批项、commitment 有承诺、cash_out 会产生现金支出；
 * - 第 4 条没满足的：not_enabled 意图未放开、trial_review_side 试运行落在待审一侧、paused 暂停、breaker 熔断、store_downgraded 按店铺降回、
 *   below_threshold 置信度不到阈值、basis_incomplete 依据不齐、check_not_passed 检查有未通过项、human_after_send 发出后有要人去做的事、
 *   sd07_negative / sd07_other_open / sd07_repeat_once 不自动发送的三个条件、injection_suspected 注入嫌疑、fallback_model 备用模型；
 * - 来源决定的：risk_ticket 风险工单参考草稿、launch_rerun 上线补跑的只出待审草稿（规格 4.1）
 */
export const sendModeReasons = [
  'check_failed_low_confidence',
  'approval_items',
  'commitment',
  'cash_out',
  'not_enabled',
  'trial_review_side',
  'paused',
  'breaker',
  'store_downgraded',
  'below_threshold',
  'basis_incomplete',
  'check_not_passed',
  'human_after_send',
  'sd07_negative',
  'sd07_other_open',
  'sd07_repeat_once',
  'injection_suspected',
  'fallback_model',
  'risk_ticket',
  'launch_rerun',
] as const;
export const sendModeReasonSchema = z.enum(sendModeReasons);
export type SendModeReason = z.infer<typeof sendModeReasonSchema>;

export const sendDecisionSchema = z.object({
  mode: draftSendModeSchema,
  /** 5.2 的第几条命中 */
  rule: z.int().min(1).max(5),
  reasons: z.array(sendModeReasonSchema),
  /** 推荐版承诺或带审批项时：推荐版的字母与带出的动作（「A 版承诺补发」）；没有为 null */
  recommended: z.object({ label: z.string(), actions: z.array(draftActionSchema) }).nullable(),
  /** 第 2 条：改写后仍没通过的项 */
  failedItems: z.array(replyCheckItemSchema),
});
export type SendDecision = z.infer<typeof sendDecisionSchema>;

/**
 * AI 分析卡「发送方式」的理由（R-AI-02，例「「未收到与异常」未放开自动发送；A 版承诺补发，审阅后提交审批。」）：按判定理由逐项写，
 * 第 4 条没满足的在前、第 3 条的那句在后；只写门槛、不写算出的置信度（R-SD-05）
 */
export function sendDecisionWords(decision: SendDecision, intent: Intent | null): string {
  const intentName = intent ? `「${intentLabels[intent]}」` : '该意图';
  const failedCount = decision.failedItems.length;
  const words: Partial<Record<SendModeReason, string>> = {
    check_failed_low_confidence: `回复检查${decision.failedItems.map((item) => `「${replyCheckItemLabels[item]}」`).join('')}改写一次后仍未通过，置信度低于 50%，已转人工`,
    not_enabled: `${intentName}未放开自动发送`,
    trial_review_side: '试运行中，这封落在待审一侧',
    paused: `${intentName}的自动发送已暂停`,
    breaker: `${intentName}的自动发送已熔断`,
    store_downgraded: '该店铺已降回待审草稿',
    below_threshold: '置信度未到该意图的阈值',
    basis_incomplete: '依据不齐',
    check_not_passed: `检查有 ${failedCount} 项未通过`,
    human_after_send: '发出后有要人去做的事',
    sd07_negative: '客户情绪为负面',
    sd07_other_open: '该客户还有其他未结工单',
    sd07_repeat_once: '重复联系 1 次',
    injection_suspected: '工单有注入嫌疑',
    fallback_model: '备用模型出的草稿一律待审',
    risk_ticket: '风险工单参考草稿，永不自动发送',
    launch_rerun: '上线补跑只出待审草稿',
  };
  const parts = decision.reasons.flatMap((reason) => words[reason] ?? []);
  const recommended = decision.recommended;
  if (recommended && decision.reasons.some((r) => r === 'approval_items' || r === 'commitment')) {
    const actions = recommended.actions.map((a) => draftActionLabels[a]).join('、');
    parts.push(
      decision.reasons.includes('approval_items')
        ? `${recommended.label} 版${actions ? `承诺${actions}` : '含审批项'}，审阅后提交审批`
        : `${recommended.label} 版有承诺，审阅后发出`,
    );
  } else if (decision.reasons.includes('cash_out') && recommended) {
    parts.push(`${recommended.label} 版会产生现金支出，审阅后提交审批`);
  }
  return parts.length > 0 ? `${parts.join('；')}。` : '';
}

// ---------------------------------------------------------------- 读接口

/** 草稿正文的中文译文（风险工单参考草稿的「✦ 中文译文 · 11:16 生成 · 依据西班牙语」；后台生成，没生成好为 null） */
export const draftTranslationSchema = z.object({
  text: z.string(),
  at: z.iso.datetime({ offset: true }),
  /** 依据的原文语言 */
  sourceLanguage: z.string(),
});
export type DraftTranslation = z.infer<typeof draftTranslationSchema>;

/** 推荐版怎么选出来的（4.1 ③e recommendVersion：检查全部通过的、依据齐全度高的、模型给出的顺序靠前的）；只有 1 版为 only_version */
export const recommendReasons = ['only_version', 'checks_passed', 'basis', 'order'] as const;
export const recommendReasonSchema = z.enum(recommendReasons);
export type RecommendReason = z.infer<typeof recommendReasonSchema>;
export const recommendReasonLabels: Record<RecommendReason, string> = {
  only_version: '只给 1 版',
  checks_passed: '检查全部通过',
  basis: '依据最全',
  order: '检查与依据相同，取靠前的一版',
};

/** 一版草稿 */
export const draftVersionSchema = z.object({
  id: z.uuid(),
  versionNo: z.int().min(1).max(DRAFT_VERSIONS_MAX),
  /** 版本页签的字母 A、B、C */
  label: z.string(),
  /** 方案名（「先查件再定」） */
  scheme: z.string(),
  body: z.string(),
  assetIds: z.array(z.uuid()),
  links: z.array(replyLinkSchema),
  language: replyLanguageSchema,
  replyType: replyTypeSchema,
  recommended: z.boolean(),
  status: draftStatusSchema,
  basis: z.array(draftBasisSchema),
  unsupported: z.array(unsupportedSentenceSchema),
  actionLines: z.array(draftActionLineSchema),
  check: draftCheckSchema,
  translation: draftTranslationSchema.nullable(),
  version: z.int(),
});
export type DraftVersion = z.infer<typeof draftVersionSchema>;

/** 一封来信的一组草稿（流水线一次出的 3 版或 1 版，或风险工单的一版参考草稿） */
export const letterDraftsSchema = z.object({
  messageId: z.uuid(),
  source: draftSourceSchema,
  /** 备用模型出的（AC-AI-14：一律待审、采纳结果单独记） */
  fallbackModel: z.boolean(),
  generatedAt: z.iso.datetime({ offset: true }),
  /** 只给 1 版的原因（R-DF-01、I30 ①）；3 版为 null */
  singleVersionReason: z.string().nullable(),
  recommendReason: recommendReasonSchema,
  /** AI 没把握（置信度低于 60%，I30 ③）时卡片顶部写的：缺什么、下一步；不显示数字。有把握为 null */
  uncertainty: z.object({ missing: z.string(), nextStep: z.string() }).nullable(),
  facts: z.array(draftFactSchema),
  knowledge: z.array(draftKnowledgeSchema),
  /** 取不到的（依据行标黄） */
  missingBasis: z.array(missingBasisSchema),
  sendDecision: sendDecisionSchema,
  versions: z.array(draftVersionSchema).min(1),
});
export type LetterDrafts = z.infer<typeof letterDraftsSchema>;

/** GET /api/ai/tickets/{number}/drafts：工单最近一封客户来信的草稿（流水线草稿与风险工单参考草稿各一组，没有为 null） */
export const ticketDraftsSchema = z.object({
  drafts: letterDraftsSchema.nullable(),
  reference: letterDraftsSchema.nullable(),
});
export type TicketDrafts = z.infer<typeof ticketDraftsSchema>;

/**
 * 依据的概括（草稿卡头「依据 来信、订单 #1063 与 2 条知识」）：来信总有，取到订单写订单号，取到物流写物流，知识写条数
 */
export function draftBasisWords(drafts: Pick<LetterDrafts, 'facts' | 'knowledge'>): string {
  const parts = ['来信'];
  const order = drafts.facts.find((fact) => fact.source === 'order');
  if (order) parts.push(`订单 ${order.objectId}`);
  if (drafts.facts.some((fact) => fact.source === 'tracking')) parts.push('物流');
  if (drafts.knowledge.length > 0) parts.push(`${drafts.knowledge.length} 条知识`);
  if (parts.length === 1) return '依据 来信';
  return `依据 ${parts.slice(0, -1).join('、')} 与 ${parts.at(-1)!}`;
}

/** 风险工单参考草稿卡的标记与底注（原型 StatesInboxAI I29 ②，逐字） */
export const REFERENCE_DRAFT_BADGE = '风险工单 · 仅供参考';
export const REFERENCE_DRAFT_FOOTNOTE =
  '只读 · 永不自动发送；采用后照常过回复检查，由你发出；采纳结果单独记（来源「风险工单」）';
