import {
  adapterModeLabels,
  JIJIA_GUIDE,
  mailProviderLabels,
  ORDER_QUEUE_NAME,
  QIYE_CARD_GUIDE,
  QIYE_GUIDE,
  QIYE_SMTP_GUIDE,
  SHOPIFY_WRITE_DENIED,
  TRACK17_GUIDE,
  type Track17QuotaView,
} from '@forcome/contracts';

/*
 * P18 渠道与店铺的界面文案（逐字照原型；p18-copy.test.ts 直接读原型生成物核对，原型改了而这里没跟上就失败）：
 * 第一期参照页 design/spec/phase1/P18_Settings.dc.html，状态板 design/StatesAdmin.dc.html 的 K8（含补充小样）与 K20，
 * 全局状态 design/GlobalStates.dc.html 的 G8。表单校验与接口的报错文案、平台与连接状态的叫法在 contracts 的 channel.ts，
 * 菜单项的页面名在 lib/pages.ts，同一个测试一并核对。界面上看得见的文字都在这里，组件里不写死。
 */

/** 页头标题与说明（原型 Settings 的完整版：积加、17TRACK 两张卡接上后由待办 17 换上，第 23 张交接） */
export const PAGE_TITLE = '渠道与店铺';
export const PAGE_DESCRIPTION =
  '订单由平台直读；库存、易仓出库单与运费经积加；物流轨迹经 17TRACK；退款、改地址、取消走平台官方接口；客户来信经店铺进线邮箱（Gmail 或 163 企业邮箱）收发。店铺决定订单匹配、回复身份、签名与数据权限。';

/** 设置菜单的标题与底注（第一阶段；菜单项的名字取 lib/pages.ts 的页面名） */
export const MENU_TITLE = '设置';
/** 设置菜单底注（原型 settings_menu()）：带锁的项由哪个角色维护（管理员看到「客服主管」，客服主管看到「管理员」） */
export const MENU_NOTE = (owner: string) => `带锁的项由${owner}维护`;

/** 「渠道连接」区块：小标题与 ⓘ 的短标题 */
export const CHANNEL_SECTION = { label: '渠道连接', ruleLabel: '卡片状态按店铺计算' } as const;

/** 「渠道连接」旁 ⓘ 的说明（完整版：积加、17TRACK 的阈值随连接状态框架一起写上，合并期第 7 片；原型 Settings） */
export const RULE_CARD_STATE =
  '卡片显示该渠道下最差的状态，并列出异常的邮箱或店铺；店铺表「状态」列显示该店铺各连接的状态。' +
  '同步延迟按数据源阈值：邮箱、订单、积加 10 分钟，17TRACK 5 小时，钉钉 2 小时；连续 3 次失败为连接异常。' +
  '钉钉例外：异常只在钉钉卡显示、只提醒管理员，不出全站横幅（6.9）。';

/** 店铺表「进线识别」ⓘ 的说明（第一阶段版，与 PRD D-26 一致；10-05 用户确认） */
export const RULE_ROUTE =
  '亚马逊按买家消息的收件邮箱与发件域名（amazon.com / .ca / .com.mx）识别店铺和站点；Shopify 按客服邮箱。' +
  '一个店铺可以登记多个进线邮箱（含别名）。识别不出的来信进入「未归属店铺」队列，由客服主管指定店铺。';

/** 邮箱卡（Gmail、163 企业邮箱）的邮箱数：该服务商的进线邮箱按亚马逊买家消息、Shopify 客服分列；某一类没有就不写（原型 mailbox_count_line()） */
function mailboxCount(amazon: number, shopify: number): string {
  const parts = [
    amazon > 0 ? `${amazon} 个亚马逊买家消息` : null,
    shopify > 0 ? `${shopify} 个 Shopify 客服` : null,
  ].filter(Boolean);
  const total = amazon + shopify;
  return parts.length > 0 ? `${total} 个邮箱：${parts.join('、')}` : `${total} 个邮箱`;
}

/**
 * 渠道卡的卡名与按数据写的说明行。亚马逊、Shopify 为完整版（原型 Settings 与 K7，合并期第 7 片；K20 第一阶段的「2 个店铺 · 订单经
 * SP-API 准实时同步」随之删掉）：第一行「N 个店铺 · 能执行的写动作」（店铺数按实际接入的算），第二行订单怎么同步；Shopify 卡之后的
 * 「写权限 write_orders」行见 WRITE_SCOPE_LINE（第 23 张，accessScopes 检测）。积加 ERP 卡两行固定（第 23 张）。Gmail「3 个邮箱：1 个亚马逊买家消息、2 个 Shopify 客服」；
 * 163 企业邮箱卡「1 个邮箱：1 个亚马逊买家消息」，D-28
 */
export const CHANNEL_CARDS = {
  amazon: {
    name: '亚马逊 SP-API',
    stores: (count: number) => `${count} 个店铺 · 退款、取消（审批后执行）`,
    sync: '订单经 SP-API 准实时同步',
  },
  shopify: {
    name: 'Shopify Admin API',
    stores: (count: number) => `${count} 个店铺 · 退款、改地址、取消、订单备注`,
    sync: '订单经 Admin API 准实时同步',
  },
  gmail: { name: mailProviderLabels.gmail, mailboxes: mailboxCount },
  qiye163: { name: mailProviderLabels.qiye163, mailboxes: mailboxCount },
  /** 积加 ERP（待办 23，原型 Settings jijia_card()）：已连接时的两行 */
  jijia: {
    name: '积加 ERP',
    lines: ['亚马逊订单收件人', '库存、售后出库单、单号与运费（积加对接易仓）'],
  },
  /**
   * 17TRACK 物流轨迹（待办 17，原型 Settings track_card()）：已连接时一行「每 4 小时一轮 · 工单打开时即时查询 · 本月额度 3,100 / 10,000」；
   * 额度是 tracking_poll 每轮顺带记下的，还没查到过时只写前两段
   */
  track17: {
    name: '17TRACK 物流轨迹',
    line: (quota: Track17QuotaView | null) =>
      ['每 4 小时一轮', '工单打开时即时查询', ...(quota ? [track17Quota(quota)] : [])].join(' · '),
  },
  dingtalk: { name: '钉钉' },
} as const;

/** 17TRACK 的本月额度（千分位，原型「本月额度 3,100 / 10,000」） */
function track17Quota(quota: Track17QuotaView): string {
  return `本月额度 ${quota.used.toLocaleString('en-US')} / ${quota.total.toLocaleString('en-US')}`;
}

/**
 * Shopify 卡的「写权限 write_orders」行（待办 23，原型 Settings write_scope_line()，PRD P18「全部店铺已授权写『N 个店铺已授权』（绿），
 * 有店铺没授权写『forcome.mx 未授权』（黄）」）：几个店铺没授权时店铺名用「、」连写
 */
export const WRITE_SCOPE_LINE = {
  label: '写权限 write_orders',
  authorized: (count: number) => `${count} 个店铺已授权`,
  unauthorized: (stores: readonly string[]) => `${stores.join('、')} 未授权`,
} as const;

/**
 * 积加 ERP 卡的异常说明行（待办 23；连接异常照原型 Settings jijia_card(err=True) 与 PRD P18「渠道卡」）：一行原因与恢复指引（次数为
 * 实际的连续失败次数），再写去向，底部「重新检测」。同步延迟原型没画，照 17TRACK 卡的写法「hh:mm 后未同步成功，超过 10 分钟」
 * （积加的阈值 10 分钟），其余说明行照常
 */
export const JIJIA_ISSUE_LINES = {
  failed: (since: string, failures: number) =>
    `${since} 起连续 ${failures} 次调用失败：${JIJIA_GUIDE}`,
  held: '库存、出库单与运费暂停更新；已批准的动作排队，恢复后按顺序执行',
  delayed: (last: string) => `${last} 后未同步成功，超过 10 分钟`,
} as const;

/**
 * 17TRACK 卡的异常说明行（待办 17，原型 Settings track_card('同步延迟' / '连接异常') 画在 K7，PRD P18「17TRACK 同步延迟写…连接异常写…
 * 两种都写…」）：同步延迟一行未同步成功的说明（阈值 5 小时）、一行去向，已连接时那一行照写；连接异常一行原因与恢复指引（次数为实际的
 * 连续失败次数）、一行去向，底部「重新检测」
 */
export const TRACK17_ISSUE_LINES = {
  failed: (since: string, failures: number) =>
    `${since} 起连续 ${failures} 次查询失败：${TRACK17_GUIDE}`,
  held: '物流轨迹暂停更新，恢复后自动补查',
  delayed: (last: string) => `${last} 后未同步成功，超过 5 小时`,
} as const;

/**
 * 易仓海外仓（待办 23，原型 Settings p18_channels() 的虚线卡）：不直连，副标题取积加卡的同步时间（「最近同步 10:16 · 经积加」，
 * 积加还没同步成功过时取积加卡的副标题），右上「经积加对接」与「测试连接」（测的是积加）
 */
export const YICANG_CARD = {
  name: '易仓海外仓',
  subtitle: (jijia: string) => `${jijia} · 经积加`,
  badge: '经积加对接',
  description:
    '库存、售后出库单、单号与实际运费都经积加读写，本系统不直连易仓接口；测试连接走积加。',
} as const;

/**
 * 渠道卡的固定说明行：Gmail 与 163 企业邮箱卡为发信上线后的完整版（原型 Settings 的 gmail_card()、qiye_card()，合并期待办 09；
 * 第一期不发信时两张卡同写「收件与『已发送』：识别到我方回复即转等客户」，随过渡板 K20 删掉）
 */
export const CARD_LINES = {
  gmailSync: '新邮件推送，实时收取',
  qiyeSync: 'IMAP 常驻连接，新邮件实时收取；SMTP 发送回复',
  dingtalk: ['通讯录：成员与部门每小时同步', '工作通知推送；扫码登录'],
} as const;

/**
 * Gmail 卡的异常说明行（K20 补充小样，待办 09 Q2、Q3 用户确认、E2、E3 协调者决定）：每个连接异常的邮箱一行原因与恢复指引
 * （次数为实际的连续失败次数），再写一次来信暂存与回复的去向（K7 完整版：发信上线后回复进待发队列，合并期待办 09），
 * 底部「重新检测」；每个同步延迟的邮箱一行，排在异常行之后。卡底「查看调用记录」随第 60 张
 */
const GMAIL_GUIDE = '请检查全域委派范围与邮箱状态';
export const GMAIL_ISSUE_LINES = {
  failed: (mailbox: string, since: string, failures: number) =>
    `${mailbox} 访问失败（${since} 起连续 ${failures} 次）：${GMAIL_GUIDE}`,
  /**
   * 只有发信异常（sendOnly，收、发各记连续失败；PRD P18 渠道卡细则，协调者 2026-12-05）：写「发信失败」，指引照写（全域委派范围已含发信），
   * 不写来信暂存（channel-card-lines.ts）
   */
  sendFailed: (mailbox: string, since: string, failures: number) =>
    `${mailbox} 发信失败（${since} 起连续 ${failures} 次）：${GMAIL_GUIDE}`,
  held: '该邮箱来信暂存，恢复后自动补拉',
  /** 原型 data.MAIL_SEND_QUEUE（与 G4 横幅、I5 ② 同一写法） */
  sendQueue: '回复进入待发队列，恢复后按提交顺序自动发出',
  delayed: (mailbox: string, last: string) => `${mailbox} ${last} 后未同步成功，超过 10 分钟`,
  recheck: '重新检测',
} as const;

/**
 * 163 企业邮箱卡的异常说明行（K20 补充小样，D-28，待办 34；K7 完整版 qiye_card(err=True)，合并期待办 09）：写法同 Gmail 卡，恢复指引按
 * 服务商——检查客户端授权码与网易后台的 IMAP、SMTP、客户端登录设置（contracts 的 QIYE_CARD_GUIDE：发信上线后 SMTP 登录失败也计入连接异常，
 * 协调者 2026-12-05）；只有发信异常（sendOnly，收、发各记连续失败）时写「发信失败」，恢复指引用按行测试 SMTP 一行的那句（K8 小样，
 * QIYE_SMTP_GUIDE），不写来信暂存（K7 补充小样，协调者 2026-12-05）。来信暂存、回复去向与延迟行同 Gmail
 */
export const QIYE_ISSUE_LINES = {
  failed: (mailbox: string, since: string, failures: number) =>
    `${mailbox} 访问失败（${since} 起连续 ${failures} 次）：${QIYE_CARD_GUIDE}`,
  sendFailed: (mailbox: string, since: string, failures: number) =>
    `${mailbox} 发信失败（${since} 起连续 ${failures} 次）：${QIYE_SMTP_GUIDE}`,
  held: GMAIL_ISSUE_LINES.held,
  sendQueue: GMAIL_ISSUE_LINES.sendQueue,
  delayed: GMAIL_ISSUE_LINES.delayed,
} as const;

/**
 * Shopify 卡的异常说明行（待办 11 套用 Gmail 的写法、按店铺；完整版合并期第 7 片）：每个连接异常的店铺一行原因与恢复指引（次数为实际的
 * 连续失败次数），再写一次去向，底部「重新检测」（GMAIL_ISSUE_LINES.recheck）；每个同步延迟的店铺一行，排在异常行之后。
 * 去向原型没画 Shopify，照 PRD P18 正文「Shopify 同亚马逊，排队的动作写『已批准的退款、改地址、取消排队』」（E-01）。
 * 卡底「查看调用记录」随第 60 张
 */
export const SHOPIFY_ISSUE_LINES = {
  failed: (store: string, since: string, failures: number) =>
    `${store} 访问失败（${since} 起连续 ${failures} 次）：请检查 Admin API 应用凭据与授权范围`,
  held: '该店铺订单暂停同步，恢复后自动补拉；已批准的退款、改地址、取消排队，恢复后按顺序执行；来信照常收取',
  delayed: (store: string, last: string) => `${store} ${last} 后未同步成功，超过 10 分钟`,
} as const;

/**
 * 亚马逊卡的异常说明行（待办 12 套用 Shopify 的写法、按店铺；完整版照 K7，合并期第 7 片）：每个连接异常的店铺一行原因与恢复指引
 * （次数为实际的连续失败次数），再写一次去向（订单暂停同步、已批准的退款与取消排队，E-01），底部「重新检测」（GMAIL_ISSUE_LINES.recheck）；
 * 每个同步延迟的店铺一行，排在异常行之后。卡底「查看调用记录」随第 60 张
 */
export const AMAZON_ISSUE_LINES = {
  failed: (store: string, since: string, failures: number) =>
    `${store} 访问失败（${since} 起连续 ${failures} 次）：请检查 SP-API 应用凭据与卖家授权`,
  held: '该店铺订单暂停同步，恢复后自动补拉；已批准的退款、取消排队，恢复后按顺序执行；来信照常收取',
  delayed: (store: string, last: string) => `${store} ${last} 后未同步成功，超过 10 分钟`,
} as const;

/**
 * 亚马逊卡的「订单通知队列（SQS）」一行（K20 与补充小样，待办 12 Q7，协调者 2026-10-06 决定）：左边固定的名字，右边带圆点的小标签——
 * 正常写等待拉取的条数（0 绿色、其余黄色；拉取正常而积压还没检查到时按 0 写——拉取源同一轮先检查再拉，只有检查本身失败时才会没有）、
 * 积压 N 条（黄）、拉取失败（红）、未连接（灰）。只影响这一行
 */
export const ORDER_QUEUE_LINE = {
  label: ORDER_QUEUE_NAME,
  normal: (backlog: number) => `正常 · 积压 ${backlog}`,
  backlog: (backlog: number) => `积压 ${backlog} 条`,
  failed: '拉取失败',
  notConnected: '未连接',
} as const;

/**
 * 亚马逊、Shopify 卡的订单回补行（K20 补充小样，待办 13，协调者 2026-10-06 决定 Q2）：「订单回补 90 天」+ 小标签——
 * 未开始（灰）、进行中 · 已回补 N 笔（蓝，各店铺合计，千分位）、已完成（绿勾）、Shopify 没开通 read_all_orders 只回补 60 天，
 * 完成后写「未开通 read_all_orders」（黄）
 */
export const ORDER_BACKFILL_LINE = {
  label: (days: number) => `订单回补 ${days} 天`,
  notStarted: '未开始',
  running: (orders: number) => `进行中 · 已回补 ${orders.toLocaleString('en-US')} 笔`,
  completed: '已完成',
  historyLimited: '未开通 read_all_orders',
} as const;

/**
 * 钉钉卡同步延迟与连接异常时的说明行（K20；连接异常为待办 09 Q6 用户确认，从没同步成功过为 E4 协调者决定）：
 * 第一行换成未同步成功的说明，其后两行固定
 */
export const DINGTALK_ISSUE_LINES = {
  delayed: (last: string) => `通讯录 ${last} 后未同步成功，超过 2 小时`,
  failed: (last: string | null) =>
    last ? `通讯录 ${last} 后未同步成功，连续 3 次失败` : '通讯录尚未同步成功，连续 3 次失败',
  note: '只提醒管理员，不出全站横幅；成员与部门保持上次结果，登录与权限不受影响',
  tail: '工作通知推送；扫码登录',
} as const;

/**
 * 「测试连接」（K20 卡头的文字按钮与结果浮层，待办 09 Q4 用户确认；Shopify、亚马逊为待办 11、12 协调者 2026-10-06 套用）：成功 3 秒消失；
 * 失败的标题由 notify 写成「测试连接失败：<接口给的原因>」，说明写怎么查（亚马逊按访问不了的第一个：店铺写 SP-API，只有订单通知队列写 AWS）
 */
export const CONNECTION_TEST = {
  button: '测试连接',
  okTitle: '连接正常',
  ok: {
    gmail: (mailboxes: number) => `Gmail：${mailboxes} 个邮箱均可访问`,
    qiye163: (mailboxes: number) => `163 企业邮箱：${mailboxes} 个邮箱均可访问`,
    dingtalk: '钉钉：通讯录可访问',
    shopify: (stores: number) => `Shopify：${stores} 个店铺均可访问`,
    amazon: (stores: number) => `亚马逊 SP-API：${stores} 个店铺均可访问`,
    jijia: '积加 ERP：接口可访问',
    /** 17TRACK（待办 17，PRD P18「操作」）：带本月额度 */
    track17: (quota: Track17QuotaView) => `17TRACK：接口可访问 · ${track17Quota(quota)}`,
    /** 接口没给额度时（不会发生：测试连接查的就是额度）只写可访问 */
    track17Reachable: '17TRACK：接口可访问',
  },
  /** Shopify 有店铺没授权 write_orders（待办 23，PRD P18「操作」：「连接正常 · forcome.mx 未授权 write_orders」+ 原因） */
  writeUnauthorized: {
    title: (stores: readonly string[]) => `连接正常 · ${stores.join('、')} 未授权 write_orders`,
    description: SHOPIFY_WRITE_DENIED,
  },
  failedAction: '测试连接',
  failedDescription: {
    gmail: '请检查全域委派范围与邮箱状态',
    qiye163: QIYE_GUIDE,
    dingtalk: '请检查应用凭据与通讯录权限',
    shopify: '请检查 Admin API 应用凭据与授权范围',
    amazon: '请检查 SP-API 应用凭据与卖家授权',
    jijia: JIJIA_GUIDE,
    track17: TRACK17_GUIDE,
    /** 亚马逊的店铺都能访问、只有订单通知队列访问不了 */
    amazonQueue: '请检查 AWS 访问密钥与队列地址',
  },
} as const;

/** 页头右上（原型 btn('查看审计日志', 'secondary', 'md', 'history')）：进入 P27，管理员另一个入口（PRD P27） */
export const VIEW_AUDIT_LOG = '查看审计日志';

/** 卡头：接模拟数据时的标签、最近同步时间、未连接时的副标题（K20 小样） */
export const SIMULATED = '模拟数据';
export const LAST_SYNC = (at: string) => `最近同步 ${at}`;
export const NOT_AUTHORIZED = '尚未授权';

/** 「店铺」区块：小标题、店铺数、ⓘ 的短标题与「新增店铺」 */
export const STORE_SECTION = {
  label: '店铺',
  count: (count: number) => `${count} 个`,
  ruleLabel: '进线识别',
  /** 第二个 ⓘ（R-ST-04，合并期待办 12） */
  layersLabel: '配置取值层级',
  create: '新增店铺',
} as const;

/** 「配置取值层级」的悬停（原型 build_settings.p18_stores 的 tip，R-ST-04） */
export const CONFIG_LAYERS =
  '配置按「全局 → 平台 → 店铺」取值。签名是每个店铺自己的，在店铺抽屉里填；处理说明（政策口径）、模板适用店铺、素材与链接白名单、SLA 内部目标可按店铺覆盖，由客服主管在处理规则、模板、SLA 页维护，「覆盖项」列只读汇总、点击跳到对应页；意图、风险信号、动作分级只能全局配置。';

/** 店铺表：表头、行尾「编辑」、站点悬停（默认站点）、状态列的连接名（订单连接取 contracts 的 platformTerms.ordersApi） */
export const STORE_TABLE = {
  columns: {
    store: '店铺',
    sites: '站点（加粗为默认）',
    mailboxes: '进线邮箱',
    platformId: '平台标识',
    overrides: '覆盖项（只读）',
    status: '状态',
  },
  /** 覆盖项列没有覆盖时 */
  noOverrides: '—',
  edit: '编辑',
  defaultSiteTitle: (site: string) => `默认站点 ${site}`,
  /** 进线邮箱下一行写用途与服务商（D-28，例「亚马逊买家消息 · 163 企业邮箱」）；用途取 contracts 的 platformTerms.mailbox */
  mailboxUsage: (usage: string, provider: string) => `${usage} · ${provider}`,
  /** 站点之间、状态列各连接之间的分隔 */
  separator: ' · ',
} as const;

/** 店铺表为空（生产环境上线初期，K8 补充小样） */
export const EMPTY_STORES = {
  title: '还没有店铺',
  description: '新增店铺并登记进线邮箱后，来信才能识别店铺、匹配订单。',
} as const;

/** 新增 / 编辑店铺抽屉（K8） */
export const DRAWER = {
  createTitle: '新增店铺',
  editTitle: '编辑店铺',
  description: '保存记入审计日志；未归属队列中收件地址与新店铺进线邮箱匹配的来信自动归位。',
  labels: {
    platform: '平台',
    name: '店铺名',
    sites: '站点（多选）',
    defaultSite: '默认站点',
    mailboxes: '进线邮箱（可填多个，含别名）',
    platformId: '平台标识',
    signature: '签名',
    dataSource: '数据来源',
  },
  /** 签名（K8 完整版，合并期待办 12）：选填，留空不接签名 */
  signatureHint:
    '回复末尾使用；只在这里维护。SLA、模板与处理说明的店铺覆盖由客服主管在对应设置页维护',
  defaultSiteHint: '无订单的来信按它归站点',
  mailboxHint: '每个地址都用来识别店铺；寄到这些地址的未归属来信保存后自动归位',
  dataSourceBadge: '仅开发测试环境',
  dataSourceOptions: adapterModeLabels,
  dataSourceNote: '生产环境不显示此项；接模拟数据时渠道卡头标「模拟数据」。',
  /** 下拉没选时的占位（原型 select_box() 的默认占位） */
  placeholder: '请选择',
  cancel: '取消',
  save: '保存',
} as const;

/**
 * 进线邮箱逐行登记（K8 与补充小样，D-28，待办 34；原型 mb_row()、mb_field()）：每行地址 + 服务商（新加的行默认 Gmail）+ 移除，
 * 末尾「添加进线邮箱」。163 企业邮箱的行下方展开客户端授权码（只写不显：已保存时写「已保存」+「重新填写」）、IMAP 服务器与端口
 * （预填 contracts 的 QIYE_IMAP_DEFAULTS）与按行「测试连接」；行内结果的写法在 contracts 的 mailboxTestMessages（接口给出，守卫测试直接核对它）
 */
export const MAILBOX_ROWS = {
  /** 地址输入框的占位（原型 mb_row() 的 input_box 占位） */
  placeholder: '例如 support@forcome.mx',
  providers: mailProviderLabels,
  add: '添加进线邮箱',
  authCode: '客户端授权码',
  authCodePlaceholder: '粘贴客户端授权码',
  /** 完整版（发信上线后授权码也用来登录 SMTP，原型 mb_row(smtp=True)，待办 09） */
  authCodeHint:
    '不是登录密码：管理员在网易企业邮箱开启 IMAP、SMTP 与客户端登录后，为这个邮箱生成；保存后不再显示',
  saved: '已保存',
  refill: '重新填写',
  imapHost: 'IMAP 服务器',
  imapPort: '端口',
  /** K8 完整版的 SMTP 服务器与端口（待办 09）：占位为默认值，没手动改过时字段下方写怎么来的 */
  smtpHost: 'SMTP 服务器',
  smtpPort: '端口',
  smtpDerived: '按 IMAP 服务器推出；手动改过就不再跟着变',
  test: '测试连接',
  testing: '测试中',
  /** 完整版同时登录 IMAP 与 SMTP（原型 mb_row 的 testing 分支；没有画出来的小样，取构建脚本里的写法） */
  testingNote: '正在登录 IMAP 与 SMTP…',
  testIdle: '不保存也能测，用这一行当前填的内容',
} as const;

/** 保存结果浮层（K8 补充小样；失败浮层的标题由 notify 写成「<动作>失败：原因」） */
export const SAVE_RESULT = {
  savedTitle: '店铺已保存',
  savedDescription: (storeName: string, who: string, at: string) =>
    `${storeName}，已记入审计日志（${who} ${at}）。`,
  failedAction: '保存',
  failedDescription: '填写的内容已保留在抽屉里。',
} as const;

/** 有未保存的输入时关闭抽屉（G8；新增的写法见 K8 补充小样，编辑照 G8 的「有 N 项未保存的修改」） */
export const LEAVE = {
  create: '「新增店铺」填写的内容还没保存，放弃后不保留。',
  edit: (count: number) => `「编辑店铺」有 ${count} 项未保存的修改。放弃后恢复为上次保存的值。`,
} as const;

/**
 * 只给读屏器的说明（原型上不画，测试不核对）：区块名、设置菜单、复制与移除按钮、编辑链接、表头的操作列。
 * 界面上看得见的文字一律在上面各组里。
 */
export const A11Y = {
  channelsRegion: CHANNEL_SECTION.label,
  storesRegion: STORE_SECTION.label,
  settingsNav: MENU_TITLE,
  copy: (value: string) => `复制 ${value}`,
  copied: '已复制',
  edit: (storeName: string) => `${STORE_TABLE.edit} ${storeName}`,
  /** 进线邮箱一行的移除按钮（原型 icon_btn 的 title「移除这个邮箱」）与服务商下拉；还没填地址时只写「移除这个邮箱」 */
  removeMailbox: (mailbox: string) => (mailbox ? `移除 ${mailbox}` : '移除这个邮箱'),
  mailboxAddress: (index: number) => `进线邮箱 ${index + 1}`,
  mailboxProvider: (index: number) => `进线邮箱 ${index + 1} 的服务商`,
  /** 163 企业邮箱的行里两个端口的标签都写「端口」（原型），读屏器另说是哪一种协议的（K8 完整版，待办 09） */
  imapPort: 'IMAP 端口',
  smtpPort: 'SMTP 端口',
  actionsColumn: '操作',
} as const;
