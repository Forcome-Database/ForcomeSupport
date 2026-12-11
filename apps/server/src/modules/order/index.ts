// order：本地订单镜像：平台订单、发货与单号快照；镜像缺失时按订单号补拉（ADR 0011）（ADR 0005；第一期起）。
// 其他模块只能经本文件调用本模块，不能引用内部文件或读写本模块的表。
// 第一期：Shopify 订单镜像（待办 11）、亚马逊订单镜像（待办 12）、回补与夜间对账（待办 13）。order 不依赖 channel：店铺由调用方或组装根给出。
// 合并期第 11 片（待办 17）：订单历史（platform_order_event）、按时刻截断的事实 getOrderFacts、运单与轨迹（17TRACK 按需注册与即时查询）。
import { handleJob, type AnyJobHandler, type Feed } from '../core';
import type { IntegrationClients, TrackingStore } from '../integration';
import {
  amazonOrderChangedJob,
  amazonPollJob,
  amazonSyncJob,
  createAmazonNotificationsFeed,
  fetchChangedOrder,
  pollAmazonStores,
  syncAmazonStore,
} from './amazon-sync';
import type { OrderStoreSource } from './incremental-sync';
import {
  pollShopifyStores,
  shopifyPollJob,
  shopifySyncJob,
  syncShopifyStore,
} from './shopify-sync';
import {
  orderReconcileJob,
  orderSweepPageJob,
  orderSweepResumeJob,
  resumeOrderSweeps,
  runOrderSweepPage,
  startOrderReconcile,
} from './sweep';
import {
  handleRefreshTracking,
  handleRegisterTracking,
  markTrackingRegistered,
  recordTrackingEvents,
  refreshTrackingJob,
  registerTrackingJob,
  trackingDue,
} from './tracking';

export {
  amazonOrderChangedJob,
  amazonPollJob,
  amazonSyncJob,
  queueAmazonSync,
  testAmazonConnection,
} from './amazon-sync';
export { type OrderStore, type OrderStoreSource } from './incremental-sync';
export { findMirroredOrder, findOrder, normalizeShopifyOrderName } from './lookup';
export {
  businessDaysBetween,
  factsOf,
  getOrderFacts,
  resolvePlatformOrderId,
  unrecoverableReasons,
  type AddressChangeFact,
  type CancellationFact,
  type FulfillmentFact,
  type OrderFacts,
  type OrderFactsDeps,
  type OrderFactsOrder,
  type OrderFactsRef,
  type OrderFactsResult,
  type RefundFact,
  type TrackingEventFact,
  type TrackingFact,
  type UnrecoverableReason,
} from './facts';
export { orderLogistics } from './logistics';
export { customerSpend, type OrderSpend, type OrderSpendQuery } from './spend';
export {
  findOrdersByEmail,
  orderNumberOf,
  storesOfOrderNumbers,
  type MirroredOrder,
  type OrderRef,
} from './mirror';
export {
  recordTrackingEvents,
  refreshTracking,
  refreshTrackingJob,
  registerTracking,
  registerTrackingJob,
  requestTrackingRegistration,
  TRACKING_REFRESH_THROTTLE_MS,
  TRACKING_REGISTER_WINDOW_DAYS,
  trackingUpdatedEvent,
  type TrackingUpdated,
} from './tracking';
export { orderQueueState } from './queue-health';
export { createOrderSelfCheckProbes } from './self-check';
export {
  queueShopifySync,
  shopifyPollJob,
  shopifySyncJob,
  testShopifyConnection,
} from './shopify-sync';
export {
  orderBackfills,
  orderReconcileJob,
  orderSweepPageJob,
  orderSweepResumeJob,
  startOrderBackfill,
  type BackfillStart,
  type OrderBackfill,
} from './sweep';
export {
  orderConnectionStatus,
  orderStoreStatuses,
  orderSyncHealths,
  orderSyncStatus,
  resetOrderSync,
  type OrderSyncHealth,
} from './sync-health';

/** order 的后台任务处理器（由 apps/server/src/jobs.ts 汇总）；店铺由组装根注入 channel 的查询 */
export function createOrderJobHandlers(deps: {
  clients: IntegrationClients;
  stores: OrderStoreSource;
}): AnyJobHandler[] {
  return [
    handleJob(shopifyPollJob, (_payload, { runtime, logger }) =>
      pollShopifyStores(runtime, deps.stores, logger),
    ),
    handleJob(shopifySyncJob, (payload, context) =>
      syncShopifyStore(deps.clients, deps.stores, payload, context),
    ),
    handleJob(amazonPollJob, (_payload, { runtime, logger }) =>
      pollAmazonStores(runtime, deps.stores, logger),
    ),
    handleJob(amazonSyncJob, (payload, context) =>
      syncAmazonStore(deps.clients, deps.stores, payload, context),
    ),
    handleJob(amazonOrderChangedJob, (payload, context) =>
      fetchChangedOrder(deps.clients, deps.stores, payload, context),
    ),
    handleJob(orderSweepPageJob, (payload, context) =>
      runOrderSweepPage(deps.clients, deps.stores, payload, context),
    ),
    handleJob(orderSweepResumeJob, (_payload, { runtime }) => resumeOrderSweeps(runtime)),
    handleJob(orderReconcileJob, (_payload, { runtime, logger }) =>
      startOrderReconcile(runtime, deps.stores, logger),
    ),
    // 17TRACK 按需注册与注册后的再取（第 17 张）
    handleJob(registerTrackingJob, (payload, context) =>
      handleRegisterTracking(deps.clients, payload, context),
    ),
    handleJob(refreshTrackingJob, (payload, context) =>
      handleRefreshTracking(deps.clients, payload, context),
    ),
  ];
}

/**
 * 17TRACK 轮询（integration.tracking_poll）读写运单表的实现（规格 3.4 recordTrackingEvents）：由组装根注入 integration
 */
export const orderTrackingStore: TrackingStore = {
  due: trackingDue,
  markRegistered: markTrackingRegistered,
  record: recordTrackingEvents,
};

/** order 的常驻拉取：亚马逊订单变化通知（SQS，独占） */
export function createOrderFeeds(deps: {
  clients: IntegrationClients;
  stores: OrderStoreSource;
}): Feed[] {
  return [createAmazonNotificationsFeed(deps.clients, deps.stores)];
}
