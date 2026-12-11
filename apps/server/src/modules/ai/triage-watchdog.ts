import { businessDateTime } from '@forcome/calendar';
import { and, asc, desc, eq, gte, inArray, not, sql } from 'drizzle-orm';
import {
  claimEach,
  claimRow,
  defineScan,
  handleJob,
  staleCondition,
  SYSTEM_STORE_SCOPE,
  systemActor,
  toMilliseconds,
  transaction,
  type AlertFinding,
  type AnyJobHandler,
  type Duration,
  type Logger,
  type Runtime,
  type SelfCheckProbe,
  type Tx,
} from '../core';
import { ticketsWithLiveAutoSend } from '../channel';
import {
  applyTransition,
  listInTriageSince,
  lockTicketForPipeline,
  ticketNumbersOfMessages,
  type TriageTicket,
} from '../ticket';
import { PIPELINE_STALE_AFTER, SLA_HANDOFF_WITHIN, startPipelineRun } from './pipeline';
import { rerunRecoverable } from './recovery';
import { pipelineRun, type PipelineDegradation, type PipelineRunStatus } from './schema';

/*
 * 分诊中的兜底 ai.triage_watchdog（规格 4.0「兜底」、1.4、1.8；合并期待办 13 做 ① ②，③ 随第 18 张）。每 5 分钟：
 * 0. 判死（只看运行记录自己，S-1、S-7）：running 最近一次活动超过 15 分钟、waiting_model 过了下次重试时刻 2 分钟 → degraded
 *    （条件更新抢占，带读到的值）。判死的不再算「还在处理」。
 * ③ 模型可用时，「转人工 · AI 未处理」里满足恢复补跑三个条件、还没补跑过的来信排进补跑队列（recovery.ts）：恢复事件丢了也补得上。
 *    排在 ① ② 之前，这一轮刚转人工的留到下一轮。
 * 然后经 ticket.listInTriageSince 取分诊中满 15 分钟、或 SLA 剩余不足 2 小时的工单，逐张一个事务、先锁工单再判：
 * ② 分诊中、SLA 剩余不足 2 小时（工单里未回复的应回复来信中最早的截止，收件箱 R-SL-04 同一口径，D-06）、这封来信还没有草稿也没有
 *    排队中的自动发送 → 直接转人工 ai_unprocessed，不等满 15 分钟（6.1「SLA 剩余不足 2 小时仍未生成」由扫描保证）。分诊中有草稿只会是
 *    自动发送排队中（判为待审草稿的已离开分诊中），所以「没有草稿也没有排队中的自动发送」按「没有排队中或发送中的自动发送」判。
 *    正在算的不抢（第 12 片落地修订，协调者 2026-12-11 定）：有 running 且最近一次活动在 15 分钟内（与 ① 判活同一口径）的运行记录时
 *    不转，等它几分钟内自己提交——否则 ② 恰好在流水线算的那几秒里跑，工单先转人工，提交时按 not_in_triage 整次作废，连代码风险信号
 *    与优先级都没写上，结果取决于时机。模型失败时流水线自己按 SLA 不足 2 小时转人工；真卡住的 15 分钟后判死，判死在同一轮 ② 之前，
 *    照转（最坏晚约 20 分钟，在 2 小时的余量内）。waiting_model 的照旧直接转（模型几时好不知道）。恢复补跑的运行记录同样适用。
 * ① 分诊中满 15 分钟、没有未判死的运行记录、也没有排队中或发送中的自动发送（发信 E-04 重试期间同样不补排，S-2）：
 *    本封（按归入顺序最后一封来信）还没补排过 → 补排一次（stuck_retrigger，进实时队列），写工单日志并告警运维（自检项 aiSelfCheckProbe）；
 *    补排过、补排满 15 分钟仍在分诊中 → 转人工 ai_unprocessed（「AI 未处理」），由负责人或团队处理。
 * 「工单日志」现在是 worker 的结构化日志（带工单号）；P05 时间线里的系统操作记录随后续待办。
 */

export const triageWatchdogJob = defineScan('ai.triage_watchdog', '*/5 * * * *');

/** 一轮最多处理这么多条（1.4 扫描的批量） */
export const TRIAGE_WATCHDOG_LIMIT = 200;

/** 分诊中满这么久没人接 → 补排；补排之后再满这么久 → 转人工（1.8） */
export const TRIAGE_STUCK_AFTER: Duration = { minutes: 15 };

/** 兜底补排后告警运维的时长：补排起 30 分钟内（覆盖「再满 15 分钟转人工」），之后自动恢复 */
export const STUCK_ALERT_WINDOW: Duration = { minutes: 30 };

const LIVE_STATUSES: readonly PipelineRunStatus[] = ['running', 'waiting_model'];

export interface TriageWatchdogReport {
  /** 判死置 degraded 的运行记录 */
  readonly degraded: number;
  /** 恢复补跑的来信（③） */
  readonly rerun: number;
  /** 兜底补排的来信 */
  readonly retriggered: number;
  /** 转人工 ai_unprocessed 的工单（① 补排后仍卡住、② SLA 将到） */
  readonly handedOff: number;
}

function before(at: Date, duration: Duration): Date {
  return new Date(at.getTime() - toMilliseconds(duration));
}

function after(at: Date, duration: Duration): Date {
  return new Date(at.getTime() + toMilliseconds(duration));
}

const livenessColumns = {
  nextAttemptAt: pipelineRun.nextAttemptAt,
  lastActivityAt: pipelineRun.lastActivityAt,
};

/** 0. 判死：置 degraded（见文件头） */
async function degradeStaleRuns(runtime: Runtime, now: Date): Promise<number> {
  const stale = await runtime.db
    .select({
      id: pipelineRun.id,
      status: pipelineRun.status,
      lastActivityAt: pipelineRun.lastActivityAt,
      nextAttemptAt: pipelineRun.nextAttemptAt,
    })
    .from(pipelineRun)
    .where(
      and(
        inArray(pipelineRun.status, [...LIVE_STATUSES]),
        staleCondition(livenessColumns, PIPELINE_STALE_AFTER, now),
      ),
    )
    .orderBy(asc(pipelineRun.lastActivityAt))
    .limit(TRIAGE_WATCHDOG_LIMIT);
  const report = await claimEach(
    runtime,
    stale,
    (tx, run) => {
      const degradation: PipelineDegradation = {
        step: 'watchdog',
        reason:
          run.status === 'running'
            ? 'stale：running 15 分钟没有活动'
            : 'stale：waiting_model 过了下次重试时刻 2 分钟',
        at: tx.now.toISOString(),
      };
      return claimRow(tx, pipelineRun, run, {
        status: 'degraded',
        finishedAt: tx.now,
        degradation: sql`${pipelineRun.degradation} || ${JSON.stringify([degradation])}::jsonb`,
      });
    },
    () => Promise.resolve(),
  );
  return report.claimed;
}

type TicketAction = 'none' | 'retriggered' | 'stuck_handoff' | 'sla_handoff';

/** ① ②：一张分诊中的工单（在它自己的事务里，先锁工单） */
async function watchTicket(
  tx: Tx,
  candidate: TriageTicket,
  messageId: string,
): Promise<TicketAction> {
  const state = await lockTicketForPipeline(tx, { ticketId: candidate.ticketId, messageId });
  if (state?.status !== 'triage') return 'none';
  const autoSend = (await ticketsWithLiveAutoSend(tx.db, [candidate.ticketId])).has(
    candidate.ticketId,
  );
  const handOff = () =>
    applyTransition(tx, candidate.ticketId, 'ai_unprocessed', {
      actor: systemActor,
      cause: { messageId },
    });

  const [live] = await tx.db
    .select({ status: pipelineRun.status })
    .from(pipelineRun)
    .where(
      and(
        eq(pipelineRun.ticketId, candidate.ticketId),
        inArray(pipelineRun.status, [...LIVE_STATUSES]),
        not(staleCondition(livenessColumns, PIPELINE_STALE_AFTER, tx.now)),
      ),
    )
    .limit(1);

  // ② SLA 剩余不足 2 小时，还没有草稿、也没有排队中的自动发送；正在算的（running 且没判死）不抢
  if (
    candidate.slaDueAt !== null &&
    candidate.slaDueAt <= after(tx.now, SLA_HANDOFF_WITHIN) &&
    !autoSend &&
    live?.status !== 'running'
  ) {
    await handOff();
    return 'sla_handoff';
  }

  // ① 分诊中满 15 分钟，没有未判死的运行记录、没有排队中或发送中的自动发送
  if (candidate.enteredAt > before(tx.now, TRIAGE_STUCK_AFTER) || autoSend || live) return 'none';
  const [retrigger] = await tx.db
    .select({ createdAt: pipelineRun.createdAt })
    .from(pipelineRun)
    .where(and(eq(pipelineRun.messageId, messageId), eq(pipelineRun.trigger, 'stuck_retrigger')))
    .orderBy(desc(pipelineRun.createdAt))
    .limit(1);
  if (!retrigger) {
    await startPipelineRun(tx, {
      ticketId: candidate.ticketId,
      messageId,
      trigger: 'stuck_retrigger',
    });
    return 'retriggered';
  }
  if (retrigger.createdAt <= before(tx.now, TRIAGE_STUCK_AFTER)) {
    await handOff();
    return 'stuck_handoff';
  }
  return 'none';
}

/** 一轮兜底扫描（见文件头）；测试与处理者共用 */
export async function scanTriage(runtime: Runtime, logger: Logger): Promise<TriageWatchdogReport> {
  const now = runtime.clock.now();
  const degraded = await degradeStaleRuns(runtime, now);
  const rerun = await rerunRecoverable(runtime);
  const tickets = await listInTriageSince(runtime.db, {
    enteredBy: before(now, TRIAGE_STUCK_AFTER),
    slaDueBy: after(now, SLA_HANDOFF_WITHIN),
    limit: TRIAGE_WATCHDOG_LIMIT,
  });
  let retriggered = 0;
  let handedOff = 0;
  const errors: unknown[] = [];
  for (const candidate of tickets) {
    const messageId = candidate.latestInboundId;
    if (!messageId) continue;
    try {
      const action = await transaction(runtime, (tx) => watchTicket(tx, candidate, messageId));
      if (action === 'none') continue;
      const log = { ticket: candidate.number, ticketId: candidate.ticketId, messageId };
      if (action === 'retriggered') {
        retriggered += 1;
        logger.warn(log, '分诊中满 15 分钟没有出结果：兜底补排一次（stuck_retrigger），已告警运维');
      } else {
        handedOff += 1;
        logger.warn(
          { ...log, slaDueAt: candidate.slaDueAt?.toISOString() },
          action === 'sla_handoff'
            ? 'SLA 剩余不足 2 小时仍未生成：转人工「AI 未处理」'
            : '兜底补排后仍卡在分诊中：转人工「AI 未处理」',
        );
      }
    } catch (error) {
      logger.error(
        { err: error, ticketId: candidate.ticketId },
        '分诊中兜底：这张工单出错，下一轮再扫',
      );
      errors.push(error);
    }
  }
  if (errors.length > 0) {
    throw new AggregateError(errors, `分诊中兜底出错 ${errors.length} 张`);
  }
  return { degraded, rerun, retriggered, handedOff };
}

export function createTriageWatchdogHandlers(): AnyJobHandler[] {
  return [
    handleJob(triageWatchdogJob, async (_payload, { runtime, logger }) => {
      const report = await scanTriage(runtime, logger);
      if (report.degraded + report.rerun + report.retriggered + report.handedOff > 0) {
        logger.info(report, '分诊中兜底扫描');
      }
    }),
  ];
}

/**
 * worker 自检的 AI 流水线一项（告警运维，规格 4.0「写工单日志并告警运维」）：最近 30 分钟里兜底补排过的来信，每张工单一项；
 * 补排满 30 分钟后自动恢复（那时已转人工或已出结果）
 */
export const aiSelfCheckProbe: SelfCheckProbe = {
  name: 'AI 流水线',
  async check({ db, now }) {
    const rows = await db
      .select({
        ticketId: pipelineRun.ticketId,
        messageId: pipelineRun.messageId,
        createdAt: pipelineRun.createdAt,
      })
      .from(pipelineRun)
      .where(
        and(
          eq(pipelineRun.trigger, 'stuck_retrigger'),
          gte(pipelineRun.createdAt, before(now, STUCK_ALERT_WINDOW)),
        ),
      )
      .orderBy(asc(pipelineRun.createdAt));
    const numbers = await ticketNumbersOfMessages(
      db,
      SYSTEM_STORE_SCOPE,
      rows.map((row) => row.messageId),
    );
    const findings = new Map<string, AlertFinding>();
    for (const row of rows) {
      const number = numbers.get(row.messageId) ?? row.ticketId;
      findings.set(row.ticketId, {
        key: `pipeline_stuck:${row.ticketId}`,
        subject: `工单 ${number}`,
        problem: `分诊中满 15 分钟没有出结果，${businessDateTime(row.createdAt).slice(11, 16)} 已兜底补排一次；再卡住将转人工「AI 未处理」`,
      });
    }
    return [...findings.values()];
  },
};
