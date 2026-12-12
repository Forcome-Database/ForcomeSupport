import type { FlowKey, SendDecision } from '@forcome/contracts';
import type { Tx } from '../core';
import { sendGuardFactsOf } from '../ticket';
import { sendModeInputOf, type ComputedDrafts } from './draft-compute';
import { decideSendMode, SEND_CONFIG_OFF } from './draft-decide';

/*
 * 提交段按当前值完整重判发送方式（规格 4.0、5.2 五条，第四轮 N-M1；合并期待办 13 做挂点，待办 21 接上）：
 * 计算 ② 判出的发送方式（⑤）在提交段按当前值再判一次——与计算 ② 同一个纯函数（draft-decide.ts 的 decideSendMode），重读工单当前的
 * 注入嫌疑与 R-SD-07 依赖的数据（同一客户其他未结工单），连同计算 ② 的检查结果、置信度与推荐版。判出不是自动发送的改为待审草稿，
 * 不丢弃。发送配置（ai.send_config 的档位、阈值、暂停与熔断、按店铺降回）与 R-SD-07 三个开关随第 47 张建表，这之前一律「关」、开关
 * 全开（SEND_CONFIG_OFF），所以都是待审草稿；建表后在这里读当前行（读而不锁，N-C2），自动发送的排队随第 49 张。
 */

/** 计算段判出、提交段重判的发送方式：自动发送（进 ai.auto_send 排队）或待审草稿 */
export type SendMode = 'auto_send' | 'pending_review';

export interface SendModeInput {
  readonly ticketId: string;
  readonly flow: FlowKey;
  /** 计算 ② 判出的 */
  readonly computed: SendMode;
}

/** 带草稿的重判（见文件头）：返回完整判定（理由、推荐版），提交段写进草稿 */
export async function judgeAtCommit(
  tx: Tx,
  ticketId: string,
  drafts: Pick<ComputedDrafts, 'sendInput'>,
): Promise<SendDecision> {
  const guard = await sendGuardFactsOf(tx.db, ticketId);
  return decideSendMode(
    sendModeInputOf(drafts.sendInput, {
      config: SEND_CONFIG_OFF,
      injectionSuspected: guard?.injectionSuspected ?? false,
      otherOpenTickets: guard?.otherOpenTickets ?? false,
    }),
  );
}

/** 没带草稿的回复结果（只测提交段的用例）：发送配置建好之前一律待审草稿 */
export function reassessSendMode(_tx: Tx, _input: SendModeInput): Promise<SendMode> {
  return Promise.resolve('pending_review');
}
