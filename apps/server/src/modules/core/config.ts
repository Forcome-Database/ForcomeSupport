import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { adapterModeSchema, type AdapterMode } from '@forcome/contracts';
import { z } from 'zod';

/**
 * 运行配置：静态配置来自环境变量（服务器 `.env`，ADR 0013），启动时一次性校验，缺了就拒绝启动。
 * - `APP_ENV`：production 生产；staging 开发测试环境；development 本机；test 自动化测试。
 *   开发登录、Fake 适配器等「仅非生产」的开关都以它为准。
 * - `DEV_LOGIN_ENABLED`：开发登录（绕过钉钉扫码，ADR 0010 修订），只在非生产环境可以开启。
 * - `CLIENT_MODE_<系统>`：全局外部客户端（钉钉、汇率）用真实接口还是 Fake（ADR 0009 修订），
 *   如 `CLIENT_MODE_DINGTALK=real`；不设时非生产用 fake、生产用 real，生产环境不允许 fake。
 *   店铺级客户端（Gmail、订单）按店铺配置选择，不在这里。
 * - `MAIL_SEND_ALLOWLIST_ONLY` / `MAIL_SEND_ALLOWLIST`：只向白名单发信（ADR 0013 修订）。不设时非生产环境
 *   打开、生产环境关闭；白名单为逗号分隔的完整地址或 `@域名`，空白名单表示一封也不发。
 * - `WRITE_ALLOWLIST_ONLY` / `WRITE_ALLOWLIST`：写操作守卫（规格 1.7、ADR 0013 修订）。不设时非生产环境打开、生产环境关闭；
 *   打开时只放行白名单里的店铺（平台标识：Shopify 店铺域名、亚马逊卖家 ID）或「平台标识/平台订单号」，空白名单表示一个写请求也不发。
 * - `HTTPS_PROXY` / `HTTP_PROXY`（大小写两种写法）：出站代理（ADR 0003），只校验是不是代理地址；`NO_PROXY` 不校验。
 * - `CLOCK_START`：起始时刻（带时区，如 2026-09-11T10:20:00+08:00），只在非生产环境可设：api 与 worker 的「当前时间」
 *   从它起走（core 的 startingAt），截图与演示时对上原型的演示时刻（待办 21，ADR 0008 修订）。
 * - `DINGTALK_CLIENT_ID` / `DINGTALK_CLIENT_SECRET` / `DINGTALK_AGENT_ID`：钉钉企业内部应用的凭据（用户上线时自己填进环境文件，
 *   docs/部署说明.md 第 11 节；待办 05）。钉钉用真实接口时（生产环境默认，或 `CLIENT_MODE_DINGTALK=real`）三项与下面的 `APP_BASE_URL` 必填，缺了拒绝启动；
 *   用 Fake 时不读。
 * - `APP_BASE_URL`：员工打开主应用的地址（https://内网域名[:端口]，部署时由 SITE_HOST 与 HTTPS_PORT 拼出）。钉钉工作通知卡片的「打开」
 *   拼在它后面，钉钉用真实接口时必填（待办 05，合并期）。
 * - `DINGTALK_CORP_ID`：组织的 CorpId（先决条件 8），钉钉内免登（`dd.requestAuthCode`）与卡片「打开」的钉钉打开链接要用。可以不填
 *   （先决条件到位前照常启动）：不填时主应用在钉钉里打开仍出扫码登录，卡片的「打开」是普通的 https 地址（钉钉内置浏览器打开、不免登）。
 * - `GOOGLE_SERVICE_ACCOUNT_KEY_FILE` / `GMAIL_PUBSUB_TOPIC` / `GMAIL_PUBSUB_SUBSCRIPTION`：Gmail 真实现用的 Google 服务账号密钥
 *   文件（JSON，全域委派到 4 个店铺邮箱）、watch 推送的 Pub/Sub 主题与本环境的订阅（docs/部署说明.md 第 12 节；待办 09）。
 *   三项要么都不填、要么都填（只填一部分拒绝启动）。都不填时照常启动（生产环境也一样，用户 2026-10-04 口径：缺某个外部系统的配置时
 *   系统照常可用）：真实接口的推送与邮箱调用以「未配置」失败、不算连接失败，P18 的 Gmail 与各店铺为「未连接」，不出横幅、不发通知。
 * - `SHOPIFY_CLIENT_ID` / `SHOPIFY_CLIENT_SECRET`：Shopify 自建应用（Dev Dashboard，与店铺同一组织）的客户端凭据，按店铺以
 *   client credentials 换 24 小时的访问令牌读订单（docs/部署说明.md 第 13 节；待办 11）。两项要么都不填、要么都填；都不填时照常启动
 *   （生产也一样，用户 2026-10-04 口径），真实接口的 Shopify 店铺为「未连接」，不出横幅、不发通知。
 * - `SP_API_CLIENT_ID` / `SP_API_CLIENT_SECRET`：SP-API 私有应用的 LWA 凭据（Seller Central「开发者中心」的应用，docs/部署说明.md
 *   第 14 节；待办 12）。两项要么都不填、要么都填；都不填时照常启动（生产也一样，用户 2026-10-04 口径），真实接口的亚马逊店铺为「未连接」，
 *   不出横幅、不发通知。各卖家授权的刷新令牌不在这里：用部署子命令 sp-api-token 加密存库（ADR 0013）。
 * - `AMAZON_SQS_QUEUE_URL` / `AMAZON_SQS_ACCESS_KEY_ID` / `AMAZON_SQS_SECRET_ACCESS_KEY`：接收 ORDER_CHANGE 通知的 SQS 标准队列与
 *   只能读、删这个队列的 IAM 访问密钥（区域从队列地址取，待办 12）。三项要么都不填、要么都填；都不填时照常启动，亚马逊卡的 SQS 行为
 *   「未连接」，订单靠每 4 分钟的增量兜底。生产不允许用 Fake（`CLIENT_MODE_AMAZON_SQS`）。
 * - `CREDENTIAL_MASTER_KEY`：主密钥（32 字节的 base64），动态凭据（各店铺的 Shopify 访问令牌、SP-API 刷新令牌）用它 AES-256-GCM
 *   加密后存库（ADR 0013）。填了 Shopify 或 SP-API 凭据就必填；单独填可以（先放好主密钥）。
 * - `DINGTALK_ROBOT_WEBHOOK` / `DINGTALK_ROBOT_SECRET`：运维群钉钉自定义机器人的 Webhook（带 access_token）与加签密钥（SEC 开头），
 *   worker 每分钟自检发现异常时发到这个群（待办 28，ADR 0013 修订）。全局客户端 dingtalk_robot 按 `CLIENT_MODE_DINGTALK_ROBOT`
 *   选择（生产默认真实接口）；用真实接口但没填 Webhook 时照常启动，告警只写日志（协调者 2026-10-14 决定 Q1）。生产环境的 Webhook
 *   必须是 https://oapi.dingtalk.com/robot/send。
 * - `JIJIA_BASE_URL` / `JIJIA_APP_ID` / `JIJIA_APP_KEY`：积加开放平台的网关地址与应用凭据（待办 23）。三项要么都不填、要么都填；
 *   都不填时照常启动（生产也一样，用户 2026-10-04 口径），真实接口的积加调用以「未配置」失败，P18 积加卡为「未连接」。
 *   补单的其余字段（《积加技术问题清单》1–3 条待答复，协调者 2026-12-05 答 Q6，先做成配置）：`JIJIA_SOURCE_CHANNEL` 来源渠道
 *   （默认 CUSTOM 自定义）、`JIJIA_WAREHOUSE_ID` 易仓仓库 id（建补单必填，没填时建补单以「未配置」失败）、`JIJIA_MARKET_ID` 站点
 *   （默认 0 共享）、`JIJIA_SHOP_IDS` 店铺平台标识到积加店铺 id（逗号分隔的「平台标识=店铺id」，可不填）。
 * - `TRACK17_API_KEY`：17TRACK 的 API 密钥（请求头 17token，待办 23）；不填照常启动，真实接口的 17TRACK 调用以「未配置」失败。
 * - `NEWAPI_BASE_URL` / `NEWAPI_API_KEY`：模型网关 NewAPI 的 OpenAI 兼容地址（如 https://newapi.example/v1）与令牌（合并期第 6 片，
 *   ADR 0001、0012）。全局客户端 newapi 按 `CLIENT_MODE_NEWAPI` 选择（生产默认真实接口）。两项要么都不填、要么都填；都不填时照常启动
 *   （同 Google 的口径），真实接口的模型调用以「未配置」失败（请求错误，不计熔断），后台来信按 E-03 排队、用尽转人工。
 * - `MODEL_RATE_PER_MINUTE`：每个模型渠道每分钟的调用总额（规格 4.6，起点 120）；`MODEL_RATE_API_SHARE` / `MODEL_RATE_WORKER_SHARE`：
 *   api 与 worker 各占总额的几成（默认 0.25 / 0.75，界面一档在 api，后台与批量在 worker）；`MODEL_RATE_BATCH_SHARE`：worker 份额里
 *   回放评测与批量嵌入最多占几成（默认 0.5）。两个进程的份额加起来不能超过 1（协调者 2026-12-05 定），超过拒绝启动。
 * - `ALERT_*`：自检的阈值（协调者 2026-10-14 决定 Q2、Q3，默认值见 DEFAULT_ALERT_SETTINGS）；各数据源的同步阈值是 PRD 6.9 的口径，
 *   在 contracts 的 SYNC_DELAY_MS，不在这里。
 * 空值视同未设置。
 */
const envSchema = z.object({
  APP_ENV: z.enum(['production', 'staging', 'development', 'test']).default('development'),
  DATABASE_URL: z
    .string({ error: '必填' })
    .regex(/^postgres(ql)?:\/\//, '必须是 postgres:// 开头的连接串'),
  PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DEV_LOGIN_ENABLED: z
    .enum(['true', 'false'], { error: '只能是 true 或 false' })
    .default('false')
    .transform((v) => v === 'true'),
  MAIL_SEND_ALLOWLIST_ONLY: z
    .enum(['true', 'false'], { error: '只能是 true 或 false' })
    .optional()
    .transform((v) => (v === undefined ? undefined : v === 'true')),
  MAIL_SEND_ALLOWLIST: z.string().default(''),
  WRITE_ALLOWLIST_ONLY: z
    .enum(['true', 'false'], { error: '只能是 true 或 false' })
    .optional()
    .transform((v) => (v === undefined ? undefined : v === 'true')),
  WRITE_ALLOWLIST: z.string().default(''),
  CLOCK_START: z.iso
    .datetime({ offset: true, error: '必须是带时区的时刻，如 2026-09-11T10:20:00+08:00' })
    .optional(),
  DINGTALK_CLIENT_ID: z.string().optional(),
  DINGTALK_CLIENT_SECRET: z.string().optional(),
  DINGTALK_AGENT_ID: z.string().regex(/^\d+$/, '只能是数字').optional(),
  DINGTALK_CORP_ID: z.string().optional(),
  APP_BASE_URL: z
    .url({
      protocol: /^https$/,
      error: '必须是 https:// 开头的地址，如 https://support.forcome.internal:4512',
    })
    .optional(),
  GOOGLE_SERVICE_ACCOUNT_KEY_FILE: z.string().optional(),
  GMAIL_PUBSUB_TOPIC: z
    .string()
    .regex(/^projects\/[^/]+\/topics\/[^/]+$/, '写成 projects/<项目>/topics/<主题>')
    .optional(),
  GMAIL_PUBSUB_SUBSCRIPTION: z
    .string()
    .regex(/^projects\/[^/]+\/subscriptions\/[^/]+$/, '写成 projects/<项目>/subscriptions/<订阅>')
    .optional(),
  SHOPIFY_CLIENT_ID: z.string().optional(),
  SHOPIFY_CLIENT_SECRET: z.string().optional(),
  NEWAPI_BASE_URL: z
    .url({
      protocol: /^https?$/,
      error: '必须是 http:// 或 https:// 开头的地址，如 https://newapi.example/v1',
    })
    .optional(),
  NEWAPI_API_KEY: z.string().optional(),
  MODEL_RATE_PER_MINUTE: z.coerce.number().int().positive().default(120),
  MODEL_RATE_API_SHARE: z.coerce.number().min(0).max(1).default(0.25),
  MODEL_RATE_WORKER_SHARE: z.coerce.number().min(0).max(1).default(0.75),
  MODEL_RATE_BATCH_SHARE: z.coerce.number().gt(0).max(1).default(0.5),
  SP_API_CLIENT_ID: z.string().optional(),
  SP_API_CLIENT_SECRET: z.string().optional(),
  AMAZON_SQS_QUEUE_URL: z
    .string()
    .regex(
      /^https:\/\/sqs\.[a-z0-9-]+\.amazonaws\.com\/\d{12}\/[A-Za-z0-9_-]{1,80}$/,
      '写成 https://sqs.<区域>.amazonaws.com/<账户>/<队列名>',
    )
    .optional(),
  AMAZON_SQS_ACCESS_KEY_ID: z.string().optional(),
  AMAZON_SQS_SECRET_ACCESS_KEY: z.string().optional(),
  CREDENTIAL_MASTER_KEY: z
    .string()
    .refine(
      (value) => /^[A-Za-z0-9+/]+={0,2}$/.test(value) && Buffer.from(value, 'base64').length === 32,
      '必须是 32 字节密钥的 base64（如 openssl rand -base64 32 的输出）',
    )
    .optional(),
  DINGTALK_ROBOT_WEBHOOK: z
    .url({ error: '必须是机器人的 Webhook 地址' })
    .refine(
      (value) => new URL(value).searchParams.get('access_token'),
      '要带 access_token（在群设置的机器人详情里复制完整的 Webhook）',
    )
    .optional(),
  DINGTALK_ROBOT_SECRET: z.string().optional(),
  JIJIA_BASE_URL: z
    .url({ error: '必须是积加开放平台网关的 https 地址' })
    .refine((value) => value.startsWith('https://'), '必须是 https 地址')
    .optional(),
  JIJIA_APP_ID: z.string().optional(),
  JIJIA_APP_KEY: z.string().optional(),
  JIJIA_SOURCE_CHANNEL: z
    .string()
    .regex(/^[A-Z_]+$/, '写积加的多平台编码，如 CUSTOM、AMAZON')
    .optional(),
  JIJIA_WAREHOUSE_ID: z.coerce.number({ error: '必须是整数' }).int('必须是整数').optional(),
  JIJIA_MARKET_ID: z.coerce.number({ error: '必须是整数' }).int('必须是整数').optional(),
  JIJIA_SHOP_IDS: z
    .string()
    .regex(/^[^\s,=]+=[^\s,=]+(,[^\s,=]+=[^\s,=]+)*$/, '写成「平台标识=店铺id」，逗号分隔')
    .optional(),
  TRACK17_API_KEY: z.string().optional(),
  ATTACHMENT_DIR: z.string().optional(),
});

/** 一个 ALERT_* 阈值：正数（分钟、小时、次数或百分数，看变量名） */
const alertThresholdSchema = z.coerce.number({ error: '必须是正数' }).positive('必须是正数');

/** 自检的阈值（协调者 2026-10-14 决定 Q2、Q3；都可用环境变量调整） */
export interface AlertSettings {
  /** 队列积压：已到点、还没开始的任务最久等了多久 */
  readonly queueWaitMs: number;
  /** 失败任务：看多久以内重试用完失败的任务（之后没有新的失败即为恢复） */
  readonly failedJobWindowMs: number;
  /** 外部调用错误率：看近多久的调用 */
  readonly callErrorWindowMs: number;
  /** 外部调用错误率：调用少于这么多次不判断 */
  readonly callErrorMinCalls: number;
  /** 外部调用错误率：失败占比达到这个百分数告警 */
  readonly callErrorPercent: number;
  /** 钉钉配额：本月工作通知调用达到这么多次告警（标准版每月 5,000 次） */
  readonly dingtalkMonthlyCalls: number;
  /** 订单通知队列（SQS）：超过多久没有检查记录（拉取源没在跑） */
  readonly sqsCheckStaleMs: number;
  /** 夜间对账：开始超过多久仍未完成 */
  readonly reconcileStaleMs: number;
  /** 备份：最近一次成功超过多久 */
  readonly backupStaleMs: number;
  /** 异常持续时隔多久再提醒一次 */
  readonly repeatMs: number;
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/** ALERT_* 环境变量与默认值（单位写在变量名里） */
const ALERT_VARIABLES = [
  { variable: 'ALERT_QUEUE_WAIT_MINUTES', key: 'queueWaitMs', unitMs: MINUTE_MS, value: 10 },
  {
    variable: 'ALERT_FAILED_JOB_WINDOW_MINUTES',
    key: 'failedJobWindowMs',
    unitMs: MINUTE_MS,
    value: 60,
  },
  {
    variable: 'ALERT_CALL_ERROR_WINDOW_MINUTES',
    key: 'callErrorWindowMs',
    unitMs: MINUTE_MS,
    value: 15,
  },
  { variable: 'ALERT_CALL_ERROR_MIN_CALLS', key: 'callErrorMinCalls', unitMs: 1, value: 10 },
  { variable: 'ALERT_CALL_ERROR_PERCENT', key: 'callErrorPercent', unitMs: 1, value: 50 },
  {
    variable: 'ALERT_DINGTALK_MONTHLY_CALLS',
    key: 'dingtalkMonthlyCalls',
    unitMs: 1,
    value: 4_000,
  },
  {
    variable: 'ALERT_SQS_CHECK_STALE_MINUTES',
    key: 'sqsCheckStaleMs',
    unitMs: MINUTE_MS,
    value: 10,
  },
  { variable: 'ALERT_RECONCILE_STALE_HOURS', key: 'reconcileStaleMs', unitMs: HOUR_MS, value: 24 },
  { variable: 'ALERT_BACKUP_STALE_HOURS', key: 'backupStaleMs', unitMs: HOUR_MS, value: 26 },
  { variable: 'ALERT_REPEAT_HOURS', key: 'repeatMs', unitMs: HOUR_MS, value: 2 },
] as const satisfies readonly {
  variable: string;
  key: keyof AlertSettings;
  unitMs: number;
  value: number;
}[];

/** 自检阈值的默认值（没设 ALERT_* 时；测试与本机开发也用它） */
export const DEFAULT_ALERT_SETTINGS: AlertSettings = Object.fromEntries(
  ALERT_VARIABLES.map(({ key, unitMs, value }) => [key, value * unitMs]),
) as unknown as AlertSettings;

/** 运维群的钉钉自定义机器人（待办 28） */
export interface DingtalkRobotConfig {
  /** Webhook：https://oapi.dingtalk.com/robot/send?access_token=… */
  readonly webhook: string;
  /** 加签密钥（SEC 开头）；群机器人的安全设置没选加签时为 null */
  readonly secret: string | null;
}

/** 生产环境的 Webhook 只能是钉钉的地址（开发测试环境演练时可以指到接收替身） */
const DINGTALK_ROBOT_ENDPOINT = 'https://oapi.dingtalk.com/robot/send';

export type AppEnv = z.infer<typeof envSchema>['APP_ENV'];

const CLIENT_MODE_PREFIX = 'CLIENT_MODE_';
const SYSTEM_NAME = /^[A-Z][A-Z0-9_]*$/;

/** 出站代理变量（ADR 0003）；undici 与多数工具大小写两种写法都认 */
const PROXY_VARIABLES = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy'] as const;

/** 发信白名单的一条：完整地址（qa@forcome.com）或整个域名（@forcome.com） */
const ALLOWLIST_ENTRY = /^[^\s@,]*@[^\s@,]+\.[^\s@,]+$/;

/**
 * 写操作白名单的一条：店铺的平台标识（Shopify 店铺域名、亚马逊卖家 ID），或「平台标识/平台订单号」（只放行这一单）。
 * 平台标识里没有斜杠，按第一个斜杠分开；订单号可以带斜杠（Shopify 的全局 ID gid://shopify/Order/…）
 */
const WRITE_ALLOWLIST_ENTRY = /^[^\s,/]+(\/[^\s,]+)?$/;

function isProxyUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname !== '';
  } catch {
    return false;
  }
}

/** 某个外部系统（小写 snake_case，如 dingtalk）对应的环境变量名，如 CLIENT_MODE_DINGTALK */
export function clientModeVariable(system: string): string {
  return `${CLIENT_MODE_PREFIX}${system.toUpperCase()}`;
}

/** 全局外部客户端没有显式配置 CLIENT_MODE_<系统> 时的实现：非生产用 Fake、生产用真实接口（ADR 0009 修订） */
export function defaultClientMode(appEnv: AppEnv): AdapterMode {
  return appEnv === 'production' ? 'real' : 'fake';
}

/**
 * 钉钉企业内部应用的凭据与打开链接要用的地址（ADR 0010 修订，待办 05；合并期待办 05 加 CorpId 与主应用地址）：
 * 在钉钉开放平台的应用详情里取，用户上线时填进环境文件。只在钉钉客户端用真实接口时用到。
 */
export interface DingtalkCredentials {
  /** Client ID（原 AppKey）：换访问凭证、扫码登录与钉钉内免登的 client_id、Stream 注册 */
  readonly clientId: string;
  /** Client Secret（原 AppSecret） */
  readonly clientSecret: string;
  /** 应用的 AgentId：发工作通知、打开链接的 app_id（0_<AgentId>） */
  readonly agentId: string;
  /** 组织的 CorpId：钉钉内免登与打开链接；没填为 null（不免登，「打开」用普通 https 地址） */
  readonly corpId: string | null;
  /** 主应用的地址（https://内网域名[:端口]，不带结尾的 /）：卡片「打开」的站内地址拼在它后面 */
  readonly appBaseUrl: string;
}

/** 用真实接口时必填的四项（主应用地址随合并期待办 05 加入） */
const REQUIRED_DINGTALK_VARIABLES = [
  'DINGTALK_CLIENT_ID',
  'DINGTALK_CLIENT_SECRET',
  'DINGTALK_AGENT_ID',
  'APP_BASE_URL',
] as const;

/**
 * Gmail 真实现的 Google 凭据（ADR 0009 修订，待办 09）：服务账号（全域委派，以各店铺邮箱的身份读信）与 Pub/Sub。
 * 只在 Gmail（邮箱或推送）用真实接口时用到。
 */
export interface GoogleCredentials {
  /** 服务账号邮箱（密钥文件的 client_email） */
  readonly clientEmail: string;
  /** PKCS#8 私钥（密钥文件的 private_key） */
  readonly privateKey: string;
  /** 换令牌的地址（密钥文件的 token_uri） */
  readonly tokenUri: string;
  /** watch 推送的主题：projects/<项目>/topics/<主题> */
  readonly pubsubTopic: string;
  /** 本环境的订阅：projects/<项目>/subscriptions/<订阅> */
  readonly pubsubSubscription: string;
}

const GOOGLE_VARIABLES = [
  'GOOGLE_SERVICE_ACCOUNT_KEY_FILE',
  'GMAIL_PUBSUB_TOPIC',
  'GMAIL_PUBSUB_SUBSCRIPTION',
] as const;

/**
 * Shopify 自建应用的客户端凭据（ADR 0011 修订，待办 11）：在 Shopify Dev Dashboard 的应用设置里取；应用与店铺属于同一个组织，
 * 按店铺以 client credentials 换访问令牌（24 小时过期）。只在 Shopify 店铺用真实接口时用到
 */
export interface ShopifyCredentials {
  readonly clientId: string;
  readonly clientSecret: string;
}

const SHOPIFY_VARIABLES = ['SHOPIFY_CLIENT_ID', 'SHOPIFY_CLIENT_SECRET'] as const;

/**
 * SP-API 私有应用的 LWA 凭据（ADR 0011 修订，待办 12）：在 Seller Central 的开发者中心取；各卖家的刷新令牌另行加密存库。
 * 只在亚马逊店铺用真实接口时用到
 */
export interface SpApiCredentials {
  readonly clientId: string;
  readonly clientSecret: string;
}

const SP_API_VARIABLES = ['SP_API_CLIENT_ID', 'SP_API_CLIENT_SECRET'] as const;

/** 积加开放平台（待办 23）：网关地址、应用凭据与补单的配置项 */
export interface JijiaConfig {
  readonly baseUrl: string;
  readonly appId: string;
  readonly appKey: string;
  readonly reissue: {
    /** 来源渠道（积加多平台编码） */
    readonly sourceChannel: string;
    /** 易仓仓库 id；没填为 null（建补单以「未配置」失败） */
    readonly warehouseId: number | null;
    readonly marketId: number;
    /** 店铺平台标识（小写不变，原样）→ 积加店铺 id */
    readonly shopIds: Readonly<Record<string, string>>;
  };
}

const JIJIA_VARIABLES = ['JIJIA_BASE_URL', 'JIJIA_APP_ID', 'JIJIA_APP_KEY'] as const;

/** 17TRACK（待办 23） */
export interface Track17Config {
  readonly apiKey: string;
}

/** 模型网关 NewAPI 的地址与令牌（合并期第 6 片）；只在 newapi 用真实接口时用到 */
export interface NewApiCredentials {
  /** OpenAI 兼容地址（到 /v1 为止，末尾不带斜杠） */
  readonly baseUrl: string;
  readonly apiKey: string;
}

const NEWAPI_VARIABLES = ['NEWAPI_BASE_URL', 'NEWAPI_API_KEY'] as const;

/**
 * 模型渠道的限速（规格 4.6，协调者 2026-12-05 定）：每个渠道（模型）每分钟的总额，按进程分份额——api（界面一档）与 worker（后台、批量）
 * 加起来不超过总额；worker 份额里批量最多占 batchShare。多 worker 时改成库里的共享令牌桶（ADR 0012 修订第 6 片落地）
 */
export interface ModelRateSettings {
  readonly perMinute: number;
  readonly apiShare: number;
  readonly workerShare: number;
  readonly batchShare: number;
}

/** 接收 ORDER_CHANGE 通知的 SQS 队列与访问密钥（待办 12）；区域从队列地址取 */
export interface AmazonSqsConfig {
  readonly queueUrl: string;
  readonly region: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
}

const AMAZON_SQS_VARIABLES = [
  'AMAZON_SQS_QUEUE_URL',
  'AMAZON_SQS_ACCESS_KEY_ID',
  'AMAZON_SQS_SECRET_ACCESS_KEY',
] as const;

const serviceAccountKeySchema = z.object({
  type: z.literal('service_account'),
  client_email: z.string().min(1),
  private_key: z.string().includes('PRIVATE KEY'),
  token_uri: z.url().default('https://oauth2.googleapis.com/token'),
});

export interface AppConfig {
  appEnv: AppEnv;
  databaseUrl: string;
  port: number;
  logLevel: z.infer<typeof envSchema>['LOG_LEVEL'];
  /** 开发登录是否开启；生产环境恒为 false */
  devLoginEnabled: boolean;
  /** 显式配置了的全局外部客户端模式，键为小写 snake_case 的系统名（如 dingtalk、exchange_rate） */
  clientModes: Readonly<Record<string, AdapterMode>>;
  /** 发信白名单开关：打开时只能向白名单里的地址发信（integration 的 MailRecipientGuard 执行） */
  mailSend: MailSendPolicy;
  /** 写操作守卫：打开时只放行白名单里的店铺或订单（integration 的 WriteGuard 在出站 HTTP 工厂里执行） */
  writeGuard: WriteGuardPolicy;
  /** 起始时刻（只在非生产环境）：设了时「当前时间」从它起走；没设为 null，用系统时钟 */
  clockStart: Date | null;
  /** 钉钉企业内部应用的凭据：钉钉用真实接口时必有；用 Fake 时为 null（不读） */
  dingtalk: DingtalkCredentials | null;
  /** Gmail 的 Google 凭据；三项都没填为 null（照常启动，真实接口的 Gmail 为未连接） */
  google: GoogleCredentials | null;
  /** Shopify 的客户端凭据；两项都没填为 null（照常启动，真实接口的 Shopify 店铺为未连接） */
  shopify: ShopifyCredentials | null;
  /** SP-API 的 LWA 凭据；两项都没填为 null（照常启动，真实接口的亚马逊店铺为未连接） */
  spApi: SpApiCredentials | null;
  /** 订单通知队列（SQS）；三项都没填为 null（照常启动，亚马逊卡的 SQS 行为未连接） */
  amazonSqs: AmazonSqsConfig | null;
  /** 动态凭据的主密钥（32 字节）；没填为 null */
  credentialMasterKey: Buffer | null;
  /** 运维群的钉钉自定义机器人；没填 Webhook 为 null（用真实接口时告警只写日志） */
  dingtalkRobot: DingtalkRobotConfig | null;
  /** 积加开放平台；三项都没填为 null（照常启动，真实接口的积加为未连接） */
  jijia: JijiaConfig | null;
  /** 17TRACK；没填为 null */
  track17: Track17Config | null;
  /** 自检的阈值 */
  alerts: AlertSettings;
  /** 模型网关 NewAPI；两项都没填为 null（照常启动，真实接口的模型调用以「未配置」失败） */
  newApi: NewApiCredentials | null;
  /** 模型渠道的限速与进程份额 */
  modelRate: ModelRateSettings;
  /**
   * 来信附件的存放目录（ATTACHMENT_DIR，规格 3.5 channel.attachment，待办 09）：部署时是附件卷（deploy/compose.yml 的 attachments，
   * 随备份）；不设时生产为 /var/lib/forcome/attachments，其余为当前目录下的 data/attachments
   */
  attachmentDir: string;
}

/** 生产环境不设 ATTACHMENT_DIR 时的附件目录（deploy/compose.yml 把附件卷挂在这里） */
export const PRODUCTION_ATTACHMENT_DIR = '/var/lib/forcome/attachments';

export interface MailSendPolicy {
  readonly allowlistOnly: boolean;
  /** 小写的完整地址或 `@域名` */
  readonly allowlist: readonly string[];
}

/** 没有显式配置时的发信策略：非生产环境只向白名单发信且白名单为空（一封也不发），生产环境不限制 */
export function defaultMailSendPolicy(appEnv: AppEnv): MailSendPolicy {
  return { allowlistOnly: appEnv !== 'production', allowlist: [] };
}

export interface WriteGuardPolicy {
  readonly allowlistOnly: boolean;
  /** 店铺的平台标识，或「平台标识/平台订单号」 */
  readonly allowlist: readonly string[];
}

/** 没有显式配置时的写操作守卫：非生产环境打开且白名单为空（一个写请求也不发），生产环境不检查 */
export function defaultWriteGuardPolicy(appEnv: AppEnv): WriteGuardPolicy {
  return { allowlistOnly: appEnv !== 'production', allowlist: [] };
}

export class ConfigError extends Error {
  override name = 'ConfigError';
}

/** 读服务账号密钥文件（测试换成内存里的内容） */
export type ReadKeyFile = (path: string) => string;

export function loadConfig(
  rawEnv: Record<string, string | undefined> = process.env,
  readKeyFile: ReadKeyFile = (path) => readFileSync(path, 'utf8'),
): AppConfig {
  // 空值视同未设置：Compose 会把 .env 里留空的变量原样传成空字符串（待办 03）
  const env = Object.fromEntries(
    Object.entries(rawEnv).filter(([, value]) => value !== undefined && value !== ''),
  );
  // 只列变量名与原因，不回显取值（可能含口令）
  const problems: string[] = [];
  const result = envSchema.safeParse(env);
  if (!result.success) {
    for (const issue of result.error.issues) {
      problems.push(`${issue.path.join('.')}：${issue.message}`);
    }
  }
  const appEnv = result.success ? result.data.APP_ENV : undefined;

  const clientModes: Record<string, AdapterMode> = {};
  for (const [key, value] of Object.entries(env)) {
    if (!key.startsWith(CLIENT_MODE_PREFIX) || value === undefined) continue;
    const system = key.slice(CLIENT_MODE_PREFIX.length);
    const mode = adapterModeSchema.safeParse(value);
    if (!SYSTEM_NAME.test(system)) {
      problems.push(`${key}：系统名只能是大写字母、数字与下划线`);
    } else if (!mode.success) {
      problems.push(`${key}：只能是 real 或 fake`);
    } else if (appEnv === 'production' && mode.data === 'fake') {
      problems.push(`${key}：生产环境不允许使用 Fake`);
    } else {
      clientModes[system.toLowerCase()] = mode.data;
    }
  }

  // 出站代理由 HTTP 客户端工厂（integration/http.ts 的 undici EnvHttpProxyAgent）直接读环境变量，这里只把关格式
  for (const variable of PROXY_VARIABLES) {
    const value = env[variable];
    if (value !== undefined && !isProxyUrl(value)) {
      problems.push(`${variable}：必须是 http:// 或 https:// 开头的代理地址`);
    }
  }

  const allowlist = (result.data?.MAIL_SEND_ALLOWLIST ?? '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry !== '');
  for (const entry of allowlist) {
    if (!ALLOWLIST_ENTRY.test(entry)) {
      problems.push(`MAIL_SEND_ALLOWLIST：「${entry}」不是完整地址或 @域名`);
    }
  }

  const writeAllowlist = (result.data?.WRITE_ALLOWLIST ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');
  for (const entry of writeAllowlist) {
    if (!WRITE_ALLOWLIST_ENTRY.test(entry)) {
      problems.push(`WRITE_ALLOWLIST：「${entry}」不是店铺的平台标识或「平台标识/平台订单号」`);
    }
  }

  if (result.success && result.data.APP_ENV === 'production' && result.data.DEV_LOGIN_ENABLED) {
    problems.push('DEV_LOGIN_ENABLED：生产环境不能开启开发登录');
  }

  if (result.success && result.data.APP_ENV === 'production' && result.data.CLOCK_START) {
    problems.push('CLOCK_START：生产环境不能设定起始时刻');
  }

  // 钉钉用真实接口时（生产默认）三项凭据必填；只列变量名，不回显取值
  let dingtalk: DingtalkCredentials | null = null;
  if (
    result.success &&
    (clientModes.dingtalk ?? defaultClientMode(result.data.APP_ENV)) === 'real'
  ) {
    const missing = REQUIRED_DINGTALK_VARIABLES.filter((name) => !result.data[name]);
    for (const name of missing) problems.push(`${name}：钉钉用真实接口时必填`);
    if (missing.length === 0) {
      dingtalk = {
        clientId: result.data.DINGTALK_CLIENT_ID ?? '',
        clientSecret: result.data.DINGTALK_CLIENT_SECRET ?? '',
        agentId: result.data.DINGTALK_AGENT_ID ?? '',
        corpId: result.data.DINGTALK_CORP_ID || null,
        appBaseUrl: (result.data.APP_BASE_URL ?? '').replace(/\/+$/, ''),
      };
    }
  }

  // Gmail 的 Google 凭据：三项要么都填要么都不填。都没填时照常启动（用户 2026-10-04 口径：Google 资质还没有，
  // 缺某个外部系统的配置时系统照常可用，该渠道为「未连接」）；只填一部分是配错了，拒绝启动。只列变量名与原因，不回显密钥
  let google: GoogleCredentials | null = null;
  if (result.success) {
    const given = GOOGLE_VARIABLES.filter((name) => result.data[name]);
    if (given.length > 0) {
      const missing = GOOGLE_VARIABLES.filter((name) => !result.data[name]);
      for (const name of missing) problems.push(`${name}：与其他两项 Google 配置一起填`);
      if (missing.length === 0) {
        const file = result.data.GOOGLE_SERVICE_ACCOUNT_KEY_FILE ?? '';
        let key: z.infer<typeof serviceAccountKeySchema> | null = null;
        try {
          const parsed = serviceAccountKeySchema.safeParse(JSON.parse(readKeyFile(file)));
          if (parsed.success) key = parsed.data;
          else problems.push('GOOGLE_SERVICE_ACCOUNT_KEY_FILE：不是服务账号的 JSON 密钥文件');
        } catch {
          problems.push('GOOGLE_SERVICE_ACCOUNT_KEY_FILE：读不到这个文件或不是 JSON');
        }
        if (key) {
          google = {
            clientEmail: key.client_email,
            privateKey: key.private_key,
            tokenUri: key.token_uri,
            pubsubTopic: result.data.GMAIL_PUBSUB_TOPIC ?? '',
            pubsubSubscription: result.data.GMAIL_PUBSUB_SUBSCRIPTION ?? '',
          };
        }
      }
    }
  }

  // Shopify 的客户端凭据：两项要么都填要么都不填（都不填照常启动，同 Google）；填了就要有主密钥加密存访问令牌
  let shopify: ShopifyCredentials | null = null;
  if (result.success) {
    const given = SHOPIFY_VARIABLES.filter((name) => result.data[name]);
    if (given.length > 0) {
      const missing = SHOPIFY_VARIABLES.filter((name) => !result.data[name]);
      for (const name of missing) problems.push(`${name}：与另一项 Shopify 凭据一起填`);
      if (!result.data.CREDENTIAL_MASTER_KEY) {
        problems.push('CREDENTIAL_MASTER_KEY：填了 Shopify 凭据时必填（加密存放各店铺的访问令牌）');
      }
      if (missing.length === 0) {
        shopify = {
          clientId: result.data.SHOPIFY_CLIENT_ID ?? '',
          clientSecret: result.data.SHOPIFY_CLIENT_SECRET ?? '',
        };
      }
    }
  }

  // SP-API 的 LWA 凭据：同 Shopify，两项要么都填要么都不填；填了就要有主密钥加密存各卖家的刷新令牌
  let spApi: SpApiCredentials | null = null;
  if (result.success) {
    const given = SP_API_VARIABLES.filter((name) => result.data[name]);
    if (given.length > 0) {
      const missing = SP_API_VARIABLES.filter((name) => !result.data[name]);
      for (const name of missing) problems.push(`${name}：与另一项 SP-API 凭据一起填`);
      if (!result.data.CREDENTIAL_MASTER_KEY) {
        problems.push(
          'CREDENTIAL_MASTER_KEY：填了 SP-API 凭据时必填（加密存放各卖家授权的刷新令牌）',
        );
      }
      if (missing.length === 0) {
        spApi = {
          clientId: result.data.SP_API_CLIENT_ID ?? '',
          clientSecret: result.data.SP_API_CLIENT_SECRET ?? '',
        };
      }
    }
  }

  // 模型网关：两项要么都填要么都不填（都不填照常启动，同 Google）；只列变量名，不回显令牌
  let newApi: NewApiCredentials | null = null;
  if (result.success) {
    const given = NEWAPI_VARIABLES.filter((name) => result.data[name]);
    if (given.length > 0) {
      const missing = NEWAPI_VARIABLES.filter((name) => !result.data[name]);
      for (const name of missing) problems.push(`${name}：与另一项 NewAPI 配置一起填`);
      if (missing.length === 0) {
        newApi = {
          baseUrl: (result.data.NEWAPI_BASE_URL ?? '').replace(/\/+$/, ''),
          apiKey: result.data.NEWAPI_API_KEY ?? '',
        };
      }
    }
  }
  // 两个进程的份额加起来不能超过渠道总额（启动自检）
  if (
    result.success &&
    result.data.MODEL_RATE_API_SHARE + result.data.MODEL_RATE_WORKER_SHARE > 1
  ) {
    problems.push(
      'MODEL_RATE_API_SHARE、MODEL_RATE_WORKER_SHARE：api 与 worker 的份额加起来不能超过 1（渠道总额）',
    );
  }

  // 订单通知队列：三项要么都填要么都不填（都不填照常启动，SQS 行为未连接）
  let amazonSqs: AmazonSqsConfig | null = null;
  if (result.success) {
    const given = AMAZON_SQS_VARIABLES.filter((name) => result.data[name]);
    if (given.length > 0) {
      const missing = AMAZON_SQS_VARIABLES.filter((name) => !result.data[name]);
      for (const name of missing) problems.push(`${name}：与其他两项 SQS 配置一起填`);
      if (missing.length === 0) {
        const queueUrl = result.data.AMAZON_SQS_QUEUE_URL ?? '';
        amazonSqs = {
          queueUrl,
          // https://sqs.<区域>.amazonaws.com/…
          region: new URL(queueUrl).hostname.split('.')[1] ?? '',
          accessKeyId: result.data.AMAZON_SQS_ACCESS_KEY_ID ?? '',
          secretAccessKey: result.data.AMAZON_SQS_SECRET_ACCESS_KEY ?? '',
        };
      }
    }
  }

  // 运维群的钉钉机器人：Webhook 可以不填（照常启动，告警只写日志）；加签密钥要配 Webhook 一起填
  let dingtalkRobot: DingtalkRobotConfig | null = null;
  if (result.success) {
    const webhook = result.data.DINGTALK_ROBOT_WEBHOOK;
    const secret = result.data.DINGTALK_ROBOT_SECRET ?? null;
    if (webhook) {
      const url = new URL(webhook);
      if (
        result.data.APP_ENV === 'production' &&
        `${url.origin}${url.pathname}` !== DINGTALK_ROBOT_ENDPOINT
      ) {
        problems.push(
          `DINGTALK_ROBOT_WEBHOOK：生产环境必须是 ${DINGTALK_ROBOT_ENDPOINT}?access_token=…`,
        );
      }
      dingtalkRobot = { webhook, secret };
    } else if (secret) {
      problems.push('DINGTALK_ROBOT_SECRET：与 DINGTALK_ROBOT_WEBHOOK 一起填');
    }
  }

  // 积加：网关地址与凭据三项要么都填要么都不填（都不填照常启动，积加为未连接）
  let jijia: JijiaConfig | null = null;
  if (result.success) {
    const given = JIJIA_VARIABLES.filter((name) => result.data[name]);
    if (given.length > 0) {
      const missing = JIJIA_VARIABLES.filter((name) => !result.data[name]);
      for (const name of missing) problems.push(`${name}：与另两项积加配置一起填`);
      if (missing.length === 0) {
        jijia = {
          baseUrl: (result.data.JIJIA_BASE_URL ?? '').replace(/\/+$/, ''),
          appId: result.data.JIJIA_APP_ID ?? '',
          appKey: result.data.JIJIA_APP_KEY ?? '',
          reissue: {
            sourceChannel: result.data.JIJIA_SOURCE_CHANNEL ?? 'CUSTOM',
            warehouseId: result.data.JIJIA_WAREHOUSE_ID ?? null,
            marketId: result.data.JIJIA_MARKET_ID ?? 0,
            shopIds: Object.fromEntries(
              (result.data.JIJIA_SHOP_IDS ?? '')
                .split(',')
                .filter(Boolean)
                .map((pair) => pair.split('=') as [string, string]),
            ),
          },
        };
      }
    }
  }
  const track17: Track17Config | null =
    result.success && result.data.TRACK17_API_KEY ? { apiKey: result.data.TRACK17_API_KEY } : null;

  const alerts: Record<string, number> = {};
  for (const { variable, key, unitMs, value } of ALERT_VARIABLES) {
    const given = env[variable];
    const parsed =
      given === undefined
        ? { success: true as const, data: value }
        : alertThresholdSchema.safeParse(given);
    if (parsed.success) alerts[key] = parsed.data * unitMs;
    else problems.push(`${variable}：必须是正数`);
  }

  if (!result.success || problems.length > 0) {
    throw new ConfigError(`环境变量配置有误：\n${problems.join('\n')}`);
  }
  const {
    APP_ENV,
    DATABASE_URL,
    PORT,
    LOG_LEVEL,
    DEV_LOGIN_ENABLED,
    MAIL_SEND_ALLOWLIST_ONLY,
    WRITE_ALLOWLIST_ONLY,
    CLOCK_START,
    CREDENTIAL_MASTER_KEY,
    MODEL_RATE_PER_MINUTE,
    MODEL_RATE_API_SHARE,
    MODEL_RATE_WORKER_SHARE,
    MODEL_RATE_BATCH_SHARE,
    ATTACHMENT_DIR,
  } = result.data;
  return {
    appEnv: APP_ENV,
    databaseUrl: DATABASE_URL,
    port: PORT,
    logLevel: LOG_LEVEL,
    devLoginEnabled: DEV_LOGIN_ENABLED,
    clientModes,
    mailSend: {
      allowlistOnly: MAIL_SEND_ALLOWLIST_ONLY ?? defaultMailSendPolicy(APP_ENV).allowlistOnly,
      allowlist,
    },
    writeGuard: {
      allowlistOnly: WRITE_ALLOWLIST_ONLY ?? defaultWriteGuardPolicy(APP_ENV).allowlistOnly,
      allowlist: writeAllowlist,
    },
    clockStart: CLOCK_START ? new Date(CLOCK_START) : null,
    dingtalk,
    google,
    shopify,
    spApi,
    amazonSqs,
    credentialMasterKey: CREDENTIAL_MASTER_KEY
      ? Buffer.from(CREDENTIAL_MASTER_KEY, 'base64')
      : null,
    dingtalkRobot,
    jijia,
    track17,
    alerts: alerts as unknown as AlertSettings,
    newApi,
    modelRate: {
      perMinute: MODEL_RATE_PER_MINUTE,
      apiShare: MODEL_RATE_API_SHARE,
      workerShare: MODEL_RATE_WORKER_SHARE,
      batchShare: MODEL_RATE_BATCH_SHARE,
    },
    attachmentDir: resolve(
      ATTACHMENT_DIR ?? (APP_ENV === 'production' ? PRODUCTION_ATTACHMENT_DIR : 'data/attachments'),
    ),
  };
}
