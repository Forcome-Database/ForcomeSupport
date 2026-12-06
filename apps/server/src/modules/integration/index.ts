// integration：全部外部适配器与客户端、调用记录；只能依赖 core（ADR 0005；第一期起）。
// 其他模块只能经本文件调用本模块，不能引用内部文件或读写本模块的表。
export {
  actionSettledEvent,
  ACCEPTED_RESUME_AFTER,
  approvalItemKey,
  ATTEMPT_STALE_GRACE,
  createActionRunner,
  defineAction,
  IdempotencyConflictError,
  postSendKey,
  settleAttempt,
  type ActionCallResult,
  type ActionContext,
  type ActionDefinition,
  type ActionOutcome,
  type ActionReceipt,
  type ActionRedo,
  type ActionRiskLevel,
  type ActionRunner,
  type ActionRunResult,
  type ActionStore,
  type ActionStoreMailbox,
  type ActionStoreSource,
  type ActionSubject,
  type AnyActionDefinition,
  type ReconcileFinding,
  type RunActionOptions,
} from './actions';
export {
  CALL_RECORD_RETENTION_DAYS,
  databaseCallRecorder,
  noCallRecords,
  purgeCallRecords,
  type CallRecordEntry,
  type CallRecorder,
} from './call-records';
export { createIntegrationJobHandlers, purgeCallRecordsJob } from './jobs';
export { createSystemRoutes, listCallRecords } from './system-routes';
export {
  connectionChangedEvent,
  connectionHealthOf,
  connectionLevelOf,
  connectionLevels,
  connectionStatus,
  recordConnectionPoll,
  type ConnectionChanged,
  type ConnectionKey,
  type ConnectionLevel,
  type ConnectionPoll,
} from './connection-health';
export {
  createIntegrationClients,
  FakeNotAllowedError,
  IntegrationClients,
  type IntegrationClientsOptions,
  type StoreClientSelection,
} from './clients';
export {
  defineClient,
  type AnyClientDefinition,
  type ClientDefinition,
  type ClientScope,
  type FakeClient,
  type FakeContext,
  type RealClientContext,
} from './definition';
export {
  dingtalkClient,
  DingtalkAuthCodeError,
  dingtalkDepartmentEvents,
  dingtalkUserEvents,
  dingtalkOpenLink,
  FAKE_DINGTALK_IN_APP_LOGIN,
  FAKE_DINGTALK_LINK_SETTINGS,
  FakeDingtalk,
  workNotificationMessage,
  type DingtalkClient,
  type DingtalkDepartment,
  type DingtalkDirectory,
  type DingtalkEvent,
  type DingtalkInAppLogin,
  type DingtalkLinkSettings,
  type DingtalkLoginIdentity,
  type DingtalkWorkMessage,
  type DingtalkUser,
  type SentWorkNotification,
} from './dingtalk';
export { factoryHeadUserId } from './dingtalk-replay';
export { dingtalkRobotClient, FakeDingtalkRobot, type DingtalkRobotClient } from './dingtalk-robot';
export {
  exchangeRateClient,
  FakeExchangeRates,
  type ExchangeRateClient,
  type UsdQuotes,
} from './exchange-rate';
export {
  FakeGmail,
  FakeGmailPush,
  gmailClient,
  gmailPushClient,
  type GmailClient,
  type GmailNotification,
  type GmailPushClient,
  type GmailMessageInfo,
  type GmailRawMessage,
} from './gmail';
export { type FakeMailInput } from './gmail-mime';
export {
  buildBounceMail,
  composeMail,
  newMessageId,
  rawHeader,
  replySubject,
  type BounceMailInput,
  type OutgoingMail,
} from './mail-compose';
export {
  mailboxAccessFailureOf,
  mailTransportClient,
  replyCustomerAction,
  replyCustomerInputSchema,
  ReplyMailboxMissingError,
  type MailTransport,
  type ReplyCustomerInput,
} from './reply-action';
export {
  FakeSmtp,
  SmtpRejectedError,
  smtpClient,
  type SmtpAccount,
  type SmtpClient,
  type SmtpOutgoing,
} from './smtp';
export {
  fixtureMailboxProvider,
  fixtureNoReplyMarks,
  reportAcceptanceMails,
  type ReplayMail,
  type ReplayNoReplyMark,
} from './fixture-mails';
export {
  FAKE_IMAP_REJECTED_AUTH_CODES,
  FakeImap,
  findSentFolder,
  imapClient,
  imapFolderRoles,
  imapMessageId,
  type ImapAccount,
  type ImapClient,
  type ImapFolderRole,
  type ImapIdle,
  type ImapMessageInfo,
  type ImapPosition,
  type ImapRawMessage,
  type ImapSession,
} from './imap';
export { MailRecipientGuard, MailRecipientNotAllowedError } from './mail-recipient-guard';
export { WriteGuard, WriteNotAllowedError, type WriteTarget } from './write-guard';
export { integrationSelfCheckProbe } from './self-check';
export {
  databaseCredentialVault,
  deleteMailboxAuthCodes,
  FIXTURE_MAILBOX_AUTH_CODE,
  savedMailboxAuthCodes,
  seedFixtureMailboxAuthCodes,
  type CredentialVault,
  type StoredCredential,
} from './credential-vault';
export {
  FakeShopify,
  shopifyClient,
  type FakeShopifyOrderInput,
  type ShopifyAddress,
  type ShopifyClient,
  type ShopifyLineItem,
  type ShopifyOrder,
  type ShopifyOrderPage,
  type ShopifyTracking,
} from './shopify';
export { sameShopifyOrder, shopifyOrderNumber } from './shopify-order-name';
export {
  AMAZON_MARKETPLACES,
  amazonOrdersClient,
  FakeAmazonOrders,
  type AmazonOrder,
  type AmazonOrderItem,
  type AmazonOrderPage,
  type AmazonOrdersClient,
  type AmazonPackage,
  type AmazonShipTo,
  type FakeAmazonOrderInput,
} from './amazon-orders';
export { storeSpApiRefreshToken } from './amazon-orders-real';
export {
  amazonSqsClient,
  FakeAmazonSqs,
  type AmazonNotificationsClient,
  type OrderChangeNotification,
  type QueueMessage,
} from './amazon-sqs';
export { type CallPriority } from './call-priority';
export { FakeQuota } from './fake-quota';
export {
  ClientNotConfiguredError,
  ConnectionLostError,
  CursorExpiredError,
  ExternalCallFailedError,
  ExternalServiceError,
  ExternalTimeoutError,
  FaultInjector,
  HistoryLimitedError,
  MailboxAccessError,
  mailboxAccessFailures,
  type FaultSpec,
  type MailboxAccessFailure,
} from './faults';
