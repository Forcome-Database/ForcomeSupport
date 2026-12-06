import { isTicketSource, UNPROCESSABLE_SIGNAL } from '@forcome/contracts';
import { listMessageAttachments, listMessageSummaries } from '../channel';
import { SYSTEM_STORE_SCOPE, type DbExecutor } from '../core';
import { hasOtherUnrepliedInbound } from '../ticket';
import type { PipelineCompute, PipelineOutcome, PipelineRunView } from './pipeline';
import { shortCircuitOf, type ShortCircuit, type ShortCircuitLetter } from './short-circuit';

/*
 * 计算 ① 的第一步「① 短路」（规格 4.0、4.1 ①，合并期待办 15）：读这封来信的前置快照（来源、正文、发件人、附件个数、工单里有没有
 * 别的未回复来信；C-4 计算 ① 的输入的一部分），按 short-circuit.ts 判；命中的直接给出结果，不进模型，由提交段落库（锁工单、核三条
 * 前提之后：生产厂与其他供应商 → supplier_source 转人工；致谢与确认 → 标记无需回复、转已解决；无法处理的内容 → 记风险信号与语言、
 * 按 risk_signal 转人工，不起草）。没命中的交给后面的步骤（next：骨架，第 18 张接分诊）。只读、不写库。
 */

/** 读这封来信判短路要的快照；来信不在了（被清空的开发数据）为 null */
export async function loadShortCircuitLetter(
  db: DbExecutor,
  run: Pick<PipelineRunView, 'ticketId' | 'messageId'>,
): Promise<ShortCircuitLetter | null> {
  const [summary] = await listMessageSummaries(db, SYSTEM_STORE_SCOPE, [run.messageId]);
  const recognition = summary?.recognition;
  if (!summary || !recognition || !isTicketSource(recognition.source)) return null;
  const attachments = await listMessageAttachments(db, run.messageId);
  return {
    source: recognition.source,
    body: summary.body,
    senderName: recognition.sender.name || summary.from.name,
    attachmentCount: attachments.length,
    otherUnreplied: await hasOtherUnrepliedInbound(db, run),
  };
}

/** 短路的结果写成计算段的结果 */
export function outcomeOfShortCircuit(decided: ShortCircuit): PipelineOutcome {
  switch (decided.kind) {
    case 'supplier':
      return { kind: 'handoff', reason: decided.reason };
    case 'thanks':
      return { kind: 'no_reply', rule: 'thanks' };
    case 'unprocessable':
      return {
        kind: 'handoff',
        reason: 'risk_signal',
        signals: [
          {
            code: UNPROCESSABLE_SIGNAL,
            excerpt: decided.excerpt,
            source: 'code',
            detail: decided.detail,
            ...(decided.language ? { language: decided.language } : {}),
          },
        ],
        language: decided.language,
      };
  }
}

/** 在计算段前面接上 ① 短路 */
export function withShortCircuit(next: PipelineCompute): PipelineCompute {
  return async (context) => {
    const letter = await context.step('short_circuit', () =>
      loadShortCircuitLetter(context.runtime.db, context.run),
    );
    const decided = letter ? shortCircuitOf(letter) : null;
    if (decided) {
      context.logger.info(
        { runId: context.run.id, ticketId: context.run.ticketId, shortCircuit: decided.kind },
        '流水线 ① 短路，不进模型',
      );
      return outcomeOfShortCircuit(decided);
    }
    return next(context);
  };
}
