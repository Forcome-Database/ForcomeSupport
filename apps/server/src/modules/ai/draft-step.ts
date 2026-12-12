import type { DraftSource } from '@forcome/contracts';
import type { OrderFacts } from '../order';
import type { LetterContext } from './context';
import { computeDrafts, DRAFT_SOFT_CAP_MS, type DraftComputeResult } from './draft-compute';
import { fetchDraftSnapshot, fetchSupplement, type DraftFetchDeps } from './draft-fetch';
import type { PipelineComputeContext, PipelineRunView } from './pipeline';
import type { RiskAssessment } from './risk-signals';
import type { TriageDecision } from './triage-decide';

/*
 * 起草一封来信（规格 4.0 N-S5「计算分三段交替」、4.1 ③c–⑤；合并期待办 21）：取数 → 计算 ② →（要补查时）取数 → 再调一次计算 ②。
 * 取数只读（draft-fetch.ts），计算 ② 只算（draft-compute.ts）；补查每封最多一次，只查 ③e 新列出的项。软上限 5 分钟从这次计算开始算。
 */

export interface DraftStepInput {
  readonly letter: LetterContext;
  readonly decision: TriageDecision;
  readonly risk: RiskAssessment;
  /** 分诊判物流时已取的关联订单的事实 */
  readonly prefetched: OrderFacts | null;
  readonly kind: 'pipeline' | 'reference';
  readonly source: DraftSource;
}

/** 草稿的来源按触发原因（恢复补跑、上线补跑各记各的，规格 4.1） */
export function draftSourceOf(trigger: PipelineRunView['trigger']): DraftSource {
  if (trigger === 'recovery_rerun') return 'recovery_rerun';
  if (trigger === 'launch_rerun') return 'launch_rerun';
  return 'pipeline';
}

export async function draftStep(
  context: PipelineComputeContext,
  input: DraftStepInput,
  deps: DraftFetchDeps = {},
): Promise<Exclude<DraftComputeResult, { kind: 'supplement' }>> {
  const snapshot = await context.step(
    input.kind === 'reference' ? 'reference_fetch' : 'draft_fetch',
    () => fetchDraftSnapshot(context, input, deps),
  );
  const base = {
    letter: input.letter,
    decision: input.decision,
    snapshot,
    kind: input.kind,
    source: input.source,
    deadline: new Date(context.run.computeStartedAt.getTime() + DRAFT_SOFT_CAP_MS),
    supplemented: false,
  };
  const first = await computeDrafts(context, base);
  if (first.kind !== 'supplement') return first;
  const extra = await context.step('draft_supplement', () =>
    fetchSupplement(context, input, snapshot, first.items, deps),
  );
  const second = await computeDrafts(context, {
    ...base,
    snapshot: extra.snapshot,
    supplemented: true,
    ...(extra.obtained ? { priorCallIds: first.first.callIds } : { reuse: first.first }),
  });
  if (second.kind === 'supplement') throw new Error('补查之后不会再要补查（每封最多一次）');
  return second;
}
