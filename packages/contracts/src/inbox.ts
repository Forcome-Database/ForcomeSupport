import { z } from 'zod';
import { mailProviderSchema, siteSchema } from './channel';
import { riskSignalHitSchema } from './risk-signals';
import { slaTargetSchema } from './sla';
import { ticketDetailSchema } from './ticket-detail';
import {
  ticketChannelSchema,
  ticketNumberSchema,
  ticketPrioritySchema,
  ticketStatusSchema,
  type TicketStatus,
} from './ticket';

/*
 * 收件箱 P01–P03 的左栏队列（PRD P01「左栏 · 工单队列」、R-SL-04、4.1 角标表；合并期规格第 5 片，待办 06）：
 * 分段（需处理 · 待审草稿 · 转人工 · 待审批 · 等待中 · 全部）与「只看我的」、各分段计数、排序口径，以及中栏工单头要的字段。
 * 分段怎么取（哪些状态、需处理排除哪些转人工）在 ticket 模块的 inbox.ts 用 SQL 写一遍，计数、列表与导航角标都用它（同一口径）。
 */

/** 分段（P01 分段筛选，从左到右）；默认需处理 */
export const inboxSegments = [
  'needs_action',
  'draft_review',
  'handoff',
  'approval',
  'waiting',
  'all',
] as const;
export const inboxSegmentSchema = z.enum(inboxSegments);
export type InboxSegment = z.infer<typeof inboxSegmentSchema>;
export const DEFAULT_INBOX_SEGMENT: InboxSegment = 'needs_action';

/** 分段的叫法（原型 Main 分段筛选的小字） */
export const inboxSegmentLabels: Record<InboxSegment, string> = {
  needs_action: '需处理',
  draft_review: '待审草稿',
  handoff: '转人工',
  approval: '待审批',
  waiting: '等待中',
  all: '全部',
};

/**
 * 收件箱里的工单（团队队列，PRD P01「全部 10（团队队列，受顶部店铺范围限制）」）：开着、且不是已解决的——已解决、已关闭、
 * 已合并都不在收件箱（P01「Ana Souza … 转已解决，不在收件箱」）
 */
export const inboxStatuses = [
  'triage',
  'draft_review',
  'approval',
  'handoff',
  'awaiting_customer',
  'awaiting_internal',
  'awaiting_external',
] as const satisfies readonly TicketStatus[];

/**
 * 各分段包含的状态。需处理 = 待审草稿 + 转人工，转人工另去掉「审批单在审、且已没有未回复来信」的（PRD 4.1 角标表、P01，v2.50 D-41 ⑧；
 * 这条排除要看工单的数据，写在 ticket 模块的 SQL 里）；等待中 = 等客户 + 等内部 + 等外部；全部 = 收件箱里的全部（含分诊中）
 */
export const inboxSegmentStatuses: Record<InboxSegment, readonly TicketStatus[]> = {
  needs_action: ['draft_review', 'handoff'],
  draft_review: ['draft_review'],
  handoff: ['handoff'],
  approval: ['approval'],
  waiting: ['awaiting_customer', 'awaiting_internal', 'awaiting_external'],
  all: inboxStatuses,
};

/**
 * 没有 SLA 计时的工单（来信都已回复，或只有不计 SLA 的生产厂、其他供应商来信）排在有计时的后面，按状态分组的先后（R-SL-04；
 * 待审草稿与分诊中是 PRD v2.59 的字面补全，协调者 2026-12-05 定：按「需要人马上动手」排，原有五项的先后不动），组内按最近来信倒序
 */
export const inboxNoSlaStatusOrder = [
  'handoff',
  'draft_review',
  'approval',
  'triage',
  'awaiting_internal',
  'awaiting_external',
  'awaiting_customer',
] as const satisfies readonly (typeof inboxStatuses)[number][];

/** GET /api/inbox/queue 的查询条件（地址栏同名）：分段、只看我的（mine=1）、顶栏店铺范围（store） */
export const inboxQueueQuerySchema = z.object({
  segment: inboxSegmentSchema.optional(),
  mine: z.literal('1').optional(),
  store: z.uuid().optional(),
});
export type InboxQueueQuery = z.infer<typeof inboxQueueQuerySchema>;

/** 负责人（未分配为空） */
export const inboxOwnerSchema = z.object({ id: z.uuid(), name: z.string() });
export type InboxOwner = z.infer<typeof inboxOwnerSchema>;

/**
 * 队列的一行（P01 行内容）：第一行渠道标识（平台 + 站点）、客户名、SLA 胶囊（只写剩余，不带「· 内部」）；第二行主题；第三行意图 ·
 * 状态（意图与「负面」随分诊，待办 18 接上），邮件与 Shopify 工单右侧写「内部目标」。左侧红条只表示风险（转人工）
 */
export const inboxQueueItemSchema = z.object({
  id: z.uuid(),
  number: ticketNumberSchema,
  subject: z.string(),
  channel: ticketChannelSchema,
  site: siteSchema,
  store: z.object({ id: z.uuid(), name: z.string() }),
  customer: z.object({ name: z.string() }),
  status: ticketStatusSchema,
  owner: inboxOwnerSchema.nullable(),
  /** 最近一封来信的到达时间（没有 SLA 计时的组内按它倒序） */
  lastInboundAt: z.iso.datetime({ offset: true }),
  /**
   * SLA 计时：最早一封未回复的应回复来信（来源为客户、没有首次回复、没被标记无需回复）的截止与目标，与 P04、P05 同一口径；
   * 没有这样的来信为空（排在有计时的后面，按状态分组）
   */
  sla: z.object({ target: slaTargetSchema, dueAt: z.iso.datetime({ offset: true }) }).nullable(),
});
export type InboxQueueItem = z.infer<typeof inboxQueueItemSchema>;

/** 各分段的计数（「只看我的」打开时只算我的，协调者 2026-12-05；导航角标始终是团队的需处理） */
const segmentCount = z.int().nonnegative();
export const inboxSegmentCountsSchema = z.object({
  needs_action: segmentCount,
  draft_review: segmentCount,
  handoff: segmentCount,
  approval: segmentCount,
  waiting: segmentCount,
  all: segmentCount,
} satisfies Record<InboxSegment, typeof segmentCount>);
export type InboxSegmentCounts = z.infer<typeof inboxSegmentCountsSchema>;

/** 队列：当前分段的全部行（已按 R-SL-04 排好）、各分段计数与服务端当前时刻（SLA 剩余按它算） */
export const inboxQueueSchema = z.object({
  segment: inboxSegmentSchema,
  mine: z.boolean(),
  counts: inboxSegmentCountsSchema,
  items: z.array(inboxQueueItemSchema),
  now: z.iso.datetime({ offset: true }),
});
export type InboxQueue = z.infer<typeof inboxQueueSchema>;

/**
 * 转人工原因横幅的风险信号部分（P03、I29 ①，合并期待办 16）：工单因风险信号转人工（handoff 且原因 risk_signal）时，判它转人工的那封
 * 来信（按归入顺序最近一封有命中的来信）的命中与到达时刻；命中已按优先级排好（第一条写在标题，其余写在原因行末尾）
 */
export const inboxRiskHandoffSchema = z.object({
  messageId: z.uuid(),
  at: z.iso.datetime({ offset: true }),
  hits: z.array(riskSignalHitSchema).min(1),
});
export type InboxRiskHandoff = z.infer<typeof inboxRiskHandoffSchema>;

/**
 * 中栏工单头要的、P05 详情里没有的字段（PRD P01「标题区」）：负责人（空时写「未分配」；「认领」随待办 14）、优先级；
 * 转人工原因横幅的风险信号部分与重复联系次数（横幅「另：重复联系 1 次」，计数随第 14 张，接上前为 0；待办 16）。系统标签在 P05 详情里
 * （systemTags，P03 与 P05 的标签行共用）。意图随待办 18 接上
 */
export const inboxTicketHeadSchema = z.object({
  owner: inboxOwnerSchema.nullable(),
  priority: ticketPrioritySchema,
  riskHandoff: inboxRiskHandoffSchema.nullable(),
  repeatContactCount: z.int().nonnegative(),
});
export type InboxTicketHead = z.infer<typeof inboxTicketHeadSchema>;

/**
 * GET /api/inbox/tickets/{number}：P05 的工单详情（消息、订单卡等）+ 工单头字段，另带：
 * - orderAdminUrl：订单在卖家后台的详情页地址（右栏订单卡标题右侧「卖家后台」「Shopify 后台」外链，contracts orderAdminUrl 拼；
 *   没有关联订单或拼不出来为空）；
 * - mailboxProviders：消息里各进线邮箱的服务商（来信卡头「Gmail · support@forcome.com · 09-11 09:12」，PRD P02；没登记的地址不在其中）
 */
export const inboxTicketSchema = ticketDetailSchema.extend({
  head: inboxTicketHeadSchema,
  orderAdminUrl: z.url().nullable(),
  mailboxProviders: z.record(z.string(), mailProviderSchema),
});
export type InboxTicket = z.infer<typeof inboxTicketSchema>;
