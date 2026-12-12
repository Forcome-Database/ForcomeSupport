// ai：五步处理、草稿、意图流程、评测（ADR 0005）。
// 其他模块只能经本文件调用本模块，不能引用内部文件或读写本模块的表。
export {
  BACKFILL_YIELD_SECONDS,
  commitReplyDrafts,
  createPipelineHandlers,
  laneOf,
  onInboundReady,
  PIPELINE_CONCURRENCY,
  PIPELINE_STALE_AFTER,
  pipelineBackfillJob,
  pipelineJob,
  PipelineRunAbandonedError,
  SLA_HANDOFF_WITHIN,
  startPipelineRun,
  type PipelineCompute,
  type PipelineComputeContext,
  type PipelineDeps,
  type PipelineOutcome,
  type PipelineRunStart,
  type PipelineRunView,
} from './pipeline';
export { reassessSendMode, type SendMode, type SendModeInput } from './send-mode';
export { withShortCircuit } from './short-circuit-step';
export { visibleReply } from './short-circuit';
export { detectLetterLanguage, SUPPORTED_LETTER_LANGUAGES, type LetterLanguage } from './language';
// 代码风险信号（合并期待办 16）：第 15 张（无法处理的内容）、第 18 张（模型信号取并集、③b 冲突）、第 21 张（预先起草）从这里接
export {
  assessRiskSignals,
  DEFAULT_RISK_SIGNAL_CONFIG,
  keywordIntentConflict,
  nextPriority,
  sortRiskHits,
  unionRiskHits,
  type RiskAssessment,
  type RiskInputs,
  type RiskSignalConfigView,
} from './risk-signals';
export { RISK_KEYWORD_LIST_VERSION, RISK_KEYWORDS, scanKeywords } from './risk-keywords';
export {
  INJECTION_NOTICE_AT,
  INJECTION_WINDOW_MS,
  loadRiskInputs,
  RISK_NOTICES,
  withRiskSignals,
} from './risk-step';
export { loadRiskSignalConfig } from './risk-config';
export {
  aiSelfCheckProbe,
  createTriageWatchdogHandlers,
  scanTriage,
  TRIAGE_STUCK_AFTER,
  TRIAGE_WATCHDOG_LIMIT,
  triageWatchdogJob,
  type TriageWatchdogReport,
} from './triage-watchdog';
// 恢复补跑（合并期待办 18）：onModelRecovered 接 createModelJobHandlers 的 onRecovered
export {
  createRecoveryHandlers,
  onModelRecovered,
  RECOVERED_NOTICE,
  recoveryRerunJob,
  rerunRecoverable,
} from './recovery';
// 分诊（合并期待办 18）：③b 的纯函数给上线补跑、回归（第 44 张）用；起草与检查（第 21 张）从 context.ts 加段
export {
  applyLogistics,
  decideTriage,
  needsOrderFacts,
  type TriageCodeSignals,
  type TriageDecision,
  type TriageLetter,
} from './triage-decide';
export { createTriageCompute, triage } from './triage-step';
export type { DraftFetchDeps } from './draft-fetch';
// 起草与检查（合并期待办 21）：草稿的回译任务；草稿的读接口在 routes.ts
export { createDraftJobHandlers, translateDraftJob } from './draft-commit';
export { inboxAi, pipelineBacklog } from './inbox-ai';
export {
  conversationText,
  createModelJobHandlers,
  MODEL_NOTICES,
  onModelAvailabilityChanged,
  onModelDriftDetected,
  summarizeTicketJob,
  SUMMARIZE_DEBOUNCE_SECONDS,
  translateMessageJob,
  type ModelJobDeps,
} from './model-jobs';
export { fakeModelDefaults } from './fake-model';
export {
  draftFaqForTicket,
  FaqDraftFailedError,
  faqProposalJob,
  FaqNotResolvedError,
  proposeFaq,
  submitFaqCandidate,
  withdrawProposals,
  type HeavilyEditedDraft,
} from './knowledge-faq';
export {
  draftCluster,
  GAP_CANDIDATE_SIMILARITY,
  GAP_WEEKLY_NOTICE,
  groupBySimilarity,
  knowledgeDraftJob,
  knowledgeWeeklyJob,
  recordHandoffGap,
  requestClusterDraft,
  runKnowledgeWeek,
} from './knowledge-gaps';
export { createKnowledgeAiHandlers, onTicketStatusChanged } from './knowledge-jobs';
export { personalInfoIn, type KnownPersonalInfo } from './personal-info';
export { promptCatalog } from './prompts';
export { createAiRoutes } from './routes';
// 处理说明（合并期待办 43，P19 K21）：P18 覆盖项的段数；发布事件给第 45、47 张订阅；发布门接口给第 44 张接上真实的门
export { intentFlowPublishedEvent, type IntentFlowPublished } from './events';
export { instructionOverrideCounts } from './instruction-store';
export { createDevInstructionRoutes } from './instruction-routes';
export { instructionSuggestJob } from './instruction-suggestions';
export {
  defaultPublishGate,
  FakePublishGate,
  UNAVAILABLE_PUBLISH_GATE,
  type PublishGate,
  type PublishGateInput,
} from './publish-gate';
