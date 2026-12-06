import { setTimeout as sleep } from 'node:timers/promises';
import { and, eq, isNull } from 'drizzle-orm';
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
import { gmailSyncJob } from './gmail-sync';
import { imapSyncJob } from './imap-sync';
import { liveMailOpen } from './mail-cutover';
import { listening } from './mailbox-health';
import { mailboxSync, storeMailbox } from './schema';

/*
 * 发出前复核（规格 3.5「发出前再核对」、5.3「发出前复核」，S-16、N-M2、C-3、M-2；待办 11）。只有一个入口：发信任务每次真正
 * 发出前（channel.send_outbound 与 channel.flush_outbox 共用 outbound.ts 的 begin）都过这一道，手动发送、草稿发送、
 * 自动发送、绑定回复都经它，不按来源各写一份：
 * - 新来信（所有发信）：这封回复提交（发信记录建立）之后有没有客户来信归入本工单——按归入本工单的时刻（ticket_message.attached_at）
 *   比，与「回复覆盖哪几封」同一口径（ticket 的 endTimersForSentReply 结束 attached_at ≤ 提交时刻的来信；M-2）。端口 OutboundGate
 *   由 ticket 实现、组装根注入（同 org 的 MemberHandover）：channel 不依赖 ticket。实现在调用方的事务里先锁工单行（加锁顺序 工单在前），
 *   与来信归并（锁同一张工单）串行：来信先提交就拦下，复核先提交就照常发出、新来信照常进流水线（5.3 竞争表）；
 * - 邮箱已同步到参照时刻（只对系统替人发的：sync_ref_at 不为空）：mailSeenBefore(邮箱, 参照时刻)；没到就 requestMailboxSync 排一次
 *   增量同步、顺延 1 分钟（不耗重试次数）；从发信记录建立起满 15 分钟仍没到 → held_unsynced；
 * - 坐席手动发送（sync_ref_at 为空，含绑定回复的「照常发送」）不等邮箱同步：发信任务开头先 requestMailboxSync 一次、每 0.5 秒读一次
 *   水位、过了提交时刻即止，最多等 5 秒，同步失败或超时都不阻塞（waitForMailboxSync，在 begin 的事务之外）。
 * 按需同步（requestMailboxSync）：就是收信的 channel.gmail_sync / channel.imap_sync（stately、singletonKey = 邮箱），同一邮箱的并发请求由
 * pg-boss 合并成一条；同时在同步记录的 sync_requested_at 为空时写入此刻。同步成功、它不晚于这一轮取清单的时刻时清掉并发
 * channel.mailbox_synced（mailbox-health.ts 的 recordMailboxSuccess），等这个邮箱的系统发信立即再试。
 */

/** 提交之后归入本工单、仍未回复的第一封客户来信 */
export interface NewInbound {
  /** channel.message 的 id */
  readonly messageId: string;
  readonly attachedAt: Date;
}

/**
 * 发出前复核新来信的端口（规格 3.5：channel 定义，ticket 实现、组装根注入）：在调用方的事务里按加锁顺序锁住工单行，返回 since
 * （这封回复的提交时刻）之后归入本工单、仍未回复（没有首次回复、没标无需回复）的第一封客户来信；没有为 null
 */
export interface OutboundGate {
  newInboundSince(tx: Tx, ticketId: string, since: Date): Promise<NewInbound | null>;
}

/** 系统替人发的回复等邮箱同步：每次顺延多久（不耗重试次数） */
export const UNSYNCED_DEFER: Duration = { minutes: 1 };
/** 从发信记录建立起最多等多久（满了 held_unsynced） */
export const UNSYNCED_LIMIT: Duration = { minutes: 15 };

/** 坐席手动发送开头等邮箱同步的节奏（规格 3.5，第五轮 C-3；起点数值，真实环境校准见待办 11）：测试换成不等 */
export interface ManualSyncWait {
  /** 最多等多久（毫秒） */
  readonly maxMs: number;
  /** 多久读一次水位（毫秒） */
  readonly pollMs: number;
  /** 等一会儿 */
  readonly sleep: (ms: number) => Promise<void>;
}

export const MANUAL_SYNC_WAIT: ManualSyncWait = {
  maxMs: 5_000,
  pollMs: 500,
  sleep: (ms) => sleep(ms),
};

/**
 * 一个进线邮箱的来信是否已全部同步到某个时刻（规格 3.5 mailSeenBefore，从 index.ts 导出给 ai、approval 的到点核对）：
 * 最近一次同步成功取清单的时刻（synced_through）不早于它。与店铺级的 mailSyncedThrough（按时关闭，ADR 0008 待办 33）同一口径：
 * 实时收信还没开（上线切换前）一律算没同步到；还没开始监听的邮箱（或已不在任何店铺里）不算在内——挡住也等不来，按已同步算
 */
export async function mailSeenBefore(
  db: DbExecutor,
  appEnv: AppEnv,
  mailbox: string,
  at: Date,
): Promise<boolean> {
  if (!(await liveMailOpen(db, appEnv))) return false;
  const [row] = await db
    .select({ syncedThrough: mailboxSync.syncedThrough })
    .from(storeMailbox)
    .innerJoin(mailboxSync, eq(mailboxSync.address, storeMailbox.address))
    .where(and(eq(storeMailbox.address, mailbox.toLowerCase()), listening))
    .limit(1);
  if (!row) return true;
  return row.syncedThrough !== null && row.syncedThrough >= at;
}

/**
 * 排一次这个邮箱的增量同步（规格 3.5 requestMailboxSync，在调用方的事务里）：Gmail 排 channel.gmail_sync、163 企业邮箱排
 * channel.imap_sync，singletonKey = 邮箱（stately：已排着的就并进去，不另建）；同步记录的 sync_requested_at 为空时写入此刻。
 * 邮箱已不在任何店铺里的不排，返回 false
 */
export async function requestMailboxSync(tx: Tx, mailbox: string): Promise<boolean> {
  const address = mailbox.toLowerCase();
  const [box] = await tx.db
    .select({ provider: storeMailbox.provider })
    .from(storeMailbox)
    .where(eq(storeMailbox.address, address))
    .limit(1);
  if (!box) return false;
  if (box.provider === 'gmail') {
    await tx.enqueue(gmailSyncJob, { mailbox: address }, { singletonKey: address });
  } else {
    await tx.enqueue(imapSyncJob, { mailbox: address }, { singletonKey: address });
  }
  // 还没有同步记录的（从没开始监听）不建：同步任务那边也同步不了，没人能清掉它
  await tx.db
    .update(mailboxSync)
    .set({ syncRequestedAt: tx.now, updatedAt: tx.now })
    .where(and(eq(mailboxSync.address, address), isNull(mailboxSync.syncRequestedAt)));
  return true;
}

/** 手动发送开头等同步的结果：同步过了提交时刻、等满没等到、没等（实时收信没开） */
export type ManualSyncResult = 'synced' | 'timeout' | 'skipped';

/**
 * 坐席手动发送开头等邮箱同步（见文件头；在发信任务里、begin 的事务之外）：已过了提交时刻的不排同步；否则排一次，每 pollMs 读一次水位，
 * 过了即止，最多等 maxMs。结果只记日志，不管怎样都接着复核新来信、发出（不阻塞）
 */
export async function waitForMailboxSync(
  deps: { readonly runtime: Runtime; readonly logger: Logger; readonly appEnv: AppEnv },
  wait: ManualSyncWait,
  mailbox: string,
  submittedAt: Date,
): Promise<ManualSyncResult> {
  const { runtime } = deps;
  if (!(await liveMailOpen(runtime.db, deps.appEnv))) return 'skipped';
  if (await mailSeenBefore(runtime.db, deps.appEnv, mailbox, submittedAt)) return 'synced';
  await transaction(runtime, (tx) => requestMailboxSync(tx, mailbox));
  for (let waited = 0; waited < wait.maxMs; waited += wait.pollMs) {
    await wait.sleep(wait.pollMs);
    if (await mailSeenBefore(runtime.db, deps.appEnv, mailbox, submittedAt)) return 'synced';
  }
  deps.logger.info(
    { mailbox, waitedMs: wait.maxMs },
    '手动发送：邮箱没在等待时限内同步过提交时刻，照常核对新来信后发出',
  );
  return 'timeout';
}

/** 系统替人发的回复从建立起是否已等满上限（15 分钟）：满了不再顺延，held_unsynced */
export function unsyncedExpired(row: { readonly createdAt: Date }, now: Date): boolean {
  return now.getTime() - row.createdAt.getTime() >= toMilliseconds(UNSYNCED_LIMIT);
}

/**
 * 系统替人发的回复（sync_ref_at 不为空）的邮箱同步核对（见文件头）：同步到参照时刻为 pass；没到、还没等满 15 分钟的同一事务排一次
 * 增量同步、返回 defer（调用方顺延 1 分钟）；等满了为 expired。手动发送（sync_ref_at 为空）一律 pass
 */
export async function syncVerdict(
  tx: Tx,
  appEnv: AppEnv,
  row: { readonly mailbox: string; readonly createdAt: Date; readonly syncRefAt: Date | null },
): Promise<'pass' | 'defer' | 'expired'> {
  if (row.syncRefAt === null) return 'pass';
  if (await mailSeenBefore(tx.db, appEnv, row.mailbox, row.syncRefAt)) return 'pass';
  if (unsyncedExpired(row, tx.now)) return 'expired';
  await requestMailboxSync(tx, row.mailbox);
  return 'defer';
}
