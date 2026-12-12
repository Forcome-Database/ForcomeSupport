// channel：店铺与邮箱；接入与规范化：收取、去重、店铺与来源识别、订单号抽取（ADR 0005；第一期起）。
// 其他模块只能经本文件调用本模块，不能引用内部文件或读写本模块的表。
export {
  latestSentReplyBefore,
  sentBodiesOfDrafts,
  sentReplyInfo,
  type SentReply as SentSystemReply,
  type SentReplyInfo,
} from './reply-records';
export { createDevAcceptanceRoutes, reportAcceptanceJob, riskSampleJob } from './dev-acceptance';
export { createDevFakeMailRoutes, devFakeMailJob } from './dev-fake-mail';
export { channelSenderRulesFixtureStep, channelStoresFixtureStep } from './fixtures';
export {
  inboundReceivedEvent,
  mailboxSyncedEvent,
  outboundFailedEvent,
  outboundHeldEvent,
  outboundHeldReasons,
  outboundSentEvent,
  outboundSyncedEvent,
  outboundUnknownEvent,
  type OutboundFailureCause,
  type OutboundHeldReason,
} from './events';
export { gmailPollJob, gmailRenewWatchJob, gmailSyncJob } from './gmail-sync';
export { imapPollJob, imapSyncJob } from './imap-sync';
export {
  createChannelFeeds,
  createChannelJobHandlers,
  placeUnassignedJob,
  storeChangedJob,
} from './jobs';
export {
  findInboundMessage,
  findOutboundMessage,
  inboundIdsFromSender,
  listMergeableInboundIds,
  listMessageSummaries,
  listReceivedMail,
  listReplyTargets,
  systemSentMessageIds,
  type InboundMessage,
  type MessageSummary,
  type OutboundMessage,
  type ReceivedMail,
  type ReplyTarget,
} from './messages';
export {
  assetUseCounts,
  confirmOutboundSent,
  CrossStoreReplyError,
  OutboundStateError,
  ReplyContentError,
  ReplyTargetError,
  resendOutbound,
  retryOutboundNow,
  SEND_RETRY_DELAYS,
  SENT_CHECK_AFTER,
  SENT_CHECK_GIVE_UP,
  sendReply,
  type SendReplyInput,
  type SentReply,
} from './outbound';
export {
  MANUAL_SYNC_WAIT,
  mailSeenBefore,
  requestMailboxSync,
  UNSYNCED_DEFER,
  UNSYNCED_LIMIT,
  type ManualSyncWait,
  type NewInbound,
  type OutboundGate,
} from './outbound-gate';
export { flushOutboxJob, sendOutboundJob } from './outbound-jobs';
export {
  ACCEPTED_STALE,
  OUTBOUND_STALE,
  outboundWatchdogJob,
  watchOutbounds,
} from './outbound-watchdog';
export {
  failureRemedy,
  latestOutboundDetailOf,
  latestOutboundOf,
  listOutboundOutcomes,
  outboundDetail,
  outboundDetails,
  outboundState,
  sendFailureReason,
  type OutboundDetail,
  type OutboundOutcome,
  type OutboundState,
} from './outbound-status';
export { ticketsWithLiveAutoSend } from './reply-facts';
export {
  listAttachmentsOfMessages,
  listMessageAttachments,
  openMessageAttachment,
  type MessageAttachmentEntry,
  type MessageAttachmentInfo,
  type OpenedAttachment,
} from './attachments';
export { archiveMessage as archiveInboundMail } from './archive';
export {
  listArchivedMail,
  restoreArchived,
  restoreArchivedOutcomeSchema,
  type RestoreArchivedOutcome,
} from './archived-mail';
export { type MailAddress, type Recognition, type SenderRule } from './recognition';
export { mailboxHealths, mailSyncedThrough, type MailboxHealth } from './mailbox-health';
export { channelSelfCheckProbe } from './self-check';
export {
  mailCutoverStatus,
  readMailCutover,
  type MailCutover,
  type MailCutoverStatus,
} from './mail-cutover';
export {
  beginCutover,
  completeCutover,
  listReplayMail,
  markReplayed,
  nextReplayItems,
  replayMail,
  replayProgress,
  ReplaySessions,
  watchedMailboxes,
  watchMailboxes,
  type ReplayItem,
  type WatchedMailbox,
} from './mail-replay';
export { type MailOutcome } from './gmail-sync';
export { clearInboundMail } from './reset';
export { createChannelRoutes, type StoreOverridesSource } from './routes';
export { assignStore, listUnassignedMail, placeMatchingMail } from './unassigned';
export { producerPatterns, registerSenderRule } from './sender-rules';
export {
  findOrderStore,
  findActionStore,
  listOrderStores,
  listScopeStores,
  listStoreChoices,
  listStoreOptions,
  mailProvidersByAddress,
  replyStoreOf,
  storeAccessTarget,
  storeNamesById,
} from './stores';
