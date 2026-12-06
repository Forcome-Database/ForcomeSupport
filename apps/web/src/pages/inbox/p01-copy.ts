/*
 * 收件箱 P01–P03 的界面文案（原型 Main、TicketEmail、TicketEscalated 与状态板 StatesInbox 的 I1、I2、I9；待办 06），
 * 逐字取自画面本身，p01-copy.test.ts 读同名 .dc.html 核对。分段的叫法在 contracts 的 inboxSegmentLabels（与 PRD 正文对照）。
 */

/** 左栏 · 工单队列 */
export const QUEUE = {
  title: '待处理',
  mine: '只看我的',
  /** 分段下方「4 张 · 按 SLA 剩余升序」 */
  summary: (count: number) => `${count} 张 · 按 SLA 剩余升序`,
  /** 邮件与 Shopify 工单第三行右侧（SLA 为内部目标、不计平台考核） */
  internalTarget: '内部目标',
  /** 等外部的行没有 SLA 计时时第一行右侧写「已回复」（I24 ①，待办 14） */
  replied: '已回复',
  /** 列表底部第一行「需处理的 4 张已全部列出」 */
  allListed: (segment: string, count: number) => `${segment}的 ${count} 张已全部列出`,
  /** 需处理分段列表底部第二行「待审批 2 · 等待中 4 在对应分段查看」 */
  elsewhere: (parts: readonly string[]) => `${parts.join(' · ')} 在对应分段查看`,
  elsewherePart: (segment: string, count: number) => `${segment} ${count}`,
} as const;

/** I2：默认分段「需处理」为空 */
export const CLEARED = {
  title: '需处理已清空',
  description:
    '没有待审草稿，也没有未回复的转人工工单。新来信生成草稿或触发转人工后会自动出现在这里。',
  viewAll: (count: number) => `查看全部 ${count} 张`,
  viewApproval: (count: number) => `看待审批 ${count} 张`,
} as const;

/**
 * 其余分段为空（原型没有这个画面，见 prototype.md「当期没有原型的界面」的做法：用 I2 的空状态组件拼，文案照分段名写）
 */
export const SEGMENT_EMPTY = (segment: string) => `「${segment}」没有工单`;

/** 中栏没有选中工单（I2） */
export const NO_SELECTION = {
  title: '未选择工单',
  description: '从左侧队列选择一张工单开始处理。',
} as const;

/** 中栏标题区 */
export const HEAD = {
  /** 负责人为空（「认领」随待办 14 加在后面） */
  unassigned: '未分配',
  /** SLA 胶囊的口径：亚马逊「亚马逊 24h SLA」、Shopify 与邮件「内部目标」；已超时只写「SLA」（I9） */
  slaTarget: { platform: '亚马逊 24h SLA', internal: '内部目标' },
  slaOverdue: 'SLA',
  /** 「剩 5h 40m」；已超时照 contracts slaRemainingWords 写「已超时 2h 00m」 */
  left: (remaining: string) => `剩 ${remaining}`,
} as const;

/** 来信卡头的来源：亚马逊写「亚马逊买家消息」，其余写进线邮箱的服务商与地址（「Gmail · support@forcome.com」，PRD P02） */
export const VIA = {
  amazon: '亚马逊买家消息',
  /** 第 2 封起的客户来信卡头末尾「第 2 封来信」（P03） */
  ordinal: (n: number) => `第 ${n} 封来信`,
} as const;

/** 中栏 · 历史折叠条（P03「本工单 09-02 首次来信，已建售后单 …；右侧『展开历史』」；售后单那半句随待办 29） */
export const HISTORY = {
  summary: (day: string) => `本工单 ${day} 首次来信`,
  expand: '展开历史',
  /** 展开后的写法（原型只画了折叠的样子，本张定的） */
  collapse: '收起历史',
} as const;

/** 右栏 · 工单上下文（收件箱三页统一顺序：客户 → 订单 → 关联单 → 工单信息 → 本页特有） */
export const CONTEXT = {
  title: '工单上下文',
  customer: '客户',
  order: '订单',
  /** 订单卡标题右侧的外链：亚马逊「卖家后台」、Shopify「Shopify 后台」 */
  adminLink: { amazon: '卖家后台', shopify: 'Shopify 后台' },
  /** 订单卡折叠时标题行的摘要：没签收写「金额 · 平台状态」；签收了写「MX$889.00 · 08-27 签收」（P03，待办 17） */
  orderSummary: (amount: string, state: string) => `${amount} · ${state}`,
  delivered: (day: string) => `${day} 签收`,
  /**
   * 订单卡的物流（待办 17；原型 Main 的订单卡与 PRD P01「已发货 · 超预计送达；…；最后扫描 09-05 Louisville, KY；预计送达 09-09（已超 2 天）」，
   * 签收了的状态写「已签收」（原型 TicketEmail 的订单卡 state('已签收')）。「轨迹查询中」「轨迹暂不可用」原型没画，本张按 K7 的写法定，
   * 登记在 docs/agents/prototype.md「原型没画的写法」）
   */
  logistics: {
    deliveredState: '已签收',
    overdue: '超预计送达',
    lastScan: '最后扫描',
    expected: '预计送达',
    scan: (day: string, location: string | null) => (location ? `${day} ${location}` : day),
    expectedOverdue: (day: string, days: number) => `${day}（已超 ${days} 天）`,
    querying: '轨迹查询中',
    unavailable: '轨迹暂不可用',
  },
  info: '工单信息',
  /** 工单信息卡折叠时标题行的摘要「亚马逊 24h SLA · 李婷」（SLA 口径 · 负责人，协调者 2026-12-05 定三页统一） */
  infoSummary: (target: string, owner: string) => `${target} · ${owner}`,
  /** 工单信息卡展开后的键（原型只画了折叠的样子；店铺、渠道、进线邮箱同 P05 工单信息卡的写法） */
  owner: '负责人',
} as const;

/** 只给读屏器的说明（原型不画、不核对） */
export const A11Y = {
  segments: '分段筛选',
  queue: '工单队列',
  expand: (title: string) => `展开${title}`,
  collapse: (title: string) => `收起${title}`,
  external: '（在新标签页打开）',
} as const;
