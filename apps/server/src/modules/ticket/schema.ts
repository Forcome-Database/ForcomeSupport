import {
  handoffReasons,
  intents,
  messageDirections,
  noReplyActions,
  ownerChangeKinds,
  noReplyRules,
  platforms,
  replyLanguages,
  sites,
  systemTagCodes,
  sentiments,
  type AnalysisBasis,
  type CustomerMaterial,
  type MissingFactType,
  type RiskSignalHit,
  slaResults,
  templatePurposes,
  ticketChannels,
  ticketCloseReasons,
  ticketPriorities,
  ticketSources,
  ticketEvents,
  ticketStatuses,
  ticketTriggers,
  ticketUrgencies,
  ticketWaitingOn,
} from '@forcome/contracts';
import { desc, sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  jsonb,
  pgSchema,
  primaryKey,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { primaryId, timestamptz, version } from '../core';

/** ticket 模块的数据库 schema（一个模块一个 schema，ADR 0006）；表随各期待办加入 */
export const ticketSchema = pgSchema('ticket');

/**
 * 客户（PRD 11.1 Customer 的最小形态）：一个客户有若干渠道身份；第一期不做身份合并（P06 随第二期），
 * 所以一个身份就是一个客户。客户名取首封来信的发件人显示名，没写时用地址。
 */
export const customer = ticketSchema.table('customer', {
  id: primaryId(),
  name: text('name').notNull(),
  createdAt: timestamptz('created_at').notNull(),
});

/** 客户渠道身份：邮箱或亚马逊买家消息的中转地址（小写，全表唯一）；R-TK-02 按它归并无订单的来信 */
export const customerIdentity = ticketSchema.table(
  'customer_identity',
  {
    id: primaryId(),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customer.id),
    address: text('address').notNull(),
    createdAt: timestamptz('created_at').notNull(),
  },
  (t) => [
    unique('customer_identity_address_key').on(t.address),
    index('customer_identity_customer_idx').on(t.customerId),
  ],
);

/**
 * 工单（PRD 11.1 Ticket）：编号 T-首封来信日期-当日序号；店铺、渠道、站点、来源取首封来信的识别结果；
 * 状态只能经迁移表改变（lifecycle.ts → ticket-status.ts 的 createTicket / applyTransition，同一事务写 status_change），
 * 数据库约束保证状态等于最近一条状态变更记录的目标状态（迁移 0007）。
 * 订单号在归并时关联（14）；SLA 按来信记在 ticket_message（16）。
 * 合并期规格 2.5 加的列（待办 02，迁移 0042–0044，ADR 0006 三步）：负责人、转人工原因与说明、优先级、紧急度与截止日期、执行失败、
 * 等外部的在等谁与进入时间、挂着的审批单、售后两个标记、AI 未处理、注入嫌疑、发送结果不明的那封、7 天自动关闭的到期时刻、合并到。
 * 迁移校验依赖的反规范化标记（open_approval_id、has_open_aftersales、aftersales_reply_stage）由上层经 ticket 的入口维护（规格 3.6）。
 */
export const ticket = ticketSchema.table(
  'ticket',
  {
    id: primaryId(),
    number: text('number').notNull(),
    storeId: uuid('store_id').notNull(),
    channel: text('channel', { enum: ticketChannels }).notNull(),
    site: text('site', { enum: sites }).notNull(),
    /** 来源：首封来信的来源（客户 / 生产厂 / 其他供应商；平台通知与营销不建工单） */
    source: text('source', { enum: ticketSources }).notNull(),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customer.id),
    /** 首封来信的主题 */
    subject: text('subject').notNull(),
    /**
     * 关联的订单（R-TK-01，归并时抽取并在该店铺的订单镜像中校验，待办 14）：亚马逊为订单号，Shopify 为订单名（如 #1063）；
     * 为空即「无订单工单」（R-TK-02）
     */
    orderNumber: text('order_number'),
    status: text('status', { enum: ticketStatuses }).notNull(),
    /** 关闭原因（迁移到已关闭时写入，6.1 三种） */
    closeReason: text('close_reason', { enum: ticketCloseReasons }),
    /** 首封来信的到达时间（编号日期取它） */
    firstInboundAt: timestamptz('first_inbound_at').notNull(),
    /** 最近一封来信的到达时间（P04「最近来信」；按时关闭前「到期前的来信都已看到」从它之后找，待办 33） */
    lastInboundAt: timestamptz('last_inbound_at').notNull(),
    /** 负责人（org.member 的 id，跨模块不设外键）；未分配为空 */
    ownerId: uuid('owner_id'),
    /**
     * 转人工原因（R-AI-03，系统给的或坐席选的）：迁入转人工时写，离开时清空（能撤销的操作离开时留着，见 ticket-status.ts；读时带状态条件）。
     * 坐席从等客户、等内部、等外部、已解决提交审批（I20）转进来的为空——不是系统转出、P17 不计（协调者 2026-12-05 定）
     */
    handoffReason: text('handoff_reason', { enum: handoffReasons }),
    /** 转人工的说明（原因为「其他」或来源为生产厂、其他供应商时写的话）；同转人工原因 */
    handoffNote: text('handoff_note'),
    /** 优先级（紧急 / 高 / 普通） */
    priority: text('priority', { enum: ticketPriorities }).notNull().default('normal'),
    /** 紧急度（高 / 中 / 低）与截止日期：取最近一封客户来信的分析结果；没分析过为空 */
    urgency: text('urgency', { enum: ticketUrgencies }),
    dueDate: date('due_date', { mode: 'string' }),
    /** 挂着执行失败的审批单（I24 ①，状态列另加红色「执行失败」标） */
    executionFailed: boolean('execution_failed').notNull().default(false),
    /** 等外部（R-SL-09）：在等谁与进入时间，迁入等外部时写，离开时清空（同转人工原因） */
    waitingOn: text('waiting_on', { enum: ticketWaitingOn }),
    waitingSince: timestamptz('waiting_since'),
    /**
     * 等外部的下一次跟进提醒时刻（R-SL-09，合并期待办 14）：迁入等外部时写「进入时刻 + 3 个工作日」（按进入那一刻生效的工作日历，
     * 规格 1.5：算出的时刻落在对象上，改了工作时间不重算），ticket.time_limits 到点提醒后推到下一个「满 3 个工作日」；离开时清空，
     * 能撤销的操作离开时留着（同在等谁）
     */
    waitingRemindAt: timestamptz('waiting_remind_at'),
    /** 挂着的、来源为工单的未结束审批单（approval.approval 的 id，跨模块不设外键；补充说明 1、R-TK-04，由 approval 维护） */
    openApprovalId: uuid('open_approval_id'),
    /** 有进行中的关联售后单（补充说明 5，由 aftersales 维护） */
    hasOpenAftersales: boolean('has_open_aftersales').notNull().default(false),
    /** 关联售后单在「回复客户」环节（补充说明 5：这时发出的回复不转等内部，由 aftersales 维护） */
    aftersalesReplyStage: boolean('aftersales_reply_stage').notNull().default(false),
    /** AI 未处理（E-03）：后台起草重试用尽或 SLA 不足 2 小时仍未生成时转人工并标上，恢复补跑后去掉；同转人工原因（取积压要带「转人工」条件） */
    aiUnprocessed: boolean('ai_unprocessed').notNull().default(false),
    /** 注入嫌疑（S-12，R-CK）：有标记的工单不自动发送 */
    injectionSuspected: boolean('injection_suspected').notNull().default(false),
    /** 发送结果不明的那封回复（channel 的发信记录 id，M-05、E-35）；人确认后清空 */
    sendUnknownOutboundId: uuid('send_unknown_outbound_id'),
    /**
     * 7 天自动关闭的到期时刻（R-TK-05，规格 2.5）：迁入等客户或已解决时写「进入时刻 + 7 天」，离开时清空；撤销「标记解决」等
     * 撤销类迁移回到等客户时取被撤销那次之前进入等客户的到期时刻。ticket.time_limits 每分钟按它扫描
     */
    statusChangeDueAt: timestamptz('status_change_due_at'),
    /** 合并到（M-08）：已合并的工单记合并目标；来信命中已合并的工单时沿它找到第一张没合并的 */
    mergedIntoId: uuid('merged_into_id'),
    /**
     * 对话摘要（规格 3.6、4.6，PRD 11.3 summarize；合并期第 6 片由 ai.summarize 经 ticket.recordSummary 写入）：中文摘要、生成时刻与
     * 依据到哪一封来信（之后又来信就该重新生成）。写摘要不改工单版本（与坐席的改动无关）
     */
    summary: text('summary'),
    summaryAt: timestamptz('summary_at'),
    summaryMessageId: uuid('summary_message_id'),
    createdAt: timestamptz('created_at').notNull(),
    updatedAt: timestamptz('updated_at').notNull(),
    version: version(),
  },
  (t) => [
    unique('ticket_number_key').on(t.number),
    foreignKey({
      name: 'ticket_merged_into_id_fkey',
      columns: [t.mergedIntoId],
      foreignColumns: [t.id],
    }),
    // R-TK-01：同店铺同订单的工单（追加、重开或新建，待办 14）
    index('ticket_store_order_idx')
      .on(t.storeId, t.orderNumber)
      .where(sql`${t.orderNumber} IS NOT NULL`),
    // R-TK-02：同店铺同客户的开着的无订单工单（终态为已关闭、已合并，isOpenStatus）
    index('ticket_open_without_order_idx')
      .on(t.storeId, t.customerId)
      .where(sql`${t.orderNumber} IS NULL AND ${t.status} NOT IN ('closed', 'merged')`),
    index('ticket_store_last_inbound_idx').on(t.storeId, desc(t.lastInboundAt)),
    // 开着的工单按状态与最近来信（迁移 0027 建，0044 随终态集合重建）
    index('ticket_open_last_inbound_idx')
      .on(t.status, t.lastInboundAt)
      .where(sql`${t.status} NOT IN ('closed', 'merged')`),
    // 每分钟的时限扫描：等外部到了跟进提醒时刻的（R-SL-09）
    index('ticket_waiting_remind_idx')
      .on(t.waitingRemindAt)
      .where(sql`${t.status} = 'awaiting_external'`),
    // 每分钟的时限扫描：等客户、已解决按进入时刻 + 7 天到期的
    index('ticket_status_change_due_idx')
      .on(t.statusChangeDueAt)
      .where(sql`${t.status} IN ('awaiting_customer', 'resolved')`),
    // 只有等客户、已解决有 7 天到期时刻
    check(
      'ticket_status_change_due_at',
      sql`(${t.status} IN ('awaiting_customer', 'resolved')) = (${t.statusChangeDueAt} IS NOT NULL)`,
    ),
    // 只有已合并的有合并目标
    check('ticket_merged_into', sql`(${t.status} = 'merged') = (${t.mergedIntoId} IS NOT NULL)`),
    // 等外部时一定写了在等谁；在等谁与进入时间同时有（能撤销的「标记解决」「关闭工单」离开等外部时留着，见 ticket-status.ts）
    check(
      'ticket_waiting_on',
      sql`(${t.status} <> 'awaiting_external' OR ${t.waitingOn} IS NOT NULL)
        AND (${t.waitingOn} IS NULL) = (${t.waitingSince} IS NULL)`,
    ),
  ],
);

/**
 * 来信分析结果里不单独成列的几项（ticket_message.analysis_detail，合并期待办 18）。原文片段都已由 ai 在来信里核对过，对不上的为空
 */
export interface LetterAnalysisDetail {
  readonly intentExcerpt: string | null;
  readonly secondaryExcerpt: string | null;
  readonly dueExcerpt: string | null;
  /** 分析依据了什么（来信、订单） */
  readonly basis: readonly AnalysisBasis[];
  /** 缺少的事实（代码能查的，第 21 张补查用）与要客户补充的材料 */
  readonly missingFacts: readonly {
    readonly type: MissingFactType;
    readonly excerpt: string | null;
  }[];
  readonly customerMaterials: readonly CustomerMaterial[];
  /** 模型给的理由（一句） */
  readonly reason: string;
  /** R-SD-05 的一致性系数与是不是意图判断与关键词规则冲突 */
  readonly consistency: number;
  readonly conflict: boolean;
  /** 代码改判了什么（语言、物流停滞等，ai 的 TriageOverride） */
  readonly overrides: readonly string[];
  /** 信息不全（物流轨迹取不到，E-33） */
  readonly incomplete: boolean;
}

/**
 * 工单里的消息（PRD 11.1 Message 的工单部分）：哪封邮件属于哪张工单；邮件本身（头字段、正文、去重）在 channel。
 * 一封邮件只归并一次（channel_message_id 唯一），归并任务与回复识别重跑不会重复追加。
 * 来信记来源、渠道与首次回复（16）；应回复来信（来源为客户）另记 SLA 截止与结果，其余两列为空——R-SL-08 的统计对象，
 * 报表（24）按这几列算首响与达标率。我方回复（「已发送」，回复识别归到工单）记是否自动回复。来信被「标记无需回复」时记操作人与时刻（17）。
 */
export const ticketMessage = ticketSchema.table(
  'ticket_message',
  {
    id: primaryId(),
    ticketId: uuid('ticket_id')
      .notNull()
      .references(() => ticket.id),
    /** channel.message 的 id（跨模块不设外键） */
    channelMessageId: uuid('channel_message_id').notNull(),
    direction: text('direction', { enum: messageDirections }).notNull(),
    /** 到达时间（Gmail internalDate）；我方回复为发出时间，首次回复时长按它算 */
    receivedAt: timestamptz('received_at').notNull(),
    /** 来信的来源（客户 / 生产厂 / 其他供应商）；我方回复为空。工单量只计客户来信触发的新建与重开（24） */
    source: text('source', { enum: ticketSources }),
    /** 来信自己的渠道（同一工单里可能有亚马逊中转来信与直邮）：SLA 目标按它（亚马逊为平台 SLA，其余为内部目标）；我方回复为空 */
    channel: text('channel', { enum: ticketChannels }),
    /** 来信的首次回复时间：工单内它之后第一封我方回复（不含自动回复）的 internalDate（不论来源，决定是不是未回复来信） */
    firstReplyAt: timestamptz('first_reply_at'),
    /** 应回复来信的 SLA 截止（到达 + 24 小时，R-SL-02）；其余为空 */
    slaDueAt: timestamptz('sla_due_at'),
    /** 应回复来信的 SLA 结果：达标 / 未达标 / 未到期 / 无需回复；其余为空 */
    slaResult: text('sla_result', { enum: slaResults }),
    /** 我方回复是否自动回复（Auto-Submitted 等，不算回复，R-SL-08）；来信为 false */
    autoReply: boolean('auto_reply').notNull().default(false),
    /**
     * 来信被「标记无需回复」（17）：操作的成员、姓名快照与时刻；撤销时清空。被标记的来信不是未回复来信，应回复来信的 SLA 结果为无需回复。
     * 标记与撤销的经过另记在 no_reply_event（全程记录的事件行）
     */
    noReplyById: uuid('no_reply_by_id'),
    noReplyByName: text('no_reply_by_name'),
    noReplyAt: timestamptz('no_reply_at'),
    /**
     * 系统按规则标记的（合并期待办 15，PRD 7.3 表下）：致谢与确认（流水线 ① 短路）、客户的自动回复（归并时）。系统标记时标记人 id 为空、
     * 姓名为「系统」，这一列写是哪条规则；成员标记的为空。系统标记不给撤销窗口，标记即 settle（no_reply_settled_at 同一时刻）
     */
    noReplyRule: text('no_reply_rule', { enum: noReplyRules }),
    /**
     * 标记的 settle 时刻（规格 1.3 留痕迹的撤销，合并期待办 04）：标记立即生效、这一列留空；生效满 10 秒（5 秒窗口 + 5 秒宽限）后由
     * 每分钟的 ticket.time_limits 置上，同一事务里发 ticket.no_reply_marked。撤销的条件更新带「这一列为空」，已 settle 的返回 409；
     * 撤销清掉标记时它本来就是空的。迁移 0045 加列，0046 把已有的标记按标记时刻回填（不补发事件）
     */
    noReplySettledAt: timestamptz('no_reply_settled_at'),
    /*
     * 来信的分析结果（规格 3.6，五步处理的 analyze 写入；我方回复与还没分析的来信为空）：主意图与次意图（意图代码在 contracts）、情绪、
     * 语言、紧急度与截止日期、风险信号（逐项带原文片段）、分析是否确定、哪一次流水线运行。工单上的意图是派生值，取最近一封客户来信的。
     * 合并期待办 18 由流水线提交段经 ticket.recordAnalysis 写：analyzed_at 有值即分析过（没有意图的是「无法识别意图」）；intent 是界面、
     * 筛选与报表用的值，坐席改过意图的是改后的，model_intent 留着模型给的（I26 ③「模型判定」），再分析不覆盖坐席改的；其余写在
     * analysis_detail（原文片段、缺少的事实、依据、一致性、代码改判等）
     */
    intent: text('intent', { enum: intents }),
    secondaryIntent: text('secondary_intent', { enum: intents }),
    modelIntent: text('model_intent', { enum: intents }),
    intentCorrectedAt: timestamptz('intent_corrected_at'),
    intentCorrectedByName: text('intent_corrected_by_name'),
    analyzedAt: timestamptz('analyzed_at'),
    analysisDetail: jsonb('analysis_detail').$type<LetterAnalysisDetail>(),
    sentiment: text('sentiment', { enum: sentiments }),
    language: text('language'),
    urgency: text('urgency', { enum: ticketUrgencies }),
    dueDate: date('due_date', { mode: 'string' }),
    /**
     * 风险信号（逐项带原文片段与命中来源；契约 riskSignalHitSchema，第 15、16 张合并时统一为这一种写法）：① 短路的无法处理的内容
     * （第 15 张）与 ② 代码风险信号（第 16 张）都由流水线提交段写。为空 = 还没判过（① 短路成别的结果的也不判）；空数组 = ② 判过、没有命中
     */
    riskSignals: jsonb('risk_signals').$type<readonly RiskSignalHit[]>(),
    analysisCertain: boolean('analysis_certain'),
    analysisRunId: uuid('analysis_run_id'),
    /*
     * 来信的中文译文（R-LG-01，规格 3.6、4.6；合并期第 6 片由 ai.translate 经 ticket.recordTranslation 写入）：译文、依据的原文语言
     * （模型判的，ISO 639-1，如 es）与生成时刻；中文来信不翻译、这几列为空。主备都不可用、重试用尽时记放弃的时刻（I4「暂无译文」），
     * 之后再生成成功时清掉
     */
    translation: text('translation'),
    translationSourceLanguage: text('translation_source_language'),
    translatedAt: timestamptz('translated_at'),
    translationFailedAt: timestamptz('translation_failed_at'),
    /**
     * 归入本工单的时刻（规格 3.6、4.0）：新建、追加、重开时为归并时刻，合并并入的为合并时刻；第一期已有的消息按 created_at 回填
     * （迁移 0043）。工单的「最后一封」「新来信」一律按它排，同一时刻归入的按到达时刻排
     */
    attachedAt: timestamptz('attached_at').notNull(),
    /**
     * 这封客户来信计了一次重复联系（R-TK-03，合并期待办 14）：归入工单的同一事务里判——它之前我方最近一封回复是结论性回复就计
     * （排查步骤、索要信息、进展回复与没有回复类型的回复不计）。致谢与确认、客户的自动回复由流水线（第 15 张）在同一事务里经
     * excludeFromRepeatContact 撤出。工单的重复联系次数 = 计了的来信封数（不另存计数器），之后我方再回复也不清零
     */
    repeatContact: boolean('repeat_contact').notNull().default(false),
    createdAt: timestamptz('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('ticket_message_channel_message_key').on(t.channelMessageId),
    // 重复联系次数（getRepeatContactCount）按工单数计了的来信
    index('ticket_message_repeat_contact_idx')
      .on(t.ticketId)
      .where(sql`${t.repeatContact}`),
    check(
      'ticket_message_repeat_contact_inbound',
      sql`NOT ${t.repeatContact} OR ${t.direction} = 'inbound'`,
    ),
    index('ticket_message_ticket_idx').on(t.ticketId, t.receivedAt),
    // 报表与 P04 下钻按到达时间取客户来信（customer_letter、customer_trigger_event 视图，24）
    index('ticket_message_customer_received_idx')
      .on(t.receivedAt)
      .where(sql`${t.direction} = 'inbound' AND ${t.source} = 'customer'`),
    // 每分钟扫描：过了截止仍未到期的改为未达标
    index('ticket_message_sla_pending_idx')
      .on(t.slaDueAt)
      .where(sql`${t.slaResult} = 'pending'`),
    check('ticket_message_sla_pair', sql`(${t.slaDueAt} IS NULL) = (${t.slaResult} IS NULL)`),
    // 分析过的来信才有分析明细、改过的意图；情绪、紧急度必有
    check(
      'ticket_message_analysis',
      sql`(${t.analyzedAt} IS NULL) = (${t.analysisDetail} IS NULL)
        AND (${t.analyzedAt} IS NULL OR (${t.direction} = 'inbound' AND ${t.sentiment} IS NOT NULL AND ${t.urgency} IS NOT NULL))
        AND (${t.intentCorrectedAt} IS NULL OR ${t.analyzedAt} IS NOT NULL)
        AND (${t.intentCorrectedAt} IS NULL) = (${t.intentCorrectedByName} IS NULL)`,
    ),
    // 标记的几列同时有或同时没有，只有来信能被标记；标记人 id 为空 ⇔ 系统按规则标记（规则一列有值，合并期待办 15）
    check(
      'ticket_message_no_reply',
      sql`(${t.noReplyById} IS NULL AND ${t.noReplyByName} IS NULL AND ${t.noReplyAt} IS NULL AND ${t.noReplyRule} IS NULL)
        OR (${t.noReplyByName} IS NOT NULL AND ${t.noReplyAt} IS NOT NULL AND ${t.direction} = 'inbound'
          AND (${t.noReplyById} IS NULL) = (${t.noReplyRule} IS NOT NULL))`,
    ),
    // 只有标记着的来信才有 settle 时刻，且不早于标记时刻
    check(
      'ticket_message_no_reply_settled',
      sql`${t.noReplySettledAt} IS NULL OR (${t.noReplyAt} IS NOT NULL AND ${t.noReplySettledAt} >= ${t.noReplyAt})`,
    ),
    // 每分钟的 settle 取「标记已过 10 秒、还没 settle」的
    index('ticket_message_no_reply_unsettled_idx')
      .on(t.noReplyAt)
      .where(sql`${t.noReplyAt} IS NOT NULL AND ${t.noReplySettledAt} IS NULL`),
  ],
);

/**
 * 「标记无需回复」的经过（17，P05 全程记录的事件行）：每次标记、撤销一行，撤销不删原来那行（协调者 2026-10-07 决定）。
 * 引起了状态变化（全部未回复来信都被标记 → 已解决或等内部，撤销 → 回到标记前的状态）的记下目标状态；那次迁移另有状态变更记录（状态流转），
 * 事件行只按这里写一行。
 */
export const noReplyEvent = ticketSchema.table(
  'no_reply_event',
  {
    id: primaryId(),
    ticketId: uuid('ticket_id')
      .notNull()
      .references(() => ticket.id),
    /** 被标记的来信（channel.message 的 id） */
    channelMessageId: uuid('channel_message_id').notNull(),
    action: text('action', { enum: noReplyActions }).notNull(),
    actorId: uuid('actor_id').notNull(),
    actorName: text('actor_name').notNull(),
    /** 引起的状态变化的目标状态；没有引起状态变化为空 */
    toStatus: text('to_status', { enum: ticketStatuses }),
    occurredAt: timestamptz('occurred_at').notNull(),
  },
  (t) => [index('no_reply_event_ticket_idx').on(t.ticketId, t.occurredAt)],
);

/**
 * 状态变更记录（6.1「每次迁移记录时间、事件与触发方」，P05 状态流转逐步显示）：新建也是一条（从「无」到分诊中、等客户或转人工）。
 * 只由 ticket-status.ts 的 createTicket / applyTransition 写入（lint 限制引用，见 eslint-boundaries.js）。
 */
export const statusChange = ticketSchema.table(
  'status_change',
  {
    id: primaryId(),
    ticketId: uuid('ticket_id')
      .notNull()
      .references(() => ticket.id),
    /** 迁移前的状态；新建为空 */
    fromStatus: text('from_status', { enum: ticketStatuses }),
    toStatus: text('to_status', { enum: ticketStatuses }).notNull(),
    event: text('event', { enum: ticketEvents }).notNull(),
    trigger: text('trigger', { enum: ticketTriggers }).notNull(),
    /** 触发的成员（坐席 / 客服主管）；系统触发为空 */
    actorId: uuid('actor_id'),
    /** 触发方姓名快照；系统为「系统」 */
    actorName: text('actor_name').notNull(),
    closeReason: text('close_reason', { enum: ticketCloseReasons }),
    /**
     * 引起这次迁移的消息（channel.message 的 id）：新建、追加与重开为触发的来信，识别到回复为那封我方回复；按时关闭为空。
     * 工单量只计由客户来信触发的新建与重开（D-24）：按它关联 ticket_message 取来信的来源（24）
     */
    channelMessageId: uuid('channel_message_id'),
    occurredAt: timestamptz('occurred_at').notNull(),
    /**
     * 按时关闭所用的到期时刻（待办 33；待办 02 起为进入等客户或已解决的时刻 + 7 天，即工单的 status_change_due_at）：P05 状态流转里
     * 这一步的业务时刻，不在读取时重算。按时关闭必有、不晚于发生时刻，其余迁移为空。
     * 迁移 0034 加列，0035 把之前的关闭按当时已归并的最近来信回填（回填不出的取发生时刻），0036 加约束，0044 随 14 天规则去掉 idle_14_days
     */
    dueAt: timestamptz('due_at'),
    /**
     * 这次迁移的 ticket.status_changed 何时发出（规格 1.2、1.3，合并期待办 04）：普通迁移在同一事务里发、记为发生时刻；留痕迹的
     * 迁移（全部标记无需回复、标记解决、关闭）留空，生效满 10 秒后由 ticket.time_limits 置上并发出；调用方要求延后发的
     * （applyTransition 的 deferPublish，只给撤回审批单）留空，由调用方 settle 时经 publishStatusChanged 置上并发出。
     * 撤销（补偿迁移）的条件带「这一列为空」，已发出的返回 409。迁移 0045 加列，0046 把已有的记录按发生时刻回填（不补发事件）
     */
    settledAt: timestamptz('settled_at'),
    /** 被撤销的时刻（补偿迁移把它撤回了；这次迁移的 ticket.status_changed 就此不发）；没被撤销为空 */
    undoneAt: timestamptz('undone_at'),
  },
  (t) => [
    // 发出与撤销只会有一个
    check('status_change_settled_or_undone', sql`${t.settledAt} IS NULL OR ${t.undoneAt} IS NULL`),
    // 每分钟的 settle 取「生效已过 10 秒、既没发也没撤销」的
    index('status_change_unsettled_idx')
      .on(t.occurredAt)
      .where(sql`${t.settledAt} IS NULL AND ${t.undoneAt} IS NULL`),
    // 只有按时关闭有到期时刻（待办 02 随 14 天规则去掉 idle_14_days，迁移 0044）
    check(
      'status_change_due_at',
      sql`(${t.event} = 'idle_7_days') = (${t.dueAt} IS NOT NULL) AND ${t.dueAt} <= ${t.occurredAt}`,
    ),
    index('status_change_ticket_idx').on(t.ticketId, t.occurredAt),
    // 新建与重开按触发的来信找（customer_trigger_event 视图，24）；回放的新建与重开同样计（待办 02）
    index('status_change_trigger_message_idx')
      .on(t.channelMessageId)
      .where(
        sql`${t.event} IN ('inbound_reopen', 'replay_reopen') OR (${t.event} IN ('inbound', 'replay_inbound') AND ${t.fromStatus} IS NULL)`,
      ),
  ],
);

/**
 * 客户来信触发的新建与重开（工单量的事件，PRD P17「指标口径」、D-24）：每个事件一行——新建（从「无」迁出的 inbound）与重开
 * （inbound_reopen）的状态变更记录，按触发的来信（channel_message_id）关联工单消息，只取来源为客户的；归期取触发那封来信的到达时间
 * （业务时刻，ADR 0008「待办 18 落地」），渠道是那封来信自己的渠道，店铺与站点取工单的。
 * P04 按事件下钻（ticket-status.ts 的 customerTriggerEvents）与报表的工单量、「每日工单量」的柱（report，待办 24）都从这一个视图数，
 * 两处的条数因此一致（AC-P1-14）。读它的查询都要显式施加店铺范围（store_id；ADR 0010，报表绕过了仓储层的编译期保护）
 */
export const customerTriggerEvent = ticketSchema
  .view('customer_trigger_event', {
    statusChangeId: uuid('status_change_id').notNull(),
    ticketId: uuid('ticket_id').notNull(),
    storeId: uuid('store_id').notNull(),
    site: text('site', { enum: sites }).notNull(),
    receivedAt: timestamptz('received_at').notNull(),
    channel: text('channel', { enum: ticketChannels }).notNull(),
  })
  .as(
    sql`SELECT ${statusChange.id} AS status_change_id, ${statusChange.ticketId} AS ticket_id,
  ${ticket.storeId} AS store_id, ${ticket.site} AS site,
  ${ticketMessage.receivedAt} AS received_at, ${ticketMessage.channel} AS channel
FROM ${statusChange}
JOIN ${ticketMessage} ON ${ticketMessage.channelMessageId} = ${statusChange.channelMessageId}
JOIN ${ticket} ON ${ticket.id} = ${statusChange.ticketId}
WHERE (${statusChange.event} IN ('inbound_reopen', 'replay_reopen') OR (${statusChange.event} IN ('inbound', 'replay_inbound') AND ${statusChange.fromStatus} IS NULL))
  AND ${ticketMessage.direction} = 'inbound' AND ${ticketMessage.source} = 'customer'`,
  );

/**
 * 客户来信（首响中位数、SLA 达标率按封计，PRD P17「指标口径」、R-SL-08）：工单里来源为客户的每封来信一行，按到达时间归期；
 * 已回复 = 有首次回复，SLA 结果 达标 / 未达标 / 未到期 / 无需回复；渠道是来信自己的渠道，店铺与站点取工单的。
 * P04 按封下钻（queries.ts）与报表的首响中位数、SLA 达标率（report，待办 24）都从这一个视图数。还没归并的未归属店铺来信不在这里
 * （在 channel.message，报表的「全部店铺」口径另计，协调者 2026-10-14 决定 Q4）。读它的查询都要显式施加店铺范围
 */
export const customerLetter = ticketSchema
  .view('customer_letter', {
    ticketMessageId: uuid('ticket_message_id').notNull(),
    ticketId: uuid('ticket_id').notNull(),
    storeId: uuid('store_id').notNull(),
    site: text('site', { enum: sites }).notNull(),
    receivedAt: timestamptz('received_at').notNull(),
    channel: text('channel', { enum: ticketChannels }),
    firstReplyAt: timestamptz('first_reply_at'),
    slaResult: text('sla_result', { enum: slaResults }),
  })
  .as(
    sql`SELECT ${ticketMessage.id} AS ticket_message_id, ${ticketMessage.ticketId} AS ticket_id,
  ${ticket.storeId} AS store_id, ${ticket.site} AS site, ${ticketMessage.receivedAt} AS received_at,
  ${ticketMessage.channel} AS channel, ${ticketMessage.firstReplyAt} AS first_reply_at, ${ticketMessage.slaResult} AS sla_result
FROM ${ticketMessage}
JOIN ${ticket} ON ${ticket.id} = ${ticketMessage.ticketId}
WHERE ${ticketMessage.direction} = 'inbound' AND ${ticketMessage.source} = 'customer'`,
  );

/**
 * 还没找到工单的我方回复（R-SL-08 乱序：回复先于它所回复的来信入库，16）：回复识别按 In-Reply-To、References、线程（Gmail）
 * 都找不到工单时记在这里，等对应的来信归并（归并时按它的 Message-ID 与线程找到这里的回复，重新识别）；
 * 最多等 24 小时，每分钟的扫描把满 24 小时的删掉（不再等，记日志）。找到工单后删掉这一行。
 */
export const pendingReply = ticketSchema.table(
  'pending_reply',
  {
    id: primaryId(),
    /** 我方回复（channel.message 的 id，跨模块不设外键） */
    channelMessageId: uuid('channel_message_id').notNull(),
    /** 发出它的店铺邮箱与线程（Gmail 线程；163 企业邮箱没有线程）：同一线程里的来信归并后再找 */
    mailbox: text('mailbox').notNull(),
    /** 线程（同 channel.message.thread_id；163 企业邮箱没有线程，为空）；迁移 0037–0039 从 gmail_thread_id 改过来 */
    threadId: text('thread_id'),
    /** 它回复的 Message-ID（In-Reply-To 与 References）：这些来信归并后再找 */
    replyTo: text('reply_to')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** 开始等的时刻（回复识别第一次没找到工单时）；满 24 小时不再等 */
    waitingSince: timestamptz('waiting_since').notNull(),
  },
  (t) => [
    uniqueIndex('pending_reply_channel_message_key').on(t.channelMessageId),
    index('pending_reply_thread_idx').on(t.mailbox, t.threadId),
  ],
);

/**
 * 编辑锁（R-TK-06，规格 3.6，合并期待办 10；ADR 0006「锁」、0008 第四批修订「锁」）：一张工单最多一行的数据库租约。
 * 坐席开始编辑回复即加锁，别人只读并看到「谁在处理」；最后一次用户操作满 5 分钟视为已释放（读时按时刻判，不等扫描），
 * 每分钟的 ticket.time_limits 把超时的删掉并推送变化。前端 30 秒心跳只证明在线，带上距最后一次用户操作的时长，心跳本身不续期。
 * 客服主管可强制接手（记审计），被接手的人记在 taken_over_from_id（G7 横幅只给他看）。加锁、续期、释放、接手都先锁工单行
 * （lockForUpdate，加锁顺序 工单 → …）
 */
export const editLock = ticketSchema.table(
  'edit_lock',
  {
    ticketId: uuid('ticket_id')
      .primaryKey()
      .references(() => ticket.id),
    /** 持锁人（org.member 的 id，跨模块不设外键） */
    holderId: uuid('holder_id').notNull(),
    /** 加锁时刻（I6「10:12 开始编辑回复」）；同一人续期不变，强制接手时为接手时刻 */
    acquiredAt: timestamptz('acquired_at').notNull(),
    /** 最后一次用户操作时刻（编辑、点击、输入）：满 5 分钟释放 */
    lastActivityAt: timestamptz('last_activity_at').notNull(),
    /** 强制接手时被接手的人（org.member 的 id）；不是强制接手来的为空 */
    takenOverFromId: uuid('taken_over_from_id'),
  },
  (t) => [
    // 每分钟释放超时的锁
    index('edit_lock_last_activity_idx').on(t.lastActivityAt),
    check('edit_lock_activity_after_acquired', sql`${t.lastActivityAt} >= ${t.acquiredAt}`),
  ],
);

/**
 * 模板（K24，规格 3.6 `ticket.template`；合并期待办 12）：进展回复与通知模板，按用途 × 语言，带适用范围（R-ST-04，协调者 2026-12-06 定：
 * K24「渠道」是平台层，空为全部；「适用店铺」是店铺层，空为全部店铺）。一张工单的某种用途 × 语言按 店铺 > 平台 > 全局 取一个
 * （core 的 pickNearest）。正文可用变量 {客户名} {订单号} {店铺名}；进展回复的正文保存时检查不得含承诺、金额与具体时刻（R-SL-05）。
 * 签名不是模板（D-33 ②），只在店铺抽屉。新建、编辑记审计
 */
export const template = ticketSchema.table(
  'template',
  {
    id: primaryId(),
    name: text('name').notNull(),
    purpose: text('purpose', { enum: templatePurposes }).notNull(),
    language: text('language', { enum: replyLanguages }).notNull(),
    /** 渠道（平台）；空为全部 */
    platform: text('platform', { enum: platforms }),
    /** 适用店铺；空为全部店铺 */
    storeIds: uuid('store_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    body: text('body').notNull(),
    createdAt: timestamptz('created_at').notNull(),
    updatedAt: timestamptz('updated_at').notNull(),
    /** 最近一次保存的人（姓名快照）；示例数据为空 */
    updatedByName: text('updated_by_name'),
    version: version(),
  },
  (t) => [index('template_purpose_language_idx').on(t.purpose, t.language)],
);

/**
 * 负责人变更（认领、改派、转客服主管与撤销；PRD P01、I22 ②③、D-32 ⑦，合并期待办 14）：每次一行，P05 全程记录与撤销按它。
 * 改派与转客服主管点了即生效，5 秒内（服务端多留 5 秒宽限，规格 1.3）由操作的人撤销：撤销追加一行 undo（undoes_id 指向被撤销的那次）
 * 并在原行记 undone_at，负责人回到变更前的人。改派没有对外的事件与通知，不需要 settle；之后负责人又变过的撤销返回 409。
 */
export const ownerChange = ticketSchema.table(
  'owner_change',
  {
    id: primaryId(),
    ticketId: uuid('ticket_id')
      .notNull()
      .references(() => ticket.id),
    kind: text('kind', { enum: ownerChangeKinds }).notNull(),
    /** 变更前后的负责人（org.member 的 id，跨模块不设外键）；未分配为空 */
    fromOwnerId: uuid('from_owner_id'),
    toOwnerId: uuid('to_owner_id'),
    /** 操作的成员与姓名快照 */
    actorId: uuid('actor_id').notNull(),
    actorName: text('actor_name').notNull(),
    /** 撤销行：撤销的是哪一次 */
    undoesId: uuid('undoes_id'),
    /** 这次被撤销的时刻；没被撤销为空 */
    undoneAt: timestamptz('undone_at'),
    occurredAt: timestamptz('occurred_at').notNull(),
  },
  (t) => [
    index('owner_change_ticket_idx').on(t.ticketId, t.occurredAt),
    foreignKey({
      name: 'owner_change_undoes_id_fkey',
      columns: [t.undoesId],
      foreignColumns: [t.id],
    }),
    // 只有撤销行指向被撤销的那次；认领一定有接手人
    check('owner_change_undoes', sql`(${t.kind} = 'undo') = (${t.undoesId} IS NOT NULL)`),
    check('owner_change_claim_to', sql`${t.kind} <> 'claim' OR ${t.toOwnerId} IS NOT NULL`),
  ],
);

/**
 * 发信记录的后续事项（PRD 6.1 补充说明 5、I24 ②，合并期待办 14）：坐席发送时勾选「发送后转『等外部』」并写了在等谁，与发信记录
 * 在 ticket.sendReply 的同一事务里写；回复真正发出（channel.outbound_sent）时按它迁移到等外部。发信记录在 channel，跨模块不设外键
 */
export const outboundFollowUp = ticketSchema.table('outbound_follow_up', {
  /** channel.outbound 的 id */
  outboundId: uuid('outbound_id').primaryKey(),
  ticketId: uuid('ticket_id')
    .notNull()
    .references(() => ticket.id),
  waitingOn: text('waiting_on', { enum: ticketWaitingOn }).notNull(),
  createdAt: timestamptz('created_at').notNull(),
});

/**
 * 标签（规格 3.6 ticket.tag，R-TG-01）：合并期待办 16 先建表、只放系统标签「安全事故」（system_code = safety_incident，迁移里写入）；
 * 标签库的维护、工单上加去普通标签与 P04 按标签筛选随第 55 张。系统标签锁定：坐席不能去掉，不占每张工单 5 个的名额（18-7）
 */
export const tag = ticketSchema.table(
  'tag',
  {
    id: primaryId(),
    name: text('name').notNull(),
    /** 系统标签的代码（safety_incident）；普通标签为空 */
    systemCode: text('system_code', { enum: systemTagCodes }),
    createdAt: timestamptz('created_at').notNull(),
  },
  (t) => [
    unique('tag_system_code_key').on(t.systemCode),
    check(
      'tag_system_code_check',
      sql`${t.systemCode} IS NULL OR ${t.systemCode} IN ('safety_incident')`,
    ),
  ],
);

/**
 * 工单上的标签（规格 3.6 ticket.ticket_tag）：同一张工单同一个标签一行。系统标签由系统打（added_by_id 为空），去掉要客服主管填原因并
 * 记审计（AC-AI-36）；普通标签每张工单最多 5 个、系统标签不占名额（这条在第 55 张加普通标签时校验）
 */
export const ticketTag = ticketSchema.table(
  'ticket_tag',
  {
    id: primaryId(),
    ticketId: uuid('ticket_id')
      .notNull()
      .references(() => ticket.id),
    tagId: uuid('tag_id')
      .notNull()
      .references(() => tag.id),
    /** 打标签的成员（org.member 的 id，跨模块不设外键）；系统打的为空 */
    addedById: uuid('added_by_id'),
    addedAt: timestamptz('added_at').notNull(),
  },
  (t) => [
    unique('ticket_tag_ticket_tag_key').on(t.ticketId, t.tagId),
    index('ticket_tag_tag_idx').on(t.tagId),
  ],
);

/** 交给人的发信结果（规格 1.8「发信记录 · 失败、结果不明、未发出」、3.6，待办 11） */
export const outboundNoticeKinds = ['failed', 'unknown', 'held'] as const;
export type OutboundNoticeKind = (typeof outboundNoticeKinds)[number];

/**
 * 工单这一侧已处理过的发信结果（规格 1.8「发信记录 · 失败、结果不明、未发出」，待办 11）：一条发信记录的一种结果只标记、通知一次。
 * 订阅 channel.outbound_failed / outbound_unknown / outbound_held 的处理者与 ticket.time_limits 的对账都先插这一行（主键冲突即已处理过），
 * 事件丢了由对账补，两边同时到也只发一条通知。人点「立即重试」把失败的那封重新排上时删掉 failed 那行（再失败要再通知一次）。
 * 发信记录在 channel，只记 id、不设外键（ADR 0005）
 */
export const outboundNotice = ticketSchema.table(
  'outbound_notice',
  {
    outboundId: uuid('outbound_id').notNull(),
    kind: text('kind', { enum: outboundNoticeKinds }).notNull(),
    ticketId: uuid('ticket_id')
      .notNull()
      .references(() => ticket.id),
    createdAt: timestamptz('created_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.outboundId, t.kind] })],
);
