import {
  handleJob,
  subscribe,
  systemActor,
  transaction,
  type AnyJobHandler,
  type JobContext,
} from '../core';
import { applyTransition, ticketInboundReadyEvent, triageTrigger } from '../ticket';
import { enqueueTranslateAndSummarize } from './model-jobs';

/*
 * 流水线桩（合并期规格 2.5，待办 02）：AI 流水线接上之前，进分诊中的工单直接转人工，原因 pipeline_stub（界面写「流水线未接入」，
 * 只在开发测试环境出现），让收件箱与发信可以先做。不用 ai_unprocessed：恢复补跑按「AI 未处理」取积压，桩留下的工单会被当成积压
 * 整批补跑（S-05）。第 13 张接手 ticket.inbound_ready 的订阅（队列 ai.on_inbound_ready，换成真正的流水线），接上流水线的那一片删掉桩与这个原因码，开发测试库里
 * 剩下的这类工单用 reset-inbound 重建。
 * 只处理引起工单这次进分诊中的那封来信（triageTrigger）：批量补拉、示例回放时几封来信的任务一起排着，前面的来信早被后来的来信
 * 「接替」，或工单已因识别到回复离开分诊中（6.1 分诊中 · 回复发出那一行）——这些过时的任务不做事、不失败。转人工这一步的业务时刻取
 * 触发的来信（ADR 0008「待办 17 落地」修订）。
 * afterTriage：处理完之后再做的事，由组装根给（非生产环境的示例回放在这时按示例数据标记无需回复，见 ticket 的 fixture-marks.ts）；
 * 换成真正的流水线时照样在分诊结束后调用。
 */

/** 订阅 ticket「来信已归并到工单」：启动流水线，现在是流水线桩（队列 ai.on_inbound_ready） */
export const onInboundReady = subscribe(ticketInboundReadyEvent, 'ai');

export function createPipelineStubHandlers(deps: {
  afterTriage: (
    messageId: string,
    context: Pick<JobContext, 'runtime' | 'logger'>,
  ) => Promise<void>;
}): AnyJobHandler[] {
  return [
    handleJob(onInboundReady, async ({ ticketId, messageId }, { runtime, logger }) => {
      const handled = await transaction(runtime, async (tx) => {
        // 译文与摘要（第 6 片，待办 07）：每封归并进来的来信都排，与分诊无关；换成真正的流水线时照样在这个订阅里排
        await enqueueTranslateAndSummarize(tx, { ticketId, messageId });
        if ((await triageTrigger(tx.db, ticketId)) !== messageId) return false;
        await applyTransition(tx, ticketId, 'triage_handoff', {
          actor: systemActor,
          cause: { messageId, handoffReason: 'pipeline_stub' },
        });
        return true;
      });
      if (handled) logger.info({ ticketId }, '流水线桩：工单转人工（流水线未接入）');
      else logger.info({ ticketId, messageId }, '流水线桩：工单已不由这封来信停在分诊中，不处理');
      await deps.afterTriage(messageId, { runtime, logger });
    }),
  ];
}
