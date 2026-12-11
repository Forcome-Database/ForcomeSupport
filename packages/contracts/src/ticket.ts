import { z } from 'zod';
import { replyTypeSchema, siteSchema } from './channel';
import { slaResultSchema, slaTargetSchema } from './sla';

/*
 * 工单（PRD 11.1 Ticket、6.1、P04、P05）：状态、渠道、迁移的事件与触发方、关闭原因、转人工原因，以及 P04 列表与工单详情的
 * 输出结构。迁移表本身（哪个状态遇到哪个事件变成什么）在 ticket 模块的 lifecycle.ts（ADR 0008：状态机放在对象所属的模块内），
 * 这里只放前后端共用的取值与叫法（合并期规格 2.4，第 2 片）。
 */

/**
 * 工单状态（PRD 6.1 的 10 个状态；英文代码照合并期规格 2.4）：分诊中 · 待审草稿 · 待审批 · 转人工 · 等客户 · 等内部 · 等外部 ·
 * 已解决 · 已关闭 · 已合并。第一期的「待回复」不再存在（第一期数据按待办 02 的映射表转为转人工，原因当时记流水线桩，待办 18 删桩时改成过渡的 triage_result）
 */
export const ticketStatuses = [
  'triage',
  'draft_review',
  'approval',
  'handoff',
  'awaiting_customer',
  'awaiting_internal',
  'awaiting_external',
  'resolved',
  'closed',
  'merged',
] as const;
export const ticketStatusSchema = z.enum(ticketStatuses);
export type TicketStatus = z.infer<typeof ticketStatusSchema>;
export const ticketStatusLabels: Record<TicketStatus, string> = {
  triage: '分诊中',
  draft_review: '待审草稿',
  approval: '待审批',
  handoff: '转人工',
  awaiting_customer: '等客户',
  awaiting_internal: '等内部',
  awaiting_external: '等外部',
  resolved: '已解决',
  closed: '已关闭',
  merged: '已合并',
};

/** 终态（6.1）：已关闭、已合并（已合并只读，M-08） */
export const ticketTerminalStatuses = [
  'closed',
  'merged',
] as const satisfies readonly TicketStatus[];

/**
 * 工单开着（6.1「任一未关闭状态」）：不在终态集合即开着（M-08）。第一期把「状态 ≠ 已关闭」当成开着，加了已合并之后
 * 归并、标记无需回复、部分索引一律用它（合并期规格 2.5）
 */
export function isOpenStatus(status: TicketStatus): boolean {
  return !(ticketTerminalStatuses as readonly TicketStatus[]).includes(status);
}

/** 7 天自动关闭的两个状态（R-TK-05、6.1）：从进入该状态的时刻起算，离开（含撤销标记解决）即取消 */
export const ticketAutoCloseStatuses = [
  'awaiting_customer',
  'resolved',
] as const satisfies readonly TicketStatus[];

/** R-TK-05：等客户、已解决进入该状态起几天无来信自动关闭 */
export const TICKET_AUTO_CLOSE_DAYS = 7;

/** 能不能 7 天自动关闭（等客户、已解决） */
export function autoClosesAfterIdle(status: TicketStatus): boolean {
  return (ticketAutoCloseStatuses as readonly TicketStatus[]).includes(status);
}

/** 渠道（R-TK-08、PRD 1.4）：亚马逊（买家消息）· Shopify（店铺联系表单）· 邮件（直邮） */
export const ticketChannels = ['amazon', 'shopify', 'email'] as const;
export const ticketChannelSchema = z.enum(ticketChannels);
export type TicketChannel = z.infer<typeof ticketChannelSchema>;
export const ticketChannelLabels: Record<TicketChannel, string> = {
  amazon: '亚马逊',
  shopify: 'Shopify',
  email: '邮件',
};

/**
 * 来信的来源（PRD 1.4「来源」、11.1 Message）：发件方类型，由 channel 按来源规则表判定（规格 channel「来源识别」）。
 * 平台通知与营销归档、不建工单；生产厂与其他供应商照常建工单并标注来源，但不是应回复来信，不计工单量与 SLA（D-23、D-24）。
 */
export const messageSources = [
  'customer',
  'platform_notification',
  'producer',
  'other_supplier',
  'marketing',
] as const;
export const messageSourceSchema = z.enum(messageSources);
export type MessageSource = z.infer<typeof messageSourceSchema>;
export const messageSourceLabels: Record<MessageSource, string> = {
  customer: '客户',
  platform_notification: '平台通知',
  producer: '生产厂',
  other_supplier: '其他供应商',
  marketing: '营销',
};

/**
 * 工单的来源（11.1 Ticket「来源（首封来信的来源）」）：只有会建工单的三种，也是 P04 来源筛选的取值
 * （客户 / 生产厂 / 其他供应商，P04）
 */
export const ticketSources = ['customer', 'producer', 'other_supplier'] as const;
export const ticketSourceSchema = z.enum(ticketSources);
export type TicketSource = z.infer<typeof ticketSourceSchema>;

/** 会建工单的来源（客户、生产厂、其他供应商） */
export function isTicketSource(source: MessageSource): source is TicketSource {
  return (ticketSources as readonly MessageSource[]).includes(source);
}

/** 归档、不建工单的来源（平台通知、营销） */
export function isArchivedSource(source: MessageSource): boolean {
  return !isTicketSource(source);
}

/**
 * 引起状态迁移的事件（PRD 6.1 迁移表的「事件」列逐项一码，含补充说明 1–6 与回放、上线补跑的显式行；合并期规格 2.4、3.6）。
 * 哪个状态遇到哪个事件到哪里、谁能触发，见 ticket 模块 lifecycle.ts 的迁移表；这里只列取值：
 * - inbound：新来信（客户来信新建，或任一未关闭状态又来信）→ 分诊中；分诊中又来信状态不变（追加）
 * - inbound_reopen：已关闭（30 天内）的工单收到同一订单的来信，重开 → 分诊中（R-TK-01）
 * - manual_create：坐席在 P04「新建工单」并发出首封消息 → 等客户（AC-TK-16）
 * - ai_unprocessed：后台起草重试用尽，或 SLA 剩余不足 2 小时仍未生成 → 转人工，标「AI 未处理」（E-03）
 * - thanks_detected：识别为致谢与确认 → 已解决（7.3）
 * - supplier_source：来源为已登记生产厂或其他供应商 → 转人工（7.3）
 * - recovery_rerun：转人工 · AI 未处理的恢复补跑 → 分诊中（票 16 的 16-7）
 * - replay_inbound、replay_reopen：首次上线前回放的来信新建、追加或重开 → 转人工 · 上线前来信（D-36、14 节）
 * - replay_reply_detected：回放中识别到我方回复（转人工 · 上线前来信 → 等客户）
 * - launch_rerun：转人工 · 上线前来信的上线补跑 → 分诊中
 * - triage_draft_ready、triage_handoff、auto_send_queued：R-SD 判定为待审草稿 / 转人工 / 自动发送（排队，保持分诊中）
 * - auto_send_intercepted：排队中的自动发送被截下、熔断或降回、15 分钟仍未同步 → 待审草稿
 * - reply_sent：回复发出（坐席发送、自动发送到时发出、此前提交的回复这时才发出）→ 等客户 / 等内部 / 等外部（补充说明 5）
 * - reply_detected：识别到系统外发出的回复，按「坐席发送回复」迁移（补充说明 6，R-SL-08）
 * - sales_handoff_sent：发出带「转销售」的回复 → 已解决（已转销售，18-8）
 * - submit_approval、one_step_confirm：提交审批 / 一步确认档「确认执行并发送」
 * - approval_reply_sent、approval_execution_failed：审批通过且执行成功、绑定回复发出 / 动作执行失败
 * - approval_returned、approval_withdraw_undone：驳回、撤回、一步确认待执行期间撤销 / 撤回之后 5 秒内撤销撤回
 * - one_step_downgraded：一步确认待执行期间该格降回或熔断（保持待审批）
 * - handoff：坐席手动转人工（原因必选，R-DF-02）
 * - sample_correction：事后抽检标「需更正」→ 转人工
 * - aftersales_returned：关联售后单被「退回继续排查」→ 分诊中
 * - escalate_aftersales：转售后确认，或以该工单为来源在 P07 手工新建售后单 → 等内部
 * - aftersales_reply_needed：关联售后单需要回复客户（单号已回传或确认为调整安装方式）→ 分诊中
 * - all_marked_no_reply、undo_mark_no_reply：全部未回复来信都被「标记无需回复」/ 5 秒内撤销
 * - mark_resolved、undo_mark_resolved：标记解决 / 5 秒内撤销
 * - idle_7_days：等客户、已解决进入该状态起 7 天无来信 → 已关闭（R-TK-05）
 * - close、undo_close：坐席手动关闭（原因必填）/ 5 秒内撤销（规格 1.3）
 * - merge：合并到其他工单 → 已合并（R-TK-04）
 * - reopen：坐席重新打开已解决、30 天内关闭的工单 → 分诊中（I23 ④）
 * 第一期的 idle_14_days（待回复 14 天无新来信）随「待回复」删去
 */
export const ticketEvents = [
  'inbound',
  'inbound_reopen',
  'manual_create',
  'ai_unprocessed',
  'thanks_detected',
  'supplier_source',
  'recovery_rerun',
  'replay_inbound',
  'replay_reopen',
  'replay_reply_detected',
  'launch_rerun',
  'triage_draft_ready',
  'triage_handoff',
  'auto_send_queued',
  'auto_send_intercepted',
  'reply_sent',
  'reply_detected',
  'sales_handoff_sent',
  'submit_approval',
  'one_step_confirm',
  'approval_reply_sent',
  'approval_execution_failed',
  'approval_returned',
  'approval_withdraw_undone',
  'one_step_downgraded',
  'handoff',
  'sample_correction',
  'aftersales_returned',
  'escalate_aftersales',
  'aftersales_reply_needed',
  'all_marked_no_reply',
  'undo_mark_no_reply',
  'mark_resolved',
  'undo_mark_resolved',
  'idle_7_days',
  'close',
  'undo_close',
  'merge',
  'reopen',
] as const;
export const ticketEventSchema = z.enum(ticketEvents);
export type TicketEvent = z.infer<typeof ticketEventSchema>;

/**
 * 撤销留痕迹的工单操作被拒（409 undo_conflict，规格 1.3、5.3，合并期待办 04）：工单之后又有了新的迁移（例：标记解决后客户来信，
 * 工单回到分诊中，C-1），或已过撤销窗口、已 settle
 */
export const ticketUndoMessages = {
  changed: '工单已有新的变化',
  settled: (status: TicketStatus) => `已超过撤销时限，工单保持${ticketStatusLabels[status]}`,
} as const;

/** 迁移的触发方（6.1「触发方」列）：系统，或成员（坐席、客服主管、售后负责人、审批人） */
export const ticketTriggers = ['system', 'member'] as const;
export const ticketTriggerSchema = z.enum(ticketTriggers);
export type TicketTrigger = z.infer<typeof ticketTriggerSchema>;

/**
 * 关闭原因（6.1、R-TK-05；合并期规格 2.4）：客户未回复（等客户 7 天）· 已解决后无来信（已解决 7 天）· 手动关闭（原因写在关闭说明里）。
 * 第一期的 reply_not_detected（待回复 14 天）删去，第一期数据映射为客户未回复
 */
export const ticketCloseReasons = ['customer_no_reply', 'resolved_no_inbound', 'manual'] as const;
export const ticketCloseReasonSchema = z.enum(ticketCloseReasons);
export type TicketCloseReason = z.infer<typeof ticketCloseReasonSchema>;
export const ticketCloseReasonLabels: Record<TicketCloseReason, string> = {
  customer_no_reply: '客户未回复',
  resolved_no_inbound: '已解决后无来信',
  manual: '手动关闭',
};

/**
 * 转人工原因（R-AI-03 的清单逐项一码；坐席手动转人工的四项照 R-DF-02；合并期规格 2.4）：
 * - 系统给的：风险信号（命中的信号码另存）、意图规则为转人工、无法识别意图、检查不通过且置信度极低、AI 未处理、上线前来信、
 *   生产厂来信、其他供应商来信、抽检需更正；
 * - 坐席手动转人工必选其一：AI 知识不足、方案不符政策、客户情况需人工跟进、其他（须写说明，写在 handoff_note）；
 * - 过渡用的 triage_result：分诊接上之后、起草接上之前（N-C4，待办 18 → 21），分诊完的工单一律转人工，原因写分诊结果
 *   （handoff_note：意图 · 情绪 · 紧急度），第 21 张接上起草后删掉
 */
export const handoffReasons = [
  'risk_signal',
  'intent_rule',
  'intent_unknown',
  'check_failed',
  'ai_unprocessed',
  'pre_launch',
  'producer',
  'other_supplier',
  'sample_correction',
  'knowledge_gap',
  'policy_mismatch',
  'needs_follow_up',
  'other',
  'triage_result',
] as const;
export const handoffReasonSchema = z.enum(handoffReasons);
export type HandoffReason = z.infer<typeof handoffReasonSchema>;
export const handoffReasonLabels: Record<HandoffReason, string> = {
  risk_signal: '风险信号',
  intent_rule: '意图规则为转人工',
  intent_unknown: '无法识别意图',
  check_failed: '检查不通过且置信度极低',
  ai_unprocessed: 'AI 未处理',
  pre_launch: '上线前来信',
  producer: '生产厂来信',
  other_supplier: '其他供应商来信',
  sample_correction: '抽检需更正',
  knowledge_gap: 'AI 知识不足',
  policy_mismatch: '方案不符政策',
  needs_follow_up: '客户情况需人工跟进',
  other: '其他',
  triage_result: 'AI 已分诊',
};

/** 坐席在待审草稿上手动转人工时可选的原因（R-DF-02）；选「其他」须写说明 */
export const manualHandoffReasons = [
  'knowledge_gap',
  'policy_mismatch',
  'needs_follow_up',
  'other',
] as const satisfies readonly HandoffReason[];

/** 优先级（P04「优先级」列，7.4「优先级与紧急度」）：紧急 · 高 · 普通 */
export const ticketPriorities = ['urgent', 'high', 'normal'] as const;
export const ticketPrioritySchema = z.enum(ticketPriorities);
export type TicketPriority = z.infer<typeof ticketPrioritySchema>;
export const ticketPriorityLabels: Record<TicketPriority, string> = {
  urgent: '紧急',
  high: '高',
  normal: '普通',
};

/** 紧急度（7.4：由代码按客户写明的截止日期算）：高 · 中 · 低 */
export const ticketUrgencies = ['high', 'medium', 'low'] as const;
export const ticketUrgencySchema = z.enum(ticketUrgencies);
export type TicketUrgency = z.infer<typeof ticketUrgencySchema>;
export const ticketUrgencyLabels: Record<TicketUrgency, string> = {
  high: '高',
  medium: '中',
  low: '低',
};

/** 等外部在等谁（6.1 补充说明 5、R-SL-09）：承运商查件 · 平台申诉 · 易仓 · 客户退货 */
export const ticketWaitingOn = [
  'carrier_inquiry',
  'platform_appeal',
  'warehouse',
  'customer_return',
] as const;
export const ticketWaitingOnSchema = z.enum(ticketWaitingOn);
export type TicketWaitingOn = z.infer<typeof ticketWaitingOnSchema>;
export const ticketWaitingOnLabels: Record<TicketWaitingOn, string> = {
  carrier_inquiry: '承运商查件',
  platform_appeal: '平台申诉',
  warehouse: '易仓',
  customer_return: '客户退货',
};

/** 消息的方向：来信 inbound（不论来源）/ 我方发出 outbound（「已发送」，09 入库，16 起按回复识别归到工单） */
export const messageDirections = ['inbound', 'outbound'] as const;
export const messageDirectionSchema = z.enum(messageDirections);
export type MessageDirection = z.infer<typeof messageDirectionSchema>;

/** 工单号 T-日期-4 位当日序号（11.2；日期取首封来信日期，北京时间） */
export const ticketNumberSchema = z.string().regex(/^T-\d{8}-\d{4}$/, '工单号的格式是 T-日期-序号');

/** P04 工单列表的一行 */
export const ticketListItemSchema = z.object({
  id: z.uuid(),
  number: ticketNumberSchema,
  subject: z.string(),
  /** 工单的来源：首封来信的来源（11.1 Ticket） */
  source: ticketSourceSchema,
  /**
   * 渠道（R-TK-08）与站点，都取首封来信：亚马逊按发件域；Shopify 店铺关联到订单时按订单收件国家（收件国家不是 US / CA / MX
   * 时取店铺默认站点），没有订单时取店铺默认站点——Shopify 店铺收到的直邮同样如此；亚马逊店铺按发件域，不是亚马逊的域时取店铺默认站点
   * （R-ST-02，待办 14）
   */
  channel: ticketChannelSchema,
  site: siteSchema,
  store: z.object({ id: z.uuid(), name: z.string() }),
  customer: z.object({ name: z.string() }),
  /**
   * 关联的订单号（R-TK-01，待办 14）：亚马逊为订单号（3-7-7），Shopify 为订单名（如 #1063）；没有关联订单为空（P04 写「—」）
   */
  orderNumber: z.string().nullable(),
  status: ticketStatusSchema,
  /** 关闭原因（6.1：客户未回复、已解决后无来信、手动关闭）；没关闭为空 */
  closeReason: ticketCloseReasonSchema.nullable(),
  /** 工单内最近一封来信的到达时间（Gmail internalDate） */
  lastInboundAt: z.iso.datetime({ offset: true }),
  /**
   * P04 的 SLA 剩余（P04，待办 18；合并期待办 02 改为不分状态）：未关闭的工单取最早一封未回复的应回复来信（来源为客户、没有首次回复、
   * 没被标记无需回复）的截止与目标（按这封来信自己的渠道），界面按服务端当前时刻写剩余或「已超时」；没有这样的来信、或工单已解决、
   * 已关闭、已合并为空（SLA 照待审批计时，不停，6.1）
   */
  sla: z.object({ target: slaTargetSchema, dueAt: z.iso.datetime({ offset: true }) }).nullable(),
  /**
   * 等外部在等谁与进入等外部的时刻（6.1 补充说明 5、R-SL-09；I24 ①：队列行与工单标题区写「等外部 · 在等谁」，P04 的 SLA 列写
   * 「在等：X · 已等 N 天」，N 按自然日）。只在等外部时有，其余状态为空（能撤销的操作离开等外部时库里留着，这里不给）
   */
  waiting: z
    .object({ on: ticketWaitingOnSchema, since: z.iso.datetime({ offset: true }) })
    .nullable(),
  /** 审批通过但动作执行失败（E-05、A5）：工单保持原状态，队列行与标题区加红色「执行失败」标（I24 ①） */
  executionFailed: z.boolean(),
});
export type TicketListItem = z.infer<typeof ticketListItemSchema>;

/**
 * 一封应回复来信（来源为客户）的 SLA（R-SL-01–R-SL-03、R-SL-08，16）：目标种类（亚马逊为平台 SLA，Shopify 与邮件为内部目标）、
 * 截止（到达 + 24 小时）与结果（达标 / 未达标 / 未到期 / 无需回复）。生产厂、其他供应商的来信与我方发出的消息没有
 */
export const ticketMessageSlaSchema = z.object({
  target: slaTargetSchema,
  dueAt: z.iso.datetime({ offset: true }),
  result: slaResultSchema,
});
export type TicketMessageSla = z.infer<typeof ticketMessageSlaSchema>;

/**
 * 我方回复卡（PRD P01「我方回复卡」、I24 ③，待办 14）：
 * - 经本系统发出的（发信记录对得上）：发送人（成员姓名；系统替人发的自动发送为空）与回复类型（R-TK-03；随草稿给出或坐席发送时选）；
 *   卡头写「发送人 · 经〈进线邮箱〉· 时刻 · 回复类型」；
 * - 系统外发出的（有人直接在店铺邮箱里回、回放时识别到的）：outside 为 true，没有发送人与回复类型，卡头写邮箱地址与灰色「系统外回复」，
 *   不计为结论性回复（D-27），照旧结束对应来信的 SLA 计时（D-26 ④）
 */
export const ourReplySchema = z.object({
  outside: z.boolean(),
  sender: z.object({ name: z.string() }).nullable(),
  replyType: replyTypeSchema.nullable(),
});
export type OurReply = z.infer<typeof ourReplySchema>;

/** 附件的种类（I24 ③ 附件条第二行「照片 · 1.2 MB」）：图片、视频按 MIME 判，其余为文件 */
export const attachmentKinds = ['photo', 'video', 'file'] as const;
export const attachmentKindSchema = z.enum(attachmentKinds);
export type AttachmentKind = z.infer<typeof attachmentKindSchema>;
export const attachmentKindLabels: Record<AttachmentKind, string> = {
  photo: '照片',
  video: '视频',
  file: '文件',
};

/**
 * 可以在页面里直接预览的 MIME 白名单（待办 14 验收：「只对白名单内的图片、视频 MIME 内联预览」）：其余一律只能下载
 * （Content-Disposition: attachment），不在页面里打开。SVG 能带脚本，不在白名单
 */
export const previewableAttachmentTypes = [
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'video/mp4',
  'video/webm',
  'video/quicktime',
] as const;

/** 来信附件的种类：图片、视频按 MIME 大类判（预览另看白名单），其余为文件 */
export function attachmentKindOf(contentType: string): AttachmentKind {
  const type = contentType.toLowerCase();
  if (type.startsWith('image/')) return 'photo';
  if (type.startsWith('video/')) return 'video';
  return 'file';
}

/** 能不能在页面里预览（白名单内的图片、视频） */
export function isPreviewableAttachment(contentType: string): boolean {
  return (previewableAttachmentTypes as readonly string[]).includes(contentType.toLowerCase());
}

/** 附件大小的写法（附件条第二行）：1023 B · 120 KB · 1.2 MB */
export function formatAttachmentSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * 来信的一个附件（附件条一项）：position 是它在这封信里的序号（下载与预览接口按它取）；文件名悬停显示原文件名（协调者 ⑤）
 */
export const messageAttachmentSchema = z.object({
  position: z.int().nonnegative(),
  filename: z.string(),
  contentType: z.string(),
  size: z.int().nonnegative(),
  kind: attachmentKindSchema,
  previewable: z.boolean(),
});
export type MessageAttachment = z.infer<typeof messageAttachmentSchema>;

/** 来信被「标记无需回复」（PRD P05、6.1，待办 17）：操作人与时刻；来信卡写「无需回复 · 李婷 · 09:05」 */
export const noReplyMarkSchema = z.object({
  by: z.string(),
  at: z.iso.datetime({ offset: true }),
});
export type NoReplyMark = z.infer<typeof noReplyMarkSchema>;

/** 工单里的一封消息：来信与「已发送」里归到这张工单的我方回复（16；正文与「无需回复」随 17） */
export const ticketMessageSchema = z.object({
  id: z.uuid(),
  direction: messageDirectionSchema,
  /** 收到这封信的店铺邮箱（进线邮箱） */
  mailbox: z.string(),
  /**
   * 发件人：来信为客户渠道身份（R-TK-08）——亚马逊为买家消息中转地址，Shopify 联系表单为表单里的回复邮箱，其余为发件地址；
   * 我方发出的为发件的店铺邮箱（P05「我方 · 发件邮箱」）
   */
  from: z.object({ name: z.string(), address: z.string() }),
  /** 来信的来源（归档的平台通知与营销不会进工单）；我方发出的消息为空 */
  source: ticketSourceSchema.nullable(),
  /** 来信自己的渠道（同一张工单里可能有亚马逊中转来信与直邮；P05 来信卡头写「亚马逊买家消息 / Shopify 联系表单 / 邮件」）；我方发出的为空 */
  channel: ticketChannelSchema.nullable(),
  subject: z.string(),
  /** 到达时间（Gmail internalDate） */
  arrivedAt: z.iso.datetime({ offset: true }),
  /** 同一封邮件（Message-ID 相同）同时发到的其他店铺邮箱（R-TK-07）：只按最早收到（同步入库）的一封归并，其余记在这里 */
  alsoSentTo: z.array(z.string()),
  /**
   * 我方发出的自动回复（带 Auto-Submitted 或自动回复标记，R-SL-08）：不算回复，P05 显示灰色「自动回复 · 不算回复」；来信为 false
   */
  autoReply: z.boolean(),
  /** 自动回复带的标记头（「Auto-Submitted: auto-replied」，灰色卡正文顶部的小字，17）；其余为空 */
  autoReplyHeader: z.string().nullable(),
  /**
   * 来信的首次回复时间：同一工单内它之后的第一封我方回复（不含自动回复）的 internalDate，结束它的计时（R-SL-08，不论来源）；
   * 还没回复与我方发出的消息为空
   */
  firstReplyAt: z.iso.datetime({ offset: true }).nullable(),
  /** 应回复来信（来源为客户）的 SLA；生产厂、其他供应商的来信与我方发出的消息为空（不计 SLA） */
  sla: ticketMessageSlaSchema.nullable(),
  /**
   * 正文（P05 全程记录，17）：纯文本，没有纯文本部分的取 HTML 转成的文字；Shopify 联系表单只取表单里的留言（Body 栏）
   */
  body: z.string(),
  /** 来信被「标记无需回复」（17）；没有标记与我方发出的消息为空 */
  noReply: noReplyMarkSchema.nullable(),
  /** 我方回复卡（D-31 ⑤、I24 ③）要的：经本系统发出的带发送人与回复类型，系统外发出的标 outside；来信为空 */
  reply: ourReplySchema.nullable(),
  /** 来信附件条（I24 ③）：正文下方的照片、视频、文件（含正文里内嵌的图片：正文按纯文本显示，内嵌的图片只在这里看得到）；我方发出的为空数组 */
  attachments: z.array(messageAttachmentSchema),
});
export type TicketMessage = z.infer<typeof ticketMessageSchema>;

/**
 * 未回复来信（PRD 1.4、D-24）：来信、还没有首次回复（我方最近一封回复之后到达）、没被标记无需回复，不论来源。
 * 决定工单状态，也是 P05「标记无需回复」的对象
 */
export function isUnrepliedInbound(
  message: Pick<TicketMessage, 'direction' | 'firstReplyAt' | 'noReply'>,
): boolean {
  return message.direction === 'inbound' && message.firstReplyAt === null && !message.noReply;
}

/** 能不能对这封来信「标记无需回复」（6.1 表后说明）：只对未关闭工单（不在终态）中的未回复来信；能力（坐席、客服主管）另由调用方判断 */
export function canMarkNoReply(
  status: TicketStatus,
  message: Pick<TicketMessage, 'direction' | 'firstReplyAt' | 'noReply'>,
): boolean {
  return isOpenStatus(status) && isUnrepliedInbound(message);
}
