import type { ChannelAlert } from '@forcome/contracts';

/*
 * 全站横幅（G4 集成中断，K7 同一写法，待办 09 Q1 用户确认）的文案：逐字照原型 GlobalStates 的 G4、StatesAdmin 的 K7 与 K20 补充小样，
 * channel-alert-copy.test.ts 读原型生成物核对。时刻是这串连续失败的第 1 次（几个邮箱或店铺同时异常时取最早的一个），写「月-日 时:分」。
 * Gmail（09）、163 企业邮箱（35，D-28，原型 G4_BANNER_QIYE）、Shopify 订单（11）与亚马逊订单（12，协调者 2026-10-06 决定，套用 Gmail 的写法）；
 * 亚马逊、Shopify 为完整版（合并期第 7 片，E-01）：在「恢复后自动补拉订单」之后接已批准的写动作排队——亚马逊照 K7，Shopify 原型没画，
 * 照 PRD G4 正文「Shopify 同样接『；已批准的退款、改地址、取消排队，恢复后按顺序执行』」；Gmail 与 163 企业邮箱的完整版随第 09 张；
 * 积加 ERP（待办 23）照原型 G4_BANNER_JIJIA（K7 积加横幅）。
 * ChannelAlert 的 kind 加了渠道时这里跟着补（类型上漏了会报错）。几条同时出现时按接口给的顺序上下叠放（Gmail、163 企业邮箱、亚马逊、
 * Shopify、积加）。
 */
export const CHANNEL_ALERT_COPY: Record<
  ChannelAlert['kind'],
  { readonly title: string; readonly description: (since: string) => string }
> = {
  gmail: {
    title: 'Gmail 连接中断，来信暂存队列',
    description: (since) =>
      `${since} 起未收取。恢复后自动补收，按到达顺序处理，SLA 从原到达时间计算。管理员、客服主管已收到通知。`,
  },
  qiye163: {
    title: '163 企业邮箱连接中断，来信暂存队列',
    description: (since) =>
      `${since} 起未收取。恢复后自动补收，按到达顺序处理，SLA 从原到达时间计算。管理员、客服主管已收到通知。`,
  },
  amazon: {
    title: '亚马逊订单同步中断',
    description: (since) =>
      `${since} 起未同步。来信照常收取，恢复后自动补拉订单；已批准的退款、取消排队，恢复后按顺序执行。管理员、客服主管已收到通知。`,
  },
  shopify: {
    title: 'Shopify 订单同步中断',
    description: (since) =>
      `${since} 起未同步。来信照常收取，恢复后自动补拉订单；已批准的退款、改地址、取消排队，恢复后按顺序执行。管理员、客服主管已收到通知。`,
  },
  jijia: {
    title: '积加 ERP 连接中断，已批准的动作排队',
    description: (since) =>
      `${since} 起调用失败。库存、出库单与运费暂停更新；已批准的补发、换货出库排队，恢复后按顺序执行。管理员、客服主管已收到通知。`,
  },
};

/** 横幅右侧的按钮：进 P18，只对管理员显示（G4） */
export const VIEW_CHANNEL_STATUS = '查看渠道状态';
