import {
  CONNECTION_FAILURE_LIMIT,
  type MailProvider,
  type OutboundStatus,
} from '@forcome/contracts';
import { and, asc, desc, eq, gt, gte, inArray, isNull, lte, sql } from 'drizzle-orm';
import type { DbExecutor } from '../core';
import type { OutboundFailureCause } from './events';
import { mailboxSync, outbound, storeMailbox } from './schema';

/*
 * 发信记录的状态（合并期待办 10：回复框底栏的状态行与发送后的浮层；待办 11：I5 ①–⑤ 的底栏与「未发出」卡、离开页面的浮层、
 * ticket 的对账）：排队且没有下次尝试时刻的是 E-02 待发队列（邮箱连接异常，恢复后按提交顺序自动发出）；发出后被退信的另标出。
 * 状态的写法照 09（K7、G4）。只读，其他模块经 index.ts 调用
 */

export interface OutboundState {
  readonly id: string;
  readonly status: OutboundStatus;
  readonly mailbox: string;
  /** 提交时刻（发信记录建立的时刻） */
  readonly submittedAt: Date;
  /** 在待发队列 */
  readonly outbox: boolean;
  /** 发出后被退信 */
  readonly bounced: boolean;
}

const columns = {
  id: outbound.id,
  status: outbound.status,
  mailbox: outbound.mailbox,
  createdAt: outbound.createdAt,
  nextAttemptAt: outbound.nextAttemptAt,
  bouncedAt: outbound.bouncedAt,
};

function stateOf(row: {
  id: string;
  status: OutboundStatus;
  mailbox: string;
  createdAt: Date;
  nextAttemptAt: Date | null;
  bouncedAt: Date | null;
}): OutboundState {
  return {
    id: row.id,
    status: row.status,
    mailbox: row.mailbox,
    submittedAt: row.createdAt,
    outbox: row.status === 'queued' && row.nextAttemptAt === null,
    bounced: row.bouncedAt !== null,
  };
}

/** 一条发信记录的状态；没有为 null */
export async function outboundState(db: DbExecutor, id: string): Promise<OutboundState | null> {
  const [row] = await db.select(columns).from(outbound).where(eq(outbound.id, id));
  return row ? stateOf(row) : null;
}

/** 工单最近一条发信记录（since 及之后提交的）；没有为 null */
export async function latestOutboundOf(
  db: DbExecutor,
  ticketId: string,
  since: Date,
): Promise<OutboundState | null> {
  const [row] = await db
    .select(columns)
    .from(outbound)
    .where(and(eq(outbound.ticketId, ticketId), gte(outbound.createdAt, since)))
    .orderBy(desc(outbound.createdAt))
    .limit(1);
  return row ? stateOf(row) : null;
}

const PROVIDER_LABEL: Record<MailProvider, string> = { gmail: 'Gmail', qiye163: '163 企业邮箱' };

/**
 * 发送失败、结果不明的原因（I5 ①「Gmail 返回错误（503）」、④「Gmail 接口超时」；原型之外的几种照同一写法，待办 11 登记
 * prototype.md）：按统一动作记下的错误（integration 的错误消息）归成一句，前面是服务商
 */
export function sendFailureReason(provider: MailProvider | null, error: string | null): string {
  const who = provider ? PROVIDER_LABEL[provider] : '邮箱';
  const text = error ?? '';
  // 不可重试的（failed_permanent，integration/reply-action.ts 的 definiteFailure）：不是服务商的错，不带服务商
  if (text.startsWith('收件人不在发信白名单里')) return '收件人不在发信白名单里';
  if (text.includes('已不是这个店铺的进线邮箱')) return '发件邮箱已不在这个店铺里';
  if (text.includes('缺 IMAP 或 SMTP 的服务器配置')) return '发件邮箱缺 IMAP 或 SMTP 的服务器配置';
  if (text.includes('调用超时')) return `${who} 接口超时`;
  if (text.includes('连接已断开')) return `${who} 连接在提交后断开`;
  if (text.startsWith('mailbox_access:')) return `${who} 登录失败`;
  const status = /调用失败（(\d+)）/.exec(text)?.[1];
  if (status) return `${who} 返回错误（${status}）`;
  const rejected = /服务器拒收（(\d+)）/.exec(text)?.[1];
  if (rejected) return `${who} 拒收（${rejected}）`;
  if (text.includes('本地限速')) return `${who} 发信排队超时`;
  if (text.includes('对账') || text.includes('结果不明')) return `${who} 没有返回发送结果`;
  return `${who} 返回错误`;
}

/**
 * 不可重试的失败怎么办（待办 11 验收：不给「立即重试」，原因后面写怎么办；照 E-31「按原因修改后重发」与 09 失败通知的写法，
 * 登记 prototype.md）：这封的正文留在回复框里，原因修好后坐席再点「发送」（新的一封、新的幂等键）
 */
export function failureRemedy(error: string | null): string {
  const text = error ?? '';
  if (text.startsWith('收件人不在发信白名单里')) {
    return '开发测试环境只发往白名单里的地址；请管理员把收件人加进发信白名单后，再点「发送」';
  }
  if (text.includes('已不是这个店铺的进线邮箱')) {
    return '请管理员在「设置 · 渠道与店铺」把这个邮箱加回店铺后，再点「发送」';
  }
  if (text.includes('缺 IMAP 或 SMTP 的服务器配置')) {
    return '请管理员在「设置 · 渠道与店铺」补全这个邮箱的服务器配置后，再点「发送」';
  }
  return '这封不会再自动重试；可以再点「发送」，仍发不出请联系管理员';
}

/** 回复框底栏要的一条发信记录（I5 ①–⑤；待办 11） */
export interface OutboundDetail extends OutboundState {
  readonly ticketId: string;
  readonly senderId: string | null;
  readonly autoSendId: string | null;
  readonly approvalId: string | null;
  readonly draftId: string | null;
  readonly inboundMessageId: string;
  /**
   * 草稿正文（I5 ①–④ 草稿保留、「复制草稿」，⑤ 填回回复框）：回复内容里坐席写的正文，不含发信组装接上的图片、链接与签名（填回再发
   * 签名不会重复）；合并期待办 12 之前的记录没有回复内容，取发出的纯文本
   */
  readonly body: string;
  /** 已尝试几次（E-04） */
  readonly attempts: number;
  /** 每次尝试开始的时刻（I5 ③「10:22、10:27、10:42 各重试一次」） */
  readonly attemptTimes: readonly Date[];
  readonly nextAttemptAt: Date | null;
  /** 失败、结果不明的原因（sendFailureReason）；没有为 null */
  readonly reason: string | null;
  /** 不可重试的失败（failed_permanent）：不给「立即重试」 */
  readonly permanent: boolean;
  /** 不可重试的失败怎么办（failureRemedy）；别的为 null */
  readonly remedy: string | null;
  /** 状态最近一次变化的时刻（I5 ①③ 失败的时刻、④ 查「已发送」的时刻、⑤ 拦下的时刻） */
  readonly updatedAt: Date;
  readonly sentAt: Date | null;
  /** 结果不明的那次调用的时刻（I5 ④ 标题） */
  readonly resultUnknownAt: Date | null;
  /** 拦下它的那封新来信（channel.message） */
  readonly heldMessageId: string | null;
  /** 已重新发送成哪一条 */
  readonly resentAsId: string | null;
  /** 待发队列里排第几（同一邮箱按建立先后，从 1 数）；不在待发队列为 null */
  readonly queuePosition: number | null;
  /** 发件邮箱连接异常开始的时刻（I5 ②「连接中断（10:05 起）」）；没在连接异常为 null */
  readonly mailboxDownSince: Date | null;
}

type DetailRow = typeof outbound.$inferSelect;

async function detailOf(db: DbExecutor, row: DetailRow): Promise<OutboundDetail> {
  const base = stateOf(row);
  const [box] = await db
    .select({ provider: storeMailbox.provider })
    .from(storeMailbox)
    .where(eq(storeMailbox.address, row.mailbox))
    .limit(1);
  const [sync] = await db
    .select({
      receive: mailboxSync.consecutiveFailures,
      receiveSince: mailboxSync.failingSince,
      send: mailboxSync.sendFailures,
      sendSince: mailboxSync.sendFailingSince,
    })
    .from(mailboxSync)
    .where(eq(mailboxSync.address, row.mailbox))
    .limit(1);
  const downSince = [
    sync && sync.receive >= CONNECTION_FAILURE_LIMIT ? sync.receiveSince : null,
    sync && sync.send >= CONNECTION_FAILURE_LIMIT ? sync.sendSince : null,
  ].filter((at): at is Date => at !== null);
  let queuePosition: number | null = null;
  if (base.outbox) {
    const [ahead] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(outbound)
      .where(
        and(
          eq(outbound.mailbox, row.mailbox),
          eq(outbound.status, 'queued'),
          isNull(outbound.nextAttemptAt),
          sql`(${outbound.createdAt}, ${outbound.id}) < (${row.createdAt.toISOString()}::timestamptz, ${row.id}::uuid)`,
        ),
      );
    queuePosition = (ahead?.n ?? 0) + 1;
  }
  const failed = row.status === 'failed' || row.status === 'unknown' || row.lastError !== null;
  const permanent =
    row.status === 'failed' && row.bouncedAt === null && row.failureCause === 'permanent';
  return {
    ...base,
    ticketId: row.ticketId,
    senderId: row.senderId,
    autoSendId: row.autoSendId,
    approvalId: row.approvalId,
    draftId: row.draftId,
    inboundMessageId: row.inboundMessageId,
    body: row.content?.body ?? row.textBody,
    attempts: row.attempts,
    attemptTimes: row.attemptTimes,
    nextAttemptAt: row.nextAttemptAt,
    reason:
      failed && row.status !== 'sent'
        ? sendFailureReason(box?.provider ?? null, row.lastError)
        : null,
    permanent,
    remedy: permanent ? failureRemedy(row.lastError) : null,
    updatedAt: row.updatedAt,
    sentAt: row.sentAt,
    resultUnknownAt: row.resultUnknownAt,
    heldMessageId: row.heldMessageId,
    resentAsId: row.resentAsId,
    queuePosition,
    mailboxDownSince:
      downSince.length > 0 ? new Date(Math.min(...downSince.map((at) => at.getTime()))) : null,
  };
}

/** 一条发信记录的详情；没有为 null */
export async function outboundDetail(db: DbExecutor, id: string): Promise<OutboundDetail | null> {
  const [row] = await db.select().from(outbound).where(eq(outbound.id, id)).limit(1);
  return row ? detailOf(db, row) : null;
}

/** 工单最近提交的一条发信记录的详情（不论状态）；没有为 null */
export async function latestOutboundDetailOf(
  db: DbExecutor,
  ticketId: string,
): Promise<OutboundDetail | null> {
  const [row] = await db
    .select()
    .from(outbound)
    .where(eq(outbound.ticketId, ticketId))
    .orderBy(desc(outbound.createdAt), desc(outbound.id))
    .limit(1);
  return row ? detailOf(db, row) : null;
}

/** 几条发信记录的状态（离开页面的浮层轮询本人提交的那几条，待办 11）；没有的不返回 */
export async function outboundDetails(
  db: DbExecutor,
  ids: readonly string[],
): Promise<OutboundDetail[]> {
  if (ids.length === 0) return [];
  const rows = await db
    .select()
    .from(outbound)
    .where(inArray(outbound.id, [...new Set(ids)]));
  return Promise.all(rows.map((row) => detailOf(db, row)));
}

/** 交给人的发信结果：失败、结果不明（还没重新发送的）、未发出（规格 1.8，ticket 的对账读它） */
export interface OutboundOutcome {
  readonly outboundId: string;
  readonly ticketId: string;
  readonly status: 'failed' | 'unknown' | 'held_new_inbound' | 'held_unsynced';
  readonly senderId: string | null;
  readonly inboundMessageId: string;
  readonly draftId: string | null;
  readonly approvalId: string | null;
  readonly autoSendId: string | null;
  readonly heldMessageId: string | null;
  readonly bounced: boolean;
  /** 失败的种类（失败时才有）：退信为 bounced，其余取发信记录记下的 failure_cause（迁移 0061 已回填旧记录；万一为空按重试用尽） */
  readonly cause: OutboundFailureCause | null;
  readonly lastError: string | null;
  readonly updatedAt: Date;
}

/**
 * 状态最近一次变化在 (from, to] 之间、已是失败、结果不明（还没重新发送）、未发出的发信记录（规格 1.8「发信记录 · 失败、结果不明、
 * 未发出」的兜底：上层按发信记录对账，补标记与通知；待办 11）。按变化先后，最多 limit 条
 */
export async function listOutboundOutcomes(
  db: DbExecutor,
  window: { readonly from: Date; readonly to: Date; readonly limit: number },
): Promise<OutboundOutcome[]> {
  const rows = await db
    .select()
    .from(outbound)
    .where(
      and(
        inArray(outbound.status, ['failed', 'unknown', 'held_new_inbound', 'held_unsynced']),
        isNull(outbound.resentAsId),
        gt(outbound.updatedAt, window.from),
        lte(outbound.updatedAt, window.to),
      ),
    )
    .orderBy(asc(outbound.updatedAt), asc(outbound.id))
    .limit(window.limit);
  return rows.map((row) => ({
    outboundId: row.id,
    ticketId: row.ticketId,
    status: row.status as OutboundOutcome['status'],
    senderId: row.senderId,
    inboundMessageId: row.inboundMessageId,
    draftId: row.draftId,
    approvalId: row.approvalId,
    autoSendId: row.autoSendId,
    heldMessageId: row.heldMessageId,
    bounced: row.bouncedAt !== null,
    cause:
      row.status !== 'failed'
        ? null
        : row.bouncedAt !== null
          ? 'bounced'
          : (row.failureCause ?? 'exhausted'),
    lastError: row.lastError,
    updatedAt: row.updatedAt,
  }));
}
