import { toMilliseconds, type Clock, type Duration } from '../core';
import { defineClient, type FakeClient } from './definition';
import { ExternalCallFailedError, FaultInjector } from './faults';
import { createRealJijia } from './jijia-real';

/*
 * 积加 ERP（全局客户端，规格 6.2「积加」、待办 23；易仓经积加对接，本系统不直连易仓接口）：
 * - 建售后出库单：「自发货订单新增 V2」POST /fulfillment/order/mfnOrder/create/V2，orderType = REISSUE（补单发货），
 *   wlcmd.warehouseId = 易仓仓库；sourceCode 与 erpOrderCode 写我们的 FS-ref（文档：sourceCode + sourceChannel 唯一，
 *   同一个参考号第二次建单被积加拒绝——幂等由积加兜住）。返回 orderCode（销售订单号）。
 * - 配货单列表 POST /fulfillment/order/foOrder/page：按 sourceCode（行上为 sourceOrderNo）或更新日期分页；轮询判回执
 *   （integration.jijia_poll）与对账用它，没有待查回执时也按更新日期调一次（兼作积加的连接状态，规格 3.2）。
 * - 销售订单列表 POST /fulfillment/order/soOrder/page：配货单生成前对账用（按 soOrderNo，或按创建日 + 来源渠道比 sourceOrderNo）。
 * - 查库存 POST /purchase/store/inventory/page（仓库类，每秒 2 次）。
 * 限流（文档 defaultLimitMax）：补单、配货单列表、销售订单列表每秒 1 次，库存每秒 2 次；超了积加返回 code 90008。
 * 真实现在 jijia-real.ts；Fake 照文档仿真（规格 6.1、6.2）：补单异步——建单后配货单先待处理，「已推送易仓且未缺货」
 * （warehouseRefCode 有值、thirdWarehouseFlag = Y、明细没有缺货标识）或缺货、推单失败、取消由测试 settle 指定，没指定的
 * 提交满 FAKE_PUSH_AFTER 后自动推送成功（开发环境演示用）；同一 sourceCode + sourceChannel 第二次建单报重复；余额不足、
 * 权限不够、IP 白名单、限流由故障注入给出对应的业务错误码。
 * 按假设实现、要真实环境核对的（记进待办 23 Comments 与真实环境验收矩阵）：重复建单的错误码与文案（文档没列，Fake 用 50000
 * 「平台单号已存在」）；配货单行上的 sourceOrderNo 就是建单时的 sourceCode；网关基地址（文档只给出 gateway.apist.gerpgo.com）。
 */

/** 积加的业务错误码（响应体的 code；文档「错误码」与网关说明）。200 为成功 */
export const JIJIA_CODES = {
  /** 接口限流（每秒次数超了）：未处理，可重试 */
  rateLimited: '90008',
  /** 获取令牌失败：网关没转给 ERP，未处理 */
  tokenFetchFailed: '50001',
  /** 无可用节点：网关没转给 ERP，未处理 */
  noNode: '50095',
  /** accessToken 失效：换令牌后重试一次 */
  tokenExpired: '40005',
  /** 网关超时一类（ERP 可能已处理）：结果不明 */
  gatewayTimeouts: ['50091', '50096', '50097', '50098', '50099'],
  /** 余额不足 */
  balance: '60001',
  /** IP 不在白名单 */
  ipDenied: '40302',
  /** 没有接口权限 */
  forbidden: '40403',
  /** 重复建单（同一 sourceCode + sourceChannel）：文档没列错误码，按假设 */
  duplicate: '50000',
} as const;

/** 收件人（补单发到客户手里：亚马逊订单收件人由积加读回，P18 积加卡第一行） */
export interface JijiaReceiver {
  readonly name: string;
  readonly phone: string | null;
  readonly email: string | null;
  /** 国家代码（ISO 3166-1 alpha-2） */
  readonly country: string;
  readonly province: string | null;
  readonly city: string;
  readonly postalCode: string;
  readonly address1: string;
  readonly address2: string | null;
}

/**
 * 补单（售后出库单）的请求。来源渠道、积加店铺、站点、易仓仓库是运行配置（JIJIA_SOURCE_CHANNEL 等，协调者 2026-12-05 答 Q6：
 * 《积加技术问题清单》1–3 条待答复，先做成配置），由真实现按配置填，不经动作输入
 */
export interface JijiaReissueOrder {
  /** 我们的参考号 FS-ref：sourceCode 与 erpOrderCode 都写它 */
  readonly reference: string;
  /** 客服备注：原平台订单号与说明 */
  readonly sellerRemark: string;
  readonly receiver: JijiaReceiver;
  readonly lines: readonly { readonly sku: string; readonly quantity: number }[];
  /** 写操作守卫的目标：该店铺的平台标识与原平台订单号（积加是全局客户端，按补单所属店铺判断白名单） */
  readonly guard: { readonly storePlatformId: string | null; readonly orderId: string };
}

/** 配货单的履约状态（foOrderStatus） */
export type JijiaFoStatus =
  | 'PENDING'
  | 'STAY_CONFIRM'
  | 'NOTICE_DISTRIBUTION'
  | 'SHIPPING'
  | 'SHIPPED'
  | 'CANCELED'
  | 'CHECKED'
  | 'ALREADY_DELIVERY'
  | 'DELETE';

/** 配货单（列表的一行里回执要的字段） */
export interface JijiaFulfillmentOrder {
  readonly foOrderNo: string;
  /** 平台单号：补单建单时的 sourceCode（我们的 FS-ref） */
  readonly sourceOrderNo: string;
  readonly soOrderNo: string | null;
  readonly status: JijiaFoStatus;
  /** 仓库单号：有值表示已推送到三方仓（易仓） */
  readonly warehouseRefCode: string | null;
  readonly thirdWarehouseFlag: 'Y' | 'N';
  readonly trackingNo: string | null;
  /** 明细里有缺货标识 Y 的行 */
  readonly outOfStock: boolean;
  /** 执行错误信息与错误信息列表（推单失败） */
  readonly executionErrorMessage: string | null;
  readonly errorInfoList: readonly string[];
  readonly updateTime: string;
}

/** 销售订单（列表的一行里对账要的字段） */
export interface JijiaSalesOrder {
  readonly soOrderNo: string;
  readonly sourceOrderNo: string;
  readonly sourceChannel: string;
  readonly createTime: string;
}

/** 库存（一个 SKU 在一个仓库） */
export interface JijiaInventoryRow {
  readonly sku: string;
  readonly warehouseId: number;
  readonly warehouseName: string;
  /** 可用量（良品可用量 goodAvailableQuantity） */
  readonly available: number;
  /** 在途量 */
  readonly inbound: number;
}

export interface JijiaPage<T> {
  readonly total: number;
  readonly rows: readonly T[];
}

export interface JijiaClient {
  /** 建补单（售后出库单）；返回积加的销售订单号 */
  createReissueOrder(order: JijiaReissueOrder): Promise<{ readonly orderCode: string }>;
  /** 配货单列表：按 sourceCode（最多 100 个）或更新日期（yyyy-MM-dd，北京时间）起分页 */
  listFulfillmentOrders(query: {
    readonly sourceCodes?: readonly string[];
    readonly updatedSince?: string;
    readonly page?: number;
    readonly pageSize?: number;
  }): Promise<JijiaPage<JijiaFulfillmentOrder>>;
  /** 销售订单列表：按销售订单号，或按创建日（yyyy-MM-dd，北京时间）；只列配置的来源渠道 */
  listSalesOrders(query: {
    readonly soOrderNos?: readonly string[];
    readonly createdFrom?: string;
    readonly createdTo?: string;
    readonly page?: number;
  }): Promise<JijiaPage<JijiaSalesOrder>>;
  /** 查库存（SKU 最多 50 个） */
  inventory(query: {
    readonly skus: readonly string[];
    readonly warehouseIds?: readonly number[];
  }): Promise<readonly JijiaInventoryRow[]>;
}

/** 积加的用量计划（文档 defaultLimitMax，每秒几次）：补单与列表 1，仓库类 2 */
export const JIJIA_RATE_PLANS = {
  'mfnOrder.create': { rate: 1, burst: 1 },
  'foOrder.page': { rate: 1, burst: 1 },
  'soOrder.page': { rate: 1, burst: 1 },
  'inventory.page': { rate: 2, burst: 2 },
} as const;
export type JijiaOperation = keyof typeof JIJIA_RATE_PLANS;

/** Fake 的来源渠道（真实现取运行配置 JIJIA_SOURCE_CHANNEL，默认 CUSTOM 自定义） */
export const FAKE_SOURCE_CHANNEL = 'CUSTOM';

/** Fake：没指定结果的补单提交满这么久后自动推送成功（开发环境演示；测试用 settle 指定） */
export const FAKE_PUSH_AFTER: Duration = { minutes: 10 };

/** Fake 里补单的结果：推送成功、缺货、推单失败、在积加取消 */
export type FakeReissueOutcome = 'pushed' | 'out_of_stock' | 'push_failed' | 'canceled';

interface FakeReissue {
  readonly order: JijiaReissueOrder;
  readonly soOrderNo: string;
  readonly foOrderNo: string;
  readonly createdAt: Date;
  outcome: FakeReissueOutcome | null;
  updatedAt: Date;
}

/** 北京时间的日期 yyyy-MM-dd */
function beijingDate(at: Date): string {
  return new Date(at.getTime() + 8 * 3_600_000).toISOString().slice(0, 10);
}

function beijingDateTime(at: Date): string {
  return new Date(at.getTime() + 8 * 3_600_000).toISOString().slice(0, 19).replace('T', ' ');
}

export class FakeJijia implements FakeClient<JijiaClient> {
  readonly faults = new FaultInjector('jijia');
  /** 按 sourceChannel × sourceCode */
  readonly #reissues = new Map<string, FakeReissue>();
  readonly #inventory: JijiaInventoryRow[] = [];
  readonly #clock: Clock;
  /** 真的建了单的次数（测试断言「只建一次」） */
  effects = 0;
  /** 每秒次数超了的模拟：打开后同一秒内超过 JIJIA_RATE_PLANS 的调用返回 90008（默认关，测试按需打开） */
  simulateRateLimit = false;
  readonly #window = new Map<string, { second: number; count: number }>();

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  #rate(operation: JijiaOperation): void {
    if (!this.simulateRateLimit) return;
    const second = Math.floor(this.#clock.now().getTime() / 1000);
    const seen = this.#window.get(operation);
    const count = seen && seen.second === second ? seen.count + 1 : 1;
    this.#window.set(operation, { second, count });
    if (count > JIJIA_RATE_PLANS[operation].rate) {
      throw new ExternalCallFailedError('jijia', operation, {
        status: 429,
        code: JIJIA_CODES.rateLimited,
        message: '接口限流（90008）',
      });
    }
  }

  /** 补单当前的结果：指定了的按指定；没指定的提交满 FAKE_PUSH_AFTER 自动推送成功 */
  #outcome(reissue: FakeReissue): FakeReissueOutcome | null {
    if (reissue.outcome) return reissue.outcome;
    const waited = this.#clock.now().getTime() - reissue.createdAt.getTime();
    return waited >= toMilliseconds(FAKE_PUSH_AFTER) ? 'pushed' : null;
  }

  #fo(reissue: FakeReissue): JijiaFulfillmentOrder {
    const outcome = this.#outcome(reissue);
    const pushed = outcome === 'pushed';
    return {
      foOrderNo: reissue.foOrderNo,
      sourceOrderNo: reissue.order.reference,
      soOrderNo: reissue.soOrderNo,
      status: outcome === 'canceled' ? 'CANCELED' : pushed ? 'NOTICE_DISTRIBUTION' : 'PENDING',
      warehouseRefCode:
        pushed || outcome === 'out_of_stock' ? `EC${reissue.foOrderNo.slice(2)}` : null,
      thirdWarehouseFlag: 'Y',
      trackingNo: pushed ? `1Z${reissue.foOrderNo.slice(-10)}` : null,
      outOfStock: outcome === 'out_of_stock',
      executionErrorMessage: outcome === 'push_failed' ? '推送易仓失败：SKU 未在易仓建档' : null,
      errorInfoList: outcome === 'push_failed' ? ['SKU 未在易仓建档'] : [],
      updateTime: beijingDateTime(reissue.updatedAt),
    };
  }

  client(): JijiaClient {
    return {
      createReissueOrder: async (order) => {
        await this.faults.check('mfnOrder.create');
        this.#rate('mfnOrder.create');
        const key = `${FAKE_SOURCE_CHANNEL} × ${order.reference}`;
        if (this.#reissues.has(key)) {
          throw new ExternalCallFailedError('jijia', 'mfnOrder.create', {
            status: 200,
            code: JIJIA_CODES.duplicate,
            message: `平台单号已存在（${JIJIA_CODES.duplicate}）：${order.reference}`,
            retryable: false,
          });
        }
        const seq = String(this.#reissues.size + 1).padStart(4, '0');
        const now = this.#clock.now();
        const stamp = beijingDateTime(now).replace(/[- :]/g, '').slice(2);
        this.#reissues.set(key, {
          order,
          soOrderNo: `SO${stamp}${seq}`,
          foOrderNo: `FO${stamp}${seq}`,
          createdAt: now,
          updatedAt: now,
          outcome: null,
        });
        this.effects += 1;
        await this.faults.afterEffect('mfnOrder.create');
        return { orderCode: `SO${stamp}${seq}` };
      },
      listFulfillmentOrders: async (query) => {
        await this.faults.check('foOrder.page');
        this.#rate('foOrder.page');
        const pageSize = query.pageSize ?? 100;
        const page = query.page ?? 1;
        const rows = [...this.#reissues.values()]
          .filter((r) => !query.sourceCodes || query.sourceCodes.includes(r.order.reference))
          .filter((r) => !query.updatedSince || beijingDate(r.updatedAt) >= query.updatedSince)
          .map((r) => this.#fo(r));
        return { total: rows.length, rows: rows.slice((page - 1) * pageSize, page * pageSize) };
      },
      listSalesOrders: async (query) => {
        await this.faults.check('soOrder.page');
        this.#rate('soOrder.page');
        const rows = [...this.#reissues.values()]
          .filter((r) => !query.soOrderNos || query.soOrderNos.includes(r.soOrderNo))
          .filter((r) => !query.createdFrom || beijingDate(r.createdAt) >= query.createdFrom)
          .filter((r) => !query.createdTo || beijingDate(r.createdAt) <= query.createdTo)
          .map((r) => ({
            soOrderNo: r.soOrderNo,
            sourceOrderNo: r.order.reference,
            sourceChannel: FAKE_SOURCE_CHANNEL,
            createTime: beijingDateTime(r.createdAt),
          }));
        return { total: rows.length, rows };
      },
      inventory: async (query) => {
        await this.faults.check('inventory.page');
        this.#rate('inventory.page');
        return this.#inventory.filter(
          (row) =>
            query.skus.includes(row.sku) &&
            (!query.warehouseIds || query.warehouseIds.includes(row.warehouseId)),
        );
      },
    };
  }

  /** 测试与开发：指定某张补单（按参考号）的结果，配货单的更新时间同时刷新 */
  settle(reference: string, outcome: FakeReissueOutcome): void {
    const reissue = [...this.#reissues.values()].find((r) => r.order.reference === reference);
    if (!reissue) throw new Error(`Fake 积加里没有这张补单：${reference}`);
    reissue.outcome = outcome;
    reissue.updatedAt = this.#clock.now();
  }

  /** 已建的补单（按参考号；测试断言请求字段） */
  reissue(reference: string): JijiaReissueOrder | null {
    return [...this.#reissues.values()].find((r) => r.order.reference === reference)?.order ?? null;
  }

  /** 放入库存行 */
  putInventory(...rows: JijiaInventoryRow[]): void {
    this.#inventory.push(...rows);
  }

  reset(): void {
    this.faults.reset();
    this.#reissues.clear();
    this.#inventory.length = 0;
    this.#window.clear();
    this.effects = 0;
    this.simulateRateLimit = false;
  }
}

/** 积加（全局客户端）：按 CLIENT_MODE_JIJIA 选真实现或 Fake，生产默认真实现 */
export const jijiaClient = defineClient({
  system: 'jijia',
  scope: 'global',
  createReal: (context) => createRealJijia(context),
  createFake: (context) => new FakeJijia(context.clock),
});
