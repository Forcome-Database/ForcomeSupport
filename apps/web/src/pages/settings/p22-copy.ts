import { unifiedActions } from '@forcome/contracts';

/*
 * P22 设置 · 动作映射的文案（原型 SettingsActions、StatesAdmin K7 小样；PRD P22）：逐字照原型，p22-copy.test.ts 核对。
 * 原型没画的（未保存离开的说明、保存冲突的说明）照 P20 同类写法拼，待办 23 的 Comments 里写明。
 */

export const PAGE_TITLE = '动作映射';

export const PAGE_DESCRIPTION = `${unifiedActions.length} 个统一动作按店铺平台映射到适配器；高风险动作默认主管审批，可按 P19「动作分级」降为一步确认（R-AP-01）。风险等级只能全局配置；改映射后在底部统一保存，并记入审计日志。`;

/** 表上方的说明卡（原型 p22_explain()，四项并排） */
export const EXPLAIN = {
  platforms: {
    title: `${unifiedActions.length} 个统一动作 × 两类店铺`,
    description:
      '亚马逊店铺 / Shopify 店铺。AI 与坐席只调用统一动作，按工单所属店铺的平台落到对应接口。',
  },
  yicang: {
    title: '易仓经积加对接',
    description: '库存与售后出库单都经积加读写，本系统不直连易仓接口。',
  },
  risk: {
    title: '风险等级',
    description: '高风险动作默认提交主管审批，批准后执行；可按 P19「动作分级」降为一步确认。',
  },
  unsupported: {
    title: '平台不支持',
    hint: '灰色删除线，悬停看原因',
    description: '亚马逊订单不允许卖家改地址：草稿引导买家取消后重新下单（R-IN 修改订单）。',
  },
} as const;

/** 映射表（原型 p22_table()） */
export const TABLE = {
  label: '接口映射',
  count: `${unifiedActions.length} 个统一动作 · 2 类店铺`,
  yicang: '易仓经积加对接',
  columns: {
    action: '统一动作',
    risk: '风险等级',
    amazon: '亚马逊店铺',
    shopify: 'Shopify 店铺',
    execution: '执行方式',
  },
  unsupported: '平台不支持',
  /** 映射到的渠道连接异常（K7 小样） */
  abnormal: '连接异常',
} as const;

/** 改一格的下拉（K7 小样）：上面写哪一格，下面写选人工操作清单的后果 */
export const CELL_MENU = {
  title: (action: string, platform: string) => `${action} · ${platform}`,
  note: '选「人工操作清单」：批准后不调接口，生成人工操作清单，由执行人在平台后台办完后回填（R-AP-08）',
} as const;

/** 吸底保存栏（原型 save_bar(0, …)；有修改时的写法同 P20） */
export const SAVE_BAR = {
  clean: '没有未保存的修改',
  note: '修改接口映射后在这里统一保存，并记入审计日志',
  dirty: (count: number) => `有 ${count} 项未保存修改`,
  discard: '放弃',
  save: '保存',
  noDiscard: '没有需要放弃的修改',
  noSave: '没有需要保存的修改',
  separator: '；',
} as const;

/** 未保存离开（G8） */
export const LEAVE = (count: number) =>
  `「动作映射」有 ${count} 项未保存的修改。放弃后恢复为上次保存的值。`;

/** 保存冲突（G7）：服务端不回是谁改的，写「他人」（同 P20 几个人同时冲突时） */
export const CONFLICT = { someone: '他人' } as const;

export const A11Y = { saveBar: '动作映射的保存栏', table: '接口映射' } as const;
