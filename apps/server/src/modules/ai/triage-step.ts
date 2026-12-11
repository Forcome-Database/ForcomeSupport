import type { AnalysisBasis } from '@forcome/contracts';
import { findOrderStore } from '../channel';
import { SYSTEM_STORE_SCOPE } from '../core';
import { getOrderFacts } from '../order';
import type { LetterAnalysisInput } from '../ticket';
import { contextValues, loadLetterContext, type LetterContext } from './context';
import { detectLetterLanguage } from './language';
import { promptFrom, throwIfAborted } from './model-jobs';
import type { PipelineComputeContext, PipelineOutcome } from './pipeline';
import { triagePromptV1, triageSchemaV1 } from './prompts/triage';
import type { RiskAssessment } from './risk-signals';
import {
  applyLogistics,
  decideTriage,
  needsOrderFacts,
  triageNote,
  type LogisticsFacts,
  type TriageDecision,
} from './triage-decide';

/*
 * ③ 分诊接进流水线（规格 4.1 ③a ③b 与取数里的物流一段；合并期待办 18）：备好上下文 → 经网关调 triage → ③b 代码判定（triage-decide.ts
 * 的纯函数）→ 主意图与物流有关时取订单事实（asOf = 来信到达时刻）再判一次物流改判 → 结果交提交段（来信的分析、风险信号、转人工原因）。
 * 只读，不写库。
 * - 主备都不可用（含校验重试后仍不合格）：返回 model_unavailable，按 E-03 等下次重试；代码风险信号已命中的由 withRiskSignals 改成
 *   立即转人工（关键词拦截不等模型）。worker 停止的中止抛错，交给 pg-boss 重试。
 * - N-C4 过渡：没有别的转人工原因的，一律按 triage_result 转人工，说明写分诊结果；第 21 张接上起草后改走草稿与发送方式判定。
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
): Promise<LogisticsFacts | null> {
  const { runtime, clients } = context;
  if (!letter.orderNumber) return null;
  const store = await findOrderStore(runtime.db, SYSTEM_STORE_SCOPE, letter.store.id);
  if (!store) return null;
  const result = await getOrderFacts(
    { db: runtime.db, clients, now: runtime.clock.now() },
    { store, ref: { name: letter.orderNumber } },
    { asOf: letter.letter.receivedAt },
  );
  return result.status === 'ok' ? result.facts : null;
}

/** ③a ③b：分诊一封来信。risk 为 ② 的代码风险信号 */
export async function triage(
  context: PipelineComputeContext,
  risk: RiskAssessment,
): Promise<PipelineOutcome> {
  const { run, runtime, gateway, signal } = context;
  const letter = await context.step('triage_context', () => loadLetterContext(runtime.db, run));
  if (!letter) throw new Error(`来信 ${run.messageId} 或工单 ${run.ticketId} 不在，分诊不了`);

  const outcome = await context.step('triage', () =>
    gateway.callModel('triage', {
      attempt: run.modelAttempt,
      signal,
      context: { ticketId: run.ticketId, messageId: run.messageId, pipelineRunId: run.id },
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
  if (needsOrderFacts(decision)) {
    const facts = await context.step('order_facts', () => orderFactsOf(context, letter));
    if (facts) basis.push('order');
    decision = applyLogistics(decision, facts);
  }
  return {
    kind: 'handoff',
    reason: decision.handoff?.reason ?? 'triage_result',
    note: decision.handoff ? decision.handoff.note : triageNote(decision),
    risk: decision.risk,
    analysis: {
      letter: analysisOf(decision, basis),
      callIds: outcome.callIds,
      overridden: decision.overrides.length > 0,
    },
  };
}
