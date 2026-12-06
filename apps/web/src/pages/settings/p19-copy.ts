import {
  ALL_STORES_LABEL,
  highValueThresholdImpact,
  HIGH_VALUE_USD_RANGE,
  riskSignalLabels,
  type RiskSignalCode,
} from '@forcome/contracts';

/*
 * P19 处理规则的界面文案（原型画板 SettingsRules，build_settings.P19_DESC、RULE_TABS；风险信号页签照 StatesAdmin K15，
 * build_settings.p19_risk 与 data.RISK_SIGNALS、RISK_KEYWORDS；渠道内容能力页签照 StatesAdmin K16）。五个页签由各自的待办接上：
 * 风险信号（K15）为第 16 张，发送方式与阈值第 47 张、渠道内容能力（K16）第 12 张、处理说明第 43 张、动作分级第 51 张；没接上的页签里
 * 只有一行「本页签由待办 NN 实现」（开发占位，不另做样式，登记在 docs/agents/prototype.md）。二次确认的写法照 K15 的补充小样与
 * 协调者 2026-12-06 定的写法。K16 的「添加域名」行多一个「适用店铺」下拉、限定店铺的域名后带店铺名小标（店铺层覆盖，协调者定，
 * 原型没画）；白名单的添加与删除和风险信号的修改一起进吸底保存栏统一保存（K6）。
 */

export const PAGE_TITLE = '处理规则';

export const PAGE_DESCRIPTION =
  '前三个页签的修改在底部统一保存，处理说明另行发布，动作分级即时生效；修改阈值、打开或升档自动发送、升档动作分级、关闭护栏与风险信号都需二次确认，并记入审计日志。';

/** 五个页签（原型 RULE_TABS 的顺序）；send_mode 是默认页签，不写进地址栏 */
export const RULE_TABS = [
  { value: 'send_mode', label: '发送方式与阈值', issue: 47 },
  { value: 'risk_signals', label: '风险信号', issue: 16 },
  { value: 'channel_content', label: '渠道内容能力', issue: 12 },
  { value: 'instructions', label: '处理说明', issue: 43 },
  { value: 'action_tiers', label: '动作分级', issue: 51 },
] as const;
export type RuleTab = (typeof RULE_TABS)[number]['value'];

/** 还没接上的页签里的一行（开发占位） */
export const tabPlaceholder = (issue: number) => `本页签由待办 ${issue} 实现`;

/** 修改在底部统一保存的页签（前三个；处理说明另行发布，动作分级即时生效，不带保存栏） */
export const BOTTOM_SAVE_TABS: readonly RuleTab[] = [
  'send_mode',
  'risk_signals',
  'channel_content',
];

/** 页签名旁的圆点（该页签有未保存修改） */
export const DIRTY_DOT = '有未保存修改';

/** 「风险信号」页签（K15） */
export const RISK = {
  label: '风险信号',
  count: (n: number) => `${n} 条 · 命中即转人工，多条命中取优先级最高的一条`,
  legendLocked: '锁定，不可关闭',
  legendConfirm: '关闭需二次确认',
  /** 每个信号名下的一行说明（data.RISK_SIGNALS）；高价值那一行另写（带阈值输入框） */
  descriptions: {
    safety_incident: '起火、冒烟、过热、烫伤、电池鼓包',
    platform_risk: 'A-to-Z、拒付、差评威胁、投诉到平台、律师',
    injection_suspected:
      '来信含试图改变系统行为的指令（忽略规则、直接退款、透露内部信息），附原文片段',
    repeat_contact: '重复联系 2 次（1 次只升优先级）',
    high_value: '订单或累计消费超过阈值',
    human_requested: '客户明确要求与人沟通',
    unprocessable: '不支持的语言、乱码、只有附件',
  } satisfies Record<RiskSignalCode, string>,
  highValueBefore: '订单或累计消费超过',
  highValueAfter: '改阈值需二次确认，记入审计日志',
  thresholdInput: '高价值阈值（美元）',
  thresholdInvalid: `请填写 ${HIGH_VALUE_USD_RANGE.min}–${HIGH_VALUE_USD_RANGE.max} 的整数`,
  offImpact: (n: number) =>
    `关闭需二次确认：近 30 天约少转人工 ${n} 封；关闭后命中的来信不再转人工，可能自动发送`,
  keywords: (n: number) => `关键词 ${n} 个`,
  /** 无法处理的内容不按关键词判 */
  judging: '判定方式',
  judgingRule: '不按关键词：语言不在支持列表、乱码比例过高、只有附件没有正文时由规则判定',
  /** 疑似提示注入的清单末尾 */
  alsoModel: '另由模型判定',
  readOnly: '只读 · 代码仓库维护，随回归发布',
  predraft: '命中后预先起草',
  noDraft: '不起草',
  locked: '不可关闭',
  /** 开关的读屏名 */
  toggle: (code: RiskSignalCode) => `风险信号「${riskSignalLabels[code]}」`,
  predraftToggle: (code: RiskSignalCode) => `${riskSignalLabels[code]} · 命中后预先起草`,
} as const;

/** 超过 $300 的审批项一律走主管审批（R-AP-09，固定，不随 K15 变） */
const APPROVAL_LINE = '超过 $300 的审批项仍一律走主管审批，不随这里变。';
const AUDIT_LINE = '修改记入审计日志，保存后生效。';

/** 二次确认（K15 补充小样与协调者 2026-12-06 定的写法）：关掉可关的两类、改高价值阈值 */
export const RISK_CONFIRM = {
  cancel: '取消',
  closeRepeat: {
    title: '关闭风险信号「重复联系」？',
    body: (impact: number) =>
      `关闭后，重复联系 2 次的来信不再转人工，可能自动发送；近 30 天约少转人工 ${impact} 封。${AUDIT_LINE}`,
    confirm: '关闭',
  },
  closeHighValue: {
    title: '关闭风险信号「高价值」？',
    body: (threshold: number, impact: number) =>
      `关闭后，订单或累计消费超过 $${threshold} 的来信不再转人工，可能自动发送；近 30 天约少转人工 ${impact} 封。${APPROVAL_LINE}${AUDIT_LINE}`,
    confirm: '关闭',
  },
  threshold: {
    title: '修改高价值阈值？',
    /** amounts：近 30 天高价值判定依据的金额；saved：现在生效的阈值 */
    body: (to: number, amounts: readonly number[], saved: number) => {
      const delta = highValueThresholdImpact(amounts, saved, to);
      const impact =
        delta === 0
          ? '近 30 天转人工的来信数不变'
          : `近 30 天约${delta > 0 ? '多' : '少'}转人工 ${Math.abs(delta)} 封`;
      return `高价值阈值改为 $${to}，${impact}。${APPROVAL_LINE}${AUDIT_LINE}`;
    },
    confirm: '确定',
  },
} as const;

/** K16 渠道内容能力：两行渠道表 */
export const CHANNEL_CONTENT = {
  title: '渠道内容能力',
  description: '按渠道限制草稿里能放的图片与链接',
  columns: { channel: '渠道', image: '图片', link: '链接', draft: '草稿与插入' },
  rows: [
    {
      key: 'mail',
      badge: '邮件',
      note: 'Shopify 店铺邮箱、直邮',
      image: '只能来自素材库',
      link: '只能是白名单域名',
      draft: '插入按钮可用；非白名单链接报错',
    },
    {
      key: 'amazon',
      badge: '亚马逊',
      note: '站内信',
      image: '不支持',
      link: '不支持',
      draft: '按纯文字生成，插入按钮置灰并说明原因',
    },
  ],
} as const;

/** K16 链接白名单与「添加域名」行 */
export const WHITELIST = {
  title: '链接白名单',
  count: (count: number) => `${count} 个域名 · 邮件草稿只能放这些域名的链接`,
  add: '添加域名',
  confirm: '添加',
  cancel: '取消',
  /** 「添加域名」行的店铺下拉（原型没画）：默认全部店铺 */
  stores: '适用店铺',
  allStores: ALL_STORES_LABEL,
  /** 只给读屏器 */
  inputAria: '域名',
  remove: (domain: string) => `删除 ${domain}`,
} as const;

/** 保存栏摘要里的一项修改 */
export const CHANGE_LINE = {
  add: (domain: string, stores: string | null) =>
    `链接白名单 · 添加 ${domain}${stores ? `（${stores}）` : ''}`,
  remove: (domain: string) => `链接白名单 · 删除 ${domain}`,
} as const;

/** 吸底保存栏（原型 save_bar()；前三个页签共用） */
export const SAVE_BAR = {
  clean: '没有未保存的修改',
  note: '前三个页签的修改在这里统一保存，并记入审计日志',
  dirty: (count: number) => `有 ${count} 项未保存修改`,
  discard: '放弃',
  save: '保存',
  noDiscard: '没有需要放弃的修改',
  noSave: '没有需要保存的修改',
  separator: '；',
  /** 摘要末尾（原型「保存时二次确认，离开页面前会提示」：风险信号的二次确认在改的时候已做，这里只写离开提示） */
  tail: '离开页面前会提示',
} as const;

/** 保存的结果（K6，同 P20、P25 的写法；断网后恢复自动重试一次） */
export const SAVE_RESULT = {
  savedTitle: '设置已保存',
  savedDescription: (summary: string, who: string, at: string) =>
    `${summary}，已记入审计日志（${who} ${at}）。`,
  offlineTitle: '网络已断开，暂未保存',
  offlineDescription: '修改已保留在页面上。恢复连接后自动重试保存，无需手动操作。',
  waiting: '等待网络恢复…',
  retriedTitle: '已自动重试并保存',
  retriedDescription: (at: string, summary: string) =>
    `${at} 网络恢复后重试成功：${summary}，已记入审计日志。`,
  failedAction: '保存',
  failedDescription: '修改已保留在页面上。',
} as const;

/** 保存冲突（G7） */
export const CONFLICT = {
  title: '风险信号刚被他人修改',
  description: '你的修改还没保存，已保留在页面上；可先查看最新内容再改，或用你的内容覆盖。',
  who: '他人',
} as const;

/** 有未保存的修改时离开（G8，同 P20、P25 的写法） */
export const LEAVE = {
  page: (count: number) => `「处理规则」有 ${count} 项未保存的修改。放弃后恢复为上次保存的值。`,
} as const;

export const A11Y = {
  saveBar: '处理规则的保存栏',
  signals: '风险信号',
} as const;
