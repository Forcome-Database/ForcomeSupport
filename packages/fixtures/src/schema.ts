import { z } from 'zod';

/*
 * 示例数据夹具的结构（产物 data/demo.json 由 scripts/fixtures/export_demo_fixture.py 从
 * design/spec/data.py 生成，不手改）。加载时按本模式校验，生成脚本与这里不一致会立即报错。
 * 业务取值（状态、渠道、处理方式、责任类型等）保留原型与 PRD 的中文写法，各模块的加载步骤自己映射到枚举。
 */

/** 带 +08:00 的 ISO 8601 时刻（原型时间都是北京时间） */
const instant = z.iso.datetime({ offset: true });
/** YYYY-MM-DD */
const day = z.iso.date();
/** 两位小数的金额字符串 */
const amount = z.string().regex(/^\d+\.\d{2}$/, '金额要写成两位小数的字符串');
const uuid = z.uuid();

export const fixtureCurrencySchema = z.enum(['USD', 'CAD', 'MXN']);

const ratioPair = z.object({ fsh: z.int().min(0).max(100), factory: z.int().min(0).max(100) });
/** 承担比例三组：产品成本 / 快递物流 / 其他费用（R-AS-08） */
const ratiosSchema = z.object({ product: ratioPair, freight: ratioPair, other: ratioPair });

/** 一个费用项：原币金额、币种、冻结的美元金额与汇率日期（美元不折算，汇率日期为 null） */
export const fixtureFeeSchema = z.object({
  amount,
  currency: fixtureCurrencySchema,
  usd: amount,
  rateDate: day.nullable(),
});

export const fixtureMemberSchema = z.object({
  id: uuid,
  key: z.string(),
  name: z.string(),
  avatar: z.string(),
  /** 原型里的角色名（中文）；加载时经 contracts 的 roleByLabel 映射到角色枚举（待办 04） */
  role: z.string(),
  dept: z.string(),
  email: z.string().nullable(),
  stores: z.string().nullable(),
  factory: z.string().nullable(),
  /** 最近登录（P20 成员表，待办 06） */
  lastLogin: instant,
});

/** 钉钉通讯录里新入职、还没分配角色的人（P20「从钉钉添加」的候选，待办 06）：只进 Fake 钉钉的通讯录，不灌成员 */
export const fixtureNewcomerSchema = z.object({
  key: z.string(),
  name: z.string(),
  dept: z.string(),
  email: z.string().nullable(),
});

export const fixtureStoreSchema = z.object({
  id: uuid,
  key: z.string(),
  name: z.string(),
  platform: z.enum(['亚马逊', 'Shopify']),
  sites: z.array(z.enum(['US', 'CA', 'MX'])),
  defaultSite: z.enum(['US', 'CA', 'MX']),
  mailbox: z.string(),
  /**
   * 进线邮箱的服务商（D-28，待办 35）：gmail / qiye163（contracts 的 MailProvider）。示例里 Forcome Auto 的 amz-auto@forcome.com
   * 是 163 企业邮箱，它的示例来信由 Fake IMAP 回放，其余邮箱由 Fake Gmail 回放
   */
  provider: z.enum(['gmail', 'qiye163']),
  /** 平台标识（亚马逊卖家 ID 或 Shopify 店铺域名），不带「卖家 ID」之类的字段名 */
  platformId: z.string(),
  /** 签名（K8，合并期待办 12）：回复末尾使用 */
  signature: z.string(),
});

/** 素材库图片（K11、K14，合并期待办 12、20）：逐步的图（data/assets/<image>）与一句文字、排查主题与匹配词、近 30 天引用次数 */
export const fixtureAssetSchema = z.object({
  id: uuid,
  code: z.string(),
  kind: z.literal('image'),
  title: z.string(),
  steps: z.array(z.object({ image: z.string(), text: z.string() })).min(1),
  topic: z.string(),
  keywords: z.array(z.string()),
});

/** 知识条目（P16，合并期待办 20）：适用店铺为店铺 key（空为全部），渠道、意图空为全部，负责人为成员 key */
export const fixtureKnowledgeEntrySchema = z.object({
  id: uuid,
  layer: z.enum(['product_facts', 'policy', 'troubleshooting', 'template', 'faq']),
  title: z.string(),
  body: z.string(),
  stores: z.array(z.string()),
  languages: z.array(z.enum(['en', 'es'])),
  channels: z.array(z.enum(['email', 'amazon'])),
  intents: z.array(z.string()),
  owner: z.string(),
  validUntil: day,
  updatedAt: instant,
  version: z.int().positive(),
});

/** 模板（K24，合并期待办 12）：渠道为平台（null 为全部），适用店铺为店铺 key（空为全部） */
export const fixtureTemplateSchema = z.object({
  id: uuid,
  name: z.string(),
  purpose: z.enum(['progress', 'notice']),
  language: z.enum(['en', 'es']),
  platform: z.enum(['amazon', 'shopify']).nullable(),
  stores: z.array(z.string()),
  body: z.string(),
  updatedAt: instant,
});

export const fixtureTicketSchema = z.object({
  no: z.string().regex(/^T-\d{8}-\d{4}$/),
  subject: z.string(),
  customer: z.string(),
  storeKey: z.string(),
  channel: z.enum(['亚马逊', 'Shopify', '邮件']),
  site: z.enum(['US', 'CA', 'MX']),
  source: z.enum(['客户', '生产厂', '其他供应商']),
  /** 6.1 的 10 个状态（中文名）；第一期示例工单按第一期数据迁移映射表换过（待回复 → 转人工，待办 02） */
  status: z.enum([
    '分诊中',
    '待审草稿',
    '待审批',
    '转人工',
    '等客户',
    '等内部',
    '等外部',
    '已解决',
    '已关闭',
    '已合并',
  ]),
  /** 转人工的原因（中文名）；其余状态为空 */
  handoffReason: z.string().nullable(),
  closeReason: z.string().nullable(),
  lastInboundAt: instant,
  order: z.string().nullable(),
  /** 发件地址（只在原型写明时有，例如生产厂来信） */
  from: z.string().nullable(),
  /** 来信的正文（直邮的两张，P05 直邮来信卡写粗体主题 + 正文，待办 17）；没有的回放时正文即主题 */
  body: z.string().nullable(),
  /**
   * 我方回复的正文，不含签名（回放时在最后一封来信 10 分钟后放进店铺邮箱「已发送」，正文之后接店铺签名）：
   * 等客户的与因「客户未回复」关闭的才有，其余为空
   */
  reply: z.string().nullable(),
  /** 原型画面在演示时刻显示的 SLA（剩余或结果）；系统按来信重新计算，这里只作核对用 */
  slaDisplay: z.object({
    text: z.string(),
    level: z.enum(['danger', 'warning', 'normal', 'none']),
    internalTarget: z.boolean(),
  }),
});

export const fixtureLedgerRowSchema = z.object({
  no: z.string().regex(/^S-\d{8}-\d{4}$/),
  status: z.enum(['进行中', '已完成', '已取消']),
  storeKey: z.string(),
  site: z.enum(['US', 'CA', 'MX']),
  order: z.string().nullable(),
  customer: z.string(),
  ticket: z.string().nullable(),
  method: z.enum(['调整安装方式', '寄配件', '退款或部分补偿']),
  responsibility: z.enum(['客户使用问题', '产品质量问题', '物流问题', '其他']),
  responsibilityReason: z.string().nullable(),
  part: z.object({ sku: z.string(), qty: z.int().positive() }).nullable(),
  factory: z.string().nullable(),
  shipper: z.enum(['易仓', '生产厂']).nullable(),
  carrier: z.string().nullable(),
  shipDate: day.nullable(),
  tracking: z.string().nullable(),
  /** 索赔对象与状态（责任为物流问题时，R-AS-08 的取值） */
  claim: z
    .object({
      target: z.enum(['承运商', '易仓']),
      state: z.enum(['待发起', '索赔中', '已赔付', '已拒赔']),
    })
    .nullable(),
  fees: z.object({
    product: fixtureFeeSchema.nullable(),
    freight: fixtureFeeSchema.nullable(),
    compensation: fixtureFeeSchema.nullable(),
    other: fixtureFeeSchema.nullable(),
  }),
  ratios: ratiosSchema,
  feeDate: day,
  completedAt: instant.nullable(),
  ownerKey: z.string(),
  registeredByKey: z.string(),
  createdVia: z.enum(['手工登记', '历史导入']),
});

export const fixtureTicketTimelineSchema = z.object({
  ticket: z.string(),
  mailbox: z.string(),
  entries: z.array(
    z.object({
      at: instant,
      direction: z.enum(['inbound', 'outbound']),
      body: z.string(),
      markedNoReply: z.object({ byKey: z.string(), at: instant }).nullable(),
    }),
  ),
  statusFlow: z.array(
    z.object({ status: z.string(), at: instant, actor: z.string(), event: z.string() }),
  ),
  sla: z.array(
    z.object({ inboundAt: instant, result: z.string(), tone: z.string(), note: z.string() }),
  ),
  autoCloseAt: instant,
  closeReason: z.string(),
  orderSyncedAt: instant,
});

/**
 * 被「标记无需回复」的示例来信（I18，data.py 的 P1_OLIVER 与 P1_EXTRA_MARKS，待办 17）：哪张工单哪个时刻到达的来信、谁在什么时刻标记。
 * 回放后由 ticket 按来信找到它，以标记人的身份在标记时刻标记（整天平移时跟着平移）
 */
export const fixtureNoReplyMarkSchema = z.object({
  ticket: z.string().regex(/^T-\d{8}-\d{4}$/),
  inboundAt: instant,
  byKey: z.string(),
  at: instant,
});

/**
 * 我方发出的自动回复（I18 的示例，data.py 的 P1_AUTO_REPLY，待办 16）：店铺邮箱对那张生产厂工单的来信自动回复，
 * 带 Auto-Submitted，不算回复（AC-P1-03）；Fake Gmail 回放进该邮箱的「已发送」
 */
export const fixtureAutoReplySchema = z.object({
  ticket: z.string().regex(/^T-\d{8}-\d{4}$/),
  from: z.string(),
  at: instant,
  headers: z.record(z.string(), z.string()),
  body: z.string(),
});

/**
 * Shopify 订单（待办 11，data.py 的 SHOPIFY_ORDERS_P1）：Fake Shopify 回放它们。状态保留 Admin API 的枚举写法；
 * 客户邮箱：data.py 写了的照用（#0991 是 Emily Chen 用另一个邮箱下的单，待办 14），没写的为 null、回放按客户名推出（同 Fake 来信）
 */
export const fixtureShopifyOrderSchema = z.object({
  name: z.string().regex(/^#\d+$/),
  storeKey: z.string(),
  customer: z.string(),
  email: z.email().nullable(),
  placedAt: instant,
  updatedAt: instant,
  lineItems: z.array(z.object({ title: z.string(), quantity: z.int().positive() })).min(1),
  total: z.object({ amount, currency: fixtureCurrencySchema }),
  financialStatus: z.string(),
  fulfillmentStatus: z.string(),
  shipTo: z.object({
    address1: z.string(),
    address2: z.string().nullable(),
    city: z.string(),
    province: z.string(),
    zip: z.string(),
    country: z.enum(['US', 'CA', 'MX']),
  }),
  tracking: z.object({ company: z.string(), number: z.string() }).nullable(),
});

/**
 * 亚马逊订单（待办 12，data.py 的 AMAZON_ORDERS_P1）：Fake SP-API 回放它们。状态保留 SP-API 的枚举写法（SHIPPED 等），履约方 MFN / AFN；
 * 收件地址只有非受限角色读得到的部分（美国站没有邮编），没有买家姓名
 */
export const fixtureAmazonOrderSchema = z.object({
  orderId: z.string().regex(/^\d{3}-\d{7}-\d{7}$/),
  storeKey: z.string(),
  site: z.enum(['US', 'CA', 'MX']),
  placedAt: instant,
  updatedAt: instant,
  lineItems: z.array(z.object({ title: z.string(), quantity: z.int().positive() })).min(1),
  total: z.object({ amount, currency: fixtureCurrencySchema }),
  status: z.string(),
  fulfillmentChannel: z.enum(['MFN', 'AFN']),
  shipBy: instant,
  deliverBy: instant,
  shipTo: z.object({
    city: z.string(),
    stateOrRegion: z.string(),
    postalCode: z.string().nullable(),
    countryCode: z.enum(['US', 'CA', 'MX']),
  }),
  tracking: z.object({ carrier: z.string(), number: z.string() }).nullable(),
});

/**
 * 物流轨迹（待办 17，data.py 的 TRACKING_P2）：Fake 17TRACK 回放它们（注册仍由系统按需发起）。事件从旧到新，阶段为 17TRACK 的事件阶段；
 * 承运商预计送达没有为 null
 */
export const fixtureTrackingSchema = z.object({
  number: z.string(),
  carrier: z.string(),
  events: z
    .array(
      z.object({
        at: instant,
        description: z.string(),
        location: z.string().nullable(),
        stage: z.string(),
      }),
    )
    .min(1),
  estimate: z.object({ from: instant.nullable(), to: instant.nullable() }).nullable(),
});

/**
 * 未归属店铺来信（I17，待办 15，data.py 的 UNASSIGNED_MAIL）：Fake Gmail 回放它们。信落在同步的店铺邮箱 mailbox 里，
 * 收件地址 to 没有登记在任何店铺（它是该邮箱的别名或转发）；toHeader 为识别依据取自的头字段——Delivered-To 时这个头写 to，
 * To 时信里没有 Delivered-To 头
 */
export const fixtureUnassignedMailSchema = z.object({
  customer: z.string(),
  subject: z.string(),
  mailbox: z.string(),
  to: z.string(),
  toHeader: z.enum(['Delivered-To', 'To']),
  fromDomain: z.string(),
  at: instant,
});

/** 站内通知（G10 周敏的面板，第一期的类型）：类型取值同 contracts 的 notificationTypes，加载时再按枚举校验 */
export const fixtureNotificationSchema = z.object({
  id: uuid,
  /** 接收人（成员 key） */
  recipientKey: z.string(),
  type: z.string(),
  title: z.string(),
  body: z.string(),
  object: z.object({ type: z.string(), id: z.string(), label: z.string() }),
  at: instant,
  read: z.boolean(),
});

/**
 * P25 模型与 P26 模型熔断卡的示例（合并期待办 07）：11 个用途的配置与近 24 小时数字（用途、思考保留 contracts 的枚举写法），
 * 摘要的主模型熔断、备用的实际型号、triage、draft、check 备用的硬规则层、排队等 AI 的来信
 */
const fixtureModelsSchema = z.object({
  uses: z.array(
    z.object({
      use: z.string(),
      primaryModel: z.string(),
      /** 备用「未配置」与嵌入、重排的「—」都为 null */
      fallbackModel: z.string().nullable(),
      /** 模型默认 default、关 off、开 on；嵌入、重排为 null */
      thinking: z.enum(['default', 'off', 'on']).nullable(),
      timeoutSeconds: z.int().positive(),
      promptVersion: z.string().nullable(),
      calls24h: z.int().nonnegative(),
      /** 0–1 */
      failureRate: z.number().min(0).max(1),
      costUsd: amount,
    }),
  ),
  breaker: z.object({ use: z.string(), openedAt: instant, reason: z.string(), probeAt: instant }),
  drift: z.array(
    z.object({
      use: z.string(),
      which: z.enum(['primary', 'fallback']),
      actualModel: z.string(),
      firstSeenAt: instant,
    }),
  ),
  fallbackHardRule: z.array(
    z.object({ use: z.string(), result: z.enum(['passed', 'failed']), at: day }),
  ),
  aiBacklog: z.object({ count: z.int().positive(), earliest: instant }),
});

/**
 * G10 一个小样的示例面板（第 59 张）：① 周敏的完整面板与补充小样 ⑧⑨⑪–⑭，只给截图核对用（e2e 按它桩出面板接口，不灌进库）
 */
export const fixtureNotificationSampleSchema = z.object({
  /** 小样编号（①、⑧、⑨、⑪–⑭） */
  sample: z.string(),
  /** 接收人（成员 key） */
  recipientKey: z.string(),
  /** 画面的当前时刻 */
  now: instant,
  /** 面板里的通知，新的在前 */
  items: z.array(fixtureNotificationSchema),
});

export const demoFixtureSchema = z.object({
  meta: z.object({
    source: z.string(),
    generator: z.string(),
    /** 演示时刻 */
    now: instant,
    timeZone: z.literal('Asia/Shanghai'),
  }),
  /** Fake 汇率：以美元为基准的演示汇率 */
  exchangeRates: z.object({
    base: z.literal('USD'),
    quotes: z.object({ MXN: amount, CAD: amount }),
  }),
  members: z.array(fixtureMemberSchema),
  directoryNewcomers: z.array(fixtureNewcomerSchema),
  stores: z.array(fixtureStoreSchema),
  factories: z.array(
    z.object({
      code: z.string(),
      scope: z.string(),
      contact: z.string(),
      head: z.string(),
      mailboxes: z.array(z.string()),
    }),
  ),
  parts: z.array(
    z.object({ sku: z.string(), name: z.string(), category: z.string(), factory: z.string() }),
  ),
  /** 责任类型的默认承担比例（R-AS-02 种子数据） */
  responsibilityRatios: z.array(z.object({ responsibility: z.string(), ratios: ratiosSchema })),
  tickets: z.array(fixtureTicketSchema),
  ledger: z.array(fixtureLedgerRowSchema),
  /** 原型用过的最大售后单序号（含第一期丢弃的待确认单）；示例台账之后新发的单号接在它后面 */
  aftersalesLastSequence: z.int().positive(),
  ticketTimeline: fixtureTicketTimelineSchema,
  autoReply: fixtureAutoReplySchema,
  noReplyMarks: z.array(fixtureNoReplyMarkSchema),
  notifications: z.array(fixtureNotificationSchema),
  notificationSamples: z.array(fixtureNotificationSampleSchema),
  shopifyOrders: z.array(fixtureShopifyOrderSchema),
  /** 示例 Shopify 应用开通了 read_all_orders 没有（K19、K20 的示例没开通：Shopify 订单只回补 60 天，待办 13） */
  shopifyReadAllOrders: z.boolean(),
  amazonOrders: z.array(fixtureAmazonOrderSchema),
  trackings: z.array(fixtureTrackingSchema),
  unassignedMail: z.array(fixtureUnassignedMailSchema),
  /**
   * AC-P1-14 的验收日（待办 24）：P17「每日工单量」下钻示例那天与两组渠道的单数（亚马逊 52、Shopify 与邮件 21，共 73）。
   * 示例工单里那天只有几张，验收时按这两个数另行构造客户来信（每封新建一张工单，当天没有重复重开）
   */
  reportAcceptance: z.object({
    date: day,
    amazon: z.int().positive(),
    shopifyEmail: z.int().positive(),
  }),
  models: fixtureModelsSchema,
  /** 回复辅助（合并期待办 12）：素材库图片、链接白名单（域名与适用店铺 key）、模板 */
  assets: z.array(fixtureAssetSchema),
  /** 知识条目（P16，合并期待办 20） */
  knowledge: z.array(fixtureKnowledgeEntrySchema),
  linkWhitelist: z.array(z.object({ domain: z.string(), stores: z.array(z.string()) })),
  templates: z.array(fixtureTemplateSchema),
});

export type DemoFixture = z.infer<typeof demoFixtureSchema>;
export type FixtureMember = z.infer<typeof fixtureMemberSchema>;
export type FixtureStore = z.infer<typeof fixtureStoreSchema>;
export type FixtureAsset = z.infer<typeof fixtureAssetSchema>;
export type FixtureKnowledgeEntry = z.infer<typeof fixtureKnowledgeEntrySchema>;
export type FixtureTemplate = z.infer<typeof fixtureTemplateSchema>;
export type FixtureTicket = z.infer<typeof fixtureTicketSchema>;
export type FixtureLedgerRow = z.infer<typeof fixtureLedgerRowSchema>;
export type FixtureFee = z.infer<typeof fixtureFeeSchema>;
export type FixtureNotification = z.infer<typeof fixtureNotificationSchema>;
export type FixtureShopifyOrder = z.infer<typeof fixtureShopifyOrderSchema>;
export type FixtureAmazonOrder = z.infer<typeof fixtureAmazonOrderSchema>;
export type FixtureUnassignedMail = z.infer<typeof fixtureUnassignedMailSchema>;
export type FixtureModels = z.infer<typeof fixtureModelsSchema>;
