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
  uuid,
} from 'drizzle-orm/pg-core';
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
