// core：基础设施层（ADR 0005）——时钟、配置、日志、数据库与事务、后台任务（发件箱、定时、队列策略预设、事件扇出、按业务日期幂等的周期任务、
// 判死与抢占、加锁顺序、留痕迹操作的 settle）与常驻拉取、客户端提交类请求的幂等、审计、业务编号、数据约定、汇率、站内通知、钉钉工作通知、示例数据加载器（只用于非生产环境）、
// 店铺数据范围与无权限错误。
// 其他模块只能经本文件使用 core；core 不依赖任何业务模块。
export { AccessDeniedError } from './access-denied';
export {
  alertClip,
  alertTestMessage,
  alertTime,
  formatAlertMessage,
  planAlerts,
  syncAlertProblem,
  type AlertFinding,
  type AlertMessage,
  type AlertPlan,
  type AlertSender,
  type FiringAlert,
} from './alerts';
export {
  announceChange,
  CHANGE_CHANNEL,
  createChangeFeed,
  type Change,
  type ChangeEvent,
  type ChangeFeed,
  type ChangeFeedOptions,
  type ChangeSubscription,
} from './changes';
export {
  claimEach,
  claimRow,
  isStale,
  staleCondition,
  type ClaimReport,
  type Liveness,
  type LivenessColumns,
  type StaleAfter,
} from './claim';
export {
  assertSameMember,
  MemberMismatchError,
  runClientRequest,
  type ClientRequestKey,
} from './client-request';
export { xlsxDownloadHeaders } from './download';
export {
  configLayerOf,
  pickNearest,
  scopeCovers,
  type ConfigLayer,
  type ScopedStore,
} from './config-scope';
export {
  contentHashOf,
  readStoredFile,
  storeContent,
  storedFilePath,
  writeStoredFile,
} from './file-store';
export { containsPattern } from './like';
export {
  createEventRegistry,
  DEAD_LETTER_QUEUE,
  DEAD_LETTER_RETENTION_SECONDS,
  defineEvent,
  NO_SUBSCRIPTIONS,
  subscribe,
  SUBSCRIPTION_RETRY,
  type AnyEventDefinition,
  type AnySubscription,
  type EventDefinition,
  type EventRegistry,
  type Subscription,
  type SubscriptionQueueSettings,
} from './events';
export { FieldValidationError } from './field-validation';
export {
  queryAuditLog,
  recordAudit,
  systemActor,
  commandActor,
  type Actor,
  type AuditEntry,
  type AuditLogConditions,
  type AuditLogPage,
  type AuditRecord,
  type AuditVisibility,
} from './audit';
export {
  ManualClock,
  startingAt,
  systemClock,
  toMilliseconds,
  UNDO_GRACE,
  type Clock,
  type Duration,
} from './clock';
export {
  amount,
  currency,
  feeChecks,
  feeColumns,
  primaryId,
  rate,
  timestamptz,
  version,
} from './columns';
export {
  clientModeVariable,
  ConfigError,
  DEFAULT_ALERT_SETTINGS,
  defaultClientMode,
  defaultMailSendPolicy,
  defaultWriteGuardPolicy,
  loadConfig,
  type AlertSettings,
  type AppConfig,
  type AppEnv,
  type DingtalkCredentials,
  type DingtalkRobotConfig,
  type JijiaConfig,
  type Track17Config,
  type GoogleCredentials,
  type MailSendPolicy,
  type WriteGuardPolicy,
  type ShopifyCredentials,
  type NewApiCredentials,
  type ModelRateSettings,
  type AmazonSqsConfig,
  type SpApiCredentials,
} from './config';
export { type Database, type DbExecutor, type DbTransaction } from './db';
export {
  exchangeRateOn,
  exchangeRatesOn,
  syncExchangeRatesJob,
  type DateRange,
  type EurReferenceRates,
  type ExchangeRateSource,
} from './exchange-rates';
export {
  defineFeed,
  startFeeds,
  type Feed,
  type FeedContext,
  type RunningFeeds,
  type StartFeedsOptions,
} from './feeds';
export {
  defineFixtureStep,
  loadFixtures,
  type FixtureLoadReport,
  type FixtureContext,
  type FixtureStep,
  type LoadFixturesOptions,
} from './fixtures';
export {
  drainJobs,
  requeueInterruptedJobs,
  type DrainJobsOptions,
  type DrainJobsReport,
  type FailedDrainJob,
} from './drain-jobs';
export { createCoreJobHandlers } from './job-handlers';
export { coreNotificationsFixtureStep } from './notification-fixtures';
export {
  countUnreadNotifications,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  sendNotification,
  SCOPE_EXEMPT_REASONS,
  type NotificationDelivered,
  type NotificationDelivery,
  type NotificationRecipientRef,
  type NotificationViewer,
} from './notifications';
export { OptimisticLockError, updateWithVersion } from './optimistic-lock';
export {
  defineJob,
  ensureQueues,
  handleJob,
  runJob,
  startWorker,
  type AnyJobDefinition,
  type AnyJobHandler,
  type FetchedJob,
  type JobContext,
  type JobDefinition,
  type JobHandler,
  type JobKind,
  type JobQueueRole,
  type JobQueueSettings,
  type JobSchedule,
  type WorkerOptions,
} from './jobs';
export {
  LOCK_ORDER,
  lockConfigRow,
  lockForUpdate,
  LockOrderError,
  lockOrderViolationFor,
  type LockedObject,
} from './locks';
export {
  handleByBusinessDate,
  periodicRunProbe,
  periodStart,
  periodWindow,
  runByBusinessDate,
  shiftPeriod,
  type BusinessDateCadence,
  type PeriodicRunReport,
  type PeriodUnit,
  type RunPeriod,
} from './periodic';
export {
  defineObjectJob,
  definePeriodicJob,
  defineScan,
  LONG_TASK_HEARTBEAT_SECONDS,
  PERIODIC_RETRY,
  SCHEDULE_TIME_ZONE,
  type ObjectJobSettings,
  type PeriodicJobDefinition,
  type PeriodicJobOptions,
  type ScanOptions,
  type SchedulePayload,
} from './queues';
export { createLogger, silentLogger, type Logger } from './logger';
export { selfCheckJob, type SelfCheckContext, type SelfCheckProbe } from './self-check';
// 钉钉工作通知只经 sendNotification 排入（合并期规格 2.6）：排入函数不导出
export { saveWorkCalendar, workCalendarAt } from './work-calendar';
export { WORK_NOTIFICATION_COPY } from './work-notification-copy';
export {
  isSettleDue,
  SETTLE_AFTER,
  settleDueCondition,
  UNDO_WINDOW,
  UndoConflictError,
  withinUndoWindow,
} from './settle';
export {
  sendWorkNotificationsJob,
  type WorkNotificationCard,
  type WorkNotificationSender,
} from './work-notifications';
export {
  businessNumberSequence,
  nextBusinessNumber,
  reserveBusinessNumbers,
  resetBusinessNumbers,
  type BusinessNumberKind,
} from './numbering';
export {
  isStoreInScope,
  memberStoreScope,
  narrowStoreScope,
  storeScopeCondition,
  storeScopeValue,
  storesOutsideScope,
  SYSTEM_STORE_SCOPE,
  type StoreScope,
} from './store-scope';
export {
  advisoryLock,
  startRuntime,
  transaction,
  type EventEnvelope,
  type LockOrderViolation,
  type RunningRuntime,
  type Runtime,
  type RuntimeOptions,
  type Tx,
} from './runtime';
