import {
  handleByBusinessDate,
  handleJob,
  subscribe,
  transaction,
  type AnyJobHandler,
} from '../core';
import { ticketStatusChangedEvent } from '../ticket';
import {
  instructionSuggestJob,
  requestInstructionSuggestions,
  suggestForIntent,
} from './instruction-suggestions';
import { faqProposalJob, proposeFaq, withdrawProposals, type FaqDeps } from './knowledge-faq';
import {
  draftCluster,
  knowledgeDraftJob,
  knowledgeWeeklyJob,
  recordHandoffGap,
  runKnowledgeWeek,
} from './knowledge-gaps';

/*
 * ai 在知识库上的任务与订阅（合并期待办 20）：
 * - 订阅 ticket.status_changed（队列 ai.on_ticket_status_changed）：迁入转人工记知识缺口（只计三种）；迁入已解决排 FAQ 系统提议；
 *   已解决后客户又来信（已解决 → 分诊中，事件 inbound）撤下还没人审的系统提议。草稿转已失效随第 21、22 张接在同一个订阅里。
 * - ai.knowledge_weekly、ai.knowledge_draft、ai.faq_proposal，见 knowledge-gaps.ts、knowledge-faq.ts；每周一另给有材料的意图排
 *   ai.instruction_suggest（处理说明的本周修改建议，合并期待办 43，instruction-suggestions.ts）。
 */

/** 订阅 ticket「工单状态变了」（队列 ai.on_ticket_status_changed） */
export const onTicketStatusChanged = subscribe(ticketStatusChangedEvent, 'ai');

export function createKnowledgeAiHandlers(deps: FaqDeps): AnyJobHandler[] {
  return [
    handleJob(onTicketStatusChanged, async (event, { runtime, logger }) => {
      if (event.to === 'handoff' && (await recordHandoffGap(runtime, event))) {
        logger.info(
          { ticketId: event.ticketId, reason: event.handoffReason },
          '转人工记了知识缺口',
        );
      }
      if (event.to === 'resolved') {
        await transaction(runtime, (tx) =>
          tx.enqueue(faqProposalJob, {
            ticketId: event.ticketId,
            statusChangeId: event.statusChangeId,
            attempt: 1,
            firstFailureAt: null,
          }),
        );
      }
      if (event.from === 'resolved' && event.event === 'inbound') {
        const withdrawn = await withdrawProposals(runtime, event.ticketId);
        if (withdrawn > 0) {
          logger.info(
            { ticketId: event.ticketId, withdrawn },
            '客户又来信，撤下还没审的 FAQ 系统提议',
          );
        }
      }
    }),
    handleByBusinessDate(knowledgeWeeklyJob, async (week, context) => {
      // 处理说明的本周修改建议（合并期待办 43）：先按意图排出去，与知识缺口的聚类互不牵连
      const intents = await requestInstructionSuggestions(context.runtime, week);
      if (intents.length > 0) context.logger.info({ week, intents }, '排了处理说明的修改建议');
      await runKnowledgeWeek(deps, week, context);
    }),
    handleJob(instructionSuggestJob, async (payload, context) => {
      await suggestForIntent(deps, payload, context);
    }),
    handleJob(knowledgeDraftJob, async (payload, context) => {
      await draftCluster(deps, payload, context);
    }),
    handleJob(faqProposalJob, async (payload, context) => {
      await proposeFaq(deps, payload, context);
    }),
  ];
}
