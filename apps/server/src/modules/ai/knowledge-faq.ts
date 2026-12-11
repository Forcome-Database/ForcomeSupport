import {
  FAQ_ANSWER_MAX,
  FAQ_DRAFT_TIMEOUT_MS,
  FAQ_QUESTION_MAX,
  faqMessages,
  faqCandidateResultSchema,
  type FaqCandidateInput,
  type FaqCandidateResult,
  type FaqDraft,
  type KnowledgeDraft,
} from '@forcome/contracts';
import { z } from 'zod';
import { sentReplyInfo } from '../channel';
import {
  defineObjectJob,
  FieldValidationError,
  runClientRequest,
  transaction,
  type Actor,
  type DbExecutor,
  type JobContext,
  type Logger,
  type Runtime,
} from '../core';
import {
  ModelGateway,
  type IntegrationClients,
  type ModelDeps,
  type ModelFailureReason,
  type ModelPrompt,
} from '../integration';
import {
  closePendingReviews,
  coveringEntry,
  embedDraft,
  hasPendingReviewOf,
  similarEntry,
  similarPending,
  submitByMember,
  submitReview,
  ticketHasCitation,
  type ReviewAiDraft,
} from '../knowledge';
import { memberNamesById } from '../org';
import { ticketForKnowledge, type KnowledgeTicket } from '../ticket';
import { INTENT_CHOICES, mergeIntoExisting } from './knowledge-merge';
import {
  attemptFields,
  conversationText,
  promptFrom,
  retryLater,
  throwIfAborted,
} from './model-jobs';
import {
  knownPersonalInfo,
  PERSONAL_INFO_RETRY,
  personalInfoIn,
  personalInfoWords,
  type KnownPersonalInfo,
} from './personal-info';
import { knowledgeFaqPromptV1, knowledgeFaqSchemaV1 } from './prompts/knowledge';

/*
 * FAQ 候选（R-KB-03 的两条入口，问答都由 ✦ 起草，19-9；合并期待办 20，协调者 2026-12-11 定）：
 * - 坐席在 P05 已解决（或已关闭）工单「更多 → 标记为 FAQ 候选」：界面一档调一次 knowledge 用途的 faq 组起草问答（30 秒，没生成出来
 *   503，坐席也可以自己写），坐席可改后提交；提交时再查一遍个人信息，与已有条目相近（0.88）的合并成「建议修改」，否则进待审核，
 *   来源「FAQ 候选」，按层分派（沉淀问答 → 知识库负责人），审核前不参与检索。
 * - 系统提议（ai.faq_proposal，ticket.status_changed 迁入已解决后排）：工单仍是已解决，且
 *   ① 最后一封我方回复是坐席手写的（不是草稿、不是自动发送；「大改后发送」由第 22 张的草稿采纳记录接上 heavilyEdited 这个挂点）；
 *   ② 之后客户没有追问：之后的来信都标着无需回复（第 15 张短路判的致谢、自动回复，或坐席标的）不算追问——客户回一句谢谢、工单
 *      因此转已解决，正是最该沉淀的情形；
 *   ③ 知识库里没有命中：草稿没引用过条目，起草出的问答与这家店、这种语言查得到的条目也不相近；
 *   ④ 待审核里没有这张工单的候选，也没有相近的候选（免得同一个问题一周冒出好几条）；
 *   ⑤ 模型判这个问题能概括成通用问答（只跟这一单有关的，如「我的包裹到哪了」，不进待审核、记日志）；
 *   ⑥ 问答里没有客户的个人信息（姓名、订单号、地址、邮箱等，personal-info.ts）：查出来让模型重写一次，仍有就不提议。
 *   模型或嵌入不可用按 E-03 再排，用尽不提议。已解决之后 7 天内客户又来信、工单重开的，还没人审的系统提议自动撤下（原因「客户又来信」），
 *   已经审过的不动（withdrawProposals，订阅里调）。
 */

/** 系统提议（按工单） */
export const faqProposalJob = defineObjectJob(
  'ai.faq_proposal',
  z.object({ ticketId: z.uuid(), statusChangeId: z.uuid(), ...attemptFields }),
  (payload) => payload.ticketId,
);
export type FaqProposalPayload = z.infer<typeof faqProposalJob.payload>;

/** 第 22 张的挂点：这一版草稿发出时是不是「大改后发送」（草稿采纳记录为大改）；没接上时草稿发出的一律不算手写 */
export type HeavilyEditedDraft = (db: DbExecutor, draftId: string) => Promise<boolean>;

export interface FaqDeps {
  readonly clients: IntegrationClients;
  readonly heavilyEdited?: HeavilyEditedDraft;
}

/** 起草问答没有生成出来（接口回 503） */
export class FaqDraftFailedError extends Error {
  override readonly name = 'FaqDraftFailedError';
  readonly reason: ModelFailureReason;
  constructor(reason: ModelFailureReason) {
    super(`问答没有起草出来：${reason}`);
    this.reason = reason;
  }
}

/** 工单不是已解决、已关闭（接口回 400） */
export class FaqNotResolvedError extends Error {
  override readonly name = 'FaqNotResolvedError';
  constructor() {
    super(faqMessages.notResolved);
  }
}

const SETTLED = new Set(['resolved', 'closed']);

/** 最后一封我方回复：发送人（系统外发出的、系统替人发的为 null）与是不是草稿或自动发送来的 */
async function lastReplyOf(db: DbExecutor, ticket: KnowledgeTicket) {
  const reply = ticket.messages.filter((m) => m.direction === 'outbound').at(-1) ?? null;
  if (!reply) return null;
  const info = (await sentReplyInfo(db, [reply.id])).get(reply.id) ?? null;
  const sender = info?.senderId
    ? ((await memberNamesById(db, [info.senderId])).get(info.senderId) ?? null)
    : null;
  return { message: reply, info, sender };
}

/** 问答起草的一次调用（坐席在等的是界面一档）：模型交来的问答带个人信息时校验不过，网关带着理由让它重写一次 */
function faqPrompt(
  versions: { readonly promptVersion: string | null; readonly schemaVersion: string | null },
  ticket: KnowledgeTicket,
  known: KnownPersonalInfo,
) {
  const prompt = promptFrom(
    [knowledgeFaqPromptV1],
    [knowledgeFaqSchemaV1],
    'knowledge',
    versions,
    (tool) => ({
      intents: INTENT_CHOICES,
      tool,
      conversation: conversationText(ticket.messages),
    }),
  );
  const schema = prompt.output!.schema.superRefine((value, ctx) => {
    const hits = personalInfoIn(`${value.question}\n${value.answer}`, known);
    if (hits.length > 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['answer'],
        message: `${PERSONAL_INFO_RETRY}${personalInfoWords(hits)}。去掉后改成通用的写法`,
      });
    }
  });
  return { ...prompt, output: { ...prompt.output!, schema } } satisfies ModelPrompt<
    z.infer<typeof knowledgeFaqSchemaV1.schema>
  >;
}

function callSignal(signal: AbortSignal | undefined): AbortSignal {
  const deadline = AbortSignal.timeout(FAQ_DRAFT_TIMEOUT_MS + 500);
  return signal ? AbortSignal.any([signal, deadline]) : deadline;
}

/** P05 抽屉的依据：「本工单来信与李婷的回复」 */
function draftBasis(sender: string | null, hasReply: boolean): string {
  if (!hasReply) return '本工单来信';
  return `本工单来信与${sender ?? '我方'}的回复`;
}

/** K12 的依据：「李婷发出的回复」 */
function reviewBasis(sender: string | null): string {
  return `${sender ?? '我方'}发出的回复`;
}

/** P05「标记为 FAQ 候选」的 ✦ 起草（见文件头）；没生成出来抛 FaqDraftFailedError */
export async function draftFaqForTicket(
  deps: {
    readonly runtime: Runtime;
    readonly clients: IntegrationClients;
    readonly logger: Logger;
  },
  ticketId: string,
  signal?: AbortSignal,
): Promise<FaqDraft> {
  const { runtime, logger } = deps;
  const ticket = await ticketForKnowledge(runtime.db, ticketId);
  if (!ticket || !SETTLED.has(ticket.status)) throw new FaqNotResolvedError();
  const known = await knownPersonalInfo(runtime.db, ticket);
  const reply = await lastReplyOf(runtime.db, ticket);
  const outcome = await new ModelGateway(deps).callModel('knowledge', {
    tier: 'interactive',
    timeoutMs: FAQ_DRAFT_TIMEOUT_MS,
    signal: callSignal(signal),
    stream: {},
    context: { ticketId },
    prompt: (versions) => faqPrompt(versions, ticket, known),
  });
  if (!outcome.ok) {
    logger.info({ ticket: ticket.number, reason: outcome.reason }, '问答没有起草出来');
    throw new FaqDraftFailedError(outcome.reason);
  }
  return {
    question: outcome.output.question.trim(),
    answer: outcome.output.answer.trim(),
    intents: [...new Set(outcome.output.intents)],
    generatedAt: runtime.clock.now().toISOString(),
    basis: draftBasis(reply?.sender ?? null, reply !== null),
  };
}

/** 坐席提交的问答：必填与个人信息，错误写在字段下 */
function faqInputErrors(input: FaqCandidateInput, known: KnownPersonalInfo) {
  const errors: Record<string, string> = {};
  const question = input.question.trim();
  const answer = input.answer.trim();
  if (!question) errors.question = faqMessages.question;
  else if (question.length > FAQ_QUESTION_MAX) errors.question = `问题最多 ${FAQ_QUESTION_MAX} 字`;
  if (!answer) errors.answer = faqMessages.answer;
  else if (answer.length > FAQ_ANSWER_MAX) errors.answer = `答案最多 ${FAQ_ANSWER_MAX} 字`;
  const inQuestion = personalInfoIn(question, known);
  const inAnswer = personalInfoIn(answer, known);
  if (!errors.question && inQuestion.length > 0) {
    errors.question = faqMessages.personalInfo('问题', personalInfoWords(inQuestion));
  }
  if (!errors.answer && inAnswer.length > 0) {
    errors.answer = faqMessages.personalInfo('答案', personalInfoWords(inAnswer));
  }
  return errors;
}

/** FAQ 候选的默认范围（K12：全部店铺 · 英 · 西 · 全部渠道）；负责人与有效期由审核人定 */
function faqDraft(input: {
  readonly layer: KnowledgeDraft['layer'];
  readonly question: string;
  readonly answer: string;
  readonly intents: KnowledgeDraft['intents'];
}): KnowledgeDraft {
  return {
    layer: input.layer,
    title: input.question.trim(),
    body: input.answer.trim(),
    storeIds: [],
    languages: ['en', 'es'],
    channels: [],
    intents: [...new Set(input.intents)],
    ownerId: null,
    validUntil: null,
  };
}

/** 坐席提交 FAQ 候选（见文件头）：request_id 幂等；字段错误 400；这张工单还没人审的系统提议由它取代（superseded） */
export async function submitFaqCandidate(
  deps: {
    readonly runtime: Runtime;
    readonly clients: IntegrationClients;
    readonly logger: Logger;
  },
  actor: Extract<Actor, { kind: 'member' }>,
  ticketId: string,
  input: FaqCandidateInput,
  signal?: AbortSignal,
): Promise<FaqCandidateResult> {
  const { runtime, logger } = deps;
  const ticket = await ticketForKnowledge(runtime.db, ticketId);
  if (!ticket || !SETTLED.has(ticket.status)) throw new FaqNotResolvedError();
  const known = await knownPersonalInfo(runtime.db, ticket);
  const errors = faqInputErrors(input, known);
  if (Object.keys(errors).length > 0) throw new FieldValidationError(errors);
  const draft = faqDraft(input);
  const reply = await lastReplyOf(runtime.db, ticket);
  const embedding = await embedDraft(deps, draft, { signal });
  const similar = embedding ? await similarEntry(runtime.db, embedding, draft, ['active']) : null;
  const submitted = similar
    ? await mergeIntoExisting(new ModelGateway(deps), logger, similar, draft, {
        tier: 'interactive',
        timeoutMs: FAQ_DRAFT_TIMEOUT_MS,
        signal: callSignal(signal),
        stream: {},
        context: { ticketId },
      })
    : draft;
  const ai: ReviewAiDraft | null = input.ai
    ? {
        title: input.ai.question,
        body: input.ai.answer,
        at: input.ai.generatedAt,
        basis: reviewBasis(reply?.sender ?? null),
        faq: input.ai,
      }
    : null;
  const { result } = await runClientRequest(
    runtime,
    {
      operation: 'knowledge.submit_faq_candidate',
      requestId: input.requestId,
      memberId: input.memberId,
      sessionMemberId: actor.memberId,
    },
    faqCandidateResultSchema,
    async (tx) => {
      // 这张工单还没人审的系统提议由坐席这一条取代，免得同一个问题待审核里有两条
      await closePendingReviews(
        tx,
        { proposedFrom: ticket.id },
        { status: 'superseded', reason: '坐席标记了 FAQ 候选' },
      );
      const queued = await submitByMember(tx, actor, {
        draft: submitted,
        source: similar ? 'suggestion' : 'faq_candidate',
        ...(similar ? { existing: { id: similar.id, version: similar.version } } : {}),
        ai,
        ticket: { id: ticket.id, number: ticket.number },
        embedding: similar ? null : embedding,
      });
      return { reviewId: queued.reviewId, mergedInto: similar?.content.title ?? null };
    },
  );
  return result;
}

// ---------------------------------------------------------------- 系统提议

/** 系统提议不成立的原因（记日志）；成立为 null */
async function proposalBlocker(
  deps: FaqDeps,
  db: DbExecutor,
  ticket: KnowledgeTicket,
): Promise<{ readonly blocker: string } | { readonly sender: string | null }> {
  if (ticket.status !== 'resolved') return { blocker: '工单已不是已解决' };
  const reply = await lastReplyOf(db, ticket);
  if (!reply?.info?.senderId) return { blocker: '没有坐席经本系统发出的回复' };
  if (reply.info.autoSendId) return { blocker: '最后一封回复是自动发送的' };
  if (reply.info.draftId) {
    const heavy = deps.heavilyEdited ? await deps.heavilyEdited(db, reply.info.draftId) : false;
    if (!heavy) return { blocker: '最后一封回复是采纳草稿发出的（不是手写或大改后发送）' };
  }
  const after = ticket.messages.filter(
    (m) => m.direction === 'inbound' && m.receivedAt > reply.message.receivedAt && !m.noReply,
  );
  if (after.length > 0) return { blocker: '回复之后客户又追问了' };
  if (await ticketHasCitation(db, ticket.number)) return { blocker: '起草时用到了知识库里的条目' };
  if (await hasPendingReviewOf(db, ticket.id)) return { blocker: '这张工单已经有候选在待审核里' };
  return { sender: reply.sender };
}

/** 系统提议一张工单（见文件头）；返回结果的说法（日志与测试用） */
export async function proposeFaq(
  deps: FaqDeps,
  payload: FaqProposalPayload,
  { runtime, logger, signal }: Pick<JobContext, 'runtime' | 'logger' | 'signal'>,
): Promise<string> {
  const modelDeps: ModelDeps = { runtime, clients: deps.clients, logger };
  const log = (outcome: string) => {
    logger.info({ ticketId: payload.ticketId, outcome }, 'FAQ 系统提议');
    return outcome;
  };
  const ticket = await ticketForKnowledge(runtime.db, payload.ticketId);
  if (!ticket) return log('工单不在了');
  const checked = await proposalBlocker(deps, runtime.db, ticket);
  if ('blocker' in checked) return log(checked.blocker);
  const known = await knownPersonalInfo(runtime.db, ticket);
  const gateway = new ModelGateway(modelDeps);
  const outcome = await gateway.callModel('knowledge', {
    attempt: payload.attempt,
    signal,
    context: { ticketId: ticket.id },
    prompt: (versions) => faqPrompt(versions, ticket, known),
  });
  throwIfAborted(outcome);
  const retry = async (reason: string) => {
    const next = await transaction(runtime, (tx) =>
      retryLater(
        tx,
        payload,
        {
          ok: false,
          reason: 'unavailable',
          retryAfterMs: outcome.ok ? null : outcome.retryAfterMs,
          message: reason,
          tried: outcome.ok ? [] : outcome.tried,
          callIds: [],
        },
        ({ startAfter, ...next }) =>
          tx.enqueue(faqProposalJob, { ...payload, ...next }, { startAfter }),
      ),
    );
    return log(next ? `${reason}，按 E-03 再排一次` : `${reason}，重试用尽，不提议`);
  };
  if (!outcome.ok) {
    // 问答里一直有个人信息（校验重写一次仍不过）的不再试
    if (outcome.reason === 'invalid_output') return log('问答里一直有客户的个人信息，不提议');
    return retry(`模型没有返回（${outcome.reason}）`);
  }
  const faq = outcome.output;
  if (!faq.generalizable) return log(`只跟这一单有关，不进待审核：${faq.reason}`);
  const draft = faqDraft({ layer: 'faq', ...faq });
  const embedding = await embedDraft(modelDeps, draft, { signal });
  if (!embedding) return retry('嵌入不可用，比不了相近');
  const now = runtime.clock.now();
  if (
    await coveringEntry(runtime.db, embedding, {
      storeId: ticket.storeId,
      language: ticket.language,
      now,
    })
  ) {
    return log('知识库里已有说这件事的条目');
  }
  if (await similarPending(runtime.db, embedding, draft.languages)) {
    return log('待审核里已有相近的候选');
  }
  const similar = await similarEntry(runtime.db, embedding, draft, ['active']);
  const submitted = similar
    ? await mergeIntoExisting(gateway, logger, similar, draft, { signal })
    : draft;
  const at = now.toISOString();
  const queued = await transaction(runtime, async (tx) => {
    const fresh = await ticketForKnowledge(tx.db, ticket.id);
    if (fresh?.status !== 'resolved') return null;
    return submitReview(tx, {
      draft: submitted,
      source: similar ? 'suggestion' : 'faq_candidate',
      systemProposed: true,
      ...(similar ? { existing: { id: similar.id, version: similar.version } } : {}),
      ai: {
        title: submitted.title,
        body: submitted.body,
        at,
        basis: reviewBasis(checked.sender),
        faq: {
          question: faq.question,
          answer: faq.answer,
          intents: draft.intents,
          generatedAt: at,
          basis: draftBasis(checked.sender, true),
        },
      },
      ticket: { id: ticket.id, number: ticket.number },
      sourceRef: `faq_proposal:${payload.statusChangeId}`,
      embedding: similar ? null : embedding,
    });
  });
  if (!queued) return log('起草期间工单又变了，不提议');
  return log(similar ? '与已有条目相近，进了建议修改' : '进了待审核');
}

/** 已解决之后客户又来信、工单重开：还没人审的系统提议撤下（原因「客户又来信」），已经审过的不动；返回撤了几条 */
export async function withdrawProposals(runtime: Runtime, ticketId: string): Promise<number> {
  return transaction(runtime, (tx) =>
    closePendingReviews(
      tx,
      { proposedFrom: ticketId },
      { status: 'withdrawn', reason: '客户又来信' },
    ),
  );
}
