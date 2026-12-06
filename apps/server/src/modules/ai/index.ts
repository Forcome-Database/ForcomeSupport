// ai：五步处理、草稿、意图流程、评测（ADR 0005）。
// 其他模块只能经本文件调用本模块，不能引用内部文件或读写本模块的表。
export { createPipelineStubHandlers, onInboundReady } from './pipeline-stub';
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
