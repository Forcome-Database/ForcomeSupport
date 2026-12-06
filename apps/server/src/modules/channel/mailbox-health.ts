import { businessDateTime } from '@forcome/calendar';
import {
  CONNECTION_FAILURE_LIMIT,
  SYNC_DELAY_MS,
  syncConnectionStatus,
  type ConnectionStatus,
  type MailProvider,
  type SyncHealth,
} from '@forcome/contracts';
import { and, eq, isNotNull, isNull, lte, or, sql } from 'drizzle-orm';
import {
  recordAudit,
  systemActor,
  transaction,
  type AppEnv,
  type DbExecutor,
  type Runtime,
  type Tx,
} from '../core';
import { notifyByRule } from '../org';
import { mailboxAuditObject, mailboxConnectionNotices } from './mailbox-copy';
import { liveMailOpen } from './mail-cutover';
import { mailboxSyncedEvent } from './events';
import { flushOutboxJob, sendOutboundJob } from './outbound-jobs';
import { mailboxSync, outbound, storeMailbox } from './schema';

/*
 * 邮箱的同步记录与连接状态（PRD 6.9、E-02、11.4，待办 09；163 企业邮箱同一口径，待办 35、D-28，通知与审计的名称按服务商）：
 * - 每个进线邮箱按 channel.mailbox_sync 的「最近同步成功的时间」与「连续失败的次数」算状态（contracts 的 syncConnectionStatus：
 *   连续 3 次失败为连接异常，从没成功过为未连接，超过 10 分钟没同步成功为同步延迟）；
 * - 连续失败收、发各记（待办 09 验收返工，协调者 2026-12-05）：收信一侧是 watch、续订与同步的外部调用失败（163 企业邮箱为登录、
 *   常驻连接与同步，常驻连接断开后重连成功不算）；发信一侧是发信的登录类失败（SMTP 连不上、登录失败、IP 限制，Gmail 发信 401/403，
 *   见 outbound.ts）。只有发信坏了时（网易后台单独关了 SMTP、限制了发信 IP、SMTP 服务器推错）收信照常成功，共用一个数会被收信清零、
 *   永远到不了连接异常，所以分开记；
 * - 任一边连续第 3 次（另一边还没到）时转为连接异常——给在职的管理员与客服主管发站内通知（连接异常另排钉钉工作通知，org 的
 *   notifyByRule 按 11.4 自动；发信那一边满 3 次的说明写「HH:mm 起发信失败；来信照常收取……」），记审计「连接异常」，
 *   全站横幅随之出现（alerts；异常邮箱全都只是发信坏了时写「发信中断」）；
 * - 收信成功：一次同步把游标之后的消息全部入库（游标过期时是区间补拉全部完成）才算，清零收信一侧、记下时间，另记这次取清单的时刻
 *   （synced_through：那之前到达的信都已入库，按时关闭据此判断邮箱同步到了哪里，待办 33）；发信一侧不清零；
 * - 发信成功（recordMailboxSendSuccess）：发出成功（163 为 SMTP 已接受），渠道卡「测试连接」/「重新检测」或店铺保存后的发信校验
 *   （mailbox-send-check.ts，用的都是已保存的配置）登录成功，清零发信一侧；按行测试连接（K8）测的是还没保存的配置，不改连接状态；
 * - 恢复要两边都好：清零的那一边原来满 3 次、另一边也没满，发「Gmail 已恢复」（163 企业邮箱为「163 企业邮箱已恢复」，写补拉了几封来信，
 *   发信一侧恢复时为 0 封）并记审计「恢复连接」，横幅随之消失；
 * - 待发队列（E-02，发信记录 channel.outbound）的冲刷 channel.flush_outbox：收信同步成功、发信一侧也没满 3 次时，同一事务排一次——
 *   收信坏过的，恢复后第一轮收信同步完成之后才按提交顺序发出；只有发信坏了的，在发信一侧恢复的那一刻排，不等收信。
 * 我们自己的错误（数据库、解析）不算连接失败：游标不前进，超过 10 分钟就显示同步延迟。
 */

/**
 * 已开始监听（查询里要连着 store_mailbox 与 mailbox_sync）：Gmail 邮箱有游标（watch 过），163 企业邮箱有 IMAP 游标（记下过两个文件夹的位置）
 */
export const listening = or(
  and(eq(storeMailbox.provider, 'gmail'), isNotNull(mailboxSync.historyId)),
  and(eq(storeMailbox.provider, 'qiye163'), isNotNull(mailboxSync.imapCursor)),
)!;

/** 连续失败记在哪一边：收信（watch、同步、常驻连接）或发信（发信的登录类失败） */
export type MailboxSide = 'receive' | 'send';

/** 一个进线邮箱的同步记录：consecutiveFailures、failingSince 是收信一侧，send* 是发信一侧 */
export interface MailboxHealth extends SyncHealth {
  readonly address: string;
  readonly provider: MailProvider;
  readonly failingSince: Date | null;
  readonly sendFailures: number;
  readonly sendFailingSince: Date | null;
}

/** 全部进线邮箱的同步记录（按地址排序；还没 watch 过的邮箱为空记录） */
export async function mailboxHealths(db: DbExecutor): Promise<MailboxHealth[]> {
  const rows = await db
    .select({
      address: storeMailbox.address,
      provider: storeMailbox.provider,
      lastSuccessAt: mailboxSync.lastSuccessAt,
      consecutiveFailures: mailboxSync.consecutiveFailures,
      failingSince: mailboxSync.failingSince,
      sendFailures: mailboxSync.sendFailures,
      sendFailingSince: mailboxSync.sendFailingSince,
    })
    .from(storeMailbox)
    .leftJoin(mailboxSync, eq(mailboxSync.address, storeMailbox.address))
    .orderBy(storeMailbox.address);
  return rows.map((row) => ({
    address: row.address,
    provider: row.provider,
    lastSuccessAt: row.lastSuccessAt,
    consecutiveFailures: row.consecutiveFailures ?? 0,
    failingSince: row.failingSince,
    sendFailures: row.sendFailures ?? 0,
    sendFailingSince: row.sendFailingSince,
  }));
}

/**
 * 邮箱的连续失败按哪一边写（渠道卡「10:05 起连续 3 次」、自检）：只有发信一侧满 3 次为 sendOnly，写发信那一串；两边都满取次数多的、
 * 开始得早的；否则写收信一侧
 */
export function mailboxFailure(health: {
  readonly consecutiveFailures: number;
  readonly failingSince: Date | null;
  readonly sendFailures?: number;
  readonly sendFailingSince?: Date | null;
}): { failures: number; failingSince: Date | null; sendOnly: boolean } {
  const send = health.sendFailures ?? 0;
  const sendSince = health.sendFailingSince ?? null;
  const receiveDown = health.consecutiveFailures >= CONNECTION_FAILURE_LIMIT;
  const sendDown = send >= CONNECTION_FAILURE_LIMIT;
  if (sendDown && !receiveDown) return { failures: send, failingSince: sendSince, sendOnly: true };
  if (sendDown && receiveDown) {
    const starts = [health.failingSince, sendSince].filter((at): at is Date => at !== null);
    return {
      failures: Math.max(health.consecutiveFailures, send),
      failingSince:
        starts.length > 0 ? new Date(Math.min(...starts.map((at) => at.getTime()))) : null,
      sendOnly: false,
    };
  }
  return {
    failures: health.consecutiveFailures,
    failingSince: health.failingSince,
    sendOnly: false,
  };
}

/**
 * 一个店铺的来信是否已经全部同步到某个时刻（ticket 按时关闭的前提「没看到全部来信前不关」，待办 33、ADR 0008 修订）：
 * 店铺每个已开始监听（有增量游标）的进线邮箱，最近一次同步成功取清单的时刻（synced_through，那之前到达的信都已入库）都不早于
 * 这个时刻；开始监听之后还没同步成功过的算没同步到。还没开始监听的邮箱（watch 一直失败，例如 Gmail 不让 watch 的别名）不算在内：
 * 它的信要等开始监听之后才收，那时只收之后到达的（上线后新加的邮箱不回放历史邮件），挡住关单也等不来；它的状态由 P18 的连接状态提示。
 * 实时收信还没开（上线切换前，mail-cutover.ts：同步不入库、不记成败）一律算没同步到。
 * 历史回放不看这里（回放按到达时间逐封入库，回放时钟之前的信都已入库）
 */
export async function mailSyncedThrough(
  db: DbExecutor,
  appEnv: AppEnv,
  storeId: string,
  at: Date,
): Promise<boolean> {
  if (!(await liveMailOpen(db, appEnv))) return false;
  const rows = await db
    .select({ syncedThrough: mailboxSync.syncedThrough })
    .from(storeMailbox)
    .innerJoin(mailboxSync, eq(mailboxSync.address, storeMailbox.address))
    .where(and(eq(storeMailbox.storeId, storeId), listening));
  return rows.every((row) => row.syncedThrough !== null && row.syncedThrough >= at);
}

/**
 * 邮箱的连接状态（6.9：Gmail 与 163 企业邮箱都是超过 10 分钟没同步成功为同步延迟）：收、发任一边连续失败满 3 次为连接异常
 */
export function mailboxStatus(
  health: SyncHealth & { readonly sendFailures?: number },
  now: Date,
): ConnectionStatus {
  const failures = Math.max(health.consecutiveFailures, health.sendFailures ?? 0);
  return syncConnectionStatus(
    { lastSuccessAt: health.lastSuccessAt, consecutiveFailures: failures },
    SYNC_DELAY_MS.gmail,
    now,
  );
}

/** 失败的原因（排错用；只留前一段） */
function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.length > 500 ? `${text.slice(0, 500)}…` : text;
}

/**
 * 记一次失败（单独的事务：同步或发信本身已经失败回滚了），记在 side 那一边（默认收信）。这一边连续第 3 次、另一边还没满 3 次时
 * 转为连接异常：通知管理员与客服主管、记审计（另一边已满的，邮箱早已是连接异常，不再通知）。返回这一边连续失败了几次
 */
export async function recordMailboxFailure(
  runtime: Runtime,
  address: string,
  provider: MailProvider,
  error: unknown,
  side: MailboxSide = 'receive',
): Promise<number> {
  return transaction(runtime, async (tx) => {
    const reason = errorText(error);
    const base = { address, createdAt: tx.now, updatedAt: tx.now };
    const [row] =
      side === 'send'
        ? await tx.db
            .insert(mailboxSync)
            .values({ ...base, sendFailures: 1, sendFailingSince: tx.now, sendLastError: reason })
            .onConflictDoUpdate({
              target: mailboxSync.address,
              set: {
                sendFailures: sql`${mailboxSync.sendFailures} + 1`,
                sendFailingSince: sql`coalesce(${mailboxSync.sendFailingSince}, excluded.send_failing_since)`,
                sendLastError: sql`excluded.send_last_error`,
                updatedAt: sql`excluded.updated_at`,
              },
            })
            .returning({
              failures: mailboxSync.sendFailures,
              other: mailboxSync.consecutiveFailures,
              lastSuccessAt: mailboxSync.lastSuccessAt,
              failingSince: mailboxSync.sendFailingSince,
            })
        : await tx.db
            .insert(mailboxSync)
            .values({ ...base, consecutiveFailures: 1, failingSince: tx.now, lastError: reason })
            .onConflictDoUpdate({
              target: mailboxSync.address,
              set: {
                consecutiveFailures: sql`${mailboxSync.consecutiveFailures} + 1`,
                failingSince: sql`coalesce(${mailboxSync.failingSince}, excluded.failing_since)`,
                lastError: sql`excluded.last_error`,
                updatedAt: sql`excluded.updated_at`,
              },
            })
            .returning({
              failures: mailboxSync.consecutiveFailures,
              other: mailboxSync.sendFailures,
              lastSuccessAt: mailboxSync.lastSuccessAt,
              failingSince: mailboxSync.failingSince,
            });
    const failures = row?.failures ?? 1;
    if (failures === CONNECTION_FAILURE_LIMIT && (row?.other ?? 0) < CONNECTION_FAILURE_LIMIT) {
      await disconnected(tx, address, provider, row?.lastSuccessAt ?? null, {
        side,
        failingSince: row?.failingSince ?? tx.now,
      });
    }
    return failures;
  });
}

/** 邮箱现在是不是连接异常（收、发任一边连续失败满 3 次，6.9） */
export async function mailboxDisconnected(db: DbExecutor, address: string): Promise<boolean> {
  const [row] = await db
    .select({ receive: mailboxSync.consecutiveFailures, send: mailboxSync.sendFailures })
    .from(mailboxSync)
    .where(eq(mailboxSync.address, address))
    .limit(1);
  return (
    (row?.receive ?? 0) >= CONNECTION_FAILURE_LIMIT || (row?.send ?? 0) >= CONNECTION_FAILURE_LIMIT
  );
}

/** 审计快照里写哪个渠道：163 企业邮箱写上（补拉写「封来信」）；Gmail 照待办 09 的写法不写 */
const channelOf = (provider: MailProvider) =>
  provider === 'gmail' ? {} : ({ channel: provider } as const);

/**
 * 转为连接异常：通知（11.4 渠道连接异常；只有发信异常时说明写「HH:mm 起发信失败；来信照常收取……」，标题不变，协调者 2026-12-05）
 * 与审计。trigger 是这次满 3 次的那一边与它那一串连续失败的开始
 */
async function disconnected(
  tx: Tx,
  address: string,
  provider: MailProvider,
  lastSuccessAt: Date | null,
  trigger: { side: MailboxSide; failingSince: Date },
): Promise<void> {
  const notices = mailboxConnectionNotices(provider);
  await notifyByRule(
    tx,
    'channel_disconnected',
    {},
    {
      title: notices.disconnected.title,
      body:
        trigger.side === 'send'
          ? notices.disconnected.sendBody(
              address,
              businessDateTime(trigger.failingSince).slice(11, 16),
            )
          : notices.disconnected.body(address),
      object: { ...notices.object },
    },
  );
  const lastSuccess = lastSuccessAt?.toISOString() ?? null;
  await recordAudit(tx, systemActor, {
    action: 'channel.disconnected',
    objectType: 'channel',
    ...mailboxAuditObject(provider, address),
    before: {
      ...channelOf(provider),
      // 第 3 次失败之前的状态：上次成功的时间决定是已连接、同步延迟还是未连接
      status: mailboxStatus(
        { lastSuccessAt, consecutiveFailures: CONNECTION_FAILURE_LIMIT - 1 },
        tx.now,
      ),
      lastSuccessAt: lastSuccess,
      backfilled: null,
      trigger: null,
    },
    after: {
      ...channelOf(provider),
      status: 'error',
      lastSuccessAt: lastSuccess,
      backfilled: null,
      trigger: { kind: 'failures', count: CONNECTION_FAILURE_LIMIT },
    },
  });
}

/** 这次同步入库的来信：几封、到达时间的起止（恢复通知与审计写「补拉 N 封来信」） */
export interface SyncedMail {
  readonly count: number;
  readonly from: Date | null;
  readonly to: Date | null;
}

/**
 * 记一次收信同步成功（与推进游标在同一个事务里）：清零收信一侧、记下时间，另记这次取清单（history.list 或区间补拉的 messages.list）
 * 的时刻 listedAt（synced_through，按时关闭用：入库期间新到的信不在这次的清单里，所以不取入库完的时刻）。发信一侧不清零。
 * 有人在等这个邮箱同步（sync_requested_at 不为空、且不晚于这一轮取清单的时刻）时清掉它、发 channel.mailbox_synced，等这个邮箱
 * 同步的系统发信立即再排（syncedThrough 已过参照时刻的，待办 11）——只有按需同步完成才发，定时与推送的同步没人等就不发（C-3）。
 * 发信一侧没满 3 次时：待发队列有信的排一次冲刷；收信一侧原来满 3 次的，发「Gmail 已恢复」（按服务商）并记审计
 */
export async function recordMailboxSuccess(
  tx: Tx,
  address: string,
  provider: MailProvider,
  synced: SyncedMail,
  listedAt: Date,
): Promise<void> {
  const [before] = await tx.db
    .select({
      failures: mailboxSync.consecutiveFailures,
      sendFailures: mailboxSync.sendFailures,
      lastSuccessAt: mailboxSync.lastSuccessAt,
      syncRequestedAt: mailboxSync.syncRequestedAt,
    })
    .from(mailboxSync)
    .where(eq(mailboxSync.address, address))
    .for('update');
  const awaited =
    before?.syncRequestedAt != null && before.syncRequestedAt.getTime() <= listedAt.getTime();
  await tx.db
    .update(mailboxSync)
    .set({
      lastSuccessAt: tx.now,
      syncedThrough: listedAt,
      consecutiveFailures: 0,
      failingSince: null,
      lastError: null,
      ...(awaited ? { syncRequestedAt: null } : {}),
      updatedAt: tx.now,
    })
    .where(eq(mailboxSync.address, address));
  if (awaited) await mailboxSynced(tx, address, listedAt);
  // 发信一侧还是连接异常：邮箱没恢复，待发的继续等（发信一侧恢复时再冲刷）
  if ((before?.sendFailures ?? 0) >= CONNECTION_FAILURE_LIMIT) return;
  await flushHeld(tx, address);
  if (!before || before.failures < CONNECTION_FAILURE_LIMIT) return;
  await recovered(tx, address, provider, {
    lastSuccessAt: before.lastSuccessAt,
    lastSuccessAfter: tx.now,
    failures: before.failures,
    synced,
  });
}

/**
 * 记一次发信一侧成功（发出成功、163 SMTP 已接受，渠道卡「测试连接」/「重新检测」或店铺保存后的发信校验通过）：清零发信一侧。
 * 发信一侧原来满 3 次、收信一侧没满的，邮箱这时恢复：待发队列有信的立即排冲刷（不等收信），发「已恢复」（补拉 0 封）并记审计。
 * 发信一侧本来就是 0 的不做事
 */
export async function recordMailboxSendSuccess(
  tx: Tx,
  address: string,
  provider: MailProvider,
): Promise<void> {
  const [before] = await tx.db
    .select({
      failures: mailboxSync.consecutiveFailures,
      sendFailures: mailboxSync.sendFailures,
      lastSuccessAt: mailboxSync.lastSuccessAt,
    })
    .from(mailboxSync)
    .where(eq(mailboxSync.address, address))
    .for('update');
  if (!before || before.sendFailures === 0) return;
  await tx.db
    .update(mailboxSync)
    .set({ sendFailures: 0, sendFailingSince: null, sendLastError: null, updatedAt: tx.now })
    .where(eq(mailboxSync.address, address));
  if (before.sendFailures < CONNECTION_FAILURE_LIMIT) return;
  if (before.failures >= CONNECTION_FAILURE_LIMIT) return;
  await flushHeld(tx, address);
  await recovered(tx, address, provider, {
    lastSuccessAt: before.lastSuccessAt,
    lastSuccessAfter: before.lastSuccessAt,
    failures: before.sendFailures,
    synced: { count: 0, from: null, to: null },
  });
}

/**
 * 按需同步完成（规格 3.5，C-3；待办 11）：发 channel.mailbox_synced（ai、approval 的到点核对加速）；这个邮箱里等同步顺延着的系统发信
 * （排队、有下次尝试时刻、参照时刻不晚于新水位）把下次尝试提到此刻并立即再排——事件只加速，顺延 1 分钟的重试是保证
 */
async function mailboxSynced(tx: Tx, address: string, syncedThrough: Date): Promise<void> {
  await tx.publish(mailboxSyncedEvent, {
    mailbox: address,
    syncedThrough: syncedThrough.toISOString(),
  });
  const due = await tx.db
    .update(outbound)
    .set({ nextAttemptAt: tx.now, updatedAt: tx.now })
    .where(
      and(
        eq(outbound.mailbox, address),
        eq(outbound.status, 'queued'),
        isNotNull(outbound.nextAttemptAt),
        isNotNull(outbound.syncRefAt),
        lte(outbound.syncRefAt, syncedThrough),
      ),
    )
    .returning({ id: outbound.id });
  for (const { id } of due) await tx.enqueue(sendOutboundJob, { outboundId: id });
}

/** 这个邮箱的待发队列（E-02）里有信的，排一次冲刷 */
async function flushHeld(tx: Tx, address: string): Promise<void> {
  const [held] = await tx.db
    .select({ id: outbound.id })
    .from(outbound)
    .where(
      and(
        eq(outbound.mailbox, address),
        eq(outbound.status, 'queued'),
        isNull(outbound.nextAttemptAt),
      ),
    )
    .limit(1);
  if (held) await tx.enqueue(flushOutboxJob, { mailbox: address });
}

/** 邮箱恢复：发「已恢复」通知（按服务商，写补拉了几封来信）并记审计「恢复连接」 */
async function recovered(
  tx: Tx,
  address: string,
  provider: MailProvider,
  before: {
    /** 恢复前、后的最近一次收信成功（收信一侧恢复时后者为此刻；发信一侧恢复时不变） */
    lastSuccessAt: Date | null;
    lastSuccessAfter: Date | null;
    /** 恢复的那一边恢复前连续失败了几次 */
    failures: number;
    synced: SyncedMail;
  },
): Promise<void> {
  const { synced } = before;
  const notices = mailboxConnectionNotices(provider);
  await notifyByRule(
    tx,
    'channel_recovered',
    {},
    {
      title: notices.recovered.title,
      body: notices.recovered.body(address, synced.count),
      object: { ...notices.object },
    },
  );
  await recordAudit(tx, systemActor, {
    action: 'channel.recovered',
    objectType: 'channel',
    ...mailboxAuditObject(provider, address),
    before: {
      ...channelOf(provider),
      status: 'error',
      lastSuccessAt: before.lastSuccessAt?.toISOString() ?? null,
      backfilled: null,
      trigger: { kind: 'failures', count: before.failures },
    },
    after: {
      ...channelOf(provider),
      status: 'connected',
      lastSuccessAt: before.lastSuccessAfter?.toISOString() ?? null,
      backfilled:
        synced.count > 0 && synced.from && synced.to
          ? { count: synced.count, from: synced.from.toISOString(), to: synced.to.toISOString() }
          : null,
      trigger: { kind: 'retry_succeeded', attempt: before.failures + 1 },
    },
  });
}
