import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgSchema,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  DRAFT_VERSIONS_MAX,
  draftSources,
  draftStatuses,
  instructionSections,
  instructionSuggestionCategories,
  instructionSuggestionStatuses,
  instructionVersionSources,
  instructionVersionStatuses,
  intents,
  platforms,
  recommendReasons,
  replyLanguages,
  replyTypes,
  type DraftActionLine,
  type DraftBasis,
  type DraftCheck,
  type DraftFact,
  type DraftKnowledge,
  type DraftTranslation,
  type InstructionExample,
  type InstructionOverrides,
  type InstructionSections,
  type MissingBasis,
  type ReplyLink,
  type SendDecision,
  type UnsupportedSentence,
} from '@forcome/contracts';
import { primaryId, timestamptz, version } from '../core';
import type { ModelTry } from '../integration';

/** ai 模块的数据库 schema（一个模块一个 schema，ADR 0006）；表随各期待办加入 */
export const aiSchema = pgSchema('ai');

/**
 * 流水线运行记录的触发原因（规格 3.8、4.0、4.1 ⓪；合并期待办 13）：
 * - inbound：ticket.inbound_ready（新建、重开、追加的客户来信）；merged_inbound：合并时为主工单排的那一次（3.6，trigger_ref = 被并工单）；
 * - stuck_retrigger：ai.triage_watchdog 的兜底补排（4.0，trigger_ref 为空，同一封来信只补一次）；
 * - recovery_rerun、launch_rerun：恢复补跑（E-03，第 18 张）与上线补跑（14 节 ⑤，第 61 张），走补跑队列 ai.pipeline_backfill。
 */
export const pipelineTriggers = [
  'inbound',
  'merged_inbound',
  'stuck_retrigger',
  'recovery_rerun',
  'launch_rerun',
] as const;
export type PipelineTrigger = (typeof pipelineTriggers)[number];

/**
 * 运行记录的状态（规格 3.8）：running 排上了或在算；waiting_model 主备都不可用、等下次重试（E-03）；done 提交段提交了；
 * degraded 判死（running 15 分钟没有活动、waiting_model 过了下次重试时刻 2 分钟，ai.triage_watchdog 置）；discarded 提交段（或开始
 * 计算前）核对前提不过而丢弃，没过的那条记在 discarded_premise
 */
export const pipelineRunStatuses = [
  'running',
  'waiting_model',
  'done',
  'degraded',
  'discarded',
] as const;
export type PipelineRunStatus = (typeof pipelineRunStatuses)[number];

/** 提交段的三条业务前提（规格 4.0）：① 工单仍在分诊中；② 计算开始之后没有新的客户来信归入本工单；③ 计算开始之后没有我方回复发出 */
export const pipelinePremises = ['not_in_triage', 'new_inbound', 'reply_sent'] as const;
export type PipelinePremise = (typeof pipelinePremises)[number];

/** 运行记录上的一步：名字（4.1 的步，或 commit 等）与开始、结束时刻（ISO） */
export interface PipelineStepRecord {
  readonly step: string;
  readonly startedAt: string;
  readonly endedAt: string | null;
}

/**
 * 降级路径的一项（4.6）：哪一步、什么原因、何时。模型主备都不可用的另带本封第几次尝试与这一次实际打过的模型（AI 未处理的横幅明细，
 * 合并期待办 18）
 */
export interface PipelineDegradation {
  readonly step: string;
  readonly reason: string;
  readonly at: string;
  readonly attempt?: number;
  readonly tried?: readonly ModelTry[];
}

function oneOf(values: readonly string[]) {
  return sql.raw(values.map((value) => `'${value}'`).join(', '));
}

/**
 * 流水线运行记录（规格 3.8 `ai.pipeline_run`、4.0、4.1 ⓪；合并期待办 13）：每封需处理的来信每触发一次一行，「来信 + 触发原因 +
 * trigger_ref」唯一（trigger_ref 为空也算一个值）。在 ai.on_inbound_ready（或看门狗、补跑）与排任务同一事务写入，比任务表更早可见：
 * 补跑让出实时、看门狗判活都只看这里。
 * - compute_started_at 与 seen_inbound、seen_replied：开始计算时锁住工单后记下——计算开始的时刻，与此刻已归入本工单的来信封数、
 *   本封是否已被回复（水位）。提交段同样锁工单后再取一次比：多了来信即前提 ②；本封从未回复变成已回复（有覆盖本封的回复发出或
 *   被识别到，与 SLA 结束同一判定）即前提 ③（ADR 0014 第 10 片修订）；
 * - model_attempt、first_failure_at、next_attempt_at：本封第几次模型尝试与 E-03 时间线（integration.nextModelAttemptAt）；
 * - last_activity_at：排上、开始、每一步开始结束、进出 waiting_model 都更新；判死只看它与 next_attempt_at（1.8）；
 * - steps、degradation、result：各步时刻、降级路径与提交的结果（第 18、21 张往 result 里加分析与草稿）。
 */
export const pipelineRun = aiSchema.table(
  'pipeline_run',
  {
    id: primaryId(),
    /** 来信（channel.message 的 id）与所在工单；跨模块不设外键 */
    messageId: uuid('message_id').notNull(),
    ticketId: uuid('ticket_id').notNull(),
    trigger: text('trigger', { enum: pipelineTriggers }).notNull(),
    /** 合并时填被并工单 id（同一主工单先后并入两张各排一次，M-2）；其余为空 */
    triggerRef: uuid('trigger_ref'),
    status: text('status', { enum: pipelineRunStatuses }).notNull(),
    /** discarded 时没过的前提 */
    discardedPremise: text('discarded_premise', { enum: pipelinePremises }),
    computeStartedAt: timestamptz('compute_started_at'),
    seenInbound: integer('seen_inbound'),
    seenReplied: boolean('seen_replied'),
    steps: jsonb('steps')
      .$type<PipelineStepRecord[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    degradation: jsonb('degradation')
      .$type<PipelineDegradation[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    result: jsonb('result').$type<Record<string, unknown>>(),
    modelAttempt: integer('model_attempt').notNull().default(1),
    firstFailureAt: timestamptz('first_failure_at'),
    nextAttemptAt: timestamptz('next_attempt_at'),
    lastActivityAt: timestamptz('last_activity_at').notNull(),
    createdAt: timestamptz('created_at').notNull(),
    finishedAt: timestamptz('finished_at'),
  },
  (t) => [
    unique('pipeline_run_trigger_key').on(t.messageId, t.trigger, t.triggerRef).nullsNotDistinct(),
    index('pipeline_run_ticket_idx').on(t.ticketId, t.createdAt),
    // 看门狗判死、补跑让出实时、P26「排队等 AI 的来信」只看没结束的
    index('pipeline_run_live_idx')
      .on(t.status, t.ticketId)
      .where(sql`${t.status} IN ('running', 'waiting_model')`),
    check('pipeline_run_trigger_check', sql`${t.trigger} IN (${oneOf(pipelineTriggers)})`),
    check('pipeline_run_status_check', sql`${t.status} IN (${oneOf(pipelineRunStatuses)})`),
    check(
      'pipeline_run_premise_check',
      sql`(${t.status} = 'discarded') = (${t.discardedPremise} IS NOT NULL) AND (${t.discardedPremise} IS NULL OR ${t.discardedPremise} IN (${oneOf(pipelinePremises)}))`,
    ),
    check(
      'pipeline_run_waiting_check',
      sql`${t.status} <> 'waiting_model' OR ${t.nextAttemptAt} IS NOT NULL`,
    ),
  ],
);

/**
 * P19「风险信号」页签（K15）的设置（规格 3.8 ai.risk_signal_config，PRD 7.4；合并期待办 16）：只有一行（id 固定为 risk_signals，
 * 迁移里写入出厂值）。可改的只有重复联系、高价值两个开关、高价值阈值（整美元，默认 300）与四类「命中后预先起草」；其余五个信号锁定，
 * 不落库。保存带 version（别人先保存过时 409，G7），每次保存记审计「修改风险信号」。updated_by_id 为空表示出厂值
 */
export const riskSignalConfig = aiSchema.table(
  'risk_signal_config',
  {
    /** 固定为 risk_signals */
    id: text('id').primaryKey(),
    repeatContactEnabled: boolean('repeat_contact_enabled').notNull().default(true),
    highValueEnabled: boolean('high_value_enabled').notNull().default(true),
    /** 高价值阈值（美元，整数；订单金额或累计消费超过它算高价值） */
    highValueThresholdUsd: integer('high_value_threshold_usd').notNull().default(300),
    predraftPlatformRisk: boolean('predraft_platform_risk').notNull().default(true),
    predraftRepeatContact: boolean('predraft_repeat_contact').notNull().default(true),
    predraftHighValue: boolean('predraft_high_value').notNull().default(true),
    predraftHumanRequested: boolean('predraft_human_requested').notNull().default(true),
    updatedAt: timestamptz('updated_at').notNull(),
    updatedById: uuid('updated_by_id'),
    version: version(),
  },
  (t) => [
    check('risk_signal_config_singleton_check', sql`${t.id} = 'risk_signals'`),
    check(
      'risk_signal_config_threshold_check',
      sql`${t.highValueThresholdUsd} BETWEEN 1 AND 100000`,
    ),
  ],
);

/** 采纳结果（规格 3.8「草稿的处置」，第 22 张按处置写）：采纳 / 修改后 / 未采纳、原因与处置时刻；统计日期取 at */
export interface DraftAdoption {
  readonly result: 'adopted' | 'modified' | 'not_adopted';
  readonly reason?: string | null;
  readonly at: string;
}

/**
 * AI 草稿（规格 3.8 `ai.draft`、11.1 草稿、2.4，PRD 6.2、R-DF-01、R-CK、R-SD；合并期待办 21）：每版一行，「来信 + 版本号」唯一（同一封来信
 * 最多 5 版，流水线的 3 版或 1 版、风险工单的参考草稿、之后「换一版」「让 AI 起草」接着往后编号）。一次生成的几版共一个 batch_id，
 * 一组共有的（来源、推荐理由、只出 1 版的原因、没把握、事实与知识、取不到的依据、发送方式判定、置信度）每行都存一份，读时取一行。
 * - basis、unsupported、action_lines：句子范围 → 依据（事实编号 / K<id>@<版本>）、无依据的句子、动作行（带出处标注），范围按最终正文；
 * - check_result 与 check_rule_version：5 项逐项、verdict、改写一次的记录与检查规则的版本（N-S4：发送时判断库存的结果还能不能用）；
 * - items_hash：审批项的规范化哈希（判断坐席改没改过审批项，第 22 张用）；
 * - status 与 adoption 分两列（N-S2），adoption 由第 22 张按处置写；confidence、basis_completeness 只用于发送方式与知识缺口，界面不显示；
 * - translation：正文的中文译文（后台 ai.translate_draft 写，参考草稿卡的「中文译文」）。
 */
export const draft = aiSchema.table(
  'draft',
  {
    id: primaryId(),
    messageId: uuid('message_id').notNull(),
    ticketId: uuid('ticket_id').notNull(),
    batchId: uuid('batch_id').notNull(),
    versionNo: integer('version_no').notNull(),
    source: text('source', { enum: draftSources }).notNull(),
    status: text('status', { enum: draftStatuses }).notNull(),
    /** 起草时的主意图（采纳率因子按意图统计，R-SD-05） */
    intent: text('intent', { enum: intents }),
    fallbackModel: boolean('fallback_model').notNull().default(false),
    scheme: text('scheme').notNull(),
    body: text('body').notNull(),
    assetIds: uuid('asset_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    links: jsonb('links')
      .$type<ReplyLink[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    language: text('language', { enum: replyLanguages }).notNull(),
    replyType: text('reply_type', { enum: replyTypes }).notNull(),
    recommended: boolean('recommended').notNull(),
    recommendReason: text('recommend_reason', { enum: recommendReasons }).notNull(),
    singleVersionReason: text('single_version_reason'),
    uncertainty: jsonb('uncertainty').$type<{ missing: string; nextStep: string }>(),
    facts: jsonb('facts').$type<DraftFact[]>().notNull(),
    knowledge: jsonb('knowledge').$type<DraftKnowledge[]>().notNull(),
    missingBasis: jsonb('missing_basis').$type<MissingBasis[]>().notNull(),
    basis: jsonb('basis').$type<DraftBasis[]>().notNull(),
    unsupported: jsonb('unsupported').$type<UnsupportedSentence[]>().notNull(),
    actionLines: jsonb('action_lines').$type<DraftActionLine[]>().notNull(),
    commitment: boolean('commitment').notNull(),
    checkResult: jsonb('check_result').$type<DraftCheck>().notNull(),
    checkRuleVersion: text('check_rule_version').notNull(),
    itemsHash: text('items_hash').notNull(),
    confidence: integer('confidence').notNull(),
    basisCompleteness: integer('basis_completeness').notNull(),
    sendDecision: jsonb('send_decision').$type<SendDecision>().notNull(),
    modelCallIds: uuid('model_call_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    adoption: jsonb('adoption').$type<DraftAdoption>(),
    translation: jsonb('translation').$type<DraftTranslation>(),
    pipelineRunId: uuid('pipeline_run_id'),
    createdAt: timestamptz('created_at').notNull(),
    updatedAt: timestamptz('updated_at').notNull(),
    version: version(),
  },
  (t) => [
    unique('draft_message_version_key').on(t.messageId, t.versionNo),
    index('draft_ticket_idx').on(t.ticketId, t.createdAt),
    index('draft_batch_idx').on(t.batchId),
    check(
      'draft_version_no_check',
      sql`${t.versionNo} BETWEEN 1 AND ${sql.raw(String(DRAFT_VERSIONS_MAX))}`,
    ),
    check('draft_source_check', sql`${t.source} IN (${oneOf(draftSources)})`),
    check('draft_status_check', sql`${t.status} IN (${oneOf(draftStatuses)})`),
    check('draft_confidence_check', sql`${t.confidence} BETWEEN 0 AND 100`),
    check('draft_completeness_check', sql`${t.basisCompleteness} BETWEEN 0 AND 100`),
  ],
);

/**
 * 处理说明的版本（规格 3.8 ai.intent_flow_version、4.4；PRD P19 K21、R-ST-04；合并期待办 43，ADR 0014 修订「第 32 片落地」）：
 * 按「意图 × 范围」各自编号，范围照 ConfigScope——全局（平台、店铺都空）、平台、店铺（写入接口只收全局与店铺）。
 * - 全局行带五段（sections）与正反例（examples）；平台、店铺行只带四段覆盖（overrides，没覆盖的段为 null），正反例为空数组。
 * - 状态：draft（每个「意图 × 范围」至多一个，可改、发布前可因回滚让号重编）→ published（每个「意图 × 范围」至多一个，部分唯一索引
 *   保证，不只靠代码）→ superseded。发布 = 草稿行改为 published、原发布行改为 superseded，同一事务；回滚 = 新插一行 published（内容取
 *   选中那一版，source = rollback），原发布行 superseded。版本只增不改：触发器 intent_flow_version_frozen 拒绝改已发布或已取代的行
 *   （只许 published → superseded 那一下）和删它们。
 * - 生效区间 [published_at, superseded_at)：分诊与起草取这次计算开始的时刻落在区间里的那一版（instruction-store.ts 的
 *   loadInstructionsAt）。
 * - 发布人、建草稿与最后改草稿的人记 id 与姓名快照；发布时的回归 run id 由发布门给（Fake 门与没接上的为空）。
 */
export const intentFlowVersion = aiSchema.table(
  'intent_flow_version',
  {
    id: primaryId(),
    intent: text('intent', { enum: intents }).notNull(),
    platform: text('platform', { enum: platforms }),
    storeId: uuid('store_id'),
    versionNo: integer('version_no').notNull(),
    status: text('status', { enum: instructionVersionStatuses }).notNull(),
    source: text('source', { enum: instructionVersionSources }).notNull(),
    sections: jsonb('sections').$type<InstructionSections>(),
    overrides: jsonb('overrides').$type<InstructionOverrides>(),
    examples: jsonb('examples')
      .$type<InstructionExample[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** 回滚出的版本：取的是哪一版的内容 */
    rolledBackFromId: uuid('rolled_back_from_id'),
    rolledBackFromNo: integer('rolled_back_from_no'),
    createdAt: timestamptz('created_at').notNull(),
    createdById: uuid('created_by_id'),
    createdByName: text('created_by_name').notNull(),
    updatedAt: timestamptz('updated_at').notNull(),
    updatedById: uuid('updated_by_id'),
    updatedByName: text('updated_by_name').notNull(),
    publishedAt: timestamptz('published_at'),
    publishedById: uuid('published_by_id'),
    publishedByName: text('published_by_name'),
    supersededAt: timestamptz('superseded_at'),
    regressionRunId: text('regression_run_id'),
    version: version(),
  },
  (t) => {
    const scope = [
      t.intent,
      sql`coalesce(${t.platform}, '')`,
      sql`coalesce(${t.storeId}::text, '')`,
    ] as const;
    return [
      uniqueIndex('intent_flow_version_no_key').on(...scope, t.versionNo),
      // 每个「意图 × 范围」至多一个发布中、一个草稿
      uniqueIndex('intent_flow_version_published_key')
        .on(...scope)
        .where(sql`${t.status} = 'published'`),
      uniqueIndex('intent_flow_version_draft_key')
        .on(...scope)
        .where(sql`${t.status} = 'draft'`),
      // 取某一时刻生效的版本、P18 覆盖项按店铺数
      index('intent_flow_version_effective_idx').on(t.intent, t.publishedAt),
      index('intent_flow_version_store_idx')
        .on(t.storeId)
        .where(sql`${t.status} = 'published'`),
      check('intent_flow_version_no_check', sql`${t.versionNo} >= 1`),
      check(
        'intent_flow_version_status_check',
        sql`${t.status} IN (${oneOf(instructionVersionStatuses)})`,
      ),
      check(
        'intent_flow_version_source_check',
        sql`${t.source} IN (${oneOf(instructionVersionSources)})`,
      ),
      // 范围只有一层：平台、店铺不同时有
      check('intent_flow_version_scope_check', sql`${t.platform} IS NULL OR ${t.storeId} IS NULL`),
      // 全局带五段与正反例，平台、店铺只带覆盖
      check(
        'intent_flow_version_content_check',
        sql`CASE WHEN ${t.platform} IS NULL AND ${t.storeId} IS NULL
          THEN ${t.sections} IS NOT NULL AND ${t.overrides} IS NULL
          ELSE ${t.sections} IS NULL AND ${t.overrides} IS NOT NULL AND ${t.examples} = '[]'::jsonb END`,
      ),
      // 草稿没有发布时刻；发布中有发布时刻与发布人、没有取代时刻；已取代的两个都有
      check(
        'intent_flow_version_lifecycle_check',
        sql`CASE ${t.status}
          WHEN 'draft' THEN ${t.publishedAt} IS NULL AND ${t.supersededAt} IS NULL
          WHEN 'published' THEN ${t.publishedAt} IS NOT NULL AND ${t.publishedByName} IS NOT NULL AND ${t.supersededAt} IS NULL
          ELSE ${t.publishedAt} IS NOT NULL AND ${t.supersededAt} >= ${t.publishedAt} END`,
      ),
      check(
        'intent_flow_version_rollback_check',
        sql`(${t.source} = 'rollback') = (${t.rolledBackFromId} IS NOT NULL AND ${t.rolledBackFromNo} IS NOT NULL)`,
      ),
    ];
  },
);

/**
 * 本周修改建议的一批（规格 3.8 ai.weekly_suggestion；PRD R-KB-05、19-8，K21 右栏；合并期待办 43）：每周一（ai.knowledge_weekly）按上周
 * 坐席修改、拒绝与意图纠正，给有材料的意图各起草一批，「周 + 意图」唯一。basis 是代码数的材料（卡头「依据 上周 6 封修改、2 封拒绝、
 * 2 次意图纠正」）；没生成出来（模型重试用尽）的记 failed_at，卡上不出
 */
export const weeklySuggestionBatch = aiSchema.table(
  'weekly_suggestion_batch',
  {
    id: primaryId(),
    /** 周一的营业日（YYYY-MM-DD）：材料取这天 00:00 之前的 7 天 */
    week: text('week').notNull(),
    intent: text('intent', { enum: intents }).notNull(),
    basis: jsonb('basis')
      .$type<{ modified: number; rejected: number; corrected: number }>()
      .notNull(),
    generatedAt: timestamptz('generated_at'),
    failedAt: timestamptz('failed_at'),
    modelCallIds: uuid('model_call_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    createdAt: timestamptz('created_at').notNull(),
  },
  (t) => [
    unique('weekly_suggestion_batch_week_intent_key').on(t.week, t.intent),
    check(
      'weekly_suggestion_batch_done_check',
      sql`${t.generatedAt} IS NULL OR ${t.failedAt} IS NULL`,
    ),
  ],
);

/**
 * 一条修改建议：改哪一段、什么类别、改成什么（卡上一句 + 采纳后这一段的全文）、依据哪几张工单（代码核对过确在模型输入里，编造的丢掉）。
 * base_text 是起草时这一段的全局正文：采纳时这一段已被改过的拒绝（409，请手动对照修改），免得覆盖别人的改动。
 * 采纳写进该意图的全局草稿（draft_version_id），照常过发布门；忽略记审计
 */
export const weeklySuggestion = aiSchema.table(
  'weekly_suggestion',
  {
    id: primaryId(),
    batchId: uuid('batch_id')
      .notNull()
      .references(() => weeklySuggestionBatch.id),
    position: integer('position').notNull(),
    section: text('section', { enum: instructionSections }).notNull(),
    category: text('category', { enum: instructionSuggestionCategories }).notNull(),
    change: text('change').notNull(),
    revisedText: text('revised_text').notNull(),
    baseText: text('base_text').notNull(),
    tickets: text('tickets').array().notNull(),
    status: text('status', { enum: instructionSuggestionStatuses }).notNull(),
    decidedAt: timestamptz('decided_at'),
    decidedById: uuid('decided_by_id'),
    decidedByName: text('decided_by_name'),
    draftVersionId: uuid('draft_version_id'),
    version: version(),
  },
  (t) => [
    unique('weekly_suggestion_position_key').on(t.batchId, t.position),
    check(
      'weekly_suggestion_status_check',
      sql`${t.status} IN (${oneOf(instructionSuggestionStatuses)})`,
    ),
    check('weekly_suggestion_section_check', sql`${t.section} IN (${oneOf(instructionSections)})`),
    check(
      'weekly_suggestion_category_check',
      sql`${t.category} IN (${oneOf(instructionSuggestionCategories)})`,
    ),
    check(
      'weekly_suggestion_decided_check',
      sql`(${t.status} = 'pending') = (${t.decidedAt} IS NULL)
        AND (${t.status} = 'adopted') = (${t.draftVersionId} IS NOT NULL)`,
    ),
  ],
);
