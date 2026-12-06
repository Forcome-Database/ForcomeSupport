import { CONNECTION_FAILURE_LIMIT } from '@forcome/contracts';
import { and, asc, eq, gt, inArray, isNotNull, isNull, lt, lte, or, sql } from 'drizzle-orm';
import {
  claimEach,
  claimRow,
  defineScan,
  staleCondition,
  toMilliseconds,
  type Duration,
  type Logger,
  type Runtime,
  type StaleAfter,
} from '../core';
import { staleAcceptedAttempts } from '../integration';
import { flushOutboxJob, sendOutboundJob } from './outbound-jobs';
import { mailboxSync, outbound } from './schema';

/*
 * 发信看门狗 channel.outbound_watchdog（规格 1.4、1.8「发信记录 · 排队 / 发送中 / 待发队列」「意图记录 · submitting / accepted」，
 * 5.3「发信任务死了」，N-S9、S-7、N-S11；待办 11）：每分钟，发信记录的兜底。判死只看发信记录自己（claim.ts 的同一条规则），
 * 抢占是条件更新、同一事务重排任务（claimEach）；执行任务开头照样先核状态、先对账，偶尔多排一条无害：
 * ① 排队过了下次尝试时刻 1 分钟（E-04 的重试、等邮箱同步的顺延、立即重试）、发送中最近一次活动超过 10 分钟（有下次时刻的——等补写、
 *   等查「已发送」——过了它 1 分钟）→ 重排 channel.send_outbound。任务看到 submitting 的意图记录（进程在调用中途死了）先查「已发送」：
 *   查到记已发送，查不到记结果不明交人，不补写 APPEND（N-S11）；
 * ② accepted（163 SMTP 已接受、没补写「已发送」）的意图记录最近一次活动超过 5 分钟 → 重排它的发信记录，任务补写 APPEND、记已发送；
 * ③ 待发队列（E-02）：邮箱已恢复（收、发两边都没满 3 次）、恢复后第一轮收信同步已完成（最近一次收信成功晚于这封进队列）而还有信，
 *   进队列已过 1 分钟（恢复时同一事务排的冲刷没跑成）→ 排 channel.flush_outbox。
 * 每类一轮最多 200 条（1.4）。阈值是起点数值，真实环境校准见待办 11。
 */

export const outboundWatchdogJob = defineScan('channel.outbound_watchdog', '* * * * *');

/** 一轮每类最多处理几条（规格 1.4） */
const BATCH = 200;

/** ① 发信记录判死（规格 1.8）：排队过了下次尝试时刻 1 分钟，发送中最近一次活动超过 10 分钟 */
export const OUTBOUND_STALE: StaleAfter = {
  pastNextAttempt: { minutes: 1 },
  sinceLastActivity: { minutes: 10 },
};

/** ② accepted 没补写 APPEND：意图记录最近一次活动超过 5 分钟（规格 1.8） */
export const ACCEPTED_STALE: Duration = { minutes: 5 };

/** ③ 待发队列：进队列（或上次被看门狗排冲刷）之后多久仍有信才排（恢复时同一事务排的冲刷先跑） */
const OUTBOX_STALE: Duration = { minutes: 1 };

export interface OutboundWatchdogReport {
  /** ① 重排的排队与发送中 */
  readonly stale: number;
  /** ② 重排补写的 accepted */
  readonly accepted: number;
  /** ③ 排了冲刷的邮箱 */
  readonly outboxes: number;
}

/** 看门狗一轮（见文件头）：now 为扫描时刻 */
export async function watchOutbounds(
  runtime: Runtime,
  now: Date,
  logger: Logger,
): Promise<OutboundWatchdogReport> {
  // ① 排队（有下次尝试时刻的；待发队列归 ③）与发送中
  const stale = await runtime.db
    .select({
      id: outbound.id,
      status: outbound.status,
      nextAttemptAt: outbound.nextAttemptAt,
      updatedAt: outbound.updatedAt,
    })
    .from(outbound)
    .where(
      and(
        or(
          and(eq(outbound.status, 'queued'), isNotNull(outbound.nextAttemptAt)),
          eq(outbound.status, 'sending'),
        ),
        staleCondition(
          { nextAttemptAt: outbound.nextAttemptAt, lastActivityAt: outbound.updatedAt },
          OUTBOUND_STALE,
          now,
        ),
      ),
    )
    .orderBy(asc(outbound.updatedAt))
    .limit(BATCH);
  const first = await claimEach(
    runtime,
    stale,
    (tx, row) =>
      // 抢到：活动时刻记为此刻（有下次时刻的提到此刻），下一轮不再重复抢
      claimRow(tx, outbound, row, {
        nextAttemptAt: row.nextAttemptAt ? tx.now : null,
        updatedAt: tx.now,
      }),
    (tx, row) => tx.enqueue(sendOutboundJob, { outboundId: row.id }),
  );

  // ② accepted 没补写：抢它的发信记录（还在发送中的），重排
  const accepted = await staleAcceptedAttempts(runtime.db, 'outbound', ACCEPTED_STALE, now, BATCH);
  const pending =
    accepted.length === 0
      ? []
      : await runtime.db
          .select({
            id: outbound.id,
            status: outbound.status,
            nextAttemptAt: outbound.nextAttemptAt,
            updatedAt: outbound.updatedAt,
          })
          .from(outbound)
          .where(
            and(
              inArray(
                outbound.id,
                accepted.map((a) => a.subjectId),
              ),
              eq(outbound.status, 'sending'),
              // ① 这一轮刚抢过的不再抢
              lt(outbound.updatedAt, now),
            ),
          );
  const second = await claimEach(
    runtime,
    pending,
    (tx, row) =>
      claimRow(tx, outbound, row, {
        nextAttemptAt: row.nextAttemptAt ? tx.now : null,
        updatedAt: tx.now,
      }),
    (tx, row) => tx.enqueue(sendOutboundJob, { outboundId: row.id }),
  );

  // ③ 待发队列：邮箱已恢复、恢复后第一轮收信同步已完成仍有信的邮箱
  const outboxCutoff = new Date(now.getTime() - toMilliseconds(OUTBOX_STALE));
  const mailboxes = await runtime.db
    .selectDistinct({ mailbox: outbound.mailbox })
    .from(outbound)
    .innerJoin(mailboxSync, eq(mailboxSync.address, outbound.mailbox))
    .where(
      and(
        eq(outbound.status, 'queued'),
        isNull(outbound.nextAttemptAt),
        lte(outbound.updatedAt, outboxCutoff),
        lt(mailboxSync.consecutiveFailures, CONNECTION_FAILURE_LIMIT),
        lt(mailboxSync.sendFailures, CONNECTION_FAILURE_LIMIT),
        isNotNull(mailboxSync.lastSuccessAt),
        gt(mailboxSync.lastSuccessAt, outbound.updatedAt),
      ),
    )
    .orderBy(asc(outbound.mailbox))
    .limit(BATCH);
  const third = await claimEach(
    runtime,
    mailboxes,
    async (tx, { mailbox }) => {
      // 抢占：这个邮箱待发队列里够了时限的信，活动时刻记为此刻（下一轮不再重复排，冲刷没跑成的 1 分钟后再排）
      const claimed = await tx.db
        .update(outbound)
        .set({ updatedAt: tx.now })
        .where(
          and(
            eq(outbound.mailbox, mailbox),
            eq(outbound.status, 'queued'),
            isNull(outbound.nextAttemptAt),
            lte(outbound.updatedAt, outboxCutoff),
          ),
        )
        .returning({ claimed: sql<number>`1` });
      return claimed.length > 0;
    },
    (tx, { mailbox }) => tx.enqueue(flushOutboxJob, { mailbox }),
  );

  const report = {
    stale: first.claimed,
    accepted: second.claimed,
    outboxes: third.claimed,
  };
  if (report.stale + report.accepted + report.outboxes > 0) {
    logger.warn(report, '发信看门狗：接住了停住的发信');
  }
  return report;
}
