import { ALL_STORES_LABEL } from '@forcome/contracts';
import type { RulesTab } from './rules-search';

/*
 * P19 处理规则的界面文案（原型画板 SettingsRules，build_settings.P19_DESC；状态板 StatesAdmin K16）：待办 05 搭页头框架，
 * 合并期待办 12 出全五个页签（协调者 2026-12-06 定：默认第一个；没做的四个只写一行「本页签由待办 NN 实现」，登记
 * docs/agents/prototype.md）并做「渠道内容能力」（K16）。K16 的「添加域名」行多一个「适用店铺」下拉、限定店铺的域名后带店铺名
 * 小标（店铺层覆盖，协调者定，原型没画）；添加与删除进吸底保存栏统一保存（K6）。保存栏、保存结果与离开确认照 P25 的写法。
 */

export const PAGE_TITLE = '处理规则';

export const PAGE_DESCRIPTION =
  '前三个页签的修改在底部统一保存，处理说明另行发布，动作分级即时生效；修改阈值、打开或升档自动发送、升档动作分级、关闭护栏与风险信号都需二次确认，并记入审计日志。';

/** 五个页签（原型顺序） */
export const TABS: Record<RulesTab, string> = {
  send_mode: '发送方式与阈值',
  risk_signals: '风险信号',
  channel_content: '渠道内容能力',
  instructions: '处理说明',
  action_tiers: '动作分级',
};

/** 还没做的页签由哪张待办接上 */
export const TAB_ISSUES: Partial<Record<RulesTab, number>> = {
  send_mode: 47,
  risk_signals: 16,
  instructions: 43,
  action_tiers: 51,
};

export const TAB_PENDING = (issue: number) => `本页签由待办 ${issue} 实现`;

/** 修改在底部统一保存的页签（前三个） */
export const BOTTOM_SAVE_TABS: readonly RulesTab[] = [
  'send_mode',
  'risk_signals',
  'channel_content',
];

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

/** 吸底保存栏（K6，写法同 P25） */
export const SAVE_BAR = {
  clean: '没有未保存的修改',
  note: '前三个页签的修改在这里统一保存，并记入审计日志',
  dirty: (count: number) => `有 ${count} 项未保存修改`,
  discard: '放弃',
  save: '保存',
  noDiscard: '没有需要放弃的修改',
  noSave: '没有需要保存的修改',
  separator: '；',
} as const;

/** 保存栏摘要里的一项修改 */
export const CHANGE_LINE = {
  add: (domain: string, stores: string | null) =>
    `链接白名单 · 添加 ${domain}${stores ? `（${stores}）` : ''}`,
  remove: (domain: string) => `链接白名单 · 删除 ${domain}`,
} as const;

export const SAVE_RESULT = {
  savedTitle: '设置已保存',
  savedDescription: (summary: string, who: string, at: string) =>
    `${summary}，已记入审计日志（${who} ${at}）。`,
  failedAction: '保存',
  failedDescription: '修改已保留在页面上。',
} as const;

/** 有未保存的修改时离开本页（G8） */
export const LEAVE = {
  page: (count: number) => `「处理规则」有 ${count} 项未保存的修改。放弃后恢复为上次保存的值。`,
} as const;

/** 只给读屏器 */
export const A11Y = {
  saveBar: '处理规则的保存栏',
} as const;
