/*
 * 设置 · 模板（K24）的界面文案（原型 StatesAdmin K24，PRD「设置 · SLA、标签库、模板（K22–K24）」；合并期待办 12）。
 * 画面文字不带 PRD 规则号（docs/agents/prototype.md），表下注照原型去掉「（R-SL-05）」「（R-SD-06）」；
 * 保存结果、离开确认、空表与店铺筛选是原型没画的全局状态（G3、G8、I10）与 P18「覆盖项」的落点，照 P18 的写法。
 */

export const PAGE_TITLE = '模板';

export const PAGE_DESCRIPTION = '进展回复与通知模板；按语言、渠道与店铺生效。修改记入审计日志。';

export const CREATE = '新建模板';

export const TABLE = {
  columns: {
    name: '模板',
    purpose: '用途',
    language: '语言',
    platform: '渠道',
    stores: '适用店铺',
    updated: '更新',
  },
  edit: '编辑',
} as const;

/** 表下注（原型照写，去掉规则号） */
export const FOOTNOTE =
  '进展回复模板不得含承诺、金额与具体时刻，保存时检查。「进展回复」已放开自动发送时，改进展回复模板会暂停它，回归连过 5 次后恢复。签名在「渠道与店铺」的店铺抽屉里维护，不在这里。';

/** 新建 / 编辑抽屉 */
export const DRAWER = {
  createTitle: '新建模板',
  editTitle: (name: string) => `编辑模板 · ${name}`,
  description: '修改记入审计日志；已发出的回复不受影响。',
  labels: {
    name: '名称',
    purpose: '用途',
    language: '语言',
    platform: '渠道',
    stores: '适用店铺',
    body: '正文',
  },
  variables: '插入变量',
  insertLink: '插入链接',
  /** 「插入链接」置灰的悬停 */
  plainTextReason: '渠道含亚马逊：亚马逊渠道只允许纯文字，不能插入链接',
  /** 「插入链接」置灰时下方的一行 */
  plainTextNote: '渠道含亚马逊时按纯文字保存，插入链接置灰。',
  cancel: '取消',
  save: '保存',
} as const;

/** P18「覆盖项」的「模板 N」点进来时按店铺筛（协调者 2026-12-06 定；原型没画筛选，用筛选芯片） */
export const STORE_FILTER = '适用店铺';

/** 没有模板（I10 的写法） */
export const EMPTY = {
  title: '还没有模板',
  description: '新建进展回复或通知模板后，草稿与回复可以按语言、渠道与店铺取用。',
  filtered: '没有限定这个店铺的模板；清除筛选后查看全部。',
} as const;

export const SAVE_RESULT = {
  savedTitle: '模板已保存',
  savedDescription: (name: string, who: string, at: string) =>
    `${name}，已记入审计日志（${who} ${at}）。`,
  failedAction: '保存',
  failedDescription: '填写的内容已保留在抽屉里。',
} as const;

/** 有未保存的输入时关闭抽屉（G8） */
export const LEAVE = {
  create: '「新建模板」填写的内容还没保存，放弃后不保留。',
  edit: (count: number) => `「编辑模板」有 ${count} 项未保存的修改。放弃后恢复为上次保存的值。`,
} as const;

/** 只给读屏器：表头的操作列 */
export const A11Y = { actionsColumn: '操作' } as const;
