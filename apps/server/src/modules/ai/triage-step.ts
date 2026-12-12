import type { AnalysisBasis } from '@forcome/contracts';
import { findOrderStore } from '../channel';
import { SYSTEM_STORE_SCOPE } from '../core';
import { getOrderFacts, type OrderFacts } from '../order';
import type { LetterAnalysisInput } from '../ticket';
import { contextValues, loadLetterContext, type LetterContext } from './context';
import { checkFailedNote, type ComputedDrafts } from './draft-compute';
import { referenceDraftWanted } from './draft-decide';
import type { DraftFetchDeps } from './draft-fetch';
import { draftSourceOf, draftStep } from './draft-step';
import { detectLetterLanguage } from './language';
import { promptFrom, throwIfAborted } from './model-jobs';
import type { PipelineComputeContext, PipelineOutcome } from './pipeline';
import { triagePromptV1, triageSchemaV1 } from './prompts/triage';
import { loadRiskSignalConfig } from './risk-config';
import type { RiskedCompute } from './risk-step';
import type { RiskAssessment } from './risk-signals';
import {
  applyLogistics,
  decideTriage,
  needsOrderFacts,
  type TriageDecision,
} from './triage-decide';

/*
 * ③ 分诊与起草接进流水线（规格 4.1 ③a ③b 与取数里的物流一段，合并期待办 18；③c–⑤ 起草与检查，合并期待办 21）：备好上下文 → 经网关调
 * triage → ③b 代码判定（triage-decide.ts 的纯函数）→ 主意图与物流有关时取订单事实（asOf = 来信到达时刻）再判一次物流改判 →
 * - 分诊判出转人工（风险信号、无法识别意图、意图规则）：照转人工；风险信号里有四类之一且 K15 开着「命中后预先起草」的，另起草一版
 *   参考草稿（来源 risk_ticket，永不自动发送，R-RS），随转人工一起提交；参考草稿起不出来（模型不可用）照样转人工、不等；
 * - 其余起草（draft-step.ts：取数 → 计算 ② →（补查）→ 计算 ②）：发送方式五条判出第 2 条的改为转人工 check_failed，其余交提交段写草稿；
 *   起草时模型主备都不可用返回 model_unavailable（按 E-03 等重试，分析结果照带）。
 * 计算段只读、不写库。worker 停止的中止抛错，交给 pg-boss 重试。
 */

/** 分诊结果写成来信的分析（提交段 ticket.recordAnalysis 写） */
export function analysisOf(
  decision: TriageDecision,
  basis: readonly AnalysisBasis[],
): LetterAnalysisInput {
  return {
    intent: decision.intent,
    secondaryIntent: decision.secondaryIntent,
    sentiment: decision.sentiment,
    language: decision.language,
    urgency: decision.urgency,
    dueDate: decision.dueDate,
    certain: decision.certain,
    detail: {
      intentExcerpt: decision.intentExcerpt,
      secondaryExcerpt: decision.secondaryExcerpt,
      dueExcerpt: decision.dueExcerpt,
      basis,
      missingFacts: decision.missingFacts,
      customerMaterials: decision.customerMaterials,
      reason: decision.reason,
      consistency: decision.consistency,
      conflict: decision.conflict,
      overrides: decision.overrides,
      incomplete: decision.incomplete,
    },
  };
}

/** 取订单事实（asOf = 来信到达时刻，补跑隔了多久都按那时判）；没有关联订单或截不出为 null */
async function orderFactsOf(
  context: PipelineComputeContext,
  letter: LetterContext,
  deps: DraftFetchDeps,
): Promise<OrderFacts | null> {
  const { runtime, clients } = context;
  if (!letter.orderNumber) return null;
  const store = await findOrderStore(runtime.db, SYSTEM_STORE_SCOPE, letter.store.id);
  if (!store) return null;
  const result = await (deps.orderFacts ?? getOrderFacts)(
    { db: runtime.db, clients, now: runtime.clock.now() },
    { store, ref: { name: letter.orderNumber } },
    { asOf: letter.letter.receivedAt },
  );
  return result.status === 'ok' ? result.facts : null;
}

/** 风险工单的参考草稿（见文件头）：不要或起不出来为 null */
async function referenceDraft(
  context: PipelineComputeContext,
  input: {
    readonly letter: LetterContext;
    readonly decision: TriageDecision;
    readonly prefetched: OrderFacts | null;
  },
  deps: DraftFetchDeps,
): Promise<ComputedDrafts | null> {
  const config = await loadRiskSignalConfig(context.runtime.db);
  if (!referenceDraftWanted(input.decision.risk.hits, config.predraft)) return null;
  const result = await draftStep(
    context,
    { ...input, risk: input.decision.risk, kind: 'reference', source: 'risk_ticket' },
    deps,
  );
  if (result.kind !== 'drafts') {
    context.logger.warn(
      { runId: context.run.id, step: result.step },
      '风险工单的参考草稿没有起出来（模型不可用）：照样转人工',
    );
    return null;
  }
  return result.drafts;
}

/** ③ 分诊与起草；deps 换掉取订单事实的那一下（测试核对「别的客户的订单号不查」） */
export function createTriageCompute(deps: DraftFetchDeps = {}): RiskedCompute {
  return (context, risk) => triageAndDraft(context, risk, deps);
}

/** 不注入时用的 */
export const triage: RiskedCompute = createTriageCompute();

async function triageAndDraft(
  context: PipelineComputeContext,
  risk: RiskAssessment,
  deps: DraftFetchDeps,
): Promise<PipelineOutcome> {
  const { run, runtime, gateway, signal } = context;
  // 处理说明取这次计算开始时生效的版本（运行记录的计算开始时刻），同一次运行的分诊、起草、检查、改写共用
  const letter = await context.step('triage_context', () =>
    loadLetterContext(runtime.db, run, run.computeStartedAt),
  );
  if (!letter) throw new Error(`来信 ${run.messageId} 或工单 ${run.ticketId} 不在，分诊不了`);

  const outcome = await context.step('triage', () =>
    gateway.callModel('triage', {
      attempt: run.modelAttempt,
      signal,
      context: {
        ticketId: run.ticketId,
        messageId: run.messageId,
        pipelineRunId: run.id,
        manifest: { instructions: letter.instructions.triageManifest },
      },
      prompt: (versions) =>
        promptFrom([triagePromptV1], [triageSchemaV1], 'triage', versions, (tool) => ({
          tool,
          ...contextValues(letter, runtime.clock.now()),
        })),
    }),
  );
  throwIfAborted(outcome);
  if (!outcome.ok) {
    return {
      kind: 'model_unavailable',
      step: 'triage',
      message: outcome.message,
      retryAfterMs: outcome.retryAfterMs,
      tried: outcome.tried,
    };
  }

  let decision = decideTriage(
    outcome.output,
    { ...letter.letter, timeZone: letter.timeZone },
    { risk, language: detectLetterLanguage(letter.letter.body) },
  );
  const basis: AnalysisBasis[] = ['letter'];
  let prefetched: OrderFacts | null = null;
  if (needsOrderFacts(decision)) {
    prefetched = await context.step('order_facts', () => orderFactsOf(context, letter, deps));
    if (prefetched) basis.push('order');
    decision = applyLogistics(decision, prefetched);
  }
  const shared = {
    risk: decision.risk,
    analysis: {
      letter: analysisOf(decision, basis),
      callIds: outcome.callIds,
      overridden: decision.overrides.length > 0,
    },
  };

  if (decision.handoff) {
    const reference =
      decision.handoff.reason === 'risk_signal'
        ? await referenceDraft(context, { letter, decision, prefetched }, deps)
        : null;
    return {
      kind: 'handoff',
      reason: decision.handoff.reason,
      note: decision.handoff.note,
      ...shared,
      ...(reference ? { reference } : {}),
    };
  }

  const drafted = await draftStep(
    context,
    { letter, decision, risk, prefetched, kind: 'pipeline', source: draftSourceOf(run.trigger) },
    deps,
  );
  if (drafted.kind === 'unavailable') {
    return {
      kind: 'model_unavailable',
      step: drafted.step,
      message: drafted.message,
      retryAfterMs: drafted.retryAfterMs,
      tried: drafted.tried,
      ...shared,
    };
  }
  const { drafts } = drafted;
  // 5.2 第 2 条：改写一次后仍有未通过项、置信度低于 50% → 转人工（检查不通过且置信度极低；知识缺口由转人工的订阅记）
  if (drafts.sendDecision.mode === 'handoff') {
    return {
      kind: 'handoff',
      reason: 'check_failed',
      note: checkFailedNote(drafts.sendDecision.failedItems),
      ...shared,
      checkFailed: drafts,
    };
  }
  return {
    kind: 'reply',
    flow: decision.intent!,
    sendMode: drafts.sendDecision.mode === 'auto_send' ? 'auto_send' : 'pending_review',
    data: {},
    drafts,
    ...shared,
  };
}
