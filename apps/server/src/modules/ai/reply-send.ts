import {
  acknowledgementsNeeded,
  replyCheckItemLabels,
  replyMessages,
  replySendResultSchema,
  ruleCheckFailed,
  type ReplyCheckModelItem,
  type ReplyLink,
  type ReplySendResult,
  type ReplyType,
  type TicketWaitingOn,
} from '@forcome/contracts';
import { outboundState } from '../channel';
import { recordAudit, runClientRequest, type Actor, type Logger, type Runtime } from '../core';
import {
  releaseEditLock,
  resendReply,
  sendReply as ticketSendReply,
  touchEditLock,
  type ReplyTicket,
} from '../ticket';
import type { CheckTokenSigner } from './check-token';
import { detectLanguage, REPLY_RULES_VERSION } from './reply-rules';

/*
 * 坐席发送手写回复（ai.sendReply；规格 3.8、S-15、N-S4；合并期待办 10）。发送没有撤销窗口（PRD D-20 ① 不含「发送」）：
 * - 客户端 request_id 幂等（runClientRequest，操作 ai.send_reply）：同一个 request_id 再来返回第一次的结果；请求里点下时的成员与会话
 *   不一致 403。
 * - 核对检查凭证：签名、没过期、规则版本、工单 / 渠道 / 店铺 / 成员与这次请求一致、回复内容（正文与插入的图片、链接，合并期
 *   待办 12）的哈希一致，任一不符 400「请重新检查」；
 *   凭证里规则项有不通过的 400；模型项可疑、模型不可用时要勾的项没勾全 400「请先勾选」。
 * - 发送是用户操作：加锁或续期（别人持着 409），经 ticket.sendReply（manual：核对持锁）建发信记录，带坐席选的回复类型（R-TK-03，
 *   默认结论性回复）与发送后转「等外部」时在等谁（I24 ②；第 14 张），
 *   有勾选的记审计「回复检查已核对」（带凭证里的可疑句），发出后释放编辑锁。全部在 runClientRequest 的同一个事务里。
 * - 返回发信邮箱与是否进了待发队列（邮箱连接异常，规格 3.5），界面据此出「回复已提交」或「回复已进入待发队列」浮层。
 */

/** 发送被拒（400）：凭证对不上、规则项不通过、没勾全、没有可回复的来信 */
export class ReplySendRefusedError extends Error {
  override readonly name = 'ReplySendRefusedError';
  readonly code: 'recheck' | 'check_failed' | 'acknowledgement' | 'no_letter';

  constructor(code: ReplySendRefusedError['code'], message: string) {
    super(message);
    this.code = code;
  }
}

export interface ReplySendDeps {
  readonly runtime: Runtime;
  readonly logger: Logger;
  readonly signer: CheckTokenSigner;
}

export interface ReplySendInput {
  readonly requestId: string;
  readonly memberId: string;
  readonly body: string;
  /** 插入的素材库图片（素材 id，按插入先后；合并期待办 12） */
  readonly assetIds: readonly string[];
  /** 插入的链接（按插入先后；合并期待办 12） */
  readonly links: readonly ReplyLink[];
  readonly checkToken: string;
  readonly acknowledged: readonly ReplyCheckModelItem[];
  /** 回复类型（工具行右端下拉；不带按结论性回复，contracts DEFAULT_HANDWRITTEN_REPLY_TYPE） */
  readonly replyType: ReplyType;
  /** 发送后转「等外部」时在等谁；为空按 6.1 转等客户或等内部 */
  readonly waitingOn: TicketWaitingOn | null;
}

/** 发送一段检查过的手写回复（见文件头）；被拒抛 ReplySendRefusedError、EditLockRefusedError、MemberMismatchError */
export async function sendCheckedReply(
  deps: ReplySendDeps,
  actor: Extract<Actor, { kind: 'member' }>,
  ticket: ReplyTicket,
  input: ReplySendInput,
): Promise<ReplySendResult> {
  const { runtime, logger, signer } = deps;
  const { result } = await runClientRequest(
    runtime,
    {
      operation: 'ai.send_reply',
      requestId: input.requestId,
      memberId: input.memberId,
      sessionMemberId: actor.memberId,
    },
    replySendResultSchema,
    async (tx) => {
      const verified = signer.verify(
        input.checkToken,
        {
          rulesVersion: REPLY_RULES_VERSION,
          ticketId: ticket.id,
          channel: ticket.channel,
          storeId: ticket.storeId,
          memberId: actor.memberId,
          body: input.body,
          assetIds: input.assetIds,
          links: input.links,
        },
        tx.now,
      );
      if (!verified.ok) {
        logger.info(
          { ticket: ticket.number, problem: verified.problem },
          '发送被拒：检查凭证对不上，请坐席重新检查',
        );
        throw new ReplySendRefusedError('recheck', replyMessages.recheck);
      }
      const { claims } = verified;
      const checked = {
        items: claims.r.map(([item, status]) => ({ item, status, findings: [] })),
        modelAvailable: claims.a,
      };
      if (ruleCheckFailed(checked)) {
        throw new ReplySendRefusedError('check_failed', replyMessages.ruleFailed);
      }
      const needed = acknowledgementsNeeded(checked);
      const missing = needed.filter((item) => !input.acknowledged.includes(item));
      if (missing.length > 0) {
        throw new ReplySendRefusedError(
          'acknowledgement',
          replyMessages.acknowledge(missing.map((item) => replyCheckItemLabels[item]).join('、')),
        );
      }
      if (!ticket.letter) throw new ReplySendRefusedError('no_letter', replyMessages.noLetter);

      await touchEditLock(tx, ticket.id, actor.memberId);
      const { outboundId } = await ticketSendReply(tx, {
        ticketId: ticket.id,
        inReplyTo: ticket.letter.channelMessageId,
        body: input.body,
        assetIds: input.assetIds,
        links: input.links,
        language: detectLanguage(input.body) ?? ticket.letter.language ?? null,
        replyType: input.replyType,
        waitingOn: input.waitingOn,
        senderId: actor.memberId,
        idempotencyKey: input.requestId,
        manual: true,
      });
      if (needed.length > 0) {
        await recordAudit(tx, actor, {
          action: 'ticket.acknowledge_reply_check',
          objectType: 'ticket',
          objectId: ticket.id,
          objectLabel: ticket.number,
          storeId: ticket.storeId,
          after: { items: needed, excerpts: claims.x, modelAvailable: claims.a },
        });
      }
      await releaseEditLock(tx, ticket.id, actor.memberId);
      const state = await outboundState(tx.db, outboundId);
      if (!state) throw new Error(`发信记录 ${outboundId} 不见了`);
      return { outboundId, mailbox: state.mailbox, outbox: state.outbox };
    },
  );
  return result;
}

/**
 * 「重新发送」结果不明的那封（E-35、AC-TK-35，I5 ④；规格 3.6「经 ai.sendReply 重发」，待办 11）：客户端二次确认后才调
 * （请求体的 confirmedResend 由接口校验，没有 400）。request_id 幂等（操作 ai.resend_reply），也是新发信记录的幂等键；照原样（正文、
 * 收件人、回复头）换新的 Message-ID 再发一次，按坐席手动发送处理（经发出前复核，先排一次邮箱同步）。正文是第一次发送时检查过的
 * 原文，不再检查。持编辑锁做（别人持着 409），做完释放；这封已不是结果不明（已确认、已重发）抛 OutboundStateError 等，接口回 409
 */
export async function resendUnknownReply(
  runtime: Runtime,
  actor: Extract<Actor, { kind: 'member' }>,
  ticket: ReplyTicket,
  input: { readonly requestId: string; readonly memberId: string; readonly outboundId: string },
): Promise<ReplySendResult> {
  const { result } = await runClientRequest(
    runtime,
    {
      operation: 'ai.resend_reply',
      requestId: input.requestId,
      memberId: input.memberId,
      sessionMemberId: actor.memberId,
    },
    replySendResultSchema,
    async (tx) => {
      await touchEditLock(tx, ticket.id, actor.memberId);
      const { outboundId } = await resendReply(tx, {
        ticketId: ticket.id,
        outboundId: input.outboundId,
        memberId: actor.memberId,
        idempotencyKey: input.requestId,
      });
      await releaseEditLock(tx, ticket.id, actor.memberId);
      const state = await outboundState(tx.db, outboundId);
      if (!state) throw new Error(`发信记录 ${outboundId} 不见了`);
      return { outboundId, mailbox: state.mailbox, outbox: state.outbox };
    },
  );
  return result;
}
