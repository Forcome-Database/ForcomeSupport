import {
  REPLY_TRANSLATE_TIMEOUT_MS,
  replyLanguageChineseNames,
  type ReplyTranslateRequest,
  type ReplyTranslation,
} from '@forcome/contracts';
import { transaction, type Logger, type Runtime } from '../core';
import { ModelGateway, type IntegrationClients, type ModelFailureReason } from '../integration';
import { touchEditLock, type ReplyTicket } from '../ticket';
import { promptFrom } from './model-jobs';
import {
  backTranslatePromptV1,
  backTranslateSchemaV1,
  translateReplyPromptV1,
  translateReplySchemaV1,
} from './prompts/translate-reply';

/*
 * 用中文写回复：生成目标语言译文与中文回译（PRD R-LG-03、AC-AI-09、I32 中文写部分；规格 3.8「界面一档的模型调用」，ADR 0012
 * 第四批修订；合并期待办 12）：
 * - 坐席停下输入约 1.5 秒或输入框失焦时界面调一次（协调者 2026-12-06 定）；生成是用户操作，先加锁或续期编辑锁（别人持着 409，
 *   工单已关闭 400）。
 * - 两次 translate 调用，都是界面一档（关思考）、各限时 30 秒：先把中文稿译成回复语言（坐席确认的、发出的都是这份译文），再把
 *   译文直译回中文（回译只给模型看译文，不给中文原稿，免得照抄看不出偏差）。提示词是 translate 用途下的 reply、back 两组，
 *   跟 P25 在用的主提示词同号（prompts/registry.ts）。
 * - 任一次没返回（超时、主备都不可用、调用出错、坐席改了中文稿界面中止）都按没生成出来：接口回 503，界面就地写「AI 暂时没有
 *   生成出来」带「重试」，坐席也可以改用客户语言直接写；不改工单状态、不标「AI 未处理」（E-03 界面一档）。
 * - 译文不落库：界面把它填进回复框的正文，之后照手写回复检查、发送（检查与凭证看的是译文）。采纳一律记「修改后」由草稿的
 *   采纳记录接（contracts 的 adoptionOf，第 22 张）。
 */

export interface ReplyTranslateDeps {
  readonly runtime: Runtime;
  readonly clients: IntegrationClients;
  readonly logger: Logger;
}

/** 总时限比网关的单次时限多留一点：正常超时由网关记成 timeout，这里只兜校验重试那一轮（同 reply-check.ts） */
const TRANSLATE_DEADLINE_SLACK_MS = 500;

/** 译文或回译没有生成出来（接口回 503） */
export class ReplyTranslateFailedError extends Error {
  override readonly name = 'ReplyTranslateFailedError';
  readonly reason: ModelFailureReason;

  constructor(reason: ModelFailureReason) {
    super(`中文回复的译文没有生成出来：${reason}`);
    this.reason = reason;
  }
}

function callSignal(signal: AbortSignal | undefined): AbortSignal {
  const deadline = AbortSignal.timeout(REPLY_TRANSLATE_TIMEOUT_MS + TRANSLATE_DEADLINE_SLACK_MS);
  return signal ? AbortSignal.any([signal, deadline]) : deadline;
}

/** 生成译文与回译（见文件头）：先加锁或续期（EditLockRefusedError 交接口回 409 / 400）；没生成出来抛 ReplyTranslateFailedError */
export async function translateReply(
  deps: ReplyTranslateDeps,
  ticket: ReplyTicket,
  memberId: string,
  request: ReplyTranslateRequest,
  signal?: AbortSignal,
): Promise<ReplyTranslation> {
  const { runtime, clients, logger } = deps;
  await transaction(runtime, (tx) => touchEditLock(tx, ticket.id, memberId));
  const gateway = new ModelGateway({ runtime, clients, logger });
  const language = replyLanguageChineseNames[request.language];
  const context = { ticketId: ticket.id };

  const translated = await gateway.callModel('translate', {
    tier: 'interactive',
    timeoutMs: REPLY_TRANSLATE_TIMEOUT_MS,
    signal: callSignal(signal),
    stream: {},
    context,
    prompt: (versions) =>
      promptFrom(
        [translateReplyPromptV1],
        [translateReplySchemaV1],
        'translate',
        versions,
        (tool) => ({
          language,
          tool,
          reply_draft: request.chinese,
        }),
      ),
  });
  if (!translated.ok) {
    logger.info({ ticket: ticket.number, reason: translated.reason }, '中文回复的译文没有生成出来');
    throw new ReplyTranslateFailedError(translated.reason);
  }
  const translation = translated.output.translation.trim();

  const back = await gateway.callModel('translate', {
    tier: 'interactive',
    timeoutMs: REPLY_TRANSLATE_TIMEOUT_MS,
    signal: callSignal(signal),
    stream: {},
    context,
    prompt: (versions) =>
      promptFrom(
        [backTranslatePromptV1],
        [backTranslateSchemaV1],
        'translate',
        versions,
        (tool) => ({
          language,
          tool,
          reply: translation,
        }),
      ),
  });
  if (!back.ok) {
    logger.info({ ticket: ticket.number, reason: back.reason }, '中文回复的回译没有生成出来');
    throw new ReplyTranslateFailedError(back.reason);
  }

  return {
    language: request.language,
    translation,
    backTranslation: back.output.backTranslation.trim(),
    generatedAt: runtime.clock.now().toISOString(),
  };
}
