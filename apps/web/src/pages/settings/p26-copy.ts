/*
 * P26 设置 · 系统状态的界面文案（PRD P26；原型画板 SettingsHealth，合并期待办 07）。文案逐字照原型，p26-copy.test.ts 直接读原型生成物核对。
 * 本张只做页头、四块卡的网格与模型熔断卡；数据源同步、后台任务队列、外部调用三块卡与页底一行只放卡头标题和一行占位
 * 「本卡由待办 60 实现」（同开发占位页的写法，协调者 2026-12-05 定，登记在 docs/agents/prototype.md），由第 60 张换掉。
 */

export const PAGE_TITLE = '系统状态';
export const PAGE_DESCRIPTION = '后台每分钟自检，异常同时发钉钉群机器人。';
export const REFRESH = '刷新';

/** 由第 60 张实现的三块卡（卡头标题照原型）与占位的一行 */
export const PENDING_CARDS = {
  sources: '数据源同步',
  queues: '后台任务队列',
  calls: '外部调用',
} as const;
export const PENDING_TEXT = '本卡由待办 60 实现';

/** 模型熔断卡（原型 p26_models()） */
export const MODEL_CARD = {
  title: '模型熔断',
  sub: '按用途 × 模型',
  toSettings: '去模型设置',
  columns: { use: '用途', primary: '主模型', current: '当前', switches: '近 24h 切换' },
  normal: '正常',
  open: (at: string) => `熔断 · ${at} 起`,
  toFallback: (model: string) => `已切到 ${model}`,
  /** 备用留空（PRD P26「未配置备用 · 排队重试」） */
  noFallback: '未配置备用 · 排队重试',
  /** 配了备用但不能用（硬规则层未过或备用也熔断）：原型没画，照上一句的写法补 */
  fallbackUnusable: '备用不可用 · 排队重试',
  probe: (to: string, at: string) => `${to} · ${at} 试探恢复`,
  backlog: (count: number, earliest: string) => `排队等 AI 的来信 ${count} 封 · 最早 ${earliest}`,
  backlogTip:
    '在等模型重试的来信：单次失败后 1 分钟重试，主备都不可用时 5、15 分钟再试，仍不行转人工并标「AI 未处理」（E-03）',
} as const;
