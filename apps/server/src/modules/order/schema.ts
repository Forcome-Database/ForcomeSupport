import { fulfillmentChannels, platforms } from '@forcome/contracts';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgSchema,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { amount, currency, primaryId, timestamptz } from '../core';

/**
 * order 模块的数据库 schema（一个模块一个 schema，ADR 0006）；表随各期待办加入。
 * 注意 order 是 SQL 保留字：drizzle 会自动加引号，手写 SQL（如报表视图）必须写成 "order"。
 */
export const orderSchema = pgSchema('order');

/** 镜像里的一个商品行 */
export interface MirroredLineItem {
  readonly title: string;
  readonly sku: string | null;
  readonly quantity: number;
}

/**
 * 镜像里的收件地址：Shopify 有街道与邮编；亚马逊非受限角色只有城市、州、国家（加拿大、墨西哥另有邮编），其余为 null（待办 12）
 */
export interface MirroredAddress {
  readonly name: string | null;
  readonly address1: string | null;
  readonly address2: string | null;
  readonly city: string | null;
  readonly province: string | null;
  readonly zip: string | null;
  readonly country: string | null;
  readonly phone: string | null;
}

/** 镜像里的一个履约单号 */
export interface MirroredTracking {
  readonly company: string | null;
  readonly number: string | null;
}

/**
 * 本地订单镜像（规格 order、ADR 0011，待办 11 起）：平台订单的快照，一笔订单一行，以「店铺 + 平台订单号」为关联键
 * （Shopify 为 Admin API 的全局 ID，亚马逊为 AmazonOrderId，来信里写的就是它），Shopify 另存订单名（平台保证店铺内唯一，来信里写的是它）。
 * 订单名只建普通索引、不加唯一约束：万一平台那边改名撞名，也不能让整页写入失败、同步卡住；按订单名查时取平台更新时间最新的一笔。
 * 同步按平台更新时间只进不退：拉到的版本比镜像里的旧就不改。亚马逊另有履约方（MFN/AFN）与承诺时效（待办 12）；
 * 亚马逊待付款等订单还没有金额，金额与币种可以为空（两列要么都有要么都没有）。
 */
export const platformOrder = orderSchema.table(
  'platform_order',
  {
    id: primaryId(),
    storeId: uuid('store_id').notNull(),
    platform: text('platform', { enum: platforms }).notNull(),
    /** 平台订单号：Shopify 的 gid://shopify/Order/<数字>，亚马逊的 AmazonOrderId（12） */
    platformOrderId: text('platform_order_id').notNull(),
    /** 订单名（Shopify 如 #1063）；亚马逊没有 */
    name: text('name'),
    /**
     * 平台的订单状态：Shopify 为履约状态（displayFulfillmentStatus，如 FULFILLED），亚马逊为 fulfillmentStatus（如 SHIPPED、CANCELLED）
     */
    status: text('status').notNull(),
    /** 付款状态（Shopify displayFinancialStatus，如 PAID、REFUNDED） */
    financialStatus: text('financial_status'),
    cancelledAt: timestamptz('cancelled_at'),
    lineItems: jsonb('line_items').$type<MirroredLineItem[]>().notNull(),
    /** 订单金额（Shopify 订单总额；亚马逊 proceeds.grandTotal，待付款的还没有，为空） */
    totalAmount: amount('total_amount'),
    totalCurrency: currency('total_currency'),
    /** 客户邮箱（小写；亚马逊非受限角色读不到，为空）：Shopify 来信按它反查订单（R-TK-02，14） */
    customerEmail: text('customer_email'),
    /** 收件国家代码（US / CA / MX…）：Shopify 工单按它定站点（14） */
    shipCountry: text('ship_country'),
    shipAddress: jsonb('ship_address').$type<MirroredAddress>(),
    /** 履约单号（承运商 + 单号；亚马逊为 MFN 包裹的单号，O-2 待实测） */
    tracking: jsonb('tracking').$type<MirroredTracking[]>().notNull(),
    /** 亚马逊的履约方 MFN 自发货 / AFN 亚马逊配送（PRD 1.4，待办 12；取值在 contracts，P05 订单卡同用）；Shopify 为空 */
    fulfillmentChannel: text('fulfillment_channel', { enum: fulfillmentChannels }),
    /** 亚马逊的承诺发货时限（shipByWindow 的最晚时刻）；Shopify 为空 */
    promisedShipBy: timestamptz('promised_ship_by'),
    /** 亚马逊的承诺送达时限（deliverByWindow 的最晚时刻）；Shopify 为空 */
    promisedDeliveryBy: timestamptz('promised_delivery_by'),
    /** 下单时间（平台） */
    placedAt: timestamptz('placed_at').notNull(),
    /** 平台更新时间：增量同步的水位，镜像只进不退 */
    platformUpdatedAt: timestamptz('platform_updated_at').notNull(),
    /** 最近一次写入镜像的时间 */
    syncedAt: timestamptz('synced_at').notNull(),
    /**
     * 订单历史从哪一刻起完整（第 17 张）：第一次写进镜像的那一版的平台更新时间。它之前的变化镜像没见过，getOrderFacts 截到它之前的时刻
     * 返回 unrecoverable（迁移时已有的订单取当时的平台更新时间）
     */
    historySince: timestamptz('history_since').notNull(),
    createdAt: timestamptz('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('platform_order_store_order_key').on(t.storeId, t.platformOrderId),
    index('platform_order_store_name_idx')
      .on(t.storeId, t.name)
      .where(sql`${t.name} is not null`),
    index('platform_order_store_email_idx').on(t.storeId, t.customerEmail),
    check(
      'platform_order_total_pair',
      sql`(${t.totalAmount} is null) = (${t.totalCurrency} is null)`,
    ),
  ],
);

/** 数据源：Shopify 订单（11）、亚马逊订单（12） */
export const orderSources = ['shopify_orders', 'amazon_orders'] as const;
export type OrderSource = (typeof orderSources)[number];

/**
 * 订单同步记录（PRD 6.9，待办 11）：每个店铺 × 数据源一行。增量水位（平台更新时间，只在这一轮全部写进镜像后才推进）、
 * 最近一次同步成功的时间与连续失败的次数——连接状态按它算（contracts 的 syncConnectionStatus：连续 3 次失败为连接异常，
 * 从没成功过为未连接，超过 10 分钟没同步成功为同步延迟）。按店铺 ID 关联、不设外键（同 Gmail 的同步记录）。
 */
export const orderSync = orderSchema.table(
  'order_sync',
  {
    id: primaryId(),
    storeId: uuid('store_id').notNull(),
    source: text('source', { enum: orderSources }).notNull(),
    /** 增量水位：已写进镜像的订单里最晚的平台更新时间；第一次同步从开始同步的时刻起 */
    watermark: timestamptz('watermark'),
    lastSuccessAt: timestamptz('last_success_at'),
    consecutiveFailures: integer('consecutive_failures').notNull().default(0),
    /** 这一串连续失败的第 1 次（卡片「10:05 起连续 3 次」、横幅的时刻） */
    failingSince: timestamptz('failing_since'),
    /** 最近一次失败的原因（排错用） */
    lastError: text('last_error'),
    createdAt: timestamptz('created_at').notNull(),
    updatedAt: timestamptz('updated_at').notNull(),
  },
  (t) => [unique('order_sync_store_source_key').on(t.storeId, t.source)],
);

/** 订单回补（按下单时间取近 90 天）与夜间对账（按平台更新时间取近 7 天），待办 13 */
export const orderSweepKinds = ['backfill', 'reconcile'] as const;
export type OrderSweepKind = (typeof orderSweepKinds)[number];

/**
 * 订单回补与夜间对账的进度（规格 order「回补 90 天…每天夜间对账近 7 天」，待办 13）：每个店铺 × 种类一行。
 * 回补按下单时间从 since 起分页取（90 天；Shopify 没开通 read_all_orders 时 60 天，historyLimited），对账按平台更新时间从 since 起
 * 分页取（近 7 天，每晚重来一次）；每取到一页，写进镜像与推进游标在同一个事务里——中断后从游标接着取，不重不漏。
 * completedAt 有值为已完成。按店铺 ID 关联、不设外键（同订单同步记录）；店铺换了数据源时清掉（resetOrderSync）。
 */
export const orderSweep = orderSchema.table(
  'order_sweep',
  {
    id: primaryId(),
    storeId: uuid('store_id').notNull(),
    kind: text('kind', { enum: orderSweepKinds }).notNull(),
    /** 窗口天数：回补 90（Shopify 没开通 read_all_orders 时 60），对账 7 */
    windowDays: integer('window_days').notNull(),
    /** 回补窗口因平台权限缩短了（Shopify 没开通 read_all_orders）：P18 写「未开通 read_all_orders」，报表注明（24） */
    historyLimited: boolean('history_limited').notNull().default(false),
    /** 从哪个时刻起取：回补为下单时间，对账为平台更新时间 */
    since: timestamptz('since').notNull(),
    /** 下一页的游标（平台的分页令牌）；null 为从第一页起 */
    cursor: text('cursor'),
    /** 拿到游标的时刻（亚马逊的分页令牌 24 小时过期，过期了从第一页重来） */
    cursorAt: timestamptz('cursor_at'),
    /** 已取的页数（排错用：docs/部署说明.md 15.3） */
    pages: integer('pages').notNull().default(0),
    /** 取到并写进镜像（只进不退）的订单数：P18「已回补 N 笔」 */
    orders: integer('orders').notNull().default(0),
    /** 镜像因此新增或改了的订单数（排错用：日志与 docs/部署说明.md 15.3；对账时即补上与改正的笔数） */
    changed: integer('changed').notNull().default(0),
    startedAt: timestamptz('started_at').notNull(),
    completedAt: timestamptz('completed_at'),
    /** 最近一次失败的原因（排错用；不算进连接状态） */
    lastError: text('last_error'),
    /** 这一串连续失败的第 1 次（取到一页即清空）：worker 自检按它判断失败是否持续（待办 28） */
    failingSince: timestamptz('failing_since'),
    updatedAt: timestamptz('updated_at').notNull(),
  },
  (t) => [unique('order_sweep_store_kind_key').on(t.storeId, t.kind)],
);

/** 订单通知队列：亚马逊 ORDER_CHANGE 经 SQS（待办 12） */
export const orderQueues = ['amazon_orders'] as const;
export type OrderQueueName = (typeof orderQueues)[number];

/**
 * 订单通知队列的拉取与检查记录（PRD P18「第一阶段」亚马逊卡的 SQS 行，待办 12）：整个环境一个队列一行。长轮询拉取的连续失败次数
 * （连续 3 次为「拉取失败」，拉取成功清零）与每分钟检查一次的等待拉取的通知数（达到 10 条为「积压」）；只影响卡上的这一行，
 * 不进连接状态（contracts 的 orderQueueStatus）。
 */
export const orderQueue = orderSchema.table('order_queue', {
  id: primaryId(),
  name: text('name', { enum: orderQueues }).notNull().unique('order_queue_name_key'),
  consecutiveFailures: integer('consecutive_failures').notNull().default(0),
  /** 这一串连续拉取失败的第 1 次 */
  failingSince: timestamptz('failing_since'),
  lastError: text('last_error'),
  /** 最近一次检查时等待拉取的通知数（SQS 的 ApproximateNumberOfMessages） */
  backlog: integer('backlog'),
  checkedAt: timestamptz('checked_at'),
  updatedAt: timestamptz('updated_at').notNull(),
});

/**
 * 订单历史的种类（规格 3.4 platform_order_event，第 17 张）：履约（含履约状态的变化与单号）、退款（含付款状态变成已退款）、取消、改地址；
 * payment 为付款状态的其他变化（待付款 → 已付款等），只为截断时撤回用，事实里不单列
 */
export const orderEventKinds = [
  'fulfillment',
  'refund',
  'cancellation',
  'address_change',
  'payment',
] as const;
export type OrderEventKind = (typeof orderEventKinds)[number];

/**
 * 历史记录的时间从哪来：event 为平台给这条记录的时间（Shopify 履约与退款的 createdAt、cancelledAt）；version 为看到这个变化的那一版的
 * 平台更新时间（变化发生在它之前，不晚于它；亚马逊与 Shopify 的改地址、状态变化只能这样记）
 */
export const orderEventTimeSources = ['event', 'version'] as const;
export type OrderEventTimeSource = (typeof orderEventTimeSources)[number];

/** 一个字段的前后值 */
export interface FieldChange<T> {
  readonly from: T;
  readonly to: T;
}

/** 一条历史改了订单的哪些字段（截断时把 asOf 之后的从后往前撤回 from；时间写 ISO） */
export interface OrderStateChanges {
  readonly status?: FieldChange<string>;
  readonly financialStatus?: FieldChange<string | null>;
  readonly cancelledAt?: FieldChange<string | null>;
  readonly shipAddress?: FieldChange<MirroredAddress | null>;
  readonly shipCountry?: FieldChange<string | null>;
  readonly tracking?: FieldChange<MirroredTracking[]>;
}

export interface OrderEventDetail {
  /** 改了的字段（第一次写进镜像时记下的平台历史没有前值，为空） */
  readonly changes: OrderStateChanges;
  /** 履约：这一次发出的单号 */
  readonly tracking?: readonly MirroredTracking[];
  /** 退款：金额与币种代码（Shopify 的 Refund，币种照平台原值；按付款状态推出的没有金额，为 null） */
  readonly amount?: { readonly amount: string; readonly currency: string } | null;
}

/**
 * 订单的履约、退款、取消、改地址记录（规格 3.4 `order.platform_order_event`，第 17 张）：镜像之外逐条留历史，带平台时间戳，
 * getOrderFacts 按它把订单截到来信时刻。写镜像时与镜像同一事务记：Shopify 的履约与退款按平台记录的 id 与 createdAt
 * （key 为平台 id），取消按 cancelledAt；其余变化（状态、付款状态、收件地址、单号）按这一版的平台更新时间记（key 为种类 + 版本时间）。
 * 同一条重复拉取不重复记（唯一键）。按「店铺 + 平台订单号」关联镜像
 */
export const platformOrderEvent = orderSchema.table(
  'platform_order_event',
  {
    id: primaryId(),
    storeId: uuid('store_id').notNull(),
    platformOrderId: text('platform_order_id').notNull(),
    kind: text('kind', { enum: orderEventKinds }).notNull(),
    /** 去重键：平台记录的 id（Shopify 履约、退款），或「版本时间」 */
    key: text('key').notNull(),
    /** 发生的时刻（平台时间） */
    occurredAt: timestamptz('occurred_at').notNull(),
    timeSource: text('time_source', { enum: orderEventTimeSources }).notNull(),
    detail: jsonb('detail').$type<OrderEventDetail>().notNull(),
    /** 看到它的那一版的平台更新时间 */
    platformUpdatedAt: timestamptz('platform_updated_at').notNull(),
    recordedAt: timestamptz('recorded_at').notNull(),
  },
  (t) => [
    unique('platform_order_event_key').on(t.storeId, t.platformOrderId, t.kind, t.key),
    index('platform_order_event_order_idx').on(t.storeId, t.platformOrderId, t.occurredAt),
  ],
);

/**
 * 运单在 17TRACK 的注册状态（第 17 张，协调者 2026-12-06 定 Q1）：待注册（来信关联到订单或打开订单卡时记下，order.register_tracking
 * 去注册）、已注册（占了额度，tracking_poll 每 4 小时取轨迹）、没受理（17TRACK 拒了，原因在 rejectedReason，不再重试）
 */
export const trackingRegistrations = ['pending', 'registered', 'rejected'] as const;
export type TrackingRegistration = (typeof trackingRegistrations)[number];

/**
 * 运单（规格 3.4 `order.tracking`，第 17 张）：运单号、承运商、17TRACK 注册状态、预计送达。一个单号一行、只注册一次（唯一键；
 * 同一单号出现在几笔订单上也只占一次额度）。按需注册（协调者 Q1）：来信归入工单并关联到订单、工单打开订单卡时注册，新发货不自动注册，
 * 回补与夜间对账带进来的历史单号不注册。轨迹事件在 tracking_event；这里另存最后一条事件与签收时间（订单卡与在途判断用）
 */
export const tracking = orderSchema.table('tracking', {
  id: primaryId(),
  number: text('number').notNull().unique('tracking_number_key'),
  /** 平台给的承运商名（UPS、Estafeta…） */
  carrier: text('carrier'),
  /** 17TRACK 的承运商代码（注册后由 17TRACK 识别） */
  carrierCode: integer('carrier_code'),
  registration: text('registration', { enum: trackingRegistrations }).notNull(),
  registeredAt: timestamptz('registered_at'),
  rejectedReason: text('rejected_reason'),
  /** 17TRACK 的主状态（NotFound、InTransit、Delivered…）；还没取到为空 */
  trackStatus: text('track_status'),
  /** 签收时刻（签收事件的时间） */
  deliveredAt: timestamptz('delivered_at'),
  /** 承运商预计送达（17TRACK time_metrics.estimated_delivery_date 的起止；没有为空） */
  estimatedDeliveryFrom: timestamptz('estimated_delivery_from'),
  estimatedDeliveryTo: timestamptz('estimated_delivery_to'),
  /** 最后一条轨迹事件（订单卡「最后扫描」） */
  lastEventAt: timestamptz('last_event_at'),
  lastEventLocation: text('last_event_location'),
  lastEventDescription: text('last_event_description'),
  /** 最近一次取轨迹成功的时刻（事实芯片「17TRACK · 09-10 15:58 查询」；按需查询的节流） */
  lastQueriedAt: timestamptz('last_queried_at'),
  createdAt: timestamptz('created_at').notNull(),
  updatedAt: timestamptz('updated_at').notNull(),
});

/** 轨迹事件（规格 3.4 `order.tracking_event`）：事件时间、描述、地点、阶段；同一单号同一时刻同一描述只记一次 */
export const trackingEvent = orderSchema.table(
  'tracking_event',
  {
    id: primaryId(),
    trackingId: uuid('tracking_id')
      .notNull()
      .references(() => tracking.id),
    at: timestamptz('at').notNull(),
    description: text('description').notNull(),
    location: text('location'),
    /** 17TRACK 的事件阶段（PickedUp、Delivered…）；没有为空 */
    stage: text('stage'),
    recordedAt: timestamptz('recorded_at').notNull(),
  },
  (t) => [unique('tracking_event_key').on(t.trackingId, t.at, t.description)],
);
