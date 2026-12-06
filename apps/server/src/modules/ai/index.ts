// ai：五步处理、草稿、意图流程、评测（ADR 0005）。
// 其他模块只能经本文件调用本模块，不能引用内部文件或读写本模块的表。
export {
  BACKFILL_YIELD_SECONDS,
  createPipelineHandlers,
  laneOf,
  onInboundReady,
  PIPELINE_CONCURRENCY,
  PIPELINE_STALE_AFTER,
  pipelineBackfillJob,
  pipelineJob,
  PipelineRunAbandonedError,
  skeletonCompute,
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
export { detectLetterLanguage, SUPPORTED_LETTER_LANGUAGES, type LetterLanguage } from './language';
export {
  aiSelfCheckProbe,
  createTriageWatchdogHandlers,
  scanTriage,
  TRIAGE_STUCK_AFTER,
  TRIAGE_WATCHDOG_LIMIT,
  triageWatchdogJob,
  type TriageWatchdogReport,
} from './triage-watchdog';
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
export { promptCatalog } from './prompts';
export { createAiRoutes } from './routes';
