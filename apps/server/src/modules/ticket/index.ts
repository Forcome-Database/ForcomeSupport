// ticket：归并、工单、消息、客户、状态机、回复识别、SLA（ADR 0005；第一期起）。
// 其他模块只能经本文件调用本模块，不能引用内部文件或读写本模块的表。
export { ticketInboundReadyEvent } from './events';
export { applyFixtureMark } from './fixture-marks';
export { createTicketJobHandlers, onInboundReceived, onOutboundSynced } from './jobs';
export { IllegalTransitionError } from './lifecycle';
export { findTicketReference, ticketNumbersOfMessages, type TicketReference } from './queries';
export { attributeReplyJob } from './replies';
export { clearTickets } from './reset';
export { searchTickets, type TicketSearchGroups } from './search';
export { createTicketRoutes } from './routes';
export {
  applyTransition,
  triageTrigger,
  type TransitionCause,
  type TransitionOptions,
} from './ticket-status';
export { nextTimeLimitAt, scanTimeLimits, ticketTimeLimitsJob } from './time-limits';
