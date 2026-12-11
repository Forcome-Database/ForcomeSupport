import { z } from 'zod';
import { intentLabels, intentSchema, type Intent } from './intents';
import { riskSignalHitSchema } from './risk-signals';
import { ticketUrgencySchema } from './ticket';

/*
 * 来信的分析结果（PRD 5.1 第 ③ 步、7.3、7.4，规格 4.1 ③a ③b、3.6；合并期待办 18 分诊）：
 * - 分诊（triage）输出用到的封闭枚举：情绪、缺少的事实、要客户补充的材料。键一旦落库（ticket_message）不改名。
 * - P01–P03 右栏「✦ AI 分析」卡要的数据（letterAnalysisSchema，R-AI-02）：工单最近一封客户来信的分析，服务端备好。
 */

/** 情绪三档（PRD 7.4 末段：只用于排序、报表、语气与 R-SD-07，不影响优先级） */
export const sentiments = ['negative', 'neutral', 'positive'] as const;
export const sentimentSchema = z.enum(sentiments);
export type Sentiment = z.infer<typeof sentimentSchema>;
export const sentimentLabels: Record<Sentiment, string> = {
  negative: '负面',
  neutral: '中性',
  positive: '正面',
};

/**
 * 缺少的事实的类型（ADR 0014「结构化补查一次」、补查的类型与时机）：只收代码能查的——客户在来信里给出、工单上还没有的
 * 订单号、运单号、配件 SKU、下单邮箱；照片、视频要客户补充，单列在 customerMaterials，不触发补查
 */
export const missingFactTypes = [
  'order_number',
  'tracking_number',
  'part_sku',
  'order_email',
] as const;
export const missingFactTypeSchema = z.enum(missingFactTypes);
export type MissingFactType = z.infer<typeof missingFactTypeSchema>;

/** 要客户补充的材料（由草稿向客户索要） */
export const customerMaterials = ['photo', 'video'] as const;
export const customerMaterialSchema = z.enum(customerMaterials);
export type CustomerMaterial = z.infer<typeof customerMaterialSchema>;

/** 紧急度为高的截止日期：距来信不超过这么多个自然日（PRD 7.4，代码常量，不加配置项） */
export const URGENT_WITHIN_DAYS = 7;

/** 分析依据了什么（AI 分析卡标题右侧「09-10 16:00 · 依据来信与订单」）：来信总有；取到过订单事实的写上订单 */
export const analysisBases = ['letter', 'order'] as const;
export type AnalysisBasis = (typeof analysisBases)[number];

/** AI 分析卡（P01–P03 通用，R-AI-02）：工单最近一封客户来信的分析结果 */
export const letterAnalysisSchema = z.object({
  /** 分析的那封来信 */
  messageId: z.uuid(),
  /** 分析写下的时刻 */
  at: z.iso.datetime({ offset: true }),
  basis: z.array(z.enum(analysisBases)),
  /** 主意图（坐席改过的是改后的）；12 个都不适用为空 */
  intent: intentSchema.nullable(),
  /** 模型给的主意图（改意图后保留，下拉里标「模型判定」）；模型没给出为空 */
  modelIntent: intentSchema.nullable(),
  /** 坐席改过意图：谁、何时改的（I26 ③「李婷 09:58 改 · 原判 购买咨询」）；没改过（或改回了模型判的）为空 */
  correction: z.object({ by: z.string(), at: z.iso.datetime({ offset: true }) }).nullable(),
  /** 主意图依据的原文片段；对不上原文的不给 */
  intentExcerpt: z.string().nullable(),
  secondaryIntent: intentSchema.nullable(),
  secondaryExcerpt: z.string().nullable(),
  sentiment: sentimentSchema,
  /** 来信语言（ISO 639-1） */
  language: z.string().nullable(),
  /** 命中的风险信号（优先级高的在前）；空为未命中 */
  riskSignals: z.array(riskSignalHitSchema),
  urgency: ticketUrgencySchema,
  /** 客户写明的截止日期（店铺时区的日期）与原文片段 */
  dueDate: z.iso.date().nullable(),
  dueExcerpt: z.string().nullable(),
});
export type LetterAnalysis = z.infer<typeof letterAnalysisSchema>;

/**
 * 意图的规则是不是「转人工」（PRD 7.3 表「默认发送方式」）：评价与反馈在亚马逊转人工（平台限制此类沟通），Shopify 与直邮不转；
 * 其余 11 个意图都不转。渠道按来信自己的渠道
 */
export function intentRuleHandsOff(
  intent: Intent | null,
  channel: 'amazon' | 'shopify' | 'email',
): boolean {
  return intent === 'review_feedback' && channel === 'amazon';
}

/** 意图规则转人工的说明（横幅「意图规则为转人工 · 评价与反馈（亚马逊）」的后半段，写在工单的转人工说明里） */
export function intentRuleNote(intent: Intent): string {
  return `${intentLabels[intent]}（亚马逊）`;
}

/**
 * 站点的时区（PRD R-LG-04「按客户所在时区」、7.4「按客户时区」；第 12 片落地）：客户没有自己的时区字段，按工单所在站点取一个——
 * 美国、加拿大取东部（R-LG-04 的例子「2:00 PM ET」），墨西哥取墨西哥城。相对的截止日期（「next Tuesday」）按它从来信到达时刻起算
 */
export const siteTimeZones = {
  US: 'America/New_York',
  CA: 'America/Toronto',
  MX: 'America/Mexico_City',
} as const satisfies Record<'US' | 'CA' | 'MX', string>;

/** 改意图：POST /api/inbox/tickets/{number}/intent 的请求（I26 ③；messageId 为改的是哪封来信，之后又来信的不按旧的改） */
export const changeIntentRequestSchema = z.object({
  messageId: z.uuid(),
  intent: intentSchema,
});
export type ChangeIntentRequest = z.infer<typeof changeIntentRequestSchema>;

/** 改意图被拒时的话 */
export const changeIntentMessages = {
  stale: '客户又来信了，意图已按新来信重新判断，请刷新后再改',
  notAnalyzed: '这封来信还没有分析结果，不能改意图',
} as const;
