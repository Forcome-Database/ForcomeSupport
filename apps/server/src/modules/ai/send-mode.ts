import type { FlowKey } from '@forcome/contracts';
import type { Tx } from '../core';

/*
 * 提交段按当前值完整重判发送方式（规格 4.0、5.2 五条，第四轮 N-M1；合并期待办 13 只做挂点）：
 * 计算 ② 判出的发送方式（⑤）在提交段按当前值再判一次——重读该意图的发送配置档位、暂停与熔断、按店铺降回、R-SD-07 三个开关，以及
 * 工单当前的注入嫌疑与 R-SD-07 依赖的数据，连同检查结果与置信度。判出不是自动发送的改为待审草稿，不丢弃。配置行读而不锁（N-C2）。
 * 发送配置（ai.send_config，第 47 张）建好之前一律判待审草稿；逐项的重判与测试随第 49、50 张。
 */

/** 计算段判出、提交段重判的发送方式：自动发送（进 ai.auto_send 排队）或待审草稿 */
export type SendMode = 'auto_send' | 'pending_review';

export interface SendModeInput {
  readonly ticketId: string;
  readonly flow: FlowKey;
  /** 计算 ② 判出的 */
  readonly computed: SendMode;
}

/** 在提交段的事务里按当前值重判（挂点）：发送配置建好之前一律待审草稿 */
export function reassessSendMode(_tx: Tx, _input: SendModeInput): Promise<SendMode> {
  return Promise.resolve('pending_review');
}
