import type { ReplyContent, ReplyLink, ReplyType } from '@forcome/contracts';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  toMilliseconds,
  transaction,
  type AppEnv,
  type DbExecutor,
  type Duration,
  type Logger,
  type Runtime,
  type Tx,
} from '../core';
import {
  ACCEPTED_RESUME_AFTER,
  createActionRunner,
  mailboxAccessFailureOf,
  newMessageId,
  replyCustomerAction,
  replySubject,
  type ActionRunResult,
  type ActionStoreSource,
  type IntegrationClients,
  type ReplyCustomerInput,
} from '../integration';
import {
  outboundFailedEvent,
  outboundHeldEvent,
  outboundSentEvent,
  outboundUnknownEvent,
  type OutboundFailureCause,
  type OutboundHeldReason,
} from './events';
import {
  MANUAL_SYNC_WAIT,
  syncVerdict,
  unsyncedExpired,
  UNSYNCED_DEFER,
  waitForMailboxSync,
  type ManualSyncWait,
  type OutboundGate,
} from './outbound-gate';
import {
  mailboxDisconnected,
  recordMailboxFailure,
  recordMailboxSendSuccess,
} from './mailbox-health';
import { assetsByIds, insertableImage } from '../knowledge';
import { sendOutboundJob } from './outbound-jobs';
import {
  composeReply,
  inlineImageCid,
  inlineImageFilename,
  type ComposeAsset,
  type InlineImageRef,
} from './reply-compose';
import { message, outbound, store, storeMailbox } from './schema';

/*
 * 发信（规格 3.5「发信规则」、5.3 去向表「发信失败」「邮箱连接异常」，PRD R-ST-03、E-02、E-04，待办 09）：
 * - sendReply：建一条发信记录（同一个幂等键只建一条）。发件人是回复的那封来信所落到的店铺进线邮箱——它必须是工单所在店铺的
 *   （R-ST-03：同一店铺身份发出，禁止跨店铺；来信是被指定到这个店铺的未归属来信时，取它收件地址里登记在这个店铺的那个）；
 *   收件人是来信的客户渠道身份（亚马逊中转地址、联系表单的回复邮箱，其余同发件地址）；Message-ID 我们生成（域名取进线邮箱的
 *   域名），In-Reply-To 为那封来信的 Message-ID，References 为整条链（来信的 References + 它的 Message-ID），主题「Re: 原主题」。
 *   邮箱这时已是连接异常（E-02）的直接进待发队列（自动发送除外，见下），否则排 channel.send_outbound；
 * - send_outbound：每次尝试先看邮箱：连接异常的移进待发队列（不尝试、不计次数）；否则置发送中、尝试次数加 1，经统一动作
 *   reply_customer（integration）发出，按结果：
 *   - 成功 → 已发送，发 channel.outbound_sent（ticket 结束 SLA、按「回复已发出」迁移）；同时清零邮箱发信一侧的连续失败；
 *   - 163 SMTP 已接受、补写「已发送」没成功 → 停在发送中，1 分钟后再排（补写）；
 *   - 可重试的失败（E-04）→ 第 1、2、3 次失败后分别过 1、5、15 分钟再试，第 4 次仍失败 → 失败，发 channel.outbound_failed
 *     （ticket 通知发送人）；登录类失败（授权码失效、IP 限制、连不上）同时计入该邮箱发信一侧的连续失败（6.9；收、发各记，
 *     mailbox-health.ts），计到连接异常时这封移进待发队列、尝试次数清零（E-02：恢复后按提交顺序重新发，不算用掉重试）；
 *   - 不可重试的失败（发信白名单拦下、发件邮箱已不在店铺里）→ 直接失败；
 *   - 结果不明（超时、连接在提交后断开，M-05；待办 11）→ 不自动重发：停在发送中，过 2 分钟再运行一次统一动作——它对账，按 Message-ID
 *     在「已发送」里查，查到即已发送；查不到置结果不明、发 channel.outbound_unknown（ticket 标记并通知，人选「已发出」或「重新发送」，
 *     confirmOutboundSent、resendOutbound）；「已发送」一直查不成（邮箱连不上）的，从那次调用起满 10 分钟同样置结果不明交人；
 * - flush_outbox：邮箱恢复后（收信坏过的在恢复后第一轮收信同步完成时排，只有发信坏了的在发信一侧恢复时排）按建立先后一封封发出
 *   待发队列；中途邮箱又断了，剩下的留在队列里。
 * 每次真正发出前（begin，send_outbound 与 flush_outbox 共用）经发出前复核（outbound-gate.ts，待办 11）：提交之后客户又来信的不发出
 * （held_new_inbound，发 channel.outbound_held）；系统替人发的等邮箱同步到参照时刻，没到顺延 1 分钟、不耗重试次数，从建立起满 15 分钟
 * held_unsynced；坐席手动发送在任务开头先排一次同步、最多等 5 秒（不阻塞）。自动发送遇到邮箱连接异常不进待发队列（5.3），顺延 1 分钟，
 * 同样满 15 分钟 held_unsynced。发信任务死了、排队过时、accepted 没补写的由发信看门狗接住（outbound-watchdog.ts）。
 */

/** E-04：第 1、2、3 次失败后各过多久再试；第 4 次仍失败为失败 */
export const SEND_RETRY_DELAYS: readonly Duration[] = [
  { minutes: 1 },
  { minutes: 5 },
  { minutes: 15 },
];

/**
 * 163 SMTP 已接受、补写「已发送」没成功时，过多久再排补写：意图记录最近一次活动满 ACCEPTED_RESUME_AFTER（1 分钟，严格超过）
 * 才抢得到，多等 5 秒，免得到点那一次还抢不到、白排一轮
 */
const ACCEPTED_DEFER: Duration = {
  milliseconds: toMilliseconds(ACCEPTED_RESUME_AFTER) + 5_000,
};

/** 任务比下次尝试时刻早取到（时钟误差）多少以内照常尝试 */
const EARLY_TOLERANCE_MS = 5_000;

/**
 * 结果不明后过多久查「已发送」（E-35；起点数值，原型 I5 ④ 10:21 发出、10:23 查）：Gmail 与 163 的「已发送」是同步写入的，留出对方
 * 处理的时间再查；与意图记录 submitting 判死的宽限（ATTEMPT_STALE_GRACE）同为 2 分钟
 */
export const SENT_CHECK_AFTER: Duration = { minutes: 2 };

/** 「已发送」一直查不成（邮箱连不上）时，从结果不明的那次调用起最多再查多久，满了置结果不明交人 */
export const SENT_CHECK_GIVE_UP: Duration = { minutes: 10 };

type OutboundRow = typeof outbound.$inferSelect;

/** R-ST-03：回复不能从别的店铺的邮箱发出 */
export class CrossStoreReplyError extends Error {
  override name = 'CrossStoreReplyError';
}

/** 回复的对象不对：不是这张工单所在店铺的来信、不是来信、或没有可回复的地址 */
export class ReplyTargetError extends Error {
  override name = 'ReplyTargetError';
}

/** 插入的图片不在素材库（不是图片、或范围盖不住这个店铺；E-22）：上层的回复检查已拦，这里兜底 */
export class ReplyContentError extends Error {
  override name = 'ReplyContentError';
}

export interface SendReplyInput {
  readonly ticketId: string;
  /** 工单所在的店铺（ticket 给出；来信与发件邮箱都要是它的，R-ST-03） */
  readonly storeId: string;
  /** 回复的那封来信（channel.message 的 id） */
  readonly inReplyTo: string;
  /** 正文（不含签名：签名在这里接，见 reply-compose.ts） */
  readonly body: string;
  /** 另给的 HTML（第 09 张的接口）；有插入的图片或链接时按组装的为准 */
  readonly html?: string | null;
  /** 插入的素材库图片（素材 id，按插入先后；合并期待办 12）：要在素材库、是图片、范围盖得住店铺 */
  readonly assetIds?: readonly string[];
  /** 正文的语言（ISO 639-1，ai 判好传进来）：英文回复在素材图下写那一步的文字，别的语言（或没给）只放图（reply-compose.ts，待办 20） */
  readonly language?: string | null;
  /** 插入的链接（白名单内，由回复检查核对过；合并期待办 12） */
  readonly links?: readonly ReplyLink[];
  readonly replyType: ReplyType | null;
  /** 发送人（成员 id）；系统替人发的为 null */
  readonly senderId: string | null;
  /** 幂等键：同一个键只建一条发信记录（客户端 request_id；系统发送取排队记录或审批单 id + 发送序号） */
  readonly idempotencyKey: string;
  readonly approvalId?: string | null;
  readonly draftId?: string | null;
  readonly autoSendId?: string | null;
  /** 「发出后 · 不需审批」组（6.2），随这封回复保存 */
  readonly postSendActions?: readonly unknown[] | null;
  /** 邮箱同步的参照时刻（系统替人发的，第 11 张） */
  readonly syncRefAt?: Date | null;
}

export interface SentReply {
  readonly outboundId: string;
  /** 这次新建的（同一个幂等键第二次调用为 false，返回原来那条） */
  readonly created: boolean;
}

/** 这些素材从 since 起在发出的回复里各插过几封（P16 素材库「近 30 天引用 N 次」，待办 20）；没有的不在结果里 */
export async function assetUseCounts(
  db: DbExecutor,
  assetIds: readonly string[],
  since: Date,
): Promise<Map<string, number>> {
  if (assetIds.length === 0) return new Map();
  const { rows } = await db.execute<{ asset_id: string; n: number }>(sql`
    SELECT asset_id, count(DISTINCT ${outbound.id})::int AS n
      FROM ${outbound}, jsonb_array_elements_text(${outbound.content} -> 'assetIds') AS asset_id
     WHERE ${outbound.status} = 'sent' AND ${outbound.sentAt} >= ${since.toISOString()}::timestamptz
     GROUP BY asset_id`);
  return new Map(
    rows.filter((row) => assetIds.includes(row.asset_id)).map((row) => [row.asset_id, row.n]),
  );
}

/** 一段时长的秒数（pg-boss 的 startAfter 按秒、相对数据库的此刻，不受起始时刻 CLOCK_START 影响） */
function seconds(duration: Duration): number {
  return Math.ceil(toMilliseconds(duration) / 1000);
}

function after(at: Date, duration: Duration): Date {
  return new Date(at.getTime() + toMilliseconds(duration));
}

/**
 * 建一条发信记录并排发信（规格 3.5 sendReply，在调用方的事务里）。只给 ticket 调（ticket.sendReply 校验工单与编辑锁后调它）。
 * 同一个幂等键第二次调用返回原来那条、不再排发信
 */
export async function sendReply(tx: Tx, input: SendReplyInput): Promise<SentReply> {
  const [existing] = await tx.db
    .select({ id: outbound.id })
    .from(outbound)
    .where(eq(outbound.idempotencyKey, input.idempotencyKey))
    .limit(1);
  if (existing) return { outboundId: existing.id, created: false };

  const [inbound] = await tx.db
    .select({
      id: message.id,
      direction: message.direction,
      mailbox: message.mailbox,
      storeId: message.storeId,
      toAddresses: message.toAddresses,
      rfcMessageId: message.rfcMessageId,
      references: message.references,
      subject: message.subject,
      threadId: message.threadId,
      senderAddress: message.senderAddress,
      fromAddress: message.fromAddress,
    })
    .from(message)
    .where(eq(message.id, input.inReplyTo))
    .limit(1);
  if (!inbound || inbound.direction !== 'inbound') {
    throw new ReplyTargetError(`没有这封来信：${input.inReplyTo}`);
  }
  if (inbound.storeId !== input.storeId) {
    throw new CrossStoreReplyError('来信不是这张工单所在店铺的，不能从别的店铺回复（R-ST-03）');
  }
  // 发件邮箱：来信落到的邮箱；它不是这个店铺的（被指定到这个店铺的未归属来信）就取收件地址里登记在这个店铺的那个
  const candidates = [inbound.mailbox, ...inbound.toAddresses.map((a) => a.toLowerCase())];
  const owned = await tx.db
    .select({ address: storeMailbox.address })
    .from(storeMailbox)
    .where(and(eq(storeMailbox.storeId, input.storeId), inArray(storeMailbox.address, candidates)));
  const mailbox = candidates.find((address) => owned.some((row) => row.address === address));
  if (!mailbox) {
    throw new CrossStoreReplyError(
      `来信落到的邮箱 ${inbound.mailbox} 不是这个店铺的进线邮箱，不能从别的店铺回复（R-ST-03）`,
    );
  }
  const recipient = inbound.senderAddress || inbound.fromAddress;
  if (!recipient) throw new ReplyTargetError('来信没有可回复的地址');
  const [owner] = await tx.db
    .select({ name: store.name, platform: store.platform, signature: store.signature })
    .from(store)
    .where(eq(store.id, input.storeId))
    .limit(1);
  if (!owner) throw new ReplyTargetError(`没有这个店铺：${input.storeId}`);
  const assetIds = [...new Set(input.assetIds ?? [])];
  const assets = await assetsByIds(tx.db, assetIds);
  const inserted: ComposeAsset[] = assetIds.map((id) => {
    const found = assets.find((record) => record.id === id);
    if (!found || !insertableImage(found, { id: input.storeId, platform: owner.platform })) {
      throw new ReplyContentError(`图片不在素材库：${id}`);
    }
    return {
      title: found.title,
      steps: found.steps.map((step, index) => ({
        cid: inlineImageCid(found.code, index + 1, step.contentHash),
        filename: inlineImageFilename(found.code, index + 1, step.contentType),
        contentType: step.contentType,
        contentHash: step.contentHash,
        text: step.text,
      })),
    };
  });
  const links = [...(input.links ?? [])];
  const composed = composeReply({
    body: input.body,
    assets: inserted,
    links,
    signature: owner.signature,
    language: input.language ?? null,
  });
  const content: ReplyContent = { body: input.body, assetIds, links };
  const inlineImages: InlineImageRef[] = inserted.flatMap((one) =>
    one.steps.map(({ cid, filename, contentType, contentHash }) => ({
      cid,
      filename,
      contentType,
      contentHash,
    })),
  );
  const references = [
    ...new Set(
      [...inbound.references, inbound.rfcMessageId].filter((id): id is string => Boolean(id)),
    ),
  ];
  const held = await mailboxDisconnected(tx.db, mailbox);
  // 邮箱连接异常：手动发送与绑定回复进待发队列；自动发送不进（5.3），顺延 1 分钟
  const toOutbox = held && !input.autoSendId;
  const [row] = await tx.db
    .insert(outbound)
    .values({
      ticketId: input.ticketId,
      inboundMessageId: inbound.id,
      senderId: input.senderId,
      replyType: input.replyType,
      storeId: input.storeId,
      mailbox,
      fromName: owner.name,
      threadId: inbound.threadId,
      toAddresses: [recipient],
      subject: replySubject(inbound.subject),
      textBody: composed.text,
      htmlBody: composed.html ?? input.html ?? null,
      content,
      inlineImages: inlineImages.length > 0 ? inlineImages : null,
      messageId: newMessageId(mailbox),
      inReplyTo: inbound.rfcMessageId,
      references,
      idempotencyKey: input.idempotencyKey,
      status: 'queued',
      attempts: 0,
      nextAttemptAt: toOutbox ? null : held ? after(tx.now, UNSYNCED_DEFER) : tx.now,
      firstDeferredAt: held && !toOutbox ? tx.now : null,
      syncRefAt: input.syncRefAt ?? null,
      approvalId: input.approvalId ?? null,
      draftId: input.draftId ?? null,
      autoSendId: input.autoSendId ?? null,
      postSendActions: input.postSendActions ? [...input.postSendActions] : null,
      createdAt: tx.now,
      updatedAt: tx.now,
    })
    .returning({ id: outbound.id });
  if (!toOutbox) {
    await tx.enqueue(
      sendOutboundJob,
      { outboundId: row!.id },
      held ? { startAfter: seconds(UNSYNCED_DEFER) } : undefined,
    );
  }
  return { outboundId: row!.id, created: true };
}

/** 发信的店铺来源（统一动作的 ActionStoreSource）：选客户端的配置与进线邮箱的服务器配置，按调用当时读 */
export const outboundStores: ActionStoreSource = async (db, storeId) => {
  const [row] = await db
    .select({ id: store.id, adapterMode: store.adapterMode, platformId: store.platformId })
    .from(store)
    .where(eq(store.id, storeId))
    .limit(1);
  if (!row) return null;
  const mailboxes = await db
    .select({
      address: storeMailbox.address,
      provider: storeMailbox.provider,
      imapHost: storeMailbox.imapHost,
      imapPort: storeMailbox.imapPort,
      smtpHost: storeMailbox.smtpHost,
      smtpPort: storeMailbox.smtpPort,
    })
    .from(storeMailbox)
    .where(eq(storeMailbox.storeId, storeId));
  return { ...row, mailboxes };
};

/** 发信的统一动作输入（建记录时定下的那些，重试原样再发） */
function replyInput(row: OutboundRow): ReplyCustomerInput {
  return {
    mailbox: row.mailbox,
    fromName: row.fromName,
    to: row.toAddresses,
    subject: row.subject,
    text: row.textBody,
    html: row.htmlBody,
    messageId: row.messageId,
    inReplyTo: row.inReplyTo,
    references: row.references,
    date: row.createdAt.toISOString(),
    threadId: row.threadId,
    // 没有内联图片的不带这个键：之前建的发信记录的输入摘要不变（同一个幂等键的输入不能变）
    ...(row.inlineImages && row.inlineImages.length > 0 ? { inlineImages: row.inlineImages } : {}),
  };
}

/** 意图记录的幂等键：发信记录的幂等键（E-04 的自动重试复用同一个），加前缀与审批项、发出后组的键分开 */
export function outboundActionKey(row: Pick<OutboundRow, 'idempotencyKey'>): string {
  return `outbound:${row.idempotencyKey}`;
}

function eventRef(row: OutboundRow) {
  return {
    outboundId: row.id,
    ticketId: row.ticketId,
    inboundMessageId: row.inboundMessageId,
    senderId: row.senderId,
    draftId: row.draftId,
    approvalId: row.approvalId,
    autoSendId: row.autoSendId,
  };
}

/** 发信用到的依赖 */
export interface OutboundDeps {
  readonly runtime: Runtime;
  readonly clients: IntegrationClients;
  readonly logger: Logger;
  /** 运行环境（邮箱同步的核对：上线切换前不算已同步） */
  readonly appEnv: AppEnv;
  /** 发出前复核新来信的端口（ticket 实现，组装根注入） */
  readonly gate: OutboundGate;
  /** 坐席手动发送开头等邮箱同步的节奏；不给为 5 秒、每 0.5 秒 */
  readonly syncWait?: ManualSyncWait;
}

/** 移进待发队列（E-02）：不尝试、尝试次数清零，等邮箱恢复后 flush_outbox */
async function moveToOutbox(tx: Tx, id: string, lastError: string | null): Promise<void> {
  await tx.db
    .update(outbound)
    .set({
      status: 'queued',
      nextAttemptAt: null,
      attempts: 0,
      attemptTimes: [],
      lastError,
      updatedAt: tx.now,
    })
    .where(eq(outbound.id, id));
}

/**
 * 发出前复核没过（待办 11）：不发出，置 held_new_inbound（拦下它的新来信记在 held_message_id）或 held_unsynced，同一事务发
 * channel.outbound_held——之后由谁处理看来源：手动发送 ticket 通知发送人，自动发送与绑定回复由 ai、approval（5.3 去向表）
 */
async function hold(
  tx: Tx,
  row: OutboundRow,
  reason: OutboundHeldReason,
  newMessageId: string | null,
): Promise<void> {
  await tx.db
    .update(outbound)
    .set({
      status: reason === 'new_inbound' ? 'held_new_inbound' : 'held_unsynced',
      nextAttemptAt: null,
      heldMessageId: newMessageId,
      updatedAt: tx.now,
    })
    .where(eq(outbound.id, row.id));
  await tx.publish(outboundHeldEvent, { ...eventRef(row), reason, newMessageId });
}

/** 系统替人发的回复顺延 1 分钟再试（等邮箱同步、自动发送遇到连接异常）：不耗重试次数，记下第一次顺延的时刻 */
async function deferUnsynced(tx: Tx, row: OutboundRow): Promise<void> {
  await tx.db
    .update(outbound)
    .set({
      nextAttemptAt: after(tx.now, UNSYNCED_DEFER),
      firstDeferredAt: row.firstDeferredAt ?? tx.now,
      updatedAt: tx.now,
    })
    .where(eq(outbound.id, row.id));
  await tx.enqueue(
    sendOutboundJob,
    { outboundId: row.id },
    { startAfter: seconds(UNSYNCED_DEFER) },
  );
}

async function markFailed(
  tx: Tx,
  row: OutboundRow,
  cause: Exclude<OutboundFailureCause, 'bounced'>,
  error: string,
): Promise<void> {
  await tx.db
    .update(outbound)
    .set({
      status: 'failed',
      nextAttemptAt: null,
      lastError: error,
      failureCause: cause,
      updatedAt: tx.now,
    })
    .where(eq(outbound.id, row.id));
  await tx.publish(outboundFailedEvent, { ...eventRef(row), cause, error });
}

/** 这次尝试开始前的判断 */
type Begin =
  | { readonly kind: 'skip'; readonly why: string }
  | { readonly kind: 'send'; readonly row: OutboundRow };

/** 任务比下次尝试时刻早取到（超过时钟误差）：这次不尝试 */
function tooEarly(row: Pick<OutboundRow, 'nextAttemptAt'>, now: Date): boolean {
  return (
    row.nextAttemptAt !== null && row.nextAttemptAt.getTime() - now.getTime() > EARLY_TOLERANCE_MS
  );
}

async function begin(deps: OutboundDeps, outboundId: string, flushing: boolean): Promise<Begin> {
  return transaction(deps.runtime, async (tx) => {
    const [peek] = await tx.db
      .select({
        ticketId: outbound.ticketId,
        createdAt: outbound.createdAt,
        status: outbound.status,
      })
      .from(outbound)
      .where(eq(outbound.id, outboundId))
      .limit(1);
    if (!peek) return { kind: 'skip', why: '发信记录不存在' };
    // 发出前复核新来信：端口先锁工单行（加锁顺序工单在前），再锁发信记录；只有排队的要复核（发送中的已经发过）
    const inbound =
      peek.status === 'queued'
        ? await deps.gate.newInboundSince(tx, peek.ticketId, peek.createdAt)
        : null;
    const [row] = await tx.db
      .select()
      .from(outbound)
      .where(eq(outbound.id, outboundId))
      .for('update');
    if (!row) return { kind: 'skip', why: '发信记录不存在' };
    const early = tooEarly(row, tx.now);
    // 发送中：上一次停在「SMTP 已接受、还没补写」、结果不明等着查「已发送」（下次的时刻记在 next_attempt_at）或进程中途退出，
    // 再运行一次统一动作（它按意图记录决定补写、在路上还是对账）
    if (row.status === 'sending') {
      return early
        ? { kind: 'skip', why: '还没到补写或查「已发送」的时刻' }
        : { kind: 'send', row };
    }
    if (row.status !== 'queued') return { kind: 'skip', why: `已是 ${row.status}` };
    if (row.nextAttemptAt === null && !flushing) return { kind: 'skip', why: '在待发队列里' };
    if (early) return { kind: 'skip', why: '还没到下次尝试时刻' };
    // 提交之后客户又来信：不发出（排在连接状态之前——这是确定的结论，等邮箱恢复也一样）
    if (inbound) {
      await hold(tx, row, 'new_inbound', inbound.messageId);
      return { kind: 'skip', why: '发出前核对到客户又来信，不发出' };
    }
    if (await mailboxDisconnected(tx.db, row.mailbox)) {
      if (row.autoSendId) {
        // 自动发送不进待发队列（5.3）：顺延 1 分钟，从建立起满 15 分钟按邮箱未同步不发出
        if (unsyncedExpired(row, tx.now)) {
          await hold(tx, row, 'mailbox_unsynced', null);
          return { kind: 'skip', why: '邮箱连接异常满 15 分钟，自动发送不发出' };
        }
        await deferUnsynced(tx, row);
        return { kind: 'skip', why: '邮箱连接异常，自动发送顺延 1 分钟' };
      }
      await moveToOutbox(tx, row.id, row.lastError);
      return { kind: 'skip', why: '邮箱连接异常，移进待发队列' };
    }
    switch (await syncVerdict(tx, deps.appEnv, row)) {
      case 'defer':
        await deferUnsynced(tx, row);
        return { kind: 'skip', why: '邮箱还没同步到参照时刻，已排同步，顺延 1 分钟' };
      case 'expired':
        await hold(tx, row, 'mailbox_unsynced', null);
        return { kind: 'skip', why: '邮箱满 15 分钟仍没同步到参照时刻，不发出' };
      case 'pass':
        break;
    }
    const [claimed] = await tx.db
      .update(outbound)
      .set({
        status: 'sending',
        attempts: row.attempts + 1,
        attemptTimes: [...row.attemptTimes, tx.now],
        nextAttemptAt: null,
        updatedAt: tx.now,
      })
      .where(eq(outbound.id, row.id))
      .returning();
    return { kind: 'send', row: claimed! };
  });
}

/** 发件邮箱的服务商（邮箱已不在任何店铺里为 null） */
async function providerOf(db: DbExecutor, address: string) {
  const [box] = await db
    .select({ provider: storeMailbox.provider })
    .from(storeMailbox)
    .where(eq(storeMailbox.address, address))
    .limit(1);
  return box?.provider ?? null;
}

/**
 * 登录类失败计入邮箱发信一侧的连续失败（6.9、E-02；收、发各记，收信同步成功不清零，待办 09 验收返工）；返回邮箱是否已是连接异常
 */
async function noteMailboxFailure(
  deps: OutboundDeps,
  row: OutboundRow,
  error: string,
): Promise<boolean> {
  if (!mailboxAccessFailureOf(error)) return false;
  const provider = await providerOf(deps.runtime.db, row.mailbox);
  if (!provider) return false;
  const failures = await recordMailboxFailure(deps.runtime, row.mailbox, provider, error, 'send');
  deps.logger.warn(
    { outboundId: row.id, mailbox: row.mailbox, failures },
    '发信登录失败，已计入邮箱发信一侧的连续失败',
  );
  return mailboxDisconnected(deps.runtime.db, row.mailbox);
}

/** 发信一侧这次登录成功了（发出，或 163 SMTP 已接受）：清零发信一侧的连续失败，原来是连接异常的随之恢复 */
async function noteMailboxSendSuccess(tx: Tx, address: string): Promise<void> {
  const provider = await providerOf(tx.db, address);
  if (provider) await recordMailboxSendSuccess(tx, address, provider);
}

/** 按统一动作的结果推进发信记录（条件：仍是发送中） */
async function settle(
  deps: OutboundDeps,
  sent: OutboundRow,
  result: ActionRunResult,
): Promise<OutboundRow['status']> {
  const error = result.error ?? '';
  const retryable = result.outcome === 'failed_retryable';
  const disconnected = retryable ? await noteMailboxFailure(deps, sent, error) : false;
  return transaction(deps.runtime, async (tx) => {
    const [row] = await tx.db.select().from(outbound).where(eq(outbound.id, sent.id)).for('update');
    if (!row || row.status !== 'sending') return row?.status ?? 'failed';
    switch (result.outcome) {
      case 'succeeded': {
        await tx.db
          .update(outbound)
          .set({
            status: 'sent',
            sentAt: tx.now,
            nextAttemptAt: null,
            lastError: null,
            updatedAt: tx.now,
          })
          .where(eq(outbound.id, row.id));
        await tx.publish(outboundSentEvent, {
          ...eventRef(row),
          sentAt: tx.now.toISOString(),
          createdAt: row.createdAt.toISOString(),
        });
        await noteMailboxSendSuccess(tx, row.mailbox);
        return 'sent';
      }
      case 'failed_retryable': {
        if (disconnected) {
          await moveToOutbox(tx, row.id, error);
          return 'queued';
        }
        const delay = SEND_RETRY_DELAYS[row.attempts - 1];
        if (!delay) {
          await markFailed(tx, row, 'exhausted', error);
          return 'failed';
        }
        await tx.db
          .update(outbound)
          .set({
            status: 'queued',
            nextAttemptAt: after(tx.now, delay),
            lastError: error,
            updatedAt: tx.now,
          })
          .where(eq(outbound.id, row.id));
        await tx.enqueue(sendOutboundJob, { outboundId: row.id }, { startAfter: seconds(delay) });
        return 'queued';
      }
      case 'failed_permanent':
        await markFailed(tx, row, 'permanent', error);
        return 'failed';
      case 'unknown': {
        const since = row.resultUnknownAt ?? tx.now;
        const givenUp = tx.now.getTime() - since.getTime() >= toMilliseconds(SENT_CHECK_GIVE_UP);
        // 还没查过「已发送」（调用超时、断开），或查不成（对账失败）还没满 10 分钟：过 2 分钟再运行一次，统一动作对账
        if (!result.needsReview && !givenUp) {
          await tx.db
            .update(outbound)
            .set({
              nextAttemptAt: after(tx.now, SENT_CHECK_AFTER),
              resultUnknownAt: since,
              lastError: row.resultUnknownAt && row.lastError ? row.lastError : error,
              updatedAt: tx.now,
            })
            .where(eq(outbound.id, row.id));
          await tx.enqueue(
            sendOutboundJob,
            { outboundId: row.id },
            { startAfter: seconds(SENT_CHECK_AFTER) },
          );
          return 'sending';
        }
        // 「已发送」里查不到（或一直查不成）：结果不明，不自动重发，交人确认（E-35）。失败原因留结果不明那次调用的（I5 ④「Gmail 接口超时」），
        // 对账的「没查到」不覆盖它
        await tx.db
          .update(outbound)
          .set({
            status: 'unknown',
            nextAttemptAt: null,
            resultUnknownAt: since,
            lastError: row.resultUnknownAt && row.lastError ? row.lastError : error,
            updatedAt: tx.now,
          })
          .where(eq(outbound.id, row.id));
        await tx.publish(outboundUnknownEvent, { ...eventRef(row), error });
        return 'unknown';
      }
      case 'pending':
      case 'in_progress':
        // SMTP 已接受、补写「已发送」没成功：1 分钟后再运行一次补写；别的运行者正在调用：留给它（兜底是发信看门狗，outbound-watchdog.ts）
        if (result.accepted) {
          await noteMailboxSendSuccess(tx, row.mailbox);
          await tx.db
            .update(outbound)
            .set({
              nextAttemptAt: after(tx.now, ACCEPTED_DEFER),
              lastError: result.error,
              updatedAt: tx.now,
            })
            .where(eq(outbound.id, row.id));
          await tx.enqueue(
            sendOutboundJob,
            { outboundId: row.id },
            { startAfter: seconds(ACCEPTED_DEFER) },
          );
        }
        return 'sending';
    }
  });
}

/**
 * 坐席手动发送（sync_ref_at 为空，含绑定回复的「照常发送」）这一次要尝试时，先排一次邮箱同步、最多等 5 秒（outbound-gate.ts）。
 * 只看一眼（不锁）：真正的判断在 begin
 */
async function waitForManualSync(
  deps: OutboundDeps,
  outboundId: string,
  flushing: boolean,
): Promise<void> {
  const [row] = await deps.runtime.db
    .select({
      status: outbound.status,
      mailbox: outbound.mailbox,
      createdAt: outbound.createdAt,
      syncRefAt: outbound.syncRefAt,
      nextAttemptAt: outbound.nextAttemptAt,
    })
    .from(outbound)
    .where(eq(outbound.id, outboundId))
    .limit(1);
  if (!row || row.status !== 'queued' || row.syncRefAt !== null) return;
  if (row.nextAttemptAt === null ? !flushing : tooEarly(row, deps.runtime.clock.now())) return;
  if (await mailboxDisconnected(deps.runtime.db, row.mailbox)) return;
  await waitForMailboxSync(
    { runtime: deps.runtime, logger: deps.logger, appEnv: deps.appEnv },
    deps.syncWait ?? MANUAL_SYNC_WAIT,
    row.mailbox,
    row.createdAt,
  );
}

/** 一次发信尝试（channel.send_outbound 与 flush_outbox 共用）；返回之后的状态（没尝试为 null） */
export async function attemptSend(
  deps: OutboundDeps,
  outboundId: string,
  options: { readonly flushing?: boolean } = {},
): Promise<OutboundRow['status'] | null> {
  await waitForManualSync(deps, outboundId, options.flushing === true);
  const started = await begin(deps, outboundId, options.flushing === true);
  if (started.kind === 'skip') {
    deps.logger.info({ outboundId, why: started.why }, '发信：这次不尝试');
    return null;
  }
  const row = started.row;
  const runner = createActionRunner({
    runtime: deps.runtime,
    clients: deps.clients,
    stores: outboundStores,
    actions: [replyCustomerAction],
  });
  const result = await runner.runAction(replyCustomerAction, replyInput(row), {
    idempotencyKey: outboundActionKey(row),
    storeId: row.storeId,
    actorId: row.senderId,
    subject: { type: 'outbound', id: row.id },
    ticketId: row.ticketId,
  });
  const status = await settle(deps, row, result);
  deps.logger.info(
    { outboundId, attempt: row.attempts, outcome: result.outcome, status },
    '发信：尝试了一次',
  );
  return status;
}

/**
 * 冲刷待发队列（E-02）：按建立先后一封封发；中途邮箱又成了连接异常（这封又移回待发队列）就停，剩下的等下一次恢复
 */
export async function flushOutbox(deps: OutboundDeps, mailbox: string): Promise<number> {
  const held = await deps.runtime.db
    .select({ id: outbound.id })
    .from(outbound)
    .where(
      and(
        eq(outbound.mailbox, mailbox),
        eq(outbound.status, 'queued'),
        isNull(outbound.nextAttemptAt),
      ),
    )
    .orderBy(asc(outbound.createdAt), asc(outbound.id));
  let sent = 0;
  for (const { id } of held) {
    if (await mailboxDisconnected(deps.runtime.db, mailbox)) break;
    await attemptSend(deps, id, { flushing: true });
    sent += 1;
  }
  if (held.length > 0) {
    deps.logger.info(
      { mailbox, held: held.length, tried: sent },
      '待发队列：邮箱恢复后按提交顺序发出',
    );
  }
  return sent;
}

/** 发信记录已不在这个操作要求的状态（别人已确认、已重发、已发出）：接口返回 409 */
export class OutboundStateError extends Error {
  override name = 'OutboundStateError';
}

/**
 * 「已发出」（E-35、AC-TK-35，I5 ④；在调用方的事务里，ticket 的接口调）：结果不明的那封由人核对过「已发送」，按回复已发出处理——
 * 置已发送（发出时刻取结果不明的那次调用的时刻），发 channel.outbound_sent（ticket 结束 SLA、按「回复已发出」迁移、清标记）。
 * 已不是结果不明、或已重新发送过的抛 OutboundStateError
 */
export async function confirmOutboundSent(tx: Tx, outboundId: string): Promise<{ sentAt: Date }> {
  const [row] = await tx.db
    .select()
    .from(outbound)
    .where(eq(outbound.id, outboundId))
    .for('update');
  if (!row) throw new ReplyTargetError(`没有这条发信记录：${outboundId}`);
  if (row.status !== 'unknown' || row.resentAsId !== null) {
    throw new OutboundStateError(
      `这封回复已是 ${row.status}${row.resentAsId ? '（已重新发送）' : ''}`,
    );
  }
  const sentAt = row.resultUnknownAt ?? row.updatedAt;
  await tx.db
    .update(outbound)
    .set({ status: 'sent', sentAt, nextAttemptAt: null, updatedAt: tx.now })
    .where(eq(outbound.id, row.id));
  await tx.publish(outboundSentEvent, {
    ...eventRef(row),
    sentAt: sentAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  });
  return { sentAt };
}

/**
 * 「重新发送」（E-35、AC-TK-35，I5 ④；在调用方的事务里，经 ai 的接口——客户端二次确认后才带 confirmedResend）：结果不明的那封
 * 照原样（收件人、主题、正文、回复头）新建一条发信记录，换新的 Message-ID 与幂等键，按坐席手动发送处理（发送人为点重发的人；
 * 不带自动发送记录，草稿与审批单照带）；原来那条留在结果不明、记下重发成哪一条，之后不能再确认或重发。同一个幂等键再来返回第一次的
 */
export async function resendOutbound(
  tx: Tx,
  input: {
    readonly outboundId: string;
    readonly senderId: string;
    readonly idempotencyKey: string;
  },
): Promise<SentReply> {
  const [existing] = await tx.db
    .select({ id: outbound.id })
    .from(outbound)
    .where(eq(outbound.idempotencyKey, input.idempotencyKey))
    .limit(1);
  if (existing) return { outboundId: existing.id, created: false };
  const [row] = await tx.db
    .select()
    .from(outbound)
    .where(eq(outbound.id, input.outboundId))
    .for('update');
  if (!row) throw new ReplyTargetError(`没有这条发信记录：${input.outboundId}`);
  if (row.status !== 'unknown' || row.resentAsId !== null) {
    throw new OutboundStateError(
      `这封回复已是 ${row.status}${row.resentAsId ? '（已重新发送）' : ''}`,
    );
  }
  const held = await mailboxDisconnected(tx.db, row.mailbox);
  const [created] = await tx.db
    .insert(outbound)
    .values({
      ticketId: row.ticketId,
      inboundMessageId: row.inboundMessageId,
      senderId: input.senderId,
      replyType: row.replyType,
      storeId: row.storeId,
      mailbox: row.mailbox,
      fromName: row.fromName,
      threadId: row.threadId,
      toAddresses: row.toAddresses,
      subject: row.subject,
      textBody: row.textBody,
      htmlBody: row.htmlBody,
      // 回复内容与内联图片照原样（合并期待办 12）：HTML 里引用的 CID 要随信带上图
      content: row.content,
      inlineImages: row.inlineImages,
      messageId: newMessageId(row.mailbox),
      inReplyTo: row.inReplyTo,
      references: row.references,
      idempotencyKey: input.idempotencyKey,
      status: 'queued',
      attempts: 0,
      nextAttemptAt: held ? null : tx.now,
      approvalId: row.approvalId,
      draftId: row.draftId,
      postSendActions: row.postSendActions,
      createdAt: tx.now,
      updatedAt: tx.now,
    })
    .returning({ id: outbound.id });
  await tx.db
    .update(outbound)
    .set({ resentAsId: created!.id, updatedAt: tx.now })
    .where(eq(outbound.id, row.id));
  if (!held) await tx.enqueue(sendOutboundJob, { outboundId: created!.id });
  return { outboundId: created!.id, created: true };
}

/**
 * 「立即重试」（I5 ①③；在调用方的事务里，ticket 的接口调）：同一条发信记录马上再试，幂等键与 Message-ID 不变，照样过发出前复核。
 * 在等自动重试（排队、有下次尝试时刻、尝试过）的把下次尝试提到此刻；自动重试用尽（失败、不是退信）的重新排上，尝试次数清零
 * （之后照 E-04 再自动重试 3 次）。不可重试的失败（failed_permanent）不能重试。不是这张工单的抛 ReplyTargetError，别的状态抛 OutboundStateError
 */
export async function retryOutboundNow(
  tx: Tx,
  outboundId: string,
  ticketId: string,
): Promise<void> {
  const [row] = await tx.db
    .select()
    .from(outbound)
    .where(eq(outbound.id, outboundId))
    .for('update');
  if (!row || row.ticketId !== ticketId) {
    throw new ReplyTargetError(`这张工单上没有这条发信记录：${outboundId}`);
  }
  const waiting = row.status === 'queued' && row.nextAttemptAt !== null && row.attempts > 0;
  const exhausted = row.status === 'failed' && row.bouncedAt === null;
  if (!waiting && !exhausted) {
    throw new OutboundStateError(`这封回复已是 ${row.status}，不能立即重试`);
  }
  // 不可重试的失败：同一个幂等键不再调用，重试只会当场再失败（界面不给「立即重试」，这里兜住直接调接口的）
  if (exhausted && row.failureCause === 'permanent') {
    throw new OutboundStateError('这封回复发不出去（不可重试的失败），不能立即重试');
  }
  await tx.db
    .update(outbound)
    .set(
      exhausted
        ? {
            status: 'queued',
            attempts: 0,
            attemptTimes: [],
            nextAttemptAt: tx.now,
            failureCause: null,
            updatedAt: tx.now,
          }
        : { nextAttemptAt: tx.now, updatedAt: tx.now },
    )
    .where(eq(outbound.id, row.id));
  await tx.enqueue(sendOutboundJob, { outboundId: row.id });
}
