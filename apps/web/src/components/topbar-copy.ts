/*
 * 顶栏右侧的界面文案（原型 _topbar()、search_box() 与 GlobalStates G10 ⑥⑦，待办 05）。逐字照原型，topbar-copy.test.ts 读
 * GlobalStates.dc.html 核对。订单号、客户两组的「N 张工单」原型没画行（协调者 2026-12-05 定写法）；搜索出错时一行
 * 「加载失败」与「重试」沿用全局的加载失败文案（原型没有这一态）。
 */

/** 顶栏店铺范围（G10 ⑥） */
export const SCOPE_COPY = {
  label: '店铺',
  all: '全部店铺',
} as const;

/** 顶栏全局搜索（G10 ⑦） */
export const SEARCH_COPY = {
  label: '全局搜索',
  placeholder: '搜索工单、订单号、客户邮箱',
  footer: '只搜你数据范围内的店铺；没有命中的组不显示',
  viewAll: '查看全部',
  groupHead: (label: string, total: number) => `${label} · ${total}`,
  ticketCount: (count: number) => `${count} 张工单`,
  failed: '加载失败',
  retry: '重试',
} as const;
