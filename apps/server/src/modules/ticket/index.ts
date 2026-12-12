// ticket：归并、工单、消息、客户、状态机、回复识别、SLA（ADR 0005；第一期起）。
// 其他模块只能经本文件调用本模块，不能引用内部文件或读写本模块的表。
export {
  ticketInboundReadyEvent,
  ticketNoReplyMarkedEvent,
  ticketReplySentEvent,
  ticketStatusChangedEvent,
} from './events';
export {
  changeIntent,
  ChangeIntentRefusedError,
  earliestLetterAt,
  letterAnalysisOf,
  recordAnalysis,
  triageFactsOf,
  type LetterAnalysisInput,
  type TicketTriageFacts,
} from './analysis';
export { isRecoverable, listRecoverableTickets, type RecoverableTicket } from './ai-recovery';
export {
  conversationForAi,
  intentCorrectionsBetween,
  messageForAi,
  recordSummary,
  recordTranslation,
  recordTranslationFailed,
  type AiMessage,
  type IntentCorrection,
} from './ai-records';
export {
  EditLockRefusedError,
  hasActiveEditLock,
  touchEditLock,
  releaseEditLock,
} from './edit-lock';
export { applyFixtureMark } from './fixture-marks';
export {
  createTicketJobHandlers,
  onInboundReceived,
  onOutboundSynced,
  onTrackingUpdated,
} from './jobs';
export { IllegalTransitionError } from './lifecycle';
export {
  confirmSentReply,
  myOutbounds,
  onOutboundFailed,
  onOutboundHeld,
  onOutboundSent,
  onOutboundUnknown,
  outboundFailureNotices,
  outboundOutcomeNotices,
  resendReply,
  retryReplyNow,
  sendReply,
  ticketOutboundGate,
  type TicketReplyInput,
} from './outbound-replies';
export {
  listInTriageSince,
  lockTicketForPipeline,
  pendingSlaDueAt,
  type PipelineTicketState,
  type TriageTicket,
} from './pipeline-facts';
export {
  claimTicket,
  OwnerChangeRefusedError,
  reassignTicket,
  undoOwnerChange,
  type OwnerTarget,
} from './owners';
export {
  findTicketReference,
  ticketBriefs,
  ticketNumbersOfMessages,
  type TicketReference,
} from './queries';
export {
  ticketForKnowledge,
  type KnowledgeTicket,
  type KnowledgeTicketMessage,
} from './knowledge-source';
export { excludeFromRepeatContact, getRepeatContactCount } from './repeat-contact';
export { hasOtherUnrepliedInbound, recordLetterSignals, resolveThanks } from './short-circuit';
export { findReplyTicket, type ReplyLetter, type ReplyTicket } from './reply-composer';
export { markResolved, MarkResolvedRefusedError, undoMarkResolved } from './resolve';
export {
  addSystemTag,
  countInjectionHits,
  recordRiskAnalysis,
  removeSafetyTag,
  riskFactsOf,
  SafetyTagNotFoundError,
  sendGuardFactsOf,
  systemTagsOf,
  type SendGuardFacts,
  type TicketRiskFacts,
} from './risk';
export { attributeReplyJob } from './replies';
export { clearTickets } from './reset';
export { searchTickets, type TicketSearchGroups } from './search';
export { countInboxNeedsAction } from './inbox';
export { createTicketRoutes } from './routes';
export type { InboxAi } from './inbox';
export {
  templateOverrideCounts,
  templatesForTicket,
  ticketTemplatesFixtureStep,
} from './templates';
export {
  applyTransition,
  publishStatusChanged,
  reopenedFromClosedBy,
  type TransitionCause,
  type TransitionedTicket,
  type TransitionOptions,
} from './ticket-status';
export { nextTimeLimitAt, scanTimeLimits, SETTLE_LIMIT, ticketTimeLimitsJob } from './time-limits';
