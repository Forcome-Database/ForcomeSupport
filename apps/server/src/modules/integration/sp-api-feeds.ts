import { gunzipSync } from 'node:zlib';
import { XMLBuilder, XMLParser } from 'fast-xml-parser';
import { z } from 'zod';
import { toMilliseconds, type Clock, type Duration } from '../core';
import {
  amazonOrdersClient,
  type AmazonOrder,
  type AmazonOrdersClient,
  type FakeAmazonOrders,
} from './amazon-orders';
import {
  createRealAmazonOrdersClient,
  createSpApiTokens,
  SELLER_ID,
  SP_API_ENDPOINT,
} from './amazon-orders-real';
import { defineClient, type FakeClient, type RealClientContext } from './definition';
import {
  ClientNotConfiguredError,
  ExternalCallFailedError,
  ExternalServiceError,
  FaultInjector,
} from './faults';
import { createHttpClient, type HttpClient } from './http';
import { sharedRateLimiter, takeToken, type RatePlan, type RateLimiter } from './rate-limit';
import { SpApiQuota } from './sp-api-quota';

/*
 * SP-API Feeds 与财务事件（店铺级，规格 6.2「SP-API Feeds」，待办 23）：亚马逊店铺的退款（POST_PAYMENT_ADJUSTMENT_DATA，订单调整 feed）
 * 与取消（POST_ORDER_ACKNOWLEDGEMENT_DATA，StatusCode = Failure 的订单确认 feed）。Feeds API 2021-06-30
 * （https://developer-docs.amazon.com/sp-api/reference/createfeed ，现 301 到 developer-docs.amazon）：
 * - 提交三步：createFeedDocument（拿上传地址）→ PUT 文档到预签名地址 → createFeed（feedType、marketplaceIds、inputFeedDocumentId），
 *   返回 feedId；处理是异步的（处理报告 5 分钟到 8 小时后出，规格 6.2）。createFeed 之前两步失败的没有提交，抛 FeedNotSubmittedError
 *   （可重试，统一动作记 failed_retryable）；createFeed 本身的错误照常翻译（429 可重试，其余 5xx 对退款为结果不明）。
 * - getFeed（processingStatus：IN_QUEUE、IN_PROGRESS、DONE、CANCELLED、FATAL；DONE 时有 resultFeedDocumentId）、getFeeds（按类型与
 *   createdSince，对账没记下 feedId 时用）、getFeedDocument（取文档地址再下载，GZIP 的解压）。
 * - Feeds 不收客户端幂等键（createFeed 只有 feedType、marketplaceIds、inputFeedDocumentId、feedOptions）：我们的 FS-ref 写进文档
 *   （订单调整的 MerchantAdjustmentItemID），对账按它在文档里找。
 * - 财务事件 Finances v0 listFinancialEventsByOrderId（GET /finances/v0/orders/{orderId}/financialEvents，要 Finance and Accounting 角色，
 *   v0 计划 2027-08-27 下线）：退款对账查不到时只作线索（金额与时间相近的退款事件）写进「核对后确认」清单，不自动判成功（协调者过审第 3 条）。
 * - 订单（getOrder）：取消前查前提（MFN、未发货）与取消的对账（订单状态已取消），用 SP-API 订单的同一套令牌与配额。
 * 限速（协调者过审第 5 条）：本进程按「卖家 × 接口」的令牌桶（官方模型文件：createFeed 0.0083/秒 突发 15，createFeedDocument 0.5/秒 突发 15，
 * getFeed 2/秒 突发 15，getFeeds 0.0222/秒 突发 10，getFeedDocument 0.0222/秒 突发 10，listFinancialEventsByOrderId 0.5/秒 突发 30）。
 * Fake 照文档仿真：提交返回 feedId，处理报告满 FAKE_FEED_PROCESSING 后出（测试可 settleFeed 指定结果：全部成功、部分成功、全部失败、
 * FATAL、CANCELLED），报告成功的退款记一条财务退款事件、取消把 Fake 订单（与 SP-API 订单的 Fake 是同一份数据）置为已取消。
 */

export const FEED_TYPES = {
  refund: 'POST_PAYMENT_ADJUSTMENT_DATA',
  cancel: 'POST_ORDER_ACKNOWLEDGEMENT_DATA',
} as const;
export type AmazonFeedType = (typeof FEED_TYPES)[keyof typeof FEED_TYPES];

export type FeedProcessingStatus = 'IN_QUEUE' | 'IN_PROGRESS' | 'DONE' | 'CANCELLED' | 'FATAL';

export interface FeedSummary {
  readonly feedId: string;
  readonly feedType: string;
  readonly processingStatus: FeedProcessingStatus;
  readonly createdTime: Date;
  readonly inputFeedDocumentId: string | null;
  readonly resultFeedDocumentId: string | null;
}

/** 财务事件里的一笔退款（只作线索） */
export interface RefundEvent {
  readonly postedAt: Date;
  /** 负数（退给买家） */
  readonly amount: string;
  readonly currency: string;
}

export interface AmazonFeedsClient {
  /** 建文档、上传、提交；返回 feedId 与输入文档 id。createFeed 之前失败的抛 FeedNotSubmittedError */
  submitFeed(input: {
    readonly feedType: AmazonFeedType;
    readonly marketplaceId: string;
    readonly content: string;
    /** 写操作守卫按单判断：针对的亚马逊订单号 */
    readonly orderId: string;
  }): Promise<{ readonly feedId: string; readonly feedDocumentId: string }>;
  getFeed(feedId: string): Promise<FeedSummary>;
  getFeeds(query: {
    readonly feedTypes: readonly AmazonFeedType[];
    readonly createdSince: Date;
  }): Promise<readonly FeedSummary[]>;
  /** 下载文档内容（输入文档或处理报告） */
  getFeedDocument(documentId: string): Promise<string>;
  /** 某订单的财务退款事件（Finances v0） */
  refundEvents(orderId: string): Promise<readonly RefundEvent[]>;
  /** 某订单（getOrder）：取消前查前提、取消的对账 */
  order(orderId: string): Promise<AmazonOrder | null>;
  /** 卖家 ID（文档 Header 的 MerchantIdentifier） */
  readonly sellerId: string;
}

/** 建文档、上传失败：还没提交（统一动作记 failed_retryable，原错误不可重试的除外） */
export class FeedNotSubmittedError extends ExternalServiceError {
  override name = 'FeedNotSubmittedError';

  constructor(operation: string, cause: ExternalServiceError) {
    super('sp_api', operation, `还没提交：${cause.message}`, cause.retryable, cause);
  }
}

/** 官方模型文件的用量计划（Feeds 2021-06-30、Finances v0） */
export const FEEDS_RATE_PLANS = {
  createFeedDocument: { rate: 0.5, burst: 15 },
  createFeed: { rate: 0.0083, burst: 15 },
  getFeed: { rate: 2, burst: 15 },
  getFeeds: { rate: 0.0222, burst: 10 },
  getFeedDocument: { rate: 0.0222, burst: 10 },
  listFinancialEventsByOrderId: { rate: 0.5, burst: 30 },
} as const satisfies Record<string, RatePlan>;

// ---------------------------------------------------------------- 文档与报告

// XML 用已装的 fast-xml-parser（汇率在用）生成与解析：转义、属性与实体由它处理，不手拼、不用正则取值
const builder = new XMLBuilder({ ignoreAttributes: false, attributeNamePrefix: '@_' });
const parser = new XMLParser({
  ignoreAttributes: true,
  removeNSPrefix: true,
  parseTagValue: false,
  isArray: (name) => ['Message', 'Result', 'AdjustedItem'].includes(name),
});

/** 文档的外层（AmazonEnvelope，文档 amzn-envelope.xsd）：一条 Message */
function envelope(sellerId: string, messageType: string, message: Record<string, unknown>): string {
  return builder.build({
    '?xml': { '@_version': '1.0', '@_encoding': 'UTF-8' },
    AmazonEnvelope: {
      '@_xmlns:xsi': 'http://www.w3.org/2001/XMLSchema-instance',
      '@_xsi:noNamespaceSchemaLocation': 'amzn-envelope.xsd',
      Header: { DocumentVersion: '1.01', MerchantIdentifier: sellerId },
      MessageType: messageType,
      Message: { MessageID: 1, ...message },
    },
  });
}

/**
 * 退款的订单调整 feed（OrderAdjustment）：每个商品行一条 AdjustedItem，MerchantAdjustmentItemID 写 FS-ref（多行时加 -行号）。
 * 金额写正数，亚马逊按调整处理为退给买家（文档 OrderAdjustment.xsd 的 ItemPriceAdjustments）
 */
export function refundFeed(input: {
  readonly sellerId: string;
  readonly orderId: string;
  readonly reference: string;
  readonly reason: string;
  readonly currency: string;
  readonly items: readonly { readonly orderItemId: string; readonly amount: string }[];
}): string {
  return envelope(input.sellerId, 'OrderAdjustment', {
    OrderAdjustment: {
      AmazonOrderID: input.orderId,
      AdjustedItem: input.items.map((item, index) => ({
        AmazonOrderItemCode: item.orderItemId,
        MerchantAdjustmentItemID:
          input.items.length > 1 ? `${input.reference}-${index + 1}` : input.reference,
        AdjustmentReason: input.reason,
        ItemPriceAdjustments: {
          Component: {
            Type: 'Principal',
            Amount: { '@_currency': input.currency, '#text': item.amount },
          },
        },
      })),
    },
  });
}

/**
 * 取消的订单确认 feed（OrderAcknowledgement，StatusCode = Failure 取消整单，文档 order-feed-type-values）。确认 feed 没有放我们参考号的字段
 * （MessageID 只能是文档内的整数；MerchantOrderID 会改掉卖家自己的订单号）：对账看效果本身（订单状态已取消）
 */
export function cancelFeed(input: {
  readonly sellerId: string;
  readonly orderId: string;
  readonly cancelReason: string;
}): string {
  return envelope(input.sellerId, 'OrderAcknowledgement', {
    OrderAcknowledgement: {
      AmazonOrderID: input.orderId,
      StatusCode: 'Failure',
      CancelReason: input.cancelReason,
    },
  });
}

/** 处理报告（ProcessingReport）的摘要：处理了几条、成功几条、出错几条、错误说明 */
export interface ProcessingReport {
  readonly processed: number;
  readonly successful: number;
  readonly withError: number;
  readonly errors: readonly string[];
}

const textSchema = z.union([z.string(), z.number()]).transform(String);

const processingReportSchema = z.object({
  AmazonEnvelope: z.object({
    Message: z.array(
      z.object({
        ProcessingReport: z
          .object({
            ProcessingSummary: z
              .object({
                MessagesProcessed: textSchema.optional(),
                MessagesSuccessful: textSchema.optional(),
                MessagesWithError: textSchema.optional(),
              })
              .optional(),
            Result: z
              .array(
                z.object({
                  ResultCode: textSchema.optional(),
                  ResultDescription: textSchema.optional(),
                }),
              )
              .optional(),
          })
          .optional(),
      }),
    ),
  }),
});

/** 读处理报告；认不出的（不是 AmazonEnvelope 的处理报告）按「什么都没处理」算，judgeFeed 判为说不清 */
export function parseProcessingReport(xml: string): ProcessingReport {
  const parsed = processingReportSchema.safeParse(parser.parse(xml));
  const report = parsed.success
    ? parsed.data.AmazonEnvelope.Message.find((m) => m.ProcessingReport)?.ProcessingReport
    : undefined;
  const number = (value: string | undefined) => Number(value ?? '0') || 0;
  return {
    processed: number(report?.ProcessingSummary?.MessagesProcessed),
    successful: number(report?.ProcessingSummary?.MessagesSuccessful),
    withError: number(report?.ProcessingSummary?.MessagesWithError),
    errors: (report?.Result ?? [])
      .filter((result) => result.ResultCode === 'Error')
      .map((result) => result.ResultDescription?.trim() || '处理出错'),
  };
}

const adjustmentDocumentSchema = z.object({
  AmazonEnvelope: z.object({
    Message: z.array(
      z.object({
        OrderAdjustment: z
          .object({
            AdjustedItem: z
              .array(z.object({ MerchantAdjustmentItemID: textSchema.optional() }))
              .optional(),
          })
          .optional(),
      }),
    ),
  }),
});

/** 订单调整 feed 文档里的 MerchantAdjustmentItemID（对账没记下 feedId 时，按它在 getFeeds 列出的输入文档里找我们的 FS-ref） */
export function adjustmentItemIds(xml: string): string[] {
  const parsed = adjustmentDocumentSchema.safeParse(parser.parse(xml));
  if (!parsed.success) return [];
  return parsed.data.AmazonEnvelope.Message.flatMap((m) => m.OrderAdjustment?.AdjustedItem ?? [])
    .map((item) => item.MerchantAdjustmentItemID?.trim())
    .filter((id): id is string => Boolean(id));
}

function processingReportXml(sellerId: string, report: ProcessingReport): string {
  return envelope(sellerId, 'ProcessingReport', {
    ProcessingReport: {
      StatusCode: 'Complete',
      ProcessingSummary: {
        MessagesProcessed: report.processed,
        MessagesSuccessful: report.successful,
        MessagesWithError: report.withError,
        MessagesWithWarning: 0,
      },
      Result: report.errors.map((error) => ({
        MessageID: 1,
        ResultCode: 'Error',
        ResultMessageCode: 25,
        ResultDescription: error,
      })),
    },
  });
}

// ---------------------------------------------------------------- 真实现

const FEEDS_PATH = '/feeds/2021-06-30';

const feedSchema = z.object({
  feedId: z.string(),
  feedType: z.string(),
  processingStatus: z.enum(['IN_QUEUE', 'IN_PROGRESS', 'DONE', 'CANCELLED', 'FATAL']),
  createdTime: z.string(),
  inputFeedDocumentId: z.string().nullish(),
  resultFeedDocumentId: z.string().nullish(),
});

function summaryOf(feed: z.infer<typeof feedSchema>): FeedSummary {
  return {
    feedId: feed.feedId,
    feedType: feed.feedType,
    processingStatus: feed.processingStatus,
    createdTime: new Date(feed.createdTime),
    inputFeedDocumentId: feed.inputFeedDocumentId ?? null,
    resultFeedDocumentId: feed.resultFeedDocumentId ?? null,
  };
}

const moneySchema = z.object({ CurrencyCode: z.string(), CurrencyAmount: z.number() });
const financesSchema = z.object({
  payload: z.object({
    FinancialEvents: z.object({
      RefundEventList: z
        .array(
          z.object({
            PostedDate: z.string().nullish(),
            ShipmentItemAdjustmentList: z
              .array(
                z.object({
                  ItemChargeAdjustmentList: z
                    .array(z.object({ ChargeAmount: moneySchema }))
                    .nullish(),
                }),
              )
              .nullish(),
          }),
        )
        .nullish(),
    }),
  }),
});

/** 一个卖家的 Feeds 客户端（http、令牌与限速由组装处给） */
export function createRealFeedsClient(
  http: HttpClient,
  options: {
    readonly sellerId: string;
    readonly tokens: { get(): Promise<string>; renew(): Promise<string> };
    readonly limiter: RateLimiter;
    readonly orders: AmazonOrdersClient;
  },
): AmazonFeedsClient {
  const { sellerId, tokens, limiter } = options;

  async function send(
    operation: keyof typeof FEEDS_RATE_PLANS,
    run: (token: string) => Promise<unknown>,
  ): Promise<unknown> {
    await takeToken(limiter, sellerId, operation, FEEDS_RATE_PLANS[operation]);
    try {
      return await run(await tokens.get());
    } catch (error) {
      if (!(error instanceof ExternalCallFailedError) || error.status !== 401) throw error;
      return run(await tokens.renew());
    }
  }

  const headers = (token: string) => ({ 'x-amz-access-token': token, accept: 'application/json' });

  async function documentUrl(documentId: string): Promise<{ url: string; gzip: boolean }> {
    const body = await send('getFeedDocument', (token) =>
      http.getJson(`${SP_API_ENDPOINT}${FEEDS_PATH}/documents/${encodeURIComponent(documentId)}`, {
        operation: 'getFeedDocument',
        headers: headers(token),
      }),
    );
    const doc = z
      .object({ url: z.string(), compressionAlgorithm: z.string().nullish() })
      .parse(body);
    return { url: doc.url, gzip: doc.compressionAlgorithm === 'GZIP' };
  }

  return {
    sellerId,
    async submitFeed(input) {
      const contentType = 'text/xml; charset=UTF-8';
      let documentId: string;
      try {
        const created = z.object({ feedDocumentId: z.string(), url: z.string() }).parse(
          await send('createFeedDocument', (token) =>
            http.postJson(
              `${SP_API_ENDPOINT}${FEEDS_PATH}/documents`,
              { contentType },
              {
                operation: 'createFeedDocument',
                headers: headers(token),
                orderId: input.orderId,
              },
            ),
          ),
        );
        documentId = created.feedDocumentId;
        // 预签名地址在 S3（不是平台写接口主机）：文档内容本身不改平台数据，提交在 createFeed
        await http.putText(created.url, input.content, contentType, {
          operation: 'uploadFeedDocument',
        });
      } catch (error) {
        if (error instanceof ExternalServiceError) {
          throw new FeedNotSubmittedError('createFeedDocument', error);
        }
        throw error;
      }
      const body = await send('createFeed', (token) =>
        http.postJson(
          `${SP_API_ENDPOINT}${FEEDS_PATH}/feeds`,
          {
            feedType: input.feedType,
            marketplaceIds: [input.marketplaceId],
            inputFeedDocumentId: documentId,
          },
          { operation: 'createFeed', headers: headers(token), orderId: input.orderId },
        ),
      );
      return {
        feedId: z.object({ feedId: z.string() }).parse(body).feedId,
        feedDocumentId: documentId,
      };
    },
    async getFeed(feedId) {
      const body = await send('getFeed', (token) =>
        http.getJson(`${SP_API_ENDPOINT}${FEEDS_PATH}/feeds/${encodeURIComponent(feedId)}`, {
          operation: 'getFeed',
          headers: headers(token),
        }),
      );
      return summaryOf(feedSchema.parse(body));
    },
    async getFeeds(query) {
      const search = new URLSearchParams({
        feedTypes: query.feedTypes.join(','),
        createdSince: query.createdSince.toISOString(),
        pageSize: '100',
      });
      const body = await send('getFeeds', (token) =>
        http.getJson(`${SP_API_ENDPOINT}${FEEDS_PATH}/feeds?${search.toString()}`, {
          operation: 'getFeeds',
          headers: headers(token),
        }),
      );
      return z
        .object({ feeds: z.array(feedSchema) })
        .parse(body)
        .feeds.map(summaryOf);
    },
    async getFeedDocument(documentId) {
      const { url, gzip } = await documentUrl(documentId);
      const bytes = await http.getBytes(url, { operation: 'downloadFeedDocument' });
      return (gzip ? gunzipSync(bytes) : bytes).toString('utf8');
    },
    async refundEvents(orderId) {
      const body = await send('listFinancialEventsByOrderId', (token) =>
        http.getJson(
          `${SP_API_ENDPOINT}/finances/v0/orders/${encodeURIComponent(orderId)}/financialEvents`,
          { operation: 'listFinancialEventsByOrderId', headers: headers(token) },
        ),
      );
      const events = financesSchema.parse(body).payload.FinancialEvents.RefundEventList ?? [];
      return events.flatMap((event) => {
        const charges = (event.ShipmentItemAdjustmentList ?? []).flatMap(
          (item) => item.ItemChargeAdjustmentList ?? [],
        );
        const first = charges[0];
        if (!first || !event.PostedDate) return [];
        const total = charges.reduce((sum, c) => sum + c.ChargeAmount.CurrencyAmount, 0);
        return [
          {
            postedAt: new Date(event.PostedDate),
            amount: total.toFixed(2),
            currency: first.ChargeAmount.CurrencyCode,
          },
        ];
      });
    },
    order: (orderId) => options.orders.getOrder(orderId),
  };
}

function failingFeeds(error: (operation: string) => Error, sellerId: string): AmazonFeedsClient {
  const fail = (operation: string) => Promise.reject(error(operation));
  return {
    sellerId,
    submitFeed: () => fail('createFeed'),
    getFeed: () => fail('getFeed'),
    getFeeds: () => fail('getFeeds'),
    getFeedDocument: () => fail('getFeedDocument'),
    refundEvents: () => fail('listFinancialEventsByOrderId'),
    order: () => fail('getOrder'),
  };
}

let sharedOrderQuota: SpApiQuota | undefined;

export function createRealFeeds(context: RealClientContext): AmazonFeedsClient {
  const { storeId, storePlatformId: sellerId, spApi, credentialVault, clock } = context;
  if (!spApi || !credentialVault) {
    return failingFeeds(
      (operation) =>
        new ClientNotConfiguredError(
          'sp_api',
          operation,
          '没有配置 SP-API 应用凭据与主密钥（SP_API_CLIENT_ID 等）',
        ),
      sellerId ?? '',
    );
  }
  if (!storeId || !sellerId || !SELLER_ID.test(sellerId)) {
    return failingFeeds(
      (operation) =>
        new ExternalCallFailedError('sp_api', operation, {
          message: `平台标识不是亚马逊卖家 ID：${sellerId ?? ''}`,
          retryable: false,
        }),
      sellerId ?? '',
    );
  }
  // 写请求（createFeedDocument、createFeed）发往 SP-API 主机：过写操作守卫（按卖家与订单）
  const http = createHttpClient('sp_api', {
    recorder: context.callRecorder,
    storeId,
    writeGuard: { guard: context.writeGuard, storePlatformId: sellerId },
  });
  const tokens = createSpApiTokens(http, {
    storeId,
    credentials: spApi,
    vault: credentialVault,
    clock,
  });
  sharedOrderQuota ??= new SpApiQuota(clock);
  return createRealFeedsClient(http, {
    sellerId,
    tokens,
    limiter: sharedRateLimiter('sp_api_feeds', clock),
    orders: createRealAmazonOrdersClient(http, tokens, { sellerId, quota: sharedOrderQuota }),
  });
}

// ---------------------------------------------------------------- Fake

/** Fake：处理报告满这么久后出（文档：5 分钟到 8 小时；测试用 settleFeed 指定） */
export const FAKE_FEED_PROCESSING: Duration = { minutes: 5 };

/** Fake 里一个 feed 的处理结果：全部成功、部分成功、全部失败（报告有错）、FATAL、在亚马逊取消 */
export type FakeFeedOutcome = 'done' | 'partial' | 'error' | 'fatal' | 'cancelled';

interface FakeFeed {
  readonly feedId: string;
  readonly storeId: string;
  readonly feedType: AmazonFeedType;
  readonly content: string;
  readonly createdTime: Date;
  readonly orderId: string;
  outcome: FakeFeedOutcome | null;
  applied: boolean;
}

export class FakeFeeds implements FakeClient<AmazonFeedsClient> {
  readonly faults = new FaultInjector('sp_api');
  readonly #feeds = new Map<string, FakeFeed>();
  readonly #refunds = new Map<string, RefundEvent[]>();
  readonly #clock: Clock;
  readonly #orders: () => FakeAmazonOrders;
  /** 提交了几次（真的 createFeed） */
  effects = 0;

  constructor(clock: Clock, orders: () => FakeAmazonOrders) {
    this.#clock = clock;
    this.#orders = orders;
  }

  #status(feed: FakeFeed): FeedProcessingStatus {
    const waited = this.#clock.now().getTime() - feed.createdTime.getTime();
    const outcome =
      feed.outcome ?? (waited >= toMilliseconds(FAKE_FEED_PROCESSING) ? 'done' : null);
    if (outcome === null) return waited > 0 ? 'IN_PROGRESS' : 'IN_QUEUE';
    if (outcome === 'fatal') return 'FATAL';
    if (outcome === 'cancelled') return 'CANCELLED';
    this.#apply(feed, outcome);
    return 'DONE';
  }

  /** 报告成功的效果：退款记财务事件；取消把 Fake 订单置为已取消 */
  #apply(feed: FakeFeed, outcome: FakeFeedOutcome): void {
    if (feed.applied || (outcome !== 'done' && outcome !== 'partial')) return;
    feed.applied = true;
    if (feed.feedType === FEED_TYPES.refund) {
      const amounts = [
        ...feed.content.matchAll(/<Amount currency="([A-Z]{3})">([\d.]+)<\/Amount>/g),
      ];
      const list = this.#refunds.get(feed.orderId) ?? [];
      const total = amounts.reduce((sum, m) => sum + Number(m[2]), 0);
      list.push({
        postedAt: this.#clock.now(),
        amount: (-(outcome === 'partial' ? total / 2 : total)).toFixed(2),
        currency: amounts[0]?.[1] ?? 'USD',
      });
      this.#refunds.set(feed.orderId, list);
    } else if (outcome === 'done') {
      const orders = this.#orders();
      const order = orders.orders(feed.storeId).find((o) => o.orderId === feed.orderId);
      if (order) {
        orders.put(feed.storeId, { ...order, status: 'CANCELLED', updatedAt: this.#clock.now() });
      }
    }
  }

  #summary(feed: FakeFeed): FeedSummary {
    const status = this.#status(feed);
    return {
      feedId: feed.feedId,
      feedType: feed.feedType,
      processingStatus: status,
      createdTime: feed.createdTime,
      inputFeedDocumentId: `doc-in-${feed.feedId}`,
      resultFeedDocumentId: status === 'DONE' ? `doc-out-${feed.feedId}` : null,
    };
  }

  #report(feed: FakeFeed): string {
    const outcome = feed.outcome ?? 'done';
    const report: ProcessingReport =
      outcome === 'done'
        ? { processed: 1, successful: 1, withError: 0, errors: [] }
        : outcome === 'partial'
          ? {
              processed: 2,
              successful: 1,
              withError: 1,
              errors: ['部分商品行的调整金额超过可退金额'],
            }
          : { processed: 1, successful: 0, withError: 1, errors: ['订单已发货，不能取消或调整'] };
    return processingReportXml('FAKE', report);
  }

  client(storeId?: string): AmazonFeedsClient {
    if (!storeId) throw new Error('SP-API Feeds 是店铺级客户端，要给出店铺');
    const orders = (): AmazonOrdersClient => this.#orders().client(storeId);
    return {
      sellerId: `FAKE${storeId
        .slice(0, 8)
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '0')}`,
      submitFeed: async (input) => {
        try {
          await this.faults.check('createFeedDocument');
        } catch (error) {
          if (error instanceof ExternalServiceError) {
            throw new FeedNotSubmittedError('createFeedDocument', error);
          }
          throw error;
        }
        await this.faults.check('createFeed');
        const feedId = String(50_000_000_000 + this.#feeds.size + 1);
        this.#feeds.set(feedId, {
          feedId,
          storeId,
          feedType: input.feedType,
          content: input.content,
          createdTime: this.#clock.now(),
          orderId: input.orderId,
          outcome: null,
          applied: false,
        });
        this.effects += 1;
        await this.faults.afterEffect('createFeed');
        return { feedId, feedDocumentId: `doc-in-${feedId}` };
      },
      getFeed: async (feedId) => {
        await this.faults.check('getFeed');
        const feed = this.#feeds.get(feedId);
        if (!feed || feed.storeId !== storeId) {
          throw new ExternalCallFailedError('sp_api', 'getFeed', { status: 404 });
        }
        return this.#summary(feed);
      },
      getFeeds: async (query) => {
        await this.faults.check('getFeeds');
        return [...this.#feeds.values()]
          .filter(
            (f) =>
              f.storeId === storeId &&
              query.feedTypes.includes(f.feedType) &&
              f.createdTime >= query.createdSince,
          )
          .map((f) => this.#summary(f));
      },
      getFeedDocument: async (documentId) => {
        await this.faults.check('getFeedDocument');
        const [, kind, feedId] = /^doc-(in|out)-(.+)$/.exec(documentId) ?? [];
        const feed = feedId ? this.#feeds.get(feedId) : undefined;
        if (!feed) throw new ExternalCallFailedError('sp_api', 'getFeedDocument', { status: 404 });
        return kind === 'in' ? feed.content : this.#report(feed);
      },
      refundEvents: async (orderId) => {
        await this.faults.check('listFinancialEventsByOrderId');
        return this.#refunds.get(orderId) ?? [];
      },
      order: (orderId) => orders().getOrder(orderId),
    };
  }

  /** 测试：指定某个 feed 的处理结果 */
  settleFeed(feedId: string, outcome: FakeFeedOutcome): void {
    const feed = this.#feeds.get(feedId);
    if (!feed) throw new Error(`Fake Feeds 里没有这个 feed：${feedId}`);
    feed.outcome = outcome;
  }

  /** 测试：放一条财务退款事件（系统外的退款，对账线索用） */
  putRefundEvent(orderId: string, event: RefundEvent): void {
    this.#refunds.set(orderId, [...(this.#refunds.get(orderId) ?? []), event]);
  }

  /** 已提交的 feed（测试断言文档内容） */
  feeds(): readonly { feedId: string; feedType: string; content: string; orderId: string }[] {
    return [...this.#feeds.values()];
  }

  reset(): void {
    this.faults.reset();
    this.#feeds.clear();
    this.#refunds.clear();
    this.effects = 0;
  }
}

export const amazonFeedsClient = defineClient<AmazonFeedsClient, FakeFeeds>({
  system: 'sp_api_feeds',
  scope: 'store',
  createReal: createRealFeeds,
  createFake: (context) => new FakeFeeds(context.clock, () => context.fake(amazonOrdersClient)),
});
