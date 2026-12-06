// integration：全部外部适配器与客户端、调用记录；只能依赖 core（ADR 0005；第一期起）。
// 其他模块只能经本文件调用本模块，不能引用内部文件或读写本模块的表。
export {
  actionSettledEvent,
  approvalItemKey,
  ATTEMPT_STALE_GRACE,
  createActionRunner,
  defineAction,
  fsRef,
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
  type ActionStoreSource,
  type ActionSubject,
  type AnyActionDefinition,
  type QueryResult,
  type ReconcileFinding,
  type RunActionOptions,
} from './actions';
export {
  actionAdapterFor,
  adapterActions,
  amazonAdjustmentReasons,
  amazonCancelReasons,
  cancelAmazon,
  cancelShopify,
  changeAddressShopify,
  createOutbound,
  fulfillmentOutcome,
  inventoryLookup,
  judgeFeed,
  orderLookupAmazon,
  orderLookupShopify,
  orderNoteAmazon,
  orderNoteShopify,
  refundAmazon,
  refundShopify,
  SHOPIFY_CANCEL_JOB_WAIT_MS,
  shopifyCancelAction,
  trackingLookup,
  type FeedVerdict,
  type StorePlatform,
} from './adapters';
export {
  actionCapability,
  actionMappingView,
  isActionPlatform,
  saveActionMapping,
  type ActionCapability,
} from './action-mapping';
export { createActionMappingRoutes } from './action-mapping-routes';
export {
  feedsPollJob,
  JIJIA_CONNECTION,
  jijiaPollJob,
  pollFeeds,
  pollJijia,
  testJijiaConnection,
} from './action-polls';
export { clearShopifyScopeCache, shopifyWriteAccess, WRITE_SCOPE_CACHE_MS } from './shopify-scopes';
export {
  FAKE_PUSH_AFTER,
  FakeJijia,
  JIJIA_CODES,
  jijiaClient,
  type FakeReissueOutcome,
  type JijiaClient,
  type JijiaFulfillmentOrder,
  type JijiaReceiver,
} from './jijia';
export { FakeTrack17, track17Client, type Track17Client, type TrackInfo } from './track17';
export {
  amazonFeedsClient,
  FAKE_FEED_PROCESSING,
  FakeFeeds,
  FEED_TYPES,
  type AmazonFeedsClient,
  type FakeFeedOutcome,
} from './sp-api-feeds';
export { RateLimitWaitError } from './faults';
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
  WRITE_ORDERS,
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
