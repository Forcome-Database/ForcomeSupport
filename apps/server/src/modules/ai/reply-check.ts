import {
  REPLY_CHECK_TIMEOUT_MS,
  replyCheckItems,
  replyCheckModelItems,
  ticketChannelLabels,
  type ReplyCheckFinding,
  type ReplyCheckItem,
  type ReplyCheckItemResult,
  type ReplyCheckModelItem,
  type ReplyCheckResult,
  type ReplyContent,
} from '@forcome/contracts';
import { producerPatterns, replyStoreOf, storeNamesById } from '../channel';
import { transaction, type Logger, type Runtime } from '../core';
import { ModelGateway, type IntegrationClients } from '../integration';
import { assetBytes, assetsByIds, insertableImage, whitelistDomainsFor } from '../knowledge';
import { storesOfOrderNumbers } from '../order';
import { conversationForAi, touchEditLock, type ReplyTicket } from '../ticket';
import type { CheckTokenSigner } from './check-token';
import { conversationText, promptFrom } from './model-jobs';
import { checkPromptV1, checkSchemaV1 } from './prompts/check';
import {
  checkChannelContent,
  checkInternal,
  checkLanguage,
  orderNumbersIn,
  REPLY_RULES_VERSION,
  type ChannelInserts,
} from './reply-rules';

/*
 * 坐席手写回复的检查（ai.checkReply；PRD 7.5 R-CK 手写回复一段、AC-AI-20、AC-AI-21；规格 3.8、4.2；合并期待办 10）：
 * - 点「发送」先检查：检查是用户操作，先加锁或续期编辑锁（别人持着 409，工单已关闭 400）。
 * - 规则项（渠道内容能力、语言一致、不泄露内部信息）由代码判（reply-rules.ts），不通过禁用发送并标出那句。插入的图片与链接
 *   （合并期待办 12）只进渠道内容能力：图片按 id 查素材库，链接与正文里的链接对工单店铺生效的白名单（E-22）；模型项与另两项
 *   规则项只看正文。
 * - 模型项（事实有来源、不越政策）经模型网关 check 用途，界面一档（关思考）、流式、限时 15 秒：可疑的标出句子与理由，坐席勾
 *   「已核对」后可发；超时、主备都不可用、调用出错一律按模型不可用——两项记为 unavailable，只跑规则项，「不越政策」由坐席勾选确认，
 *   不卡发送。网关的单次时限是 15 秒；校验不过的重试另起一轮，这里再用总时限兜住（坐席最多等 15 秒多一点）。
 * - 结果签成检查凭证（check-token.ts，绑定正文与插入的图片、链接）随结果返回；发送时逐项核对（reply-send.ts）。
 */

export interface ReplyCheckDeps {
  readonly runtime: Runtime;
  readonly clients: IntegrationClients;
  readonly logger: Logger;
  readonly signer: CheckTokenSigner;
}

/** 总时限比网关的单次时限多留一点：正常超时由网关记成 timeout，这里只兜校验重试那一轮 */
const CHECK_DEADLINE_SLACK_MS = 500;

/** 模型项的两项按 PRD 表的行序；模型不可用时都记 unavailable */
function unavailableModelItems(): Map<ReplyCheckItem, ReplyCheckItemResult> {
  return new Map(
    replyCheckModelItems.map((item) => [item, { item, status: 'unavailable', findings: [] }]),
  );
}

/** 插入的图片与链接（见文件头）：图片按 id 查素材库，白名单取对工单店铺生效的 */
async function insertsOf(
  runtime: Runtime,
  ticket: ReplyTicket,
  content: ReplyContent,
): Promise<ChannelInserts> {
  const assetIds = [...new Set(content.assetIds)];
  const [store, assets, whitelist] = await Promise.all([
    replyStoreOf(runtime.db, ticket.storeId),
    assetsByIds(runtime.db, assetIds),
    ticket.channel === 'amazon'
      ? Promise.resolve([])
      : whitelistDomainsFor(runtime.db, ticket.storeId),
  ]);
  const images: { title: string }[] = [];
  let unknownImages = 0;
  let imageBytes = 0;
  for (const id of assetIds) {
    const found = assets.find((record) => record.id === id);
    if (store && found && insertableImage(found, store)) {
      images.push({ title: found.title });
      imageBytes += assetBytes(found);
    } else unknownImages += 1;
  }
  return { images, unknownImages, imageBytes, links: content.links, whitelist };
}

async function ruleItems(
  runtime: Runtime,
  ticket: ReplyTicket,
  content: ReplyContent,
  letterText: string | null,
): Promise<Map<ReplyCheckItem, ReplyCheckItemResult>> {
  const { body } = content;
  const numbers = orderNumbersIn(body);
  const [producers, owners, inserts] = await Promise.all([
    producerPatterns(runtime.db),
    storesOfOrderNumbers(runtime.db, numbers),
    insertsOf(runtime, ticket, content),
  ]);
  // 只在别的店铺有、本店铺没有的订单号才算泄露（Shopify 订单名各店铺会重号）
  const otherStoreOrders = new Set(
    numbers.filter((n) => {
      const stores = owners.get(n);
      return stores !== undefined && !stores.has(ticket.storeId);
    }),
  );
  const result = (item: ReplyCheckItem, findings: ReplyCheckFinding[]): ReplyCheckItemResult => ({
    item,
    status: findings.length > 0 ? 'failed' : 'passed',
    findings,
  });
  return new Map([
    ['channel', result('channel', checkChannelContent(body, ticket, inserts))],
    [
      'language',
      result(
        'language',
        checkLanguage(body, { language: ticket.letter?.language ?? null, letterText }),
      ),
    ],
    [
      'internal',
      // 内部备注随第 55 张建表后传入
      result('internal', checkInternal(body, { producers, otherStoreOrders, internalNotes: [] })),
    ],
  ]);
}

async function modelItems(
  deps: ReplyCheckDeps,
  ticket: ReplyTicket,
  body: string,
  conversation: string,
  signal: AbortSignal | undefined,
): Promise<Map<ReplyCheckItem, ReplyCheckItemResult> | null> {
  const { runtime, clients, logger } = deps;
  const storeName = (await storeNamesById(runtime.db, [ticket.storeId])).get(ticket.storeId) ?? '';
  const deadline = AbortSignal.timeout(REPLY_CHECK_TIMEOUT_MS + CHECK_DEADLINE_SLACK_MS);
  const gateway = new ModelGateway({ runtime, clients, logger });
  const outcome = await gateway.callModel('check', {
    tier: 'interactive',
    timeoutMs: REPLY_CHECK_TIMEOUT_MS,
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    stream: {},
    context: { ticketId: ticket.id },
    prompt: (versions) =>
      promptFrom([checkPromptV1], [checkSchemaV1], 'check', versions, (tool) => ({
        tool,
        store: storeName,
        channel: ticketChannelLabels[ticket.channel],
        conversation,
        reply: body,
      })),
  });
  if (!outcome.ok) {
    logger.info(
      { ticket: ticket.number, reason: outcome.reason },
      '回复检查的模型项没有返回：按模型不可用，只跑规则项',
    );
    return null;
  }
  const byCode = new Map(outcome.output.items.map((entry) => [entry.code, entry]));
  return new Map(
    replyCheckModelItems.map((item: ReplyCheckModelItem) => {
      // 可不可疑由代码按有没有标出句子推出（模型判 suspicious 却没给句子的，坐席没有可核对的，按通过）
      const findings = (byCode.get(item)?.findings ?? [])
        .map((f) => ({ excerpt: f.sentence.trim(), reason: f.reason.trim() }))
        .filter((f) => f.excerpt.length > 0);
      return [
        item,
        { item, status: findings.length > 0 ? 'suspicious' : 'passed', findings },
      ] as const;
    }),
  );
}

/**
 * 检查一段手写回复（见文件头）：先加锁或续期（EditLockRefusedError 交接口回 409 / 400），再并行跑规则项与模型项，签发凭证
 */
export async function checkReply(
  deps: ReplyCheckDeps,
  ticket: ReplyTicket,
  memberId: string,
  content: ReplyContent,
  signal?: AbortSignal,
): Promise<ReplyCheckResult> {
  const { body } = content;
  const { runtime, signer } = deps;
  await transaction(runtime, (tx) => touchEditLock(tx, ticket.id, memberId));
  const conversation = await conversationForAi(runtime.db, ticket.id);
  const messages = conversation?.messages ?? [];
  const letterText = messages.find((m) => m.id === ticket.letter?.channelMessageId)?.body ?? null;
  const [rules, model] = await Promise.all([
    ruleItems(runtime, ticket, content, letterText),
    modelItems(deps, ticket, body, conversationText(messages), signal),
  ]);
  const modelAvailable = model !== null;
  const all = new Map([...rules, ...(model ?? unavailableModelItems())]);
  const items = replyCheckItems.map((item) => all.get(item)!);
  const { token, expiresAt } = signer.sign(
    {
      rulesVersion: REPLY_RULES_VERSION,
      ticketId: ticket.id,
      channel: ticket.channel,
      storeId: ticket.storeId,
      memberId,
      body,
      assetIds: content.assetIds,
      links: content.links,
    },
    { items, modelAvailable },
    runtime.clock.now(),
  );
  return { items, modelAvailable, token, expiresAt: expiresAt.toISOString() };
}
