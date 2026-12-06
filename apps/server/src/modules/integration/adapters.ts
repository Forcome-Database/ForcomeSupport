import { setTimeout as sleep } from 'node:timers/promises';
import { businessDateTime } from '@forcome/calendar';
import type { UnifiedAction } from '@forcome/contracts';
import { z } from 'zod';
import {
  defineAction,
  fsRef,
  type ActionCallResult,
  type ActionDefinition,
  type ActionReceipt,
  type AnyActionDefinition,
  type ReconcileFinding,
} from './actions';
import { amazonOrdersClient } from './amazon-orders';
import { ExternalCallFailedError, ExternalServiceError, ExternalTimeoutError } from './faults';
import { JIJIA_CODES, jijiaClient, type JijiaClient, type JijiaFulfillmentOrder } from './jijia';
import {
  shopifyClient,
  type ShopifyAddressInput,
  type ShopifyClient,
  type ShopifyWriteOrder,
} from './shopify';
import {
  adjustmentItemIds,
  amazonFeedsClient,
  cancelFeed,
  FEED_TYPES,
  parseProcessingReport,
  refundFeed,
  type AmazonFeedsClient,
  type AmazonFeedType,
  type FeedSummary,
} from './sp-api-feeds';
import { track17Client } from './track17';

/*
 * 10 个统一动作的适配器（规格 11.3、6.2，待办 23；映射表见 docs/统一动作映射.md 与 ADR 0009「修订（第 17 片落地）」）。
 * 一个统一动作在两类店铺上落到不同接口时按平台各定义一个（名字 = 统一动作.平台），两类店铺落到同一接口的只定义一个
 * （查物流 17TRACK、查库存与建售后出库单积加）。回复客户由发信（第 09 张）定义；查件两类店铺都暂无接口，P22 固定为人工操作清单，
 * 不建适配器；亚马逊改地址平台不支持（P22 灰色删除线），也没有适配器。actionAdapterFor 按「统一动作 × 平台」找定义。
 *
 * 我们的参考号 FS-ref（fsRef(幂等键)）写进对方支持的字段：积加补单的 sourceCode 与 erpOrderCode、订单调整 feed 的
 * MerchantAdjustmentItemID、Shopify 退款备注与订单备注、取消的 staffNote；Shopify 退款另带完整幂等键（@idempotent）。
 * 对方不收我们的标识的（亚马逊取消的确认 feed），对账看效果本身（订单状态已取消）。
 */

// ---------------------------------------------------------------- 查订单、查物流、查库存（只读，经 runner.query）

const amazonOrderIdSchema = z.string().regex(/^\d{3}-\d{7}-\d{7}$/, '亚马逊订单号是 3-7-7 位数字');
const shopifyOrderIdSchema = z
  .string()
  .regex(/^gid:\/\/shopify\/Order\/\d+$/, 'Shopify 订单要传全局 ID');

/** 查订单 · 亚马逊（SP-API getOrder；P22「SP-API（订单镜像）」：订单页先读镜像，镜像没有时 order 模块经它去平台补拉） */
export const orderLookupAmazon = defineAction({
  name: 'order_lookup.amazon',
  riskLevel: 'read_only',
  redo: 'safe',
  client: amazonOrdersClient,
  input: z.object({ orderId: amazonOrderIdSchema }),
  callTimeout: { seconds: 30 },
  reconcileAfter: { seconds: 0 },
  async execute(ctx, input) {
    const order = await ctx.client.getOrder(input.orderId);
    if (!order)
      return { status: 'failed_permanent', error: `亚马逊没有这个订单：${input.orderId}` };
    return { status: 'succeeded', receipt: { order } };
  },
  // 只读：重查就是对账
  reconcile: () => Promise.resolve({ found: false }),
});

/** 查订单 · Shopify（Admin API 按全局 ID 读订单现状：状态、地址、退款） */
export const orderLookupShopify = defineAction({
  name: 'order_lookup.shopify',
  riskLevel: 'read_only',
  redo: 'safe',
  client: shopifyClient,
  input: z.object({ orderId: shopifyOrderIdSchema }),
  callTimeout: { seconds: 30 },
  reconcileAfter: { seconds: 0 },
  async execute(ctx, input) {
    const order = await ctx.client.orderForWrite(input.orderId);
    if (!order)
      return { status: 'failed_permanent', error: `Shopify 没有这个订单：${input.orderId}` };
    return { status: 'succeeded', receipt: { order } };
  },
  reconcile: () => Promise.resolve({ found: false }),
});

/** 查物流（17TRACK：先注册单号——已注册过的算成功、不再占额度——再取轨迹；两类店铺同一个） */
export const trackingLookup = defineAction({
  name: 'tracking_lookup',
  riskLevel: 'read_only',
  redo: 'safe',
  client: track17Client,
  input: z.object({
    trackingNumber: z.string().min(4).max(50),
    /** 17TRACK 承运商代码；不给时由 17TRACK 自动识别 */
    carrier: z.number().int().positive().optional(),
  }),
  callTimeout: { seconds: 30 },
  reconcileAfter: { seconds: 0 },
  async execute(ctx, input) {
    const client = ctx.client;
    const { rejected } = await client.register([
      { number: input.trackingNumber, ...(input.carrier ? { carrier: input.carrier } : {}) },
    ]);
    const refused = rejected.find((r) => r.number === input.trackingNumber);
    if (refused) {
      return { status: 'failed_permanent', error: `17TRACK 没有受理这个单号：${refused.reason}` };
    }
    const [info] = await client.trackInfo([input.trackingNumber]);
    return {
      status: 'succeeded',
      receipt: {
        tracking: info ?? {
          number: input.trackingNumber,
          carrier: input.carrier ?? null,
          status: 'NotFound',
          events: [],
        },
      },
    };
  },
  reconcile: () => Promise.resolve({ found: false }),
});

/** 查库存（积加「查询产品库存」，易仓的库存经积加读，本系统不直连易仓） */
export const inventoryLookup = defineAction({
  name: 'inventory_lookup',
  riskLevel: 'read_only',
  redo: 'safe',
  client: jijiaClient,
  input: z.object({
    skus: z.array(z.string().min(1)).min(1).max(50),
    warehouseIds: z.array(z.number().int()).optional(),
  }),
  callTimeout: { seconds: 30 },
  reconcileAfter: { seconds: 0 },
  async execute(ctx, input) {
    const rows = await ctx.client.inventory({
      skus: input.skus,
      ...(input.warehouseIds ? { warehouseIds: input.warehouseIds } : {}),
    });
    return { status: 'succeeded', receipt: { rows } };
  },
  reconcile: () => Promise.resolve({ found: false }),
});

// ---------------------------------------------------------------- 创建售后出库单（积加补单 V2，异步回执）

/** 补单的回执判定（integration.jijia_poll 与对账共用）：还没结论的返回 null */
export function fulfillmentOutcome(
  row: JijiaFulfillmentOrder,
  reference: string,
): Extract<ActionCallResult, { status: 'succeeded' | 'failed_permanent' }> | null {
  const receipt: ActionReceipt = {
    reference,
    orderCode: row.soOrderNo,
    foOrderNo: row.foOrderNo,
    warehouseRefCode: row.warehouseRefCode,
    trackingNo: row.trackingNo,
  };
  if (row.status === 'CANCELED' || row.status === 'DELETE') {
    return {
      status: 'failed_permanent',
      error: '补单已在积加取消',
      receipt: { ...receipt, reason: 'canceled' },
    };
  }
  if (row.outOfStock) {
    // 缺货：配货单号带回去，第 34 张生成「在积加取消原补单」的清单要用（协调者 2026-12-05 答 Q2）
    return {
      status: 'failed_permanent',
      error: '易仓缺货',
      receipt: { ...receipt, reason: 'out_of_stock' },
    };
  }
  const errors = [row.executionErrorMessage, ...row.errorInfoList].filter((e): e is string =>
    Boolean(e),
  );
  if (errors.length > 0) {
    return {
      status: 'failed_permanent',
      error: `推单失败：${[...new Set(errors)].join('；')}`,
      receipt: { ...receipt, reason: 'push_failed' },
    };
  }
  if (row.warehouseRefCode && row.thirdWarehouseFlag === 'Y') {
    return { status: 'succeeded', receipt };
  }
  return null;
}

const receiverSchema = z.object({
  name: z.string().min(1),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  country: z.string().length(2),
  province: z.string().nullable(),
  city: z.string().min(1),
  postalCode: z.string().min(1),
  address1: z.string().min(1),
  address2: z.string().nullable(),
});

/** 北京时间的日期 yyyy-MM-dd（积加列表接口的日期参数） */
function beijingDate(at: Date): string {
  return new Date(at.getTime() + 8 * 3_600_000).toISOString().slice(0, 10);
}

async function findReissue(
  client: JijiaClient,
  reference: string,
  submittedAt: Date,
  now: Date,
): Promise<ReconcileFinding> {
  const { rows } = await client.listFulfillmentOrders({ sourceCodes: [reference], pageSize: 10 });
  const row = rows.find((r) => r.sourceOrderNo === reference);
  if (row) {
    const outcome = fulfillmentOutcome(row, reference);
    return {
      found: true,
      result: outcome ?? {
        status: 'pending',
        receipt: { reference, orderCode: row.soOrderNo, foOrderNo: row.foOrderNo },
      },
    };
  }
  // 配货单还没生成：按创建日与来源渠道查销售订单，比平台单号
  const from = beijingDate(new Date(submittedAt.getTime() - 3_600_000));
  const to = beijingDate(now);
  for (let page = 1; page <= 10; page += 1) {
    const result = await client.listSalesOrders({ createdFrom: from, createdTo: to, page });
    const so = result.rows.find((r) => r.sourceOrderNo === reference);
    if (so) {
      return {
        found: true,
        result: { status: 'pending', receipt: { reference, orderCode: so.soOrderNo } },
      };
    }
    if (page * 100 >= result.total) break;
  }
  return { found: false };
}

/**
 * 创建售后出库单（积加「自发货订单新增 V2」，orderType = REISSUE；两类店铺同一个）：建单返回销售订单号，回执由
 * integration.jijia_poll 每 5 分钟按 sourceCode 查配货单补写（已推送易仓且未缺货为成功；缺货、推单失败、取消为失败）。
 * 重做有损失（会多发一单货）：结果不明时对账查不到不自动重提，转「核对后确认」（第 26 张）。积加按 sourceCode + 来源渠道去重，
 * 同一个参考号第二次建单被拒（重复的错误码按假设为 50000，见 jijia.ts）——拒的时候先按参考号查，查到按查到的。
 */
export const createOutbound = defineAction({
  name: 'create_outbound',
  riskLevel: 'high',
  redo: 'lossy',
  client: jijiaClient,
  input: z.object({
    /** 原平台订单号（亚马逊 3-7-7、Shopify 订单名或全局 ID）：写进客服备注，并作写操作守卫的目标 */
    orderId: z.string().min(1),
    remark: z.string().max(200).optional(),
    receiver: receiverSchema,
    lines: z
      .array(z.object({ sku: z.string().min(1), quantity: z.number().int().positive() }))
      .min(1),
  }),
  callTimeout: { seconds: 30 },
  // 销售订单到配货单的生成时长文档没写，取 3 轮 jijia_poll
  reconcileAfter: { minutes: 15 },
  notProcessed: (error) =>
    error.code === JIJIA_CODES.rateLimited ||
    error.code === JIJIA_CODES.tokenFetchFailed ||
    error.code === JIJIA_CODES.noNode,
  async execute(ctx, input) {
    const client = ctx.client;
    const reference = fsRef(ctx.idempotencyKey);
    try {
      const { orderCode } = await client.createReissueOrder({
        reference,
        sellerRemark: [`原订单 ${input.orderId}`, input.remark].filter(Boolean).join(' · '),
        receiver: input.receiver,
        lines: input.lines,
        guard: { storePlatformId: ctx.store.platformId, orderId: input.orderId },
      });
      return { status: 'pending', receipt: { reference, orderCode } };
    } catch (error) {
      if (error instanceof ExternalCallFailedError && error.code === JIJIA_CODES.duplicate) {
        const now = ctx.now();
        const finding = await findReissue(
          client,
          reference,
          new Date(now.getTime() - 86_400_000),
          now,
        );
        if (finding.found) return finding.result;
      }
      throw error;
    }
  },
  reconcile: (ctx, _input, attempt) =>
    findReissue(ctx.client, fsRef(ctx.idempotencyKey), attempt.submittedAt, ctx.now()),
});

// ---------------------------------------------------------------- 订单备注

/** 备注里我们的标记：一行正文后带〔FS-ref〕，先读后写与对账都认它 */
function noteMark(reference: string): string {
  return `〔${reference}〕`;
}

/**
 * 订单备注 · 亚马逊：系统内备注（P22「系统内备注」），不调外部接口，正文由调用方记进工单日志（规格 6.2「发出后 · 不需审批」）
 */
export const orderNoteAmazon = defineAction({
  name: 'order_note.amazon',
  riskLevel: 'low',
  redo: 'safe',
  client: amazonOrdersClient,
  input: z.object({ orderId: amazonOrderIdSchema, note: z.string().min(1).max(500) }),
  callTimeout: { seconds: 30 },
  reconcileAfter: { minutes: 1 },
  execute: () => Promise.resolve({ status: 'succeeded', receipt: { system: true } }),
  reconcile: () =>
    Promise.resolve({ found: true, result: { status: 'succeeded', receipt: { system: true } } }),
});

/**
 * 订单备注 · Shopify（orderUpdate 改 note；不收 @idempotent → 先读后写：备注里已有〔FS-ref〕就不再写，写时在原备注后追加一行）
 */
export const orderNoteShopify = defineAction({
  name: 'order_note.shopify',
  riskLevel: 'low',
  redo: 'safe',
  client: shopifyClient,
  input: z.object({ orderId: shopifyOrderIdSchema, note: z.string().min(1).max(500) }),
  callTimeout: { seconds: 30 },
  reconcileAfter: { minutes: 1 },
  async execute(ctx, input) {
    const mark = noteMark(fsRef(ctx.idempotencyKey));
    const order = await ctx.client.orderForWrite(input.orderId);
    if (!order)
      return { status: 'failed_permanent', error: `Shopify 没有这个订单：${input.orderId}` };
    if (order.note?.includes(mark)) return { status: 'succeeded', receipt: { reference: mark } };
    const line = `${input.note}${mark}`;
    await ctx.client.updateOrder(input.orderId, {
      note: order.note ? `${order.note}\n${line}` : line,
    });
    return { status: 'succeeded', receipt: { reference: mark } };
  },
  async reconcile(ctx, input) {
    const mark = noteMark(fsRef(ctx.idempotencyKey));
    const order = await ctx.client.orderForWrite(input.orderId);
    return order?.note?.includes(mark)
      ? { found: true, result: { status: 'succeeded', receipt: { reference: mark } } }
      : { found: false };
  },
});

// ---------------------------------------------------------------- Feeds 的回执判定（feeds_poll 与对账共用）

/** 一个 feed 现在的结论：还在处理、成功、失败、说不清（FATAL、部分成功） */
export type FeedVerdict =
  | { readonly status: 'processing' }
  | { readonly status: 'succeeded'; readonly receipt: ActionReceipt }
  | { readonly status: 'failed_permanent'; readonly error: string; readonly receipt: ActionReceipt }
  | { readonly status: 'unknown'; readonly error: string; readonly receipt: ActionReceipt };

/** 按 feed 的处理状态与处理报告下结论（规格 6.2；FATAL 与部分成功为 unknown，协调者 2026-12-05 答 Q2） */
export async function judgeFeed(
  client: AmazonFeedsClient,
  feed: FeedSummary,
): Promise<FeedVerdict> {
  const receipt: ActionReceipt = { feedId: feed.feedId };
  switch (feed.processingStatus) {
    case 'IN_QUEUE':
    case 'IN_PROGRESS':
      return { status: 'processing' };
    case 'CANCELLED':
      return {
        status: 'failed_permanent',
        error: '亚马逊取消了这次提交（CANCELLED），没有处理',
        receipt,
      };
    case 'FATAL':
      return {
        status: 'unknown',
        error: '处理报告 FATAL：可能部分、全部或都没有生效',
        receipt,
      };
    case 'DONE': {
      if (!feed.resultFeedDocumentId) {
        return { status: 'unknown', error: '处理完成但没有处理报告', receipt };
      }
      const report = parseProcessingReport(await client.getFeedDocument(feed.resultFeedDocumentId));
      const detail = {
        ...receipt,
        processed: report.processed,
        successful: report.successful,
        withError: report.withError,
      };
      if (report.withError === 0 && report.successful > 0)
        return { status: 'succeeded', receipt: detail };
      if (report.successful === 0) {
        return {
          status: 'failed_permanent',
          error: `亚马逊处理报告：${report.errors.join('；') || '没有处理成功的条目'}`,
          receipt: detail,
        };
      }
      return {
        status: 'unknown',
        error: `部分成功：${report.successful} 条成功、${report.withError} 条出错（${report.errors.join('；')}）`,
        receipt: detail,
      };
    }
  }
}

/** 找我们提交的 feed：有 feedId 的直接查；没有的按类型与「提交前 5 分钟」起列出，逐个取输入文档找 match */
async function findFeed(
  client: AmazonFeedsClient,
  feedType: AmazonFeedType,
  receipt: ActionReceipt | null,
  submittedAt: Date,
  match: (document: string) => boolean,
): Promise<FeedSummary | null> {
  const feedId = typeof receipt?.feedId === 'string' ? receipt.feedId : null;
  if (feedId) return client.getFeed(feedId);
  const feeds = await client.getFeeds({
    feedTypes: [feedType],
    createdSince: new Date(submittedAt.getTime() - 5 * 60_000),
  });
  for (const feed of feeds) {
    if (!feed.inputFeedDocumentId) continue;
    if (match(await client.getFeedDocument(feed.inputFeedDocumentId))) return feed;
  }
  return null;
}

/** 对账查到 feed 后的结论：说不清的（FATAL、部分成功）对账时算「没查到」，带线索交人核对 */
async function feedFinding(
  client: AmazonFeedsClient,
  feed: FeedSummary,
): Promise<ReconcileFinding> {
  const verdict = await judgeFeed(client, feed);
  switch (verdict.status) {
    case 'processing':
      return { found: true, result: { status: 'pending', receipt: { feedId: feed.feedId } } };
    case 'succeeded':
      return { found: true, result: verdict };
    case 'failed_permanent':
      return { found: true, result: verdict };
    case 'unknown':
      return { found: false, clues: [`feed ${feed.feedId}：${verdict.error}`] };
  }
}

// ---------------------------------------------------------------- 退款

/** 亚马逊订单调整的原因（OrderAdjustment.xsd 的 AdjustmentReason，客服用到的几种） */
export const amazonAdjustmentReasons = [
  'CustomerReturn',
  'GeneralAdjustment',
  'CouldNotShip',
  'DifferentItem',
  'ProductOutofStock',
  'CustomerCancel',
  'PriceError',
  'Other',
] as const;

const moneyAmountSchema = z.string().regex(/^\d+(\.\d{1,2})?$/, '金额写正数，最多两位小数');

/**
 * 退款 · 亚马逊（Feeds POST_PAYMENT_ADJUSTMENT_DATA）：每个商品行一条调整，MerchantAdjustmentItemID = FS-ref。异步：提交返回 feedId
 * 记 pending，integration.feeds_poll 每 5 分钟查处理报告补写。对账：有 feedId 查它；没有的 getFeeds 逐个取输入文档找 FS-ref；
 * 都查不到时财务事件里金额相近的退款只作线索写进「核对后确认」（协调者过审第 3 条），不自动判成功
 */
export const refundAmazon = defineAction({
  name: 'refund.amazon',
  riskLevel: 'high',
  redo: 'lossy',
  client: amazonFeedsClient,
  input: z.object({
    orderId: amazonOrderIdSchema,
    marketplaceId: z.string().min(1),
    currency: z.string().length(3),
    reason: z.enum(amazonAdjustmentReasons),
    /** 订单商品行（AmazonOrderItemCode）与退款金额 */
    items: z.array(z.object({ orderItemId: z.string().min(1), amount: moneyAmountSchema })).min(1),
  }),
  callTimeout: { seconds: 60 },
  reconcileAfter: { minutes: 5 },
  async execute(ctx, input) {
    const client = ctx.client;
    const reference = fsRef(ctx.idempotencyKey);
    const { feedId, feedDocumentId } = await client.submitFeed({
      feedType: FEED_TYPES.refund,
      marketplaceId: input.marketplaceId,
      orderId: input.orderId,
      content: refundFeed({
        sellerId: client.sellerId,
        orderId: input.orderId,
        reference,
        reason: input.reason,
        currency: input.currency,
        items: input.items,
      }),
    });
    return { status: 'pending', receipt: { reference, feedId, feedDocumentId } };
  },
  async reconcile(ctx, input, attempt) {
    const client = ctx.client;
    const reference = fsRef(ctx.idempotencyKey);
    const feed = await findFeed(
      client,
      FEED_TYPES.refund,
      attempt.receipt,
      attempt.submittedAt,
      (doc) =>
        adjustmentItemIds(doc).some((id) => id === reference || id.startsWith(`${reference}-`)),
    );
    if (feed) return feedFinding(client, feed);
    const total = input.items.reduce((sum, item) => sum + Number(item.amount), 0);
    // 财务事件只是给人核对的线索：查不成（没有 Finance and Accounting 角色的 403、接口失败）照常交人核对，只是没有线索
    let events: Awaited<ReturnType<AmazonFeedsClient['refundEvents']>> = [];
    try {
      events = await client.refundEvents(input.orderId);
    } catch (error) {
      if (!(error instanceof ExternalServiceError)) throw error;
    }
    const clues = events
      .filter((e) => e.postedAt.getTime() >= attempt.submittedAt.getTime() - 3_600_000)
      .map(
        (e) =>
          `财务事件里 ${businessDateTime(e.postedAt).slice(5, 16)} 有一笔 ${e.amount} ${e.currency} 退款` +
          (Math.abs(Math.abs(Number(e.amount)) - total) < 0.01 ? '，金额与本次一致，疑似本次' : ''),
      );
    return { found: false, ...(clues.length > 0 ? { clues } : {}) };
  },
});

/** 退款备注里的标记 */
function refundNote(note: string | undefined, reference: string): string {
  return `${note ?? '客服退款'}〔${reference}〕`;
}

/**
 * 退款 · Shopify（refundCreate，@idempotent(key: 完整幂等键)，备注带〔FS-ref〕）：同步，没有 pending。对方按键去重保留 24 小时
 * （upstreamIdempotency），这段时间里结果不明、对账查不到的同键重发；过了保留期转「核对后确认」。对账：订单退款里找备注带 FS-ref 的
 */
export const refundShopify = defineAction({
  name: 'refund.shopify',
  riskLevel: 'high',
  redo: 'lossy',
  client: shopifyClient,
  input: z.object({
    orderId: shopifyOrderIdSchema,
    amount: moneyAmountSchema,
    currency: z.string().length(3),
    note: z.string().max(200).optional(),
  }),
  callTimeout: { seconds: 30 },
  reconcileAfter: { minutes: 2 },
  upstreamIdempotency: { retention: { hours: 24 } },
  async execute(ctx, input) {
    const reference = fsRef(ctx.idempotencyKey);
    const order = await ctx.client.orderForWrite(input.orderId);
    if (!order)
      return { status: 'failed_permanent', error: `Shopify 没有这个订单：${input.orderId}` };
    const done = refundOf(order, reference);
    if (done) return { status: 'succeeded', receipt: { reference, refundId: done } };
    const [transaction] = order.transactions;
    if (!transaction) {
      return { status: 'failed_permanent', error: '订单没有可原路退款的付款交易' };
    }
    const { refundId } = await ctx.client.createRefund({
      orderId: input.orderId,
      idempotencyKey: ctx.idempotencyKey,
      note: refundNote(input.note, reference),
      amount: input.amount,
      currency: input.currency,
      transaction,
    });
    return { status: 'succeeded', receipt: { reference, refundId } };
  },
  async reconcile(ctx, input) {
    const reference = fsRef(ctx.idempotencyKey);
    const order = await ctx.client.orderForWrite(input.orderId);
    const refundId = order ? refundOf(order, reference) : null;
    return refundId
      ? { found: true, result: { status: 'succeeded', receipt: { reference, refundId } } }
      : { found: false };
  },
});

function refundOf(order: ShopifyWriteOrder, reference: string): string | null {
  return order.refunds.find((r) => r.note?.includes(`〔${reference}〕`))?.id ?? null;
}

// ---------------------------------------------------------------- 改地址（只 Shopify）

const addressSchema = z.object({
  name: z.string().nullable(),
  address1: z.string().min(1),
  address2: z.string().nullable(),
  city: z.string().min(1),
  province: z.string().nullable(),
  zip: z.string().min(1),
  country: z.string().length(2),
  phone: z.string().nullable(),
});

function sameAddress(
  current: ShopifyWriteOrder['shippingAddress'],
  target: ShopifyAddressInput,
): boolean {
  if (!current) return false;
  const norm = (v: string | null | undefined) => (v ?? '').trim().toLowerCase();
  return (
    ['name', 'address1', 'address2', 'city', 'province', 'zip', 'country', 'phone'] as const
  ).every((key) => norm(current[key]) === norm(target[key]));
}

/** 改地址 · Shopify（orderUpdate 改 shippingAddress；先读后写：已是目标地址即成功）。亚马逊平台不支持，没有适配器 */
export const changeAddressShopify = defineAction({
  name: 'change_address.shopify',
  riskLevel: 'high',
  redo: 'safe',
  client: shopifyClient,
  input: z.object({ orderId: shopifyOrderIdSchema, address: addressSchema }),
  callTimeout: { seconds: 30 },
  reconcileAfter: { minutes: 1 },
  async execute(ctx, input) {
    const order = await ctx.client.orderForWrite(input.orderId);
    if (!order)
      return { status: 'failed_permanent', error: `Shopify 没有这个订单：${input.orderId}` };
    if (!sameAddress(order.shippingAddress, input.address)) {
      await ctx.client.updateOrder(input.orderId, { shippingAddress: input.address });
    }
    return { status: 'succeeded', receipt: { orderId: input.orderId } };
  },
  async reconcile(ctx, input) {
    const order = await ctx.client.orderForWrite(input.orderId);
    return order && sameAddress(order.shippingAddress, input.address)
      ? { found: true, result: { status: 'succeeded', receipt: { orderId: input.orderId } } }
      : { found: false };
  },
});

// ---------------------------------------------------------------- 取消

/** 亚马逊取消的原因（OrderAcknowledgement 的 CancelReason） */
export const amazonCancelReasons = [
  'BuyerCanceled',
  'NoInventory',
  'ShippingAddressUndeliverable',
  'CustomerExchange',
  'PricingError',
] as const;

/** 前提不成立的提示（协调者过审第 2 条：亚马逊只有 MFN 且未发货能取消，Shopify 只有未发货能取消） */
const CANCEL_SHIPPED = '订单已发货，不能取消';
const CANCEL_FBA = 'FBA 订单由亚马逊配送，卖家不能取消';

/**
 * 取消 · 亚马逊（Feeds POST_ORDER_ACKNOWLEDGEMENT_DATA，StatusCode = Failure）：先查订单前提（MFN、未发货），已取消即成功。
 * 确认 feed 写不进我们的标识，对账看效果本身——订单状态已取消即成功；有 feedId 时再看处理报告。重做无害（同一单再取消一次
 * 亚马逊只认第一次），对账查不到可自动重提。退款由亚马逊按取消处理（协调者 2026-12-05 答 Q4）
 */
export const cancelAmazon = defineAction({
  name: 'cancel.amazon',
  riskLevel: 'high',
  redo: 'safe',
  client: amazonFeedsClient,
  input: z.object({
    orderId: amazonOrderIdSchema,
    marketplaceId: z.string().min(1),
    reason: z.enum(amazonCancelReasons),
  }),
  callTimeout: { seconds: 60 },
  reconcileAfter: { minutes: 5 },
  async execute(ctx, input) {
    const client = ctx.client;
    const order = await client.order(input.orderId);
    if (!order)
      return { status: 'failed_permanent', error: `亚马逊没有这个订单：${input.orderId}` };
    if (order.status === 'CANCELLED')
      return { status: 'succeeded', receipt: { orderStatus: order.status } };
    if (order.fulfilledBy !== 'MERCHANT') return { status: 'failed_permanent', error: CANCEL_FBA };
    if (order.status !== 'UNSHIPPED') return { status: 'failed_permanent', error: CANCEL_SHIPPED };
    const { feedId, feedDocumentId } = await client.submitFeed({
      feedType: FEED_TYPES.cancel,
      marketplaceId: input.marketplaceId,
      orderId: input.orderId,
      content: cancelFeed({
        sellerId: client.sellerId,
        orderId: input.orderId,
        cancelReason: input.reason,
      }),
    });
    return { status: 'pending', receipt: { feedId, feedDocumentId } };
  },
  async reconcile(ctx, input, attempt) {
    const client = ctx.client;
    const order = await client.order(input.orderId);
    if (order?.status === 'CANCELLED') {
      return {
        found: true,
        result: { status: 'succeeded', receipt: { orderStatus: order.status } },
      };
    }
    const feedId = typeof attempt.receipt?.feedId === 'string' ? attempt.receipt.feedId : null;
    if (!feedId) return { found: false };
    const verdict = await judgeFeed(client, await client.getFeed(feedId));
    if (verdict.status === 'processing') {
      return { found: true, result: { status: 'pending', receipt: { feedId } } };
    }
    // 报告说成功而订单还没取消：以订单为准，算没查到（重做无害，自动重提）
    return verdict.status === 'failed_permanent'
      ? { found: true, result: verdict }
      : { found: false };
  },
});

/** Shopify 取消的 job 最多等多久（适配器里轮询；还没完的记结果不明，对账读 cancelledAt） */
export const SHOPIFY_CANCEL_JOB_WAIT_MS = 30_000;

/**
 * 取消 · Shopify（orderCancel：原路全额退款、restock、不通知客户，staffNote 写 FS-ref；协调者 2026-12-05 答 Q4）。
 * 不收 @idempotent → 先读后写：cancelledAt 有值即成功；已发货的不能取消。orderCancel 是异步 job，适配器内轮询至多 30 秒，
 * 还没完的抛超时（结果不明），对账读 cancelledAt。pollDelaysMs 只给测试缩短等待
 */
export function shopifyCancelAction(
  options: { readonly pollDelaysMs?: readonly number[] } = {},
): ActionDefinition<{ orderId: string }, ShopifyClient> {
  const delays = options.pollDelaysMs ?? [1_000, 2_000, 4_000, 8_000, 15_000];
  return defineAction({
    name: 'cancel.shopify',
    riskLevel: 'high',
    redo: 'safe',
    client: shopifyClient,
    input: z.object({ orderId: shopifyOrderIdSchema }),
    callTimeout: { seconds: 60 },
    reconcileAfter: { minutes: 5 },
    async execute(ctx, input) {
      const order = await ctx.client.orderForWrite(input.orderId);
      if (!order)
        return { status: 'failed_permanent', error: `Shopify 没有这个订单：${input.orderId}` };
      if (order.cancelledAt)
        return { status: 'succeeded', receipt: { cancelledAt: order.cancelledAt.toISOString() } };
      if (order.fulfillmentStatus !== 'UNFULFILLED') {
        return { status: 'failed_permanent', error: CANCEL_SHIPPED };
      }
      const job = await ctx.client.cancelOrder({
        orderId: input.orderId,
        staffNote: `客服取消〔${fsRef(ctx.idempotencyKey)}〕`,
      });
      if (job.done || !job.jobId) return { status: 'succeeded', receipt: { jobId: job.jobId } };
      for (const delay of delays) {
        await sleep(delay);
        if (await ctx.client.jobDone(job.jobId))
          return { status: 'succeeded', receipt: { jobId: job.jobId } };
      }
      throw new ExternalTimeoutError('shopify', 'order_cancel');
    },
    async reconcile(ctx, input) {
      const order = await ctx.client.orderForWrite(input.orderId);
      return order?.cancelledAt
        ? {
            found: true,
            result: {
              status: 'succeeded',
              receipt: { cancelledAt: order.cancelledAt.toISOString() },
            },
          }
        : { found: false };
    },
  });
}

export const cancelShopify = shopifyCancelAction();

// ---------------------------------------------------------------- 登记与查找

/** 本张定义的动作（runner 登记用；回复客户由发信定义） */
export const adapterActions: readonly AnyActionDefinition[] = [
  orderLookupAmazon,
  orderLookupShopify,
  trackingLookup,
  inventoryLookup,
  createOutbound,
  orderNoteAmazon,
  orderNoteShopify,
  refundAmazon,
  refundShopify,
  changeAddressShopify,
  cancelAmazon,
  cancelShopify,
];

/** 店铺平台 */
export type StorePlatform = 'amazon' | 'shopify';

const BY_PLATFORM: Partial<
  Record<UnifiedAction, Partial<Record<StorePlatform, AnyActionDefinition>>>
> = {
  order_lookup: { amazon: orderLookupAmazon, shopify: orderLookupShopify },
  tracking_lookup: { amazon: trackingLookup, shopify: trackingLookup },
  inventory_lookup: { amazon: inventoryLookup, shopify: inventoryLookup },
  create_outbound: { amazon: createOutbound, shopify: createOutbound },
  order_note: { amazon: orderNoteAmazon, shopify: orderNoteShopify },
  refund: { amazon: refundAmazon, shopify: refundShopify },
  change_address: { shopify: changeAddressShopify },
  cancel: { amazon: cancelAmazon, shopify: cancelShopify },
};

/**
 * 「统一动作 × 平台」的适配器（动作定义）；平台不支持、暂无接口（查件）或不在本模块定义（回复客户）的为 null。
 * 执行前先问 actionCapability 映射到哪：映射到人工操作清单的不调它
 */
export function actionAdapterFor(
  action: UnifiedAction,
  platform: StorePlatform,
): AnyActionDefinition | null {
  return BY_PLATFORM[action]?.[platform] ?? null;
}
