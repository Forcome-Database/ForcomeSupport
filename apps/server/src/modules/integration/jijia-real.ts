import { z } from 'zod';
import type { RealClientContext } from './definition';
import { ClientNotConfiguredError, ExternalCallFailedError } from './faults';
import { createHttpClient, type HttpClient } from './http';
import {
  JIJIA_CODES,
  JIJIA_RATE_PLANS,
  type JijiaClient,
  type JijiaFoStatus,
  type JijiaFulfillmentOrder,
  type JijiaOperation,
} from './jijia';
import { RateLimiter, takeToken } from './rate-limit';

/*
 * 积加的真实现（开放平台文档 https://open.gerpgo.com/document ，待办 23）：
 * - 令牌：POST {基地址}/api_token {appId, appKey} → data.accessToken（有效 expiresIn 秒）；请求头 accessToken。令牌提前 5 分钟换新，
 *   业务接口返回 40005（令牌失效）时换新令牌再调一次。换令牌与列表查询都是 POST，标 readOnly（不改积加数据）；只有建补单过写操作守卫，
 *   守卫的目标是补单所属店铺的平台标识与原平台订单号（积加是全局客户端，按单判断白名单）。
 * - 响应体 {code, data, messages, traceId}：code 200 为成功，其余按业务错误码翻译（同统一动作的错误规则）：
 *   90008 限流 → 429（可重试）；50001 获取令牌失败、50095 无可用节点 → 503（网关没转给 ERP，未处理，补单动作的 notProcessed 认它们）；
 *   50091、50096–50099 网关超时一类 → 504（ERP 可能已处理：补单记结果不明）；60001 余额不足、40302 IP 不在白名单、40403 没有权限、
 *   401 → 403（不可重试）；其余 → 400（不可重试）。
 * - 限速：本进程的令牌桶，按 JIJIA_RATE_PLANS（补单与列表每秒 1 次、库存每秒 2 次）排队，等不及以 RateLimitWaitError 结束（不发请求）。
 * 基地址与凭据来自运行配置 JIJIA_BASE_URL、JIJIA_APP_ID、JIJIA_APP_KEY（没配置时调用以「未配置」失败，连接状态为未连接）。
 */

const envelopeSchema = z.object({
  code: z.union([z.number(), z.string()]),
  data: z.unknown().optional(),
  messages: z.array(z.string()).nullish(),
});

const tokenSchema = z.object({ accessToken: z.string(), expiresIn: z.number() });

const pageSchema = z.object({
  total: z.number().optional(),
  rows: z.array(z.unknown()).nullish(),
});

const foRowSchema = z.object({
  foOrderNo: z.string(),
  sourceOrderNo: z.string().nullish(),
  soOrderNo: z.string().nullish(),
  foOrderStatus: z.string(),
  warehouseRefCode: z.string().nullish(),
  thirdWarehouseFlag: z.string().nullish(),
  executionErrorMessage: z.string().nullish(),
  errorInfoList: z.array(z.string()).nullish(),
  updateTime: z.string().nullish(),
  foOrderLogisticsInfoVO: z.object({ trackingNo: z.string().nullish() }).nullish(),
  orderItems: z.array(z.object({ outOfStockFlag: z.string().nullish() })).nullish(),
});

const soRowSchema = z.object({
  soOrderNo: z.string(),
  sourceOrderNo: z.string().nullish(),
  sourceChannel: z.string().nullish(),
  createTime: z.string().nullish(),
});

const inventoryRowSchema = z.object({
  sku: z.string(),
  warehouseId: z.coerce.number(),
  warehouseName: z.string().nullish(),
  goodAvailableQuantity: z.number().nullish(),
  inboundQuantity: z.number().nullish(),
});

/** 令牌提前多久换新 */
const TOKEN_MARGIN_MS = 5 * 60_000;

/** 业务错误码 → 统一的外部错误（规则见文件头） */
export function jijiaError(operation: string, code: string, messages: readonly string[]): Error {
  const text = `${messages.join('；') || '积加返回错误'}（${code}）`;
  const failed = (status: number, retryable?: boolean) =>
    new ExternalCallFailedError('jijia', operation, {
      status,
      code,
      message: text,
      ...(retryable === undefined ? {} : { retryable }),
    });
  if (code === JIJIA_CODES.rateLimited) return failed(429);
  if (code === JIJIA_CODES.tokenFetchFailed || code === JIJIA_CODES.noNode) return failed(503);
  if ((JIJIA_CODES.gatewayTimeouts as readonly string[]).includes(code)) return failed(504);
  if (
    code === JIJIA_CODES.balance ||
    code === JIJIA_CODES.ipDenied ||
    code === JIJIA_CODES.forbidden ||
    code === '401'
  ) {
    return failed(403, false);
  }
  if (code === JIJIA_CODES.tokenExpired) return failed(401, true);
  return failed(400, false);
}

function foOf(row: z.infer<typeof foRowSchema>): JijiaFulfillmentOrder {
  return {
    foOrderNo: row.foOrderNo,
    sourceOrderNo: row.sourceOrderNo ?? '',
    soOrderNo: row.soOrderNo ?? null,
    status: row.foOrderStatus as JijiaFoStatus,
    warehouseRefCode: row.warehouseRefCode || null,
    thirdWarehouseFlag: row.thirdWarehouseFlag === 'Y' ? 'Y' : 'N',
    trackingNo: row.foOrderLogisticsInfoVO?.trackingNo || null,
    outOfStock: (row.orderItems ?? []).some((item) => item.outOfStockFlag === 'Y'),
    executionErrorMessage: row.executionErrorMessage || null,
    errorInfoList: row.errorInfoList ?? [],
    updateTime: row.updateTime ?? '',
  };
}

export function createRealJijia(
  context: RealClientContext,
  options: { http?: HttpClient; limiter?: RateLimiter } = {},
): JijiaClient {
  const config = context.jijia;
  const http =
    options.http ??
    createHttpClient('jijia', {
      recorder: context.callRecorder,
      writeGuard: { guard: context.writeGuard, storePlatformId: null },
    });
  const limiter = options.limiter ?? new RateLimiter('jijia', context.clock);
  let token: { value: string; expiresAt: number } | null = null;

  function configured(operation: string) {
    if (!config) {
      throw new ClientNotConfiguredError(
        'jijia',
        operation,
        '积加没有配置（JIJIA_BASE_URL、JIJIA_APP_ID、JIJIA_APP_KEY）',
      );
    }
    return config;
  }

  async function accessToken(operation: string): Promise<string> {
    const { baseUrl, appId, appKey } = configured(operation);
    if (token && token.expiresAt - TOKEN_MARGIN_MS > context.clock.now().getTime()) {
      return token.value;
    }
    const raw = await http.postJson(
      `${baseUrl}/api_token`,
      { appId, appKey },
      { operation: 'api_token', readOnly: true, secretResponse: true },
    );
    const envelope = envelopeSchema.parse(raw);
    if (String(envelope.code) !== '200') {
      throw jijiaError('api_token', String(envelope.code), envelope.messages ?? []);
    }
    const data = tokenSchema.parse(envelope.data);
    token = {
      value: data.accessToken,
      expiresAt: context.clock.now().getTime() + data.expiresIn * 1000,
    };
    return token.value;
  }

  async function call(
    path: string,
    operation: JijiaOperation,
    body: unknown,
    write?: { readonly storePlatformId: string | null; readonly orderId: string },
  ): Promise<unknown> {
    const { baseUrl } = configured(operation);
    await takeToken(limiter, 'jijia', operation, JIJIA_RATE_PLANS[operation]);
    for (let round = 0; ; round += 1) {
      const raw = await http.postJson(`${baseUrl}${path}`, body, {
        operation,
        headers: { accessToken: await accessToken(operation) },
        ...(write
          ? { storePlatformId: write.storePlatformId, orderId: write.orderId }
          : { readOnly: true }),
      });
      const envelope = envelopeSchema.parse(raw);
      const code = String(envelope.code);
      if (code === '200') return envelope.data;
      if (code === JIJIA_CODES.tokenExpired && round === 0) {
        token = null;
        continue;
      }
      throw jijiaError(operation, code, envelope.messages ?? []);
    }
  }

  return {
    async createReissueOrder(order) {
      const { reissue } = configured('mfnOrder.create');
      if (reissue.warehouseId === null) {
        throw new ClientNotConfiguredError(
          'jijia',
          'mfnOrder.create',
          '没有配置补单发货的易仓仓库（JIJIA_WAREHOUSE_ID）',
        );
      }
      const shopId =
        order.guard.storePlatformId === null
          ? undefined
          : reissue.shopIds[order.guard.storePlatformId];
      const r = order.receiver;
      const data = await call(
        '/fulfillment/order/mfnOrder/create/V2',
        'mfnOrder.create',
        {
          accessMode: 'INTERFACE',
          orderType: 'REISSUE',
          sourceChannel: reissue.sourceChannel,
          sourceCode: order.reference,
          erpOrderCode: order.reference,
          ...(shopId ? { shopId } : {}),
          marketId: reissue.marketId,
          sellerRemark: order.sellerRemark,
          receiverAddress: {
            receiveName: r.name,
            ...(r.phone ? { receivePhone: r.phone } : {}),
            ...(r.email ? { receiveEmail: r.email } : {}),
            countryCode: r.country,
            ...(r.province ? { province: r.province } : {}),
            city: r.city,
            receivePostalCode: r.postalCode,
            address: [r.address1, r.address2].filter(Boolean).join(' '),
          },
          detailList: order.lines.map((line, index) => ({
            sku: line.sku,
            expectedQuantity: line.quantity,
            sourceLineNo: String(index + 1),
            amount: 0,
          })),
          wlcmd: { warehouseId: reissue.warehouseId },
        },
        order.guard,
      );
      return z.object({ orderCode: z.string() }).parse(data);
    },

    async listFulfillmentOrders(query) {
      const data = pageSchema.parse(
        await call('/fulfillment/order/foOrder/page', 'foOrder.page', {
          page: query.page ?? 1,
          pagesize: query.pageSize ?? 100,
          orderType: ['REISSUE'],
          ...(query.sourceCodes ? { sourceCode: [...query.sourceCodes] } : {}),
          ...(query.updatedSince ? { updateTimeAfter: query.updatedSince } : {}),
        }),
      );
      const rows = (data.rows ?? []).map((row) => foOf(foRowSchema.parse(row)));
      return { total: data.total ?? rows.length, rows };
    },

    async listSalesOrders(query) {
      const { reissue } = configured('soOrder.page');
      const data = pageSchema.parse(
        await call('/fulfillment/order/soOrder/page', 'soOrder.page', {
          page: query.page ?? 1,
          pagesize: 100,
          ...(query.soOrderNos ? { soOrderNo: [...query.soOrderNos] } : {}),
          ...(query.createdFrom ? { createTimeAfter: query.createdFrom } : {}),
          ...(query.createdTo ? { createTimeBefore: query.createdTo } : {}),
          sourceChannel: [reissue.sourceChannel],
        }),
      );
      const rows = (data.rows ?? []).map((raw) => {
        const row = soRowSchema.parse(raw);
        return {
          soOrderNo: row.soOrderNo,
          sourceOrderNo: row.sourceOrderNo ?? '',
          sourceChannel: row.sourceChannel ?? '',
          createTime: row.createTime ?? '',
        };
      });
      return { total: data.total ?? rows.length, rows };
    },

    async inventory(query) {
      const data = pageSchema.parse(
        await call('/purchase/store/inventory/page', 'inventory.page', {
          page: 1,
          pagesize: 100,
          skuList: [...query.skus],
          ...(query.warehouseIds ? { warehouseIds: [...query.warehouseIds] } : {}),
        }),
      );
      return (data.rows ?? []).map((raw) => {
        const row = inventoryRowSchema.parse(raw);
        return {
          sku: row.sku,
          warehouseId: row.warehouseId,
          warehouseName: row.warehouseName ?? '',
          available: row.goodAvailableQuantity ?? 0,
          inbound: row.inboundQuantity ?? 0,
        };
      });
    },
  };
}
