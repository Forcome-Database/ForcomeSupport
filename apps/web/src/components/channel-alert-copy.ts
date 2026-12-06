import type { ChannelAlert } from '@forcome/contracts';

/*
 * 全站横幅（G4 集成中断，K7 同一写法，待办 09 Q1 用户确认）的文案：逐字照原型 GlobalStates 的 G4、StatesAdmin 的 K7 与 K20 补充小样，
 * channel-alert-copy.test.ts 读原型生成物核对。时刻是这串连续失败的第 1 次（几个邮箱或店铺同时异常时取最早的一个），写「月-日 时:分」。
 * Gmail（09）、163 企业邮箱（35，D-28，原型 G4_BANNER_QIYE）、Shopify 订单（11）与亚马逊订单（12，协调者 2026-10-06 决定，套用 Gmail 的写法）；
 * 亚马逊、Shopify 为完整版（合并期第 7 片，E-01）：在「恢复后自动补拉订单」之后接已批准的写动作排队——亚马逊照 K7，Shopify 原型没画，
 * 照 PRD G4 正文「Shopify 同样接『；已批准的退款、改地址、取消排队，恢复后按顺序执行』」；Gmail 与 163 企业邮箱为完整版（合并期待办 09，
 * 原型 G4_BANNER_FULL、G4_BANNER_QIYE_FULL）：在「SLA 从原到达时间计算」之后接回复进待发队列；积加 ERP（待办 23）照原型
 * G4_BANNER_JIJIA（K7 积加横幅）；17TRACK（待办 17）照原型 G4_BANNER_TRACK（K7、G4 的 17TRACK 横幅）。
 * ChannelAlert 的 kind 加了渠道时这里跟着补（类型上漏了会报错）。几条同时出现时按接口给的顺序上下叠放（Gmail、163 企业邮箱、亚马逊、
 * Shopify、积加、17TRACK）。
 */
export const CHANNEL_ALERT_COPY: Record<
  ChannelAlert['kind'],
  { readonly title: string; readonly description: (since: string) => string }
> = {
  gmail: {
    title: 'Gmail 连接中断，来信暂存队列',
    description: (since) =>
      `${since} 起未收取。恢复后自动补收，按到达顺序处理，SLA 从原到达时间计算；回复进入待发队列，恢复后按提交顺序自动发出。管理员、客服主管已收到通知。`,
  },
  qiye163: {
    title: '163 企业邮箱连接中断，来信暂存队列',
    description: (since) =>
      `${since} 起未收取。恢复后自动补收，按到达顺序处理，SLA 从原到达时间计算；回复进入待发队列，恢复后按提交顺序自动发出。管理员、客服主管已收到通知。`,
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
  track17: {
    title: '17TRACK 连接中断，物流轨迹暂停更新',
    description: (since) =>
      `${since} 起查询失败。恢复后自动补查；草稿依据里的物流轨迹标「暂不可用」。管理员、客服主管已收到通知。`,
  },
};

/** 邮箱只有发信异常时的说明（来信照常收取；Gmail 与 163 企业邮箱同一句） */
const sendOnlyDescription = (since: string) =>
  `${since} 起发信失败；来信照常收取。回复进入待发队列，恢复后按提交顺序自动发出。管理员、客服主管已收到通知。`;

/**
 * 邮箱只有发信异常时的横幅（PRD G4，原型 G4_BANNER_QIYE_SEND：K7 补充小样与 G4 下方小样，协调者 2026-12-05）：
 * 接口在该服务商的异常邮箱全都只是发信坏了时带 sendOnly；Gmail 原型没画，照 PRD G4 正文同一写法
 */
export const SEND_ONLY_ALERT_COPY: Record<
  'gmail' | 'qiye163',
  { readonly title: string; readonly description: (since: string) => string }
> = {
  gmail: { title: 'Gmail 发信中断，回复暂存待发队列', description: sendOnlyDescription },
  qiye163: { title: '163 企业邮箱发信中断，回复暂存待发队列', description: sendOnlyDescription },
};

/** 一条横幅用哪种写法：邮箱只有发信异常（sendOnly）写「发信中断」，否则按渠道 */
export function channelAlertCopy(alert: ChannelAlert) {
  if (alert.sendOnly && (alert.kind === 'gmail' || alert.kind === 'qiye163')) {
    return SEND_ONLY_ALERT_COPY[alert.kind];
  }
  return CHANNEL_ALERT_COPY[alert.kind];
}

/** 横幅右侧的按钮：进 P18，只对管理员显示（G4） */
export const VIEW_CHANNEL_STATUS = '查看渠道状态';
