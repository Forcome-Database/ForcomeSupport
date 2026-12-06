import { z } from 'zod';
import { relativeTimeWords } from './audit-log';
import type { Role } from './roles';

/*
 * 站内通知（PRD 11.1 Notification、11.4「通知」、全局状态 G10，第一期待办 31，合并期规格 2.6）：通知类型、接收人与渠道，
 * 接口的输出，以及铃铛面板的写法。写入与查询在后端 core（接收人由 org 按这里的接收人规则取，待办 05），面板在前端外壳。
 */

// ---------------------------------------------------------------- 通知类型（11.4）

/**
 * 通知类型：PRD 11.4 正文表的每一行（合并期规格 2.6「通知类型常量在第 1 片一次补齐」）。一行一种；同一行里接收人或渠道
 * 分几种的拆成几种（如「未归属店铺来信；登记新店铺后来信自动归位」的渠道写「自动归位只发站内」）。前六种是第一期已有的，
 * 代码沿用；其余的触发与选人由各自的待办实现（选人归 org 的 notifyByRule，待办 05）。
 */
export const notificationTypes = [
  // 渠道、钉钉、未归属来信与改派（第一期已有）
  'channel_disconnected',
  'channel_recovered',
  'dingtalk_sync_failed',
  'unassigned_mail',
  'unassigned_mail_placed',
  'reassign_queue',
  // 工单与发信
  'sla_breached',
  'repeat_contact_urgent',
  'reply_send_failed',
  'bound_reply_paused',
  'reply_send_unknown',
  'reply_held_new_inbound',
  'reply_bounced',
  'awaiting_external_due',
  'safety_incident',
  'injection_suspected',
  'wholesale_summary',
  'aftersales_reply_needed',
  // 审批与人工操作清单
  'approval_new',
  'approval_due_soon',
  'approval_overdue',
  'approval_reminder',
  'approval_result',
  'manual_task',
  'manual_task_discrepancy',
  'manual_task_refill',
  // 售后与生产厂
  'aftersales_pending_confirmation',
  'aftersales_progress',
  'aftersales_out_of_stock',
  'factory_task',
  'factory_submission',
  'factory_unable_to_supply',
  'factory_task_stuck',
  'negotiation_escalation',
  'settlement_disputed',
  // AI：自动发送、动作分级、回归与抽检、可用性
  'auto_send_breaker',
  'action_tier_breaker',
  'one_step_downgraded',
  'release_ready',
  'regression_update',
  'regression_failed_twice',
  'sampling_daily',
  'sampling_insufficient',
  'targeted_sampling_alert',
  'ai_unavailable',
  'ai_recovered',
  'model_drift',
  // 知识库
  'knowledge_review_digest',
  'knowledge_gap_weekly',
  'knowledge_entry_expiring',
] as const;
export const notificationTypeSchema = z.enum(notificationTypes);
export type NotificationType = z.infer<typeof notificationTypeSchema>;

/**
 * 接收人的种类（11.4「接收人」一格里的写法）：
 * - role：有该角色的在职成员（按店铺发的类型只取店铺范围包含该店铺的）；
 * - 其余按关联对象取人：工单负责人、发送人、发起人、有权审批的人（发起人除外）、审批人、其他审批人、备用审批人、执行人、
 *   原审批人（一步确认的单为该店铺主管审批档的审批人，R-AP-08）、原确认人、售后单负责人；
 * - 按 P20 的指定取人：销售对接人、安全事故通知另加的人；
 * - 知识库：各审核人（按 R-KB-03 分派）、条目负责人。
 * 发出去时每条记「接收原因」，由 org 的 notifyByRule 按种类写（待办 05）。
 */
export const notificationRecipientKinds = [
  'role',
  'ticket_owner',
  'sender',
  'submitter',
  'eligible_approver',
  'approver',
  'other_approver',
  'backup_approver',
  'executor',
  'original_approver',
  'confirmer',
  'aftersales_assignee',
  'sales_contact',
  'safety_designee',
  'knowledge_reviewer',
  'entry_owner',
] as const;
export type NotificationRecipientKind = (typeof notificationRecipientKinds)[number];

/**
 * 接收原因（PRD 11.1 Notification「接收原因：角色 / 负责人 / 备用审批人 / 指定成员」，合并期规格 2.6）：每条通知记一个，
 * 由 org 的 notifyByRule 按接收人种类写——role 按角色；按关联对象取的人（工单负责人、发起人、审批人、执行人、审核人等）为
 * assignee；备用审批人为 backup_approver；P20 指定的销售对接人与安全事故另加的人为 designated。
 * 同一人按几种都该收到时只收一条，原因取 11.4 里先写的那种。读取时 backup_approver 不按查看人当前的店铺范围过滤
 */
export const notificationReasons = ['role', 'assignee', 'backup_approver', 'designated'] as const;
export const notificationReasonSchema = z.enum(notificationReasons);
export type NotificationReason = z.infer<typeof notificationReasonSchema>;

/** 一类接收人；按对象取人的可以带「取不到人时改发给谁」（11.4 括号里的「没有负责人时为客服主管」等） */
export type NotificationRecipient =
  | { readonly kind: 'role'; readonly role: Role }
  | {
      readonly kind: Exclude<NotificationRecipientKind, 'role'>;
      readonly fallback?: NotificationRecipient;
    };

export interface NotificationTypeDefinition {
  /** PRD 11.4 的「事件」原文（单元测试按它对表） */
  readonly event: string;
  /** 接收人（11.4「接收人」），按表里写的顺序 */
  readonly recipients: readonly NotificationRecipient[];
  /**
   * 关联对象用哪种对象类型（PRD 11.4 各类型的写法与 G10）：写通知的业务模块照这里给对象，点一条按对象类型进落点页
   * （前端 lib/notification-landing.ts）。几种时按场合选：改派队列分工单与售后单；生产厂的比例答复用协商，报价、单号、留言用售后单；
   * 回归通知按意图或动作分级的格；待抽检只有一步确认那一半时用一步确认的待抽检（11.4「今日待抽检」）
   */
  readonly objects: readonly NotificationObjectType[];
  /** 11.4「渠道」里有站内（铃铛面板） */
  readonly inApp: boolean;
  /** 11.4「渠道」里有钉钉工作通知 */
  readonly dingtalk: boolean;
  /**
   * 关联对象属于某个店铺（工单、审批单、售后单、生产厂任务），只发给店铺范围包含该店铺的接收人（R-ST-06；11.4 表后
   * 「接收人与店铺数据范围」）；写入时必须给出店铺。备用审批人收到的审批通知不受店铺范围限制（D-29 ②，待办 05）。
   * 渠道连接、钉钉同步、未归属来信，以及按意图、按生产厂、全站的 AI 与知识库通知不按店铺发
   */
  readonly storeScoped: boolean;
}

const role = (r: Role): NotificationRecipient => ({ kind: 'role', role: r });
const supervisor = role('supervisor');
const admin = role('admin');
const aftersalesOwner = role('aftersales_owner');
const by = (
  kind: Exclude<NotificationRecipientKind, 'role'>,
  fallback?: NotificationRecipient,
): NotificationRecipient => (fallback ? { kind, fallback } : { kind });

const both = { inApp: true, dingtalk: true } as const;
const inAppOnly = { inApp: true, dingtalk: false } as const;
const dingtalkOnly = { inApp: false, dingtalk: true } as const;

const EVENT = {
  unassigned: '未归属店铺来信（E-13）；登记新店铺后来信自动归位',
  approvalDue: '审批剩 1 小时、已超时（1 小时、4 小时为默认值，取 P23）',
  manualDiscrepancy: '人工操作清单回填差异待确认；原审批人不认可、退回重新回填（6.4，D-34 ③）',
  regression:
    '自动发送或动作分级因改动暂停（发版改到意图或关键词清单删改、实际型号变化、P25 改了模型设置；客服主管自己在 P19 发布处理说明或改 K24 模板的不另通知）；回归一轮通过、已恢复原档位；回归一轮没过（写没过的样例与原因）；同一意图或格连续 2 晚没过（R-SD-06、R-AP-09，v2.55，D-45 ③）',
  aiAvailability:
    'AI 起草暂不可用（主备都不可用连续超过 10 分钟，同一次故障只发一次，E-03）；AI 起草已恢复（16-14，v2.46）',
} as const;

export const notificationTypeDefinitions: Record<NotificationType, NotificationTypeDefinition> = {
  // E-01、E-02：Gmail、163 企业邮箱、SP-API、Shopify、积加、17TRACK 连续 3 次失败（6.9）；钉钉同步异常另是 dingtalk_sync_failed（E-32）
  channel_disconnected: {
    event: '渠道连接异常（钉钉除外；店铺邮箱分收信异常与只有发信异常两种说明，见下方写法）',
    recipients: [admin, supervisor],
    objects: ['channel'],
    ...both,
    storeScoped: false,
  },
  channel_recovered: {
    event: '渠道连接恢复（钉钉除外）',
    recipients: [admin, supervisor],
    objects: ['channel'],
    ...inAppOnly,
    storeScoped: false,
  },
  dingtalk_sync_failed: {
    event: '钉钉同步失败（E-32）',
    recipients: [admin],
    objects: ['channel'],
    ...inAppOnly,
    storeScoped: false,
  },
  unassigned_mail: {
    event: EVENT.unassigned,
    recipients: [supervisor],
    objects: ['message'],
    ...both,
    storeScoped: false,
  },
  // AC-P1-16：管理员登记新店铺或进线邮箱后，队列里收件地址匹配的来信自动归位成工单；只发站内
  unassigned_mail_placed: {
    event: EVENT.unassigned,
    recipients: [supervisor],
    objects: ['ticket'],
    ...inAppOnly,
    storeScoped: true,
  },
  // AC-ST-05：钉钉离职自动停用后，其进行中的工单与售后单进入客服主管的改派队列。
  // 按店铺发：一位成员的单跨几个店铺时，按店铺各发一条（每条只说该店铺的单），店铺范围受限的客服主管只收到自己店铺的
  reassign_queue: {
    event: '成员停用后其工单与售后单进入改派队列',
    recipients: [supervisor],
    objects: ['unassigned_tickets', 'unassigned_aftersales'],
    ...inAppOnly,
    storeScoped: true,
  },
  sla_breached: {
    event: '来信 SLA 已超时',
    recipients: [supervisor, by('ticket_owner')],
    objects: ['ticket'],
    ...both,
    storeScoped: true,
  },
  repeat_contact_urgent: {
    event: '重复联系 2 次，工单升为紧急（R-TK-03）',
    recipients: [supervisor],
    objects: ['ticket'],
    ...inAppOnly,
    storeScoped: true,
  },
  reply_send_failed: {
    event: '回复发送失败，自动重试用尽（E-04；审批单的绑定回复见下一行）',
    recipients: [by('sender')],
    objects: ['ticket'],
    ...inAppOnly,
    storeScoped: true,
  },
  bound_reply_paused: {
    event:
      '绑定回复暂停待确认：提交后客户又来信、出现新风险信号、邮箱 15 分钟仍未同步，或发送失败自动重试用尽（6.3、R-AP-06，v2.54）',
    recipients: [by('submitter')],
    objects: ['approval'],
    ...inAppOnly,
    storeScoped: true,
  },
  // 自动发送的没有发送人：发工单负责人，没有负责人时发客服主管
  reply_send_unknown: {
    event: '回复发送结果不明（E-35，v2.53）',
    recipients: [by('sender', by('ticket_owner', supervisor))],
    objects: ['ticket'],
    ...inAppOnly,
    storeScoped: true,
  },
  reply_held_new_inbound: {
    event: '回复未发出 · 客户又来信（6.1 补充说明 8，v2.53）',
    recipients: [by('sender')],
    objects: ['ticket'],
    ...inAppOnly,
    storeScoped: true,
  },
  reply_bounced: {
    event: '发出的回复被退信（退信关联回原发信记录，18-3，v2.46）',
    recipients: [by('sender')],
    objects: ['ticket'],
    ...inAppOnly,
    storeScoped: true,
  },
  awaiting_external_due: {
    event: '等外部已满 3 个工作日，之后每满 3 个工作日一次（R-SL-09，v2.46）',
    recipients: [by('ticket_owner', supervisor)],
    objects: ['ticket'],
    ...inAppOnly,
    storeScoped: true,
  },
  // 管理员可在 P20「安全事故通知」另加人
  safety_incident: {
    event: '安全事故命中（18-6，v2.46）',
    recipients: [supervisor, aftersalesOwner, by('safety_designee')],
    objects: ['ticket'],
    ...both,
    storeScoped: true,
  },
  // 关联对象是发件人，不属于某个店铺
  injection_suspected: {
    event: '疑似提示注入：同一发件人 24 小时内命中 ≥ 3 次（不逐条通知，18-12，v2.46）',
    recipients: [admin],
    objects: ['sender'],
    ...inAppOnly,
    storeScoped: false,
  },
  wholesale_summary: {
    event: '「批发与合作」回复发出后的内部摘要（18-8，v2.46）',
    recipients: [by('sales_contact')],
    objects: ['ticket'],
    ...dingtalkOnly,
    storeScoped: true,
  },
  aftersales_reply_needed: {
    event: '关联售后单需要回复客户（单号已回传、待发指导，6.5）',
    recipients: [by('ticket_owner', supervisor)],
    objects: ['ticket'],
    ...inAppOnly,
    storeScoped: true,
  },
  // 有权审批的人里除去发起人；店铺范围内无人可审时发备用审批人。钉钉工作通知带「在钉钉中打开」，进手机审批单页 AM2
  approval_new: {
    event: '新审批单',
    recipients: [by('eligible_approver', by('backup_approver'))],
    objects: ['approval'],
    ...both,
    storeScoped: true,
  },
  approval_due_soon: {
    event: EVENT.approvalDue,
    recipients: [by('approver'), by('backup_approver')],
    objects: ['approval'],
    ...both,
    storeScoped: true,
  },
  approval_overdue: {
    event: EVENT.approvalDue,
    recipients: [by('approver'), by('submitter'), by('other_approver')],
    objects: ['approval'],
    ...both,
    storeScoped: true,
  },
  approval_reminder: {
    event: '审批催办（每张每小时最多 1 次）',
    recipients: [by('approver')],
    objects: ['approval'],
    ...both,
    storeScoped: true,
  },
  approval_result: {
    event: '审批通过、驳回、执行失败',
    recipients: [by('submitter')],
    objects: ['approval'],
    ...both,
    storeScoped: true,
  },
  // 执行人：查件清单指派给发送人；「核对后确认」指派给发起人（6.4、E-35）
  manual_task: {
    event:
      '人工操作清单待操作、超时（含查件清单，指派给发送人，6.4；含动作结果不明的「核对后确认」，指派给发起人，E-35，v2.53；v2.50 起不叫「待执行」）',
    recipients: [by('executor')],
    objects: ['manual_task'],
    ...both,
    storeScoped: true,
  },
  manual_task_discrepancy: {
    event: EVENT.manualDiscrepancy,
    recipients: [by('original_approver')],
    objects: ['manual_task'],
    ...both,
    storeScoped: true,
  },
  manual_task_refill: {
    event: EVENT.manualDiscrepancy,
    recipients: [by('executor')],
    objects: ['manual_task'],
    ...both,
    storeScoped: true,
  },
  aftersales_pending_confirmation: {
    event: '售后单待确认',
    recipients: [aftersalesOwner],
    objects: ['aftersales'],
    ...inAppOnly,
    storeScoped: true,
  },
  // 路径 B 的发起人（6.5）
  aftersales_progress: {
    event: '售后单进展（报备批准或驳回、单号回传、完成）',
    recipients: [by('submitter')],
    objects: ['aftersales'],
    ...inAppOnly,
    storeScoped: true,
  },
  aftersales_out_of_stock: {
    event: '易仓缺货，转易仓无货（R-AS-04、E-06）',
    recipients: [aftersalesOwner],
    objects: ['aftersales'],
    ...inAppOnly,
    storeScoped: true,
  },
  // 发给该任务所属生产厂的对接人，只走钉钉
  factory_task: {
    event: '生产厂新任务、催办、FSH 留言、报价被退回、任务已取消（D-35 ⑦）',
    recipients: [role('factory_contact')],
    objects: ['factory_task'],
    ...dingtalkOnly,
    storeScoped: true,
  },
  factory_submission: {
    event: '生产厂提交报价、单号、比例答复、留言',
    recipients: [by('aftersales_assignee')],
    objects: ['aftersales', 'negotiation'],
    ...inAppOnly,
    storeScoped: true,
  },
  factory_unable_to_supply: {
    event: '生产厂无法供货（6.8，D-34 ①）',
    recipients: [by('aftersales_assignee')],
    objects: ['aftersales'],
    ...both,
    storeScoped: true,
  },
  factory_task_stuck: {
    event: '生产厂任务「卡住」（E-07）',
    recipients: [aftersalesOwner],
    objects: ['aftersales'],
    ...both,
    storeScoped: true,
  },
  negotiation_escalation: {
    event: '协商待升级；待升级 3 个工作日到期（6.6）',
    recipients: [aftersalesOwner, supervisor],
    objects: ['negotiation'],
    ...both,
    storeScoped: true,
  },
  // 结算批次按生产厂与月份，不属于某个店铺
  settlement_disputed: {
    event: '生产厂对结算批次有异议',
    recipients: [aftersalesOwner],
    objects: ['settlement_batch'],
    ...both,
    storeScoped: false,
  },
  auto_send_breaker: {
    event: '自动发送熔断（R-SD-03）',
    recipients: [supervisor],
    objects: ['intent'],
    ...both,
    storeScoped: false,
  },
  action_tier_breaker: {
    event: '动作分级熔断，某格降回主管审批（R-AP-09 ②，v2.48）',
    recipients: [supervisor],
    objects: ['action_tiers'],
    ...both,
    storeScoped: false,
  },
  one_step_downgraded: {
    event:
      '一步确认待执行的单因该格降回或熔断转主管审批：「这一格已降回主管审批，AP-… 已转给 X 审批」（R-AP-09 ③，v2.49；审批人照常收到新审批单通知）',
    recipients: [by('confirmer')],
    objects: ['approval'],
    ...inAppOnly,
    storeScoped: true,
  },
  release_ready: {
    event: '意图满足放开条件；试运行满足升档条件、可升为全量（17-9，v2.46）',
    recipients: [supervisor],
    objects: ['intent'],
    ...inAppOnly,
    storeScoped: false,
  },
  // 暂停、回归一轮通过已恢复、回归一轮没过：只发站内
  regression_update: {
    event: EVENT.regression,
    recipients: [supervisor],
    objects: ['intent', 'action_tiers'],
    ...inAppOnly,
    storeScoped: false,
  },
  // 同一意图或格连续 2 晚没过：站内 + 钉钉
  regression_failed_twice: {
    event: EVENT.regression,
    recipients: [supervisor],
    objects: ['intent', 'action_tiers'],
    ...both,
    storeScoped: false,
  },
  sampling_daily: {
    event:
      '今日待抽检：自动发送 N 封 · 一步确认 M 单 · 往日未标 K 条（每天 09:30，R-SD-03、R-AP-09 ⑥；往日未标是前几天挑中、还没标注的两类样本合计；哪一部分为 0 不写哪一部分，三部分都为 0 不发；v2.46，v2.52 并入一步确认，D-42 ②；v2.55 加往日未标，D-45 ②）',
    recipients: [supervisor],
    objects: ['sampling', 'one_step_sampling'],
    ...inAppOnly,
    storeScoped: false,
  },
  sampling_insufficient: {
    event: '抽检不足，请补抽（R-SD-03，v2.46）',
    recipients: [supervisor],
    objects: ['sampling'],
    ...inAppOnly,
    storeScoped: false,
  },
  targeted_sampling_alert: {
    event: '定向抽检连续 3 封需修改（17-3，v2.46）',
    recipients: [supervisor],
    objects: ['intent'],
    ...inAppOnly,
    storeScoped: false,
  },
  ai_unavailable: {
    event: EVENT.aiAvailability,
    recipients: [admin, supervisor],
    objects: ['setting'],
    ...both,
    storeScoped: false,
  },
  ai_recovered: {
    event: EVENT.aiAvailability,
    recipients: [admin, supervisor],
    objects: ['setting'],
    ...inAppOnly,
    storeScoped: false,
  },
  model_drift: {
    event:
      '模型实际型号变了（响应返回的实际型号与 P25 的配置名不一致，同一用途的同一模型每变一次发一次，规-10；triage、draft、check 的变化按改模型暂停并跑回归、备用重跑硬规则层，由那两类通知告知，不发这一条；v2.60）',
    recipients: [admin],
    // 对象 { type: 'setting', id: 'models' }：进 P25
    objects: ['setting'],
    ...inAppOnly,
    storeScoped: false,
  },
  knowledge_review_digest: {
    event: '知识库待审核汇总（每天 09:30，没有新增不发，19-13，v2.46）',
    recipients: [by('knowledge_reviewer')],
    objects: ['knowledge_review'],
    ...inAppOnly,
    storeScoped: false,
  },
  knowledge_gap_weekly: {
    event: '知识缺口周汇总（每周一 09:30，19-13，v2.46）',
    recipients: [role('knowledge_owner')],
    objects: ['knowledge_gap'],
    ...inAppOnly,
    storeScoped: false,
  },
  knowledge_entry_expiring: {
    event: '知识条目 7 天后过期',
    recipients: [by('entry_owner')],
    objects: ['knowledge_entry'],
    ...inAppOnly,
    storeScoped: false,
  },
};

/** 按角色发的接收人（org 的 notifyByRule 按它取在职成员）；不按角色、只按对象取人的类型为空 */
export function recipientRoles(type: NotificationType): Role[] {
  return notificationTypeDefinitions[type].recipients.flatMap((recipient) =>
    recipient.kind === 'role' ? [recipient.role] : [],
  );
}

/**
 * 关联对象的类型（PRD 11.1 Notification「关联对象」、11.4 各类型的写法；第 59 张定）：点一条按对象类型进落点页（前端
 * lib/notification-landing.ts 的一张表，ADR 0010 修订「第 44 片落地」），通知类型只在落点要额外筛选时补参数。id 写什么、
 * 面板里的编号（label）怎么写见各行
 */
export const notificationObjectTypes = [
  /** 渠道：id 为渠道（gmail、qiye163、shopify、amazon、jijia、track17、dingtalk），编号「P18 · Gmail」 */
  'channel',
  /** 未归属店铺的来信：id 为来信，编号「P04 · 未归属店铺」 */
  'message',
  /** 工单：id 与编号为工单号 */
  'ticket',
  /** 售后单：id 与编号为售后单号 */
  'aftersales',
  /** 审批单：id 与编号为审批单号 */
  'approval',
  /**
   * 第一期改派队列的旧通知（对象是停用的成员，第一期待办 23）：只为读出已有的通知保留，新写入的用 unassigned_aftersales
   */
  'member',
  /** 某店铺「未分配」的工单（工单待改派）：id 为店铺，编号「P04 · 未分配」 */
  'unassigned_tickets',
  /** 某店铺「负责人：待分配」的售后单（售后单待改派）：id 为店铺，编号「P13 · 待分配」 */
  'unassigned_aftersales',
  /** 售后单的比例协商（协商待升级与到期、生产厂的比例答复与还价）：id 与编号为售后单号 */
  'negotiation',
  /** 结算批次（按生产厂与月份）：id 为批次，编号如「FQD · 2026-09」 */
  'settlement_batch',
  /** 生产厂任务（只发生产厂对接人的钉钉，进工厂工作台；主应用里没有落点）：id 为任务，编号「询价 · S-20260911-0019」 */
  'factory_task',
  /** 人工操作清单：id 为清单，编号为它所属的审批单号 */
  'manual_task',
  /** 自动发送的待抽检：id 为抽检日，编号「P04 · 待抽检」 */
  'sampling',
  /** 一步确认的待抽检（只有一步确认那一半时）：id 为抽检日，编号「P15 · 已处理」 */
  'one_step_sampling',
  /** 意图：id 为意图键，编号「P19 · 订单查询」 */
  'intent',
  /** 动作分级的格：id 为格，编号「P19 · 动作分级」 */
  'action_tiers',
  /** 知识条目：id 为条目，编号「P16 · Q3 促销运费政策」 */
  'knowledge_entry',
  /** 知识库待审核：id 为汇总日，编号「P16 · 待审核」 */
  'knowledge_review',
  /** 知识缺口：id 为汇总周的周一，编号「P16 · 知识缺口」 */
  'knowledge_gap',
  /** 设置页：id 为页面（health 为 P26，编号「P26 · 模型调用」；同待办 07 的写法，07 另加 models 为 P25） */
  'setting',
  /** 发件人（疑似提示注入）：id 与编号为发件地址 */
  'sender',
] as const;
export const notificationObjectTypeSchema = z.enum(notificationObjectTypes);
export type NotificationObjectType = z.infer<typeof notificationObjectTypeSchema>;

/** 关联对象（PRD 11.1 Notification「关联对象」）：类型、ID 与面板里显示的编号或页面 */
export const notificationObjectSchema = z.object({
  type: notificationObjectTypeSchema,
  id: z.string().min(1),
  /** 对象编号或页面（原型「P18 · Gmail」「P04 · 未归属店铺」「AP-20260911-004」） */
  label: z.string().min(1),
});

/**
 * 一条通知的内容（接收人另给）：类型、标题与说明、关联对象，以及对象所属店铺。写通知的业务模块给出它
 * （后端 org 的 notifyByRule），开发登录环境的示例通知接口也收它
 */
export const notificationContentSchema = z.object({
  type: notificationTypeSchema,
  /** 标题（原型「Gmail 连接异常」） */
  title: z.string().min(1),
  /** 说明（原型「support@forcome.mx 连续 3 次失败，来信暂存」） */
  body: z.string(),
  object: notificationObjectSchema,
  /**
   * 关联对象所属店铺；没有店铺属性的不填。按店铺发的类型（storeScoped）必须给；查询时按接收人当前的店铺范围过滤（R-ST-06）
   */
  storeId: z.uuid().nullable().optional(),
});
export type NotificationContent = z.infer<typeof notificationContentSchema>;

// ---------------------------------------------------------------- 钉钉卡片的「打开」

/**
 * 主应用里「打开」的落点（PRD 11.4 D-29 ③、G10 ⑩；合并期规格 2.6）：钉钉卡片的「打开」进前端的 /open，由它按与铃铛里
 * 点这一条相同的规则跳到对象（查看者打不开目标页时进首页并展开铃铛面板）；几条合成一条时进主应用并展开铃铛面板。
 * 地址由 org 的 notifyByRule 生成、存在 core.work_notification.open_url，钉钉客户端发送时包成钉钉的打开链接
 */
export const NOTIFICATION_OPEN_PATH = '/open';
/** 几条合成一条时「打开」的落点：进主应用并展开铃铛面板（G10 ⑩） */
export const NOTIFICATION_PANEL_OPEN_PATH = `${NOTIFICATION_OPEN_PATH}?panel=notifications`;

/** /open 的地址参数：一条通知的类型与关联对象，或只展开铃铛面板 */
export const notificationOpenSearchSchema = z.object({
  type: notificationTypeSchema.optional().catch(undefined),
  objectType: notificationObjectTypeSchema.optional().catch(undefined),
  objectId: z.string().min(1).optional().catch(undefined),
  panel: z.literal('notifications').optional().catch(undefined),
});
export type NotificationOpenSearch = z.infer<typeof notificationOpenSearchSchema>;

/** 一条通知在主应用里的「打开」地址 */
export function notificationOpenPath(
  type: NotificationType,
  object: { readonly type: NotificationObjectType; readonly id: string },
): string {
  const search = new URLSearchParams({ type, objectType: object.type, objectId: object.id });
  return `${NOTIFICATION_OPEN_PATH}?${search.toString()}`;
}

// ---------------------------------------------------------------- 接口

/** 面板一次列出的条数：最近的这么多条（未读页签为最近的这么多条未读），更早的不再列出 */
export const NOTIFICATION_LIST_LIMIT = 50;

/** 面板的页签（G10「全部 · 未读」） */
export const notificationViews = ['all', 'unread'] as const;
export const notificationViewSchema = z.enum(notificationViews);
export type NotificationView = z.infer<typeof notificationViewSchema>;

export const notificationQuerySchema = z.object({
  view: notificationViewSchema.optional(),
});
export type NotificationQuery = z.infer<typeof notificationQuerySchema>;

/** 面板里的一条（G10：类型图标、标题、说明、对象编号与时间，未读带圆点）；店铺只用于过滤，不输出 */
export const notificationSchema = notificationContentSchema.omit({ storeId: true }).extend({
  id: z.string(),
  /** ISO 时刻 */
  createdAt: z.string(),
  read: z.boolean(),
  /**
   * 关联对象在查看者当前的店铺范围内（或不属于某个店铺）。备用审批人、P20 指定的人收到范围外店铺的通知时为 false：
   * 照常显示、计未读，但不是链接（协调者 2026-12-05，PRD 11.4 v2.58）
   */
  inScope: z.boolean(),
});
export type Notification = z.infer<typeof notificationSchema>;

/** GET /api/notifications：这一页签的通知（新的在前，最多 NOTIFICATION_LIST_LIMIT 条）与未读总数 */
export const notificationListSchema = z.object({
  items: z.array(notificationSchema),
  unread: z.number().int().nonnegative(),
  /** 服务端的当前时刻（ISO）：时间按它判断是不是当天（notificationTimeWords），不看浏览器的时钟 */
  now: z.string(),
});
export type NotificationList = z.infer<typeof notificationListSchema>;

/** GET /api/notifications/unread-count：铃铛的未读数 */
export const notificationUnreadSchema = z.object({
  unread: z.number().int().nonnegative(),
});
export type NotificationUnread = z.infer<typeof notificationUnreadSchema>;

/**
 * 示例通知（POST /api/dev/notifications，同开发登录只在非生产环境存在）：请求体是一条通知的内容（devNotificationRequestSchema），按 11.4 发给该类型的接收人，
 * 走与业务调用方相同的写入；返回发给了谁（成员 ID）。第一期产生通知的业务（渠道连接 09/11/12、钉钉同步 05、未归属来信 15、
 * 改派队列 23）上线前，演示与 Playwright 用它产生通知
 */
export const devNotificationResponseSchema = z.object({ recipients: z.array(z.string()) });

/** 示例通知的请求体：一条通知的内容，另可给时刻 at（带时区的 ISO；不给为服务端当前时间），演示与 e2e 用它造前一天的通知（G10 跨天写法） */
export const devNotificationRequestSchema = notificationContentSchema.extend({
  at: z.iso.datetime({ offset: true }).optional(),
});
export type DevNotificationRequest = z.infer<typeof devNotificationRequestSchema>;

// ---------------------------------------------------------------- 写法

/** 通知的时间（北京时间）：当天只写「时:分」（原型「10:14」），之前的写「月-日 时:分」，不在今年的写全年份（同 P27 时间列） */
export function notificationTimeWords(at: Date | string, now: Date): string {
  return relativeTimeWords(at, now);
}
