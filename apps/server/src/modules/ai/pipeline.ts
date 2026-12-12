import type {
  FlowKey,
  HandoffReason,
  NoReplyRule,
  RiskSignalHit,
  SendDecision,
} from '@forcome/contracts';
import { and, eq, inArray, ne, not, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  claimRow,
  defineObjectJob,
  handleJob,
  staleCondition,
  subscribe,
  systemActor,
  toMilliseconds,
  transaction,
  type AnyJobHandler,
  type DbExecutor,
  type Duration,
  type JobContext,
  type Logger,
  type Runtime,
  type StaleAfter,
  type Tx,
} from '../core';
import {
  markModelCalls,
  ModelGateway,
  nextModelAttemptAt,
  type IntegrationClients,
  type ModelTry,
} from '../integration';
import {
  applyTransition,
  isRecoverable,
  lockTicketForPipeline,
  pendingSlaDueAt,
  recordAnalysis,
  recordLetterSignals,
  resolveThanks,
  ticketInboundReadyEvent,
  type LetterAnalysisInput,
  type PipelineTicketState,
} from '../ticket';
import { commitDrafts } from './draft-commit';
import { draftSummary, type ComputedDrafts } from './draft-compute';
import { enqueueTranslateAndSummarize } from './model-jobs';
import { commitRisk, riskResultOf, withRiskSignals } from './risk-step';
import type { RiskAssessment } from './risk-signals';
import {
  pipelineRun,
  type PipelineDegradation,
  type PipelinePremise,
  type PipelineRunStatus,
  type PipelineStepRecord,
  type PipelineTrigger,
} from './schema';
import { judgeAtCommit, reassessSendMode, type SendMode } from './send-mode';
import { withShortCircuit } from './short-circuit-step';
import { triage } from './triage-step';

/*
 * AI 流水线的骨架（规格 4.0、4.1 ⓪，ADR 0014 第四批修订与第 10 片修订；合并期待办 13）：
 * - 触发（⓪）：ai.on_inbound_ready（接手第 02 张流水线桩的订阅）在一个事务里排译文与摘要（第 6 片）、写一条运行记录（「来信 + 触发
 *   原因 + trigger_ref」唯一）并排进实时队列 ai.pipeline；恢复补跑、上线补跑（第 18、61 张）经 startPipelineRun 排进补跑队列
 *   ai.pipeline_backfill。两个队列 singleton、singletonKey = 工单 id：同一队列内同一工单串行，不同工单并行。
 * - 恢复补跑（recovery_rerun，E-03，待办 18）开始时再核一次三个条件（ticket.isRecoverable：仍是转人工 · AI 未处理、仍有未回复来信、
 *   没人持编辑锁），满足的在同一事务里带回分诊中（去掉「AI 未处理」）；不满足的丢弃，工单留在转人工、保留标记。
 * - 补跑让出实时（N-C1、S-7）：补跑任务开始时同一工单有实时来源、未判死的运行记录（running、waiting_model）就延后 1 分钟重排，
 *   不算重试次数。
 * - 开始计算：锁工单，先核一次「工单仍在分诊中」「本封之后没有别的来信归入」，不过就记 discarded、省掉这次计算；过了记下计算开始
 *   时刻与两个水位（已归入的来信、已发出的回复，ticket 的 lockTicketForPipeline）。
 * - 计算段（compute，由组装根注入；第 18 张接分诊、第 21 张接起草）：不写业务表、不碰外部适配器，模型经网关；每一步经 step 记开始
 *   结束、更新最近一次活动。第一步是 ① 短路（short-circuit-step.ts，第 15 张）：生产厂与其他供应商、致谢与确认、无法处理的内容由代码
 *   判、不进模型；没命中的依次过 ② 代码风险信号（risk-step.ts，待办 16：关键词、重复联系、高价值）与 ③ 分诊（triage-step.ts，待办 18：
 *   triage 与 ③b 代码判定），接着起草与检查（draft-step.ts，待办 21：取数 → 计算 ② →（补查）→ 计算 ②）。
 * - 模型主备都不可用（model_unavailable）：按 E-03 时间线（integration.nextModelAttemptAt）置 waiting_model、模型尝试次数加 1、
 *   写下次重试时刻，同一事务里排一条 startAfter = 下次重试时刻的任务；用尽或 SLA 剩余不足 2 小时 → 按 ai_unprocessed 转人工（走提交段）。
 * - 提交段：一个事务里锁工单，核对三条前提（4.0）——① 仍在分诊中；② 计算开始之后没有新来信归入（水位多了，或本封已不是最后一封）；
 *   ③ 计算开始之后没有我方回复发出（水位多了）——都成立才写结果与迁移；带草稿的结果先按当前值完整重判发送方式（send-mode.ts 的
 *   judgeAtCommit，N-M1），再写草稿（draft-commit.ts，第 21 张）；转人工带风险工单参考草稿的随转人工一起写。
 *   运行记录按「仍是 running」条件更新：已被看门狗判死（degraded）的不复活、不提交。任一前提不过记 discarded 与哪一条。
 * - 判死只看运行记录自己（1.8）：running 最近一次活动超过 15 分钟，或 waiting_model 过了下次重试时刻 2 分钟，由 ai.triage_watchdog
 *   置 degraded（triage-watchdog.ts）。
 * 一次处理结束（提交或丢弃）后调 afterTriage（非生产环境的示例回放按示例数据标记无需回复，ticket 的 fixture-marks.ts）。
 */

// ---------------------------------------------------------------- 起点数值（规格 4.1 ⓪、1.8；上线演练实测调整，第 61 张）

/** 每个 worker 的并发：实时 4、补跑 2，合计不超过数据库连接池（WORKER_POOL_MAX = 20）的一半（M-07） */
export const PIPELINE_CONCURRENCY = { realtime: 4, backfill: 2 } as const;

/**
 * 运行记录的判死时限（1.8、ADR 0008）：running 最近一次活动之后 15 分钟（整条链路软上限 5 分钟的 3 倍），waiting_model 过了下次重试
 * 时刻 2 分钟。开发测试环境用 Fake 模型注入延迟校准过（pipeline-calibration.int.test.ts）：最长的一步（第 2 次起主模型校验重试
 * 加备用模型校验重试，4 × 120 秒）只有 8 分钟没有活动，不会误判
 */
export const PIPELINE_STALE_AFTER: StaleAfter = {
  pastNextAttempt: { minutes: 2 },
  sinceLastActivity: { minutes: 15 },
};

/** 补跑让出实时时延后多久重排（N-C1） */
export const BACKFILL_YIELD_SECONDS = 60;

/** SLA 剩余不足这么久就不再等模型重试，按 AI 未处理转人工（E-03、6.1） */
export const SLA_HANDOFF_WITHIN: Duration = { hours: 2 };

/** 走补跑队列的触发原因；其余（含看门狗补排）走实时队列 */
const BACKFILL_TRIGGERS: ReadonlySet<PipelineTrigger> = new Set(['recovery_rerun', 'launch_rerun']);
export const LIVE_STATUSES: readonly PipelineRunStatus[] = ['running', 'waiting_model'];

export type PipelineLane = 'realtime' | 'backfill';

export function laneOf(trigger: PipelineTrigger): PipelineLane {
  return BACKFILL_TRIGGERS.has(trigger) ? 'backfill' : 'realtime';
}

// ---------------------------------------------------------------- 队列与触发

const runPayload = z.object({ ticketId: z.uuid(), runId: z.uuid() });
export type PipelineJobPayload = z.infer<typeof runPayload>;

/**
 * 处理者抛错（不是模型不可用）时的重试：3 次、30 秒起退避；用尽后运行记录停在 running，15 分钟后由看门狗判死、补排。
 * 一次最长：软上限 5 分钟加最后一步（最长 8 分钟），过期给 20 分钟；worker 崩溃靠心跳约 1 分钟判失败转重试
 */
const PIPELINE_QUEUE = {
  retryLimit: 3,
  retryDelay: 30,
  retryBackoff: true,
  expireInSeconds: 20 * 60,
  heartbeatSeconds: 60,
} as const;

export const pipelineJob = defineObjectJob('ai.pipeline', runPayload, (p) => p.ticketId, {
  ...PIPELINE_QUEUE,
  concurrency: PIPELINE_CONCURRENCY.realtime,
});

export const pipelineBackfillJob = defineObjectJob(
  'ai.pipeline_backfill',
  runPayload,
  (p) => p.ticketId,
  { ...PIPELINE_QUEUE, concurrency: PIPELINE_CONCURRENCY.backfill },
);

/** 订阅 ticket「来信已归并到工单」：排译文与摘要、启动流水线（队列 ai.on_inbound_ready；接手第 02 张流水线桩的订阅） */
export const onInboundReady = subscribe(ticketInboundReadyEvent, 'ai');

export interface PipelineRunStart {
  readonly ticketId: string;
  readonly messageId: string;
  readonly trigger: PipelineTrigger;
  /** 合并时填被并工单 id；其余不填 */
  readonly triggerRef?: string | null;
}

/**
 * 写一条运行记录并排进它的队列（在调用方的事务里，规格 4.1 ⓪）：实时来源进 ai.pipeline，恢复补跑、上线补跑进 ai.pipeline_backfill。
 * 同一「来信 + 触发原因 + trigger_ref」已有时什么都不做，返回 null
 */
export async function startPipelineRun(tx: Tx, input: PipelineRunStart): Promise<string | null> {
  const [row] = await tx.db
    .insert(pipelineRun)
    .values({
      messageId: input.messageId,
      ticketId: input.ticketId,
      trigger: input.trigger,
      triggerRef: input.triggerRef ?? null,
      status: 'running',
      lastActivityAt: tx.now,
      createdAt: tx.now,
    })
    .onConflictDoNothing()
    .returning({ id: pipelineRun.id });
  if (!row) return null;
  const job = laneOf(input.trigger) === 'backfill' ? pipelineBackfillJob : pipelineJob;
  await tx.enqueue(job, { ticketId: input.ticketId, runId: row.id });
  return row.id;
}

// ---------------------------------------------------------------- 计算段的接缝

/** 计算段看到的这次运行 */
export interface PipelineRunView {
  readonly id: string;
  readonly ticketId: string;
  readonly messageId: string;
  readonly trigger: PipelineTrigger;
  /** 本封第几次模型尝试（E-03，1–4）：经网关调用时作 attempt 传，网关据此选主备 */
  readonly modelAttempt: number;
  readonly computeStartedAt: Date;
}

export interface PipelineComputeContext {
  readonly run: PipelineRunView;
  readonly runtime: Runtime;
  readonly logger: Logger;
  readonly signal: AbortSignal;
  readonly gateway: ModelGateway;
  /** 取订单事实要的外部客户端（17TRACK 配没配置） */
  readonly clients: IntegrationClients;
  /** 记一步的开始与结束（运行记录的 steps 与最近一次活动）；运行记录已被判死时抛 PipelineRunAbandonedError，计算就此停下 */
  step<T>(name: string, run: () => Promise<T>): Promise<T>;
}

/** 分诊的结果（待办 18）：提交段写在来信上；代码改判过的，把这几次模型调用标「代码改判」 */
export interface PipelineAnalysis {
  readonly letter: LetterAnalysisInput;
  readonly callIds: readonly string[];
  readonly overridden: boolean;
}

/**
 * 计算段的结果：
 * - handoff：转人工，原因与说明（ticket.handoff_note）；ai_unprocessed 走「AI 未处理」那一行；① 短路的生产厂、其他供应商走
 *   supplier_source 那一行；① 短路的无法处理的内容带 signals，先在来信上记信号与判出的语言，第 15 张起；② 代码风险信号或模型判的风险
 *   信号命中为 risk_signal（待办 16、18），可带风险工单的参考草稿（reference，第 21 张）；分诊给的 intent_rule、intent_unknown（待办 18）；
 *   发送方式第 2 条的 check_failed（第 21 张，checkFailed 是那一组草稿，只记进运行结果、不写草稿）；
 * - no_reply：① 短路的致谢与确认——标记无需回复、转已解决（第 15 张）；
 * - reply：带回复（草稿 drafts，第 21 张；自动发送排队随第 49 张）：提交段先按当前值重判发送方式，再交给 commitReply 写；
 * - model_unavailable：主备都不可用，按 E-03 等下次重试；tried 为这一次实际打过的模型（AI 未处理的横幅明细）。
 * 过了 ① 短路的结果都可带风险信号的判定（risk，待办 16；有分诊的已与模型取并集）与分诊结果（analysis，待办 18）：提交段先写它们
 * （命中、优先级、注入嫌疑、安全事故标签与通知；意图、情绪、紧急度等），再迁移或写回复。
 * 来信上的风险信号只有一种写法（契约 riskSignalHitSchema）：① 短路的 signals 与 ② 的命中不会同时出现。
 */
export type PipelineOutcome = (
  | {
      readonly kind: 'handoff';
      readonly reason: HandoffReason;
      /** 转人工的说明（意图规则是哪个意图、分诊结果） */
      readonly note?: string | null;
      readonly signals?: readonly RiskSignalHit[];
      readonly language?: string | null;
      /** 风险工单的参考草稿（R-RS） */
      readonly reference?: ComputedDrafts;
      /** 第 2 条转人工时的那一组草稿（只记进运行结果） */
      readonly checkFailed?: ComputedDrafts;
    }
  | { readonly kind: 'no_reply'; readonly rule: Extract<NoReplyRule, 'thanks'> }
  | {
      readonly kind: 'reply';
      readonly flow: FlowKey;
      readonly sendMode: SendMode;
      readonly data: Readonly<Record<string, unknown>>;
      /** 流水线的草稿（第 21 张）；没有的（只测提交段的用例）由 commitReply 自己处理 */
      readonly drafts?: ComputedDrafts;
    }
  | {
      readonly kind: 'model_unavailable';
      readonly step: string;
      readonly message: string;
      readonly retryAfterMs: number | null;
      readonly tried?: readonly ModelTry[];
    }
) & { readonly risk?: RiskAssessment; readonly analysis?: PipelineAnalysis };

export type PipelineCompute = (context: PipelineComputeContext) => Promise<PipelineOutcome>;

/**
 * 不注入计算段时用的（规格 4.1 的顺序）：① 短路（第 15 张）在最前，② 代码风险信号（待办 16）其次，③ 分诊（待办 18）与起草、检查
 * （待办 21）在里面
 */
export const defaultCompute: PipelineCompute = withShortCircuit(withRiskSignals(triage));

/** 运行记录已被判死（degraded）或已结束：计算段停下，不再提交 */
export class PipelineRunAbandonedError extends Error {
  constructor(runId: string) {
    super(`运行记录 ${runId} 已不在进行中（被判死或已结束）`);
    this.name = 'PipelineRunAbandonedError';
  }
}

export interface PipelineDeps {
  readonly clients: IntegrationClients;
  /** 计算段；不给用 defaultCompute（① 短路 + ② 代码风险信号 + ③ 分诊） */
  readonly compute?: PipelineCompute;
  /**
   * 写带回复的结果（草稿与工单迁移；自动发送排队随第 49 张）；sendMode、decision 是提交段按当前值重判后的。不给用 ai 自己的
   * （draft-commit.ts 的 commitDrafts）
   */
  readonly commitReply?: (
    tx: Tx,
    input: {
      readonly run: PipelineRunView;
      readonly outcome: Extract<PipelineOutcome, { kind: 'reply' }>;
      readonly sendMode: SendMode;
      /** 带草稿时重判的判定（理由、推荐版）；没有草稿为 null */
      readonly decision: SendDecision | null;
    },
  ) => Promise<void>;
  /** 一次处理结束（提交或丢弃）后再做的事 */
  readonly afterTriage?: (
    messageId: string,
    context: Pick<JobContext, 'runtime' | 'logger'>,
  ) => Promise<void>;
}

// ---------------------------------------------------------------- 处理者

type RunRow = typeof pipelineRun.$inferSelect;

async function loadRun(db: DbExecutor, runId: string): Promise<RunRow | null> {
  const [row] = await db.select().from(pipelineRun).where(eq(pipelineRun.id, runId)).limit(1);
  return row ?? null;
}

/** 同一工单实时来源、未判死、还没结束的运行记录（补跑让出实时，N-C1、S-7） */
async function realtimeRunAhead(db: DbExecutor, run: RunRow, now: Date): Promise<boolean> {
  const [ahead] = await db
    .select({ id: pipelineRun.id })
    .from(pipelineRun)
    .where(
      and(
        eq(pipelineRun.ticketId, run.ticketId),
        ne(pipelineRun.id, run.id),
        inArray(pipelineRun.status, [...LIVE_STATUSES]),
        sql`${pipelineRun.trigger} NOT IN ('recovery_rerun', 'launch_rerun')`,
        not(
          staleCondition(
            {
              nextAttemptAt: pipelineRun.nextAttemptAt,
              lastActivityAt: pipelineRun.lastActivityAt,
            },
            PIPELINE_STALE_AFTER,
            now,
          ),
        ),
      ),
    )
    .limit(1);
  return Boolean(ahead);
}

/** 开始计算时记下的两个水位：已归入的来信封数、本封是否已被回复（ticket.lockTicketForPipeline） */
interface Seen {
  readonly inbound: number;
  readonly replied: boolean;
}

/** 开始计算前（前提 ①、本封之后有别的来信归入）与提交时（三条）核对；都过返回 null */
function failedPremise(state: PipelineTicketState | null, seen?: Seen): PipelinePremise | null {
  if (!state || state.status !== 'triage') return 'not_in_triage';
  if (state.newerInbound || (seen && state.inbound > seen.inbound)) return 'new_inbound';
  if (seen && state.replied && !seen.replied) return 'reply_sent';
  return null;
}

/** jsonb 数组列末尾追加一项 */
function appendJson<T>(column: typeof pipelineRun.degradation, item: T) {
  return sql`${column} || ${JSON.stringify([item])}::jsonb`;
}

/** 结束一条还在进行中的运行记录（条件更新：已被判死的不动）；返回是否改到 */
async function finishRun(
  tx: Tx,
  runId: string,
  set: {
    readonly status: Extract<PipelineRunStatus, 'done' | 'discarded'>;
    readonly discardedPremise?: PipelinePremise;
    readonly result?: Record<string, unknown>;
    readonly degradation?: PipelineDegradation;
  },
): Promise<boolean> {
  const rows = await tx.db
    .update(pipelineRun)
    .set({
      status: set.status,
      discardedPremise: set.discardedPremise ?? null,
      ...(set.result ? { result: set.result } : {}),
      ...(set.degradation
        ? { degradation: appendJson(pipelineRun.degradation, set.degradation) }
        : {}),
      nextAttemptAt: null,
      lastActivityAt: tx.now,
      finishedAt: tx.now,
    })
    .where(and(eq(pipelineRun.id, runId), eq(pipelineRun.status, 'running')))
    .returning({ id: pipelineRun.id });
  return rows.length > 0;
}

/** 记一步（开始或结束）并更新最近一次活动；运行记录已不在 running 时抛 PipelineRunAbandonedError */
async function touchStep(runtime: Runtime, runId: string, name: string, phase: 'start' | 'end') {
  await transaction(runtime, async (tx) => {
    const [row] = await tx.db
      .select({ steps: pipelineRun.steps })
      .from(pipelineRun)
      .where(and(eq(pipelineRun.id, runId), eq(pipelineRun.status, 'running')))
      .for('update');
    if (!row) throw new PipelineRunAbandonedError(runId);
    const at = tx.now.toISOString();
    const steps: PipelineStepRecord[] = [...row.steps];
    if (phase === 'start') {
      steps.push({ step: name, startedAt: at, endedAt: null });
    } else {
      // 结束：补上最后一条同名、还没结束的那一步
      for (let i = steps.length - 1; i >= 0; i -= 1) {
        const step = steps[i]!;
        if (step.step === name && step.endedAt === null) {
          steps[i] = { ...step, endedAt: at };
          break;
        }
      }
    }
    await tx.db
      .update(pipelineRun)
      .set({ steps, lastActivityAt: tx.now })
      .where(eq(pipelineRun.id, runId));
  });
}

/** 转人工走迁移表的哪一行：AI 未处理、来源为生产厂或其他供应商（① 短路）各有一行，其余走分诊转人工 */
function handoffEventOf(reason: HandoffReason) {
  if (reason === 'ai_unprocessed') return 'ai_unprocessed' as const;
  if (reason === 'producer' || reason === 'other_supplier') return 'supplier_source' as const;
  return 'triage_handoff' as const;
}

type Committed =
  | { readonly kind: 'done' }
  | { readonly kind: 'discarded'; readonly premise: PipelinePremise }
  | { readonly kind: 'lost' };

/** 提交段（4.0）：锁工单、核三条前提、按当前值重判发送方式、写结果与迁移（同一事务） */
async function commit(
  runtime: Runtime,
  deps: PipelineDeps,
  run: PipelineRunView,
  seen: Seen,
  outcome: Exclude<PipelineOutcome, { kind: 'model_unavailable' }>,
  degradation?: PipelineDegradation,
): Promise<Committed> {
  return transaction(runtime, async (tx): Promise<Committed> => {
    const state = await lockTicketForPipeline(tx, {
      ticketId: run.ticketId,
      messageId: run.messageId,
    });
    const premise = failedPremise(state, seen);
    if (premise) {
      const changed = await finishRun(tx, run.id, {
        status: 'discarded',
        discardedPremise: premise,
      });
      return changed ? { kind: 'discarded', premise } : { kind: 'lost' };
    }
    // 带草稿的按当前值完整重判（N-M1）；判出不是自动发送的改为待审草稿，不丢弃
    const decision =
      outcome.kind === 'reply' && outcome.drafts
        ? await judgeAtCommit(tx, run.ticketId, outcome.drafts)
        : null;
    const sendMode =
      outcome.kind !== 'reply'
        ? null
        : decision
          ? decision.mode === 'auto_send'
            ? ('auto_send' as const)
            : ('pending_review' as const)
          : await reassessSendMode(tx, {
              ticketId: run.ticketId,
              flow: outcome.flow,
              computed: outcome.sendMode,
            });
    const result = {
      ...(outcome.kind === 'handoff'
        ? {
            kind: 'handoff',
            reason: outcome.reason,
            ...(outcome.note ? { note: outcome.note } : {}),
            ...(outcome.signals?.length ? { signals: outcome.signals } : {}),
            ...(outcome.reference ? { reference: draftSummary(outcome.reference) } : {}),
            ...(outcome.checkFailed ? { drafts: draftSummary(outcome.checkFailed) } : {}),
          }
        : outcome.kind === 'no_reply'
          ? { kind: 'no_reply', rule: outcome.rule }
          : {
              kind: 'reply',
              flow: outcome.flow,
              sendMode,
              computedSendMode: outcome.sendMode,
              ...(outcome.drafts
                ? { drafts: draftSummary(outcome.drafts), sendDecision: decision }
                : {}),
            }),
      ...(outcome.risk ? { risk: riskResultOf(outcome.risk) } : {}),
      ...(outcome.analysis ? { analysis: outcome.analysis.letter } : {}),
    };
    const finished = await finishRun(tx, run.id, {
      status: 'done',
      result,
      ...(degradation ? { degradation } : {}),
    });
    if (!finished) return { kind: 'lost' };
    if (outcome.risk) await commitRisk(tx, run, outcome.risk);
    if (outcome.analysis) {
      const { letter, callIds, overridden } = outcome.analysis;
      await recordAnalysis(tx, {
        ticketId: run.ticketId,
        messageId: run.messageId,
        runId: run.id,
        analysis: letter,
      });
      if (overridden) await markModelCalls(tx, callIds, ['code_override']);
    }
    if (outcome.kind === 'handoff') {
      if (outcome.signals?.length) {
        await recordLetterSignals(tx, {
          ticketId: run.ticketId,
          messageId: run.messageId,
          signals: outcome.signals,
          language: outcome.language ?? null,
        });
      }
      await applyTransition(tx, run.ticketId, handoffEventOf(outcome.reason), {
        actor: systemActor,
        cause: {
          messageId: run.messageId,
          handoffReason: outcome.reason,
          handoffNote: outcome.note ?? null,
        },
      });
      if (outcome.reference) {
        await commitDrafts(tx, {
          run,
          drafts: outcome.reference,
          intent: outcome.reference.sendInput.intent,
          decision: await judgeAtCommit(tx, run.ticketId, outcome.reference),
        });
      }
    } else if (outcome.kind === 'no_reply') {
      await resolveThanks(tx, { ticketId: run.ticketId, messageId: run.messageId });
    } else {
      await (deps.commitReply ?? commitReplyDrafts)(tx, {
        run,
        outcome,
        sendMode: sendMode!,
        decision,
      });
    }
    return { kind: 'done' };
  });
}

/** 不注入 commitReply 时用的：写草稿（draft-commit.ts）；测试台子换掉提交段后要回到真的时也用它 */
export async function commitReplyDrafts(
  tx: Tx,
  input: Parameters<NonNullable<PipelineDeps['commitReply']>>[1],
): Promise<void> {
  const { outcome, decision } = input;
  if (!outcome.drafts || !decision) throw new Error('计算段给出的回复没有带草稿');
  await commitDrafts(tx, {
    run: input.run,
    drafts: outcome.drafts,
    intent: outcome.drafts.sendInput.intent,
    decision,
  });
}

/** 主备都不可用的这一次记在降级路径上（第几次、打过哪些模型） */
function unavailableDegradation(
  run: Pick<PipelineRunView, 'modelAttempt'>,
  outcome: Extract<PipelineOutcome, { kind: 'model_unavailable' }>,
  at: Date,
): PipelineDegradation {
  return {
    step: outcome.step,
    reason: `model_unavailable：${outcome.message}`,
    at: at.toISOString(),
    attempt: run.modelAttempt,
    tried: outcome.tried ?? [],
  };
}

/** 主备都不可用：等下次重试（E-03），或用尽、SLA 将到时改为按 AI 未处理转人工；返回 null 表示已进 waiting_model */
async function waitForModel(
  runtime: Runtime,
  lane: PipelineLane,
  run: PipelineRunView & { readonly firstFailureAt: Date | null },
  outcome: Extract<PipelineOutcome, { kind: 'model_unavailable' }>,
): Promise<'waiting' | 'give_up' | 'lost'> {
  const now = runtime.clock.now();
  const firstFailureAt = run.firstFailureAt ?? now;
  const next = nextModelAttemptAt({
    firstFailureAt,
    failedAttempt: run.modelAttempt,
    now,
    retryAfterMs: outcome.retryAfterMs,
  });
  const slaDue = await pendingSlaDueAt(runtime.db, run.ticketId);
  const slaShort =
    slaDue !== null && slaDue.getTime() <= now.getTime() + toMilliseconds(SLA_HANDOFF_WITHIN);
  if (next === null || slaShort) return 'give_up';
  return transaction(runtime, async (tx) => {
    const degradation = unavailableDegradation(run, outcome, tx.now);
    const rows = await tx.db
      .update(pipelineRun)
      .set({
        status: 'waiting_model',
        modelAttempt: run.modelAttempt + 1,
        firstFailureAt,
        nextAttemptAt: next,
        lastActivityAt: tx.now,
        degradation: appendJson(pipelineRun.degradation, degradation),
      })
      .where(and(eq(pipelineRun.id, run.id), eq(pipelineRun.status, 'running')))
      .returning({ id: pipelineRun.id });
    if (rows.length === 0) return 'lost';
    // startAfter 按秒、相对数据库的此刻（同 channel 的 E-04 重试）：开发环境平移了起始时刻（CLOCK_START）也不错位
    await tx.enqueue(
      lane === 'backfill' ? pipelineBackfillJob : pipelineJob,
      { ticketId: run.ticketId, runId: run.id },
      { startAfter: Math.max(0, Math.ceil((next.getTime() - tx.now.getTime()) / 1000)) },
    );
    return 'waiting';
  });
}

async function runPipeline(
  deps: PipelineDeps,
  lane: PipelineLane,
  { runId }: PipelineJobPayload,
  context: JobContext,
): Promise<void> {
  const { runtime, logger, signal } = context;
  const row = await loadRun(runtime.db, runId);
  if (!row || !LIVE_STATUSES.includes(row.status)) {
    logger.info({ runId, status: row?.status }, '流水线：运行记录已结束，不再处理');
    return;
  }
  if (lane === 'backfill' && (await realtimeRunAhead(runtime.db, row, runtime.clock.now()))) {
    // 让出实时（N-C1）：延后 1 分钟重排，不算重试次数
    await transaction(runtime, (tx) =>
      tx.enqueue(
        pipelineBackfillJob,
        { ticketId: row.ticketId, runId },
        { startAfter: BACKFILL_YIELD_SECONDS },
      ),
    );
    logger.info({ runId, ticketId: row.ticketId }, '流水线补跑：同一工单有实时的在跑，让出 1 分钟');
    return;
  }

  // 开始计算：锁工单、先核前提 ① 与「本封之后没有别的来信」，记计算开始时刻与水位
  const started = await transaction(runtime, async (tx) => {
    const lock = { ticketId: row.ticketId, messageId: row.messageId };
    let state = await lockTicketForPipeline(tx, lock);
    // 恢复补跑第一次开始：三个条件仍满足的把工单带回分诊中、去掉「AI 未处理」（E-03）；不满足的由下面的前提 ① 丢弃，标记留着
    if (
      row.trigger === 'recovery_rerun' &&
      row.computeStartedAt === null &&
      state &&
      !state.newerInbound &&
      (await isRecoverable(tx.db, row.ticketId, tx.now))
    ) {
      await applyTransition(tx, row.ticketId, 'recovery_rerun', {
        actor: systemActor,
        cause: { messageId: row.messageId },
      });
      state = await lockTicketForPipeline(tx, lock);
    }
    const premise = failedPremise(state);
    if (premise) {
      const changed = await finishRun(tx, runId, {
        status: 'discarded',
        discardedPremise: premise,
      });
      return { kind: changed ? ('discarded' as const) : ('lost' as const), premise };
    }
    const claimed = await claimRow(
      tx,
      pipelineRun,
      { id: runId, status: row.status, lastActivityAt: row.lastActivityAt },
      {
        status: 'running',
        computeStartedAt: tx.now,
        seenInbound: state!.inbound,
        seenReplied: state!.replied,
        nextAttemptAt: null,
        lastActivityAt: tx.now,
      },
    );
    if (!claimed) return { kind: 'lost' as const, premise: null };
    return {
      kind: 'computing' as const,
      computeStartedAt: tx.now,
      seen: { inbound: state!.inbound, replied: state!.replied },
    };
  });
  if (started.kind !== 'computing') {
    if (started.kind === 'discarded') {
      logger.info(
        { runId, ticketId: row.ticketId, premise: started.premise },
        '流水线：开始计算前核对不过，这次不算（由之后的那一次接着处理）',
      );
      await deps.afterTriage?.(row.messageId, context);
    }
    return;
  }

  const run: PipelineRunView = {
    id: runId,
    ticketId: row.ticketId,
    messageId: row.messageId,
    trigger: row.trigger,
    modelAttempt: row.modelAttempt,
    computeStartedAt: started.computeStartedAt,
  };
  const compute = deps.compute ?? defaultCompute;
  let outcome: PipelineOutcome;
  let degradation: PipelineDegradation | undefined;
  try {
    outcome = await compute({
      run,
      runtime,
      logger,
      signal,
      gateway: new ModelGateway({ runtime, clients: deps.clients, logger }),
      clients: deps.clients,
      async step(name, fn) {
        await touchStep(runtime, runId, name, 'start');
        const value = await fn();
        await touchStep(runtime, runId, name, 'end');
        return value;
      },
    });
  } catch (error) {
    if (error instanceof PipelineRunAbandonedError) {
      logger.warn({ runId, ticketId: row.ticketId }, '流水线：运行记录已被判死，计算停下、不提交');
      return;
    }
    throw error;
  }

  if (outcome.kind === 'model_unavailable') {
    const waited = await waitForModel(
      runtime,
      lane,
      { ...run, firstFailureAt: row.firstFailureAt },
      outcome,
    );
    if (waited === 'lost') return;
    if (waited === 'waiting') {
      logger.warn(
        { runId, ticketId: row.ticketId, attempt: run.modelAttempt, step: outcome.step },
        '流水线：模型主备都不可用，等下次重试（E-03）',
      );
      return;
    }
    // 用尽或 SLA 剩余不足 2 小时：按 AI 未处理转人工（同样经提交段核对三条前提）；计算 ① 的代码风险信号照写
    degradation = unavailableDegradation(run, outcome, runtime.clock.now());
    outcome = {
      kind: 'handoff',
      reason: 'ai_unprocessed',
      risk: outcome.risk,
      analysis: outcome.analysis,
    };
  }

  const committed = await commit(runtime, deps, run, started.seen, outcome, degradation);
  if (committed.kind === 'lost') {
    logger.warn({ runId, ticketId: row.ticketId }, '流水线：提交时运行记录已被判死，不提交');
    return;
  }
  if (committed.kind === 'discarded') {
    logger.info(
      { runId, ticketId: row.ticketId, premise: committed.premise },
      '流水线：提交段核对前提不过，这次结果作废（4.0）',
    );
  } else {
    logger.info(
      {
        runId,
        ticketId: row.ticketId,
        outcome: outcome.kind,
        ...(outcome.kind === 'handoff' ? { reason: outcome.reason } : {}),
      },
      '流水线：已提交',
    );
  }
  await deps.afterTriage?.(row.messageId, context);
}

export function createPipelineHandlers(deps: PipelineDeps): AnyJobHandler[] {
  return [
    handleJob(onInboundReady, async ({ ticketId, messageId }, { runtime, logger }) => {
      const runId = await transaction(runtime, async (tx) => {
        // 译文与摘要（第 6 片）：每封归并进来的来信都排，与分诊无关。计算 ① 不等摘要（首封或还没有摘要时用原文，C-03）
        await enqueueTranslateAndSummarize(tx, { ticketId, messageId });
        return startPipelineRun(tx, { ticketId, messageId, trigger: 'inbound' });
      });
      logger.info({ ticketId, messageId, runId }, '来信已归并：排进流水线');
    }),
    handleJob(pipelineJob, (payload, context) => runPipeline(deps, 'realtime', payload, context)),
    handleJob(pipelineBackfillJob, (payload, context) =>
      runPipeline(deps, 'backfill', payload, context),
    ),
  ];
}
