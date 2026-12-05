import { and, asc, eq, isNull } from 'drizzle-orm';
import {
  defineScan,
  lockForUpdate,
  settleDueCondition,
  transaction,
  type Logger,
  type Runtime,
  type Tx,
} from '../core';
import { aftersalesCompletedEvent } from './events';
import { aftersales } from './schema';

/*
 * 每分钟的时限扫描 aftersales.time_limits（规格 1.4；合并期待办 04 先接上它的第一件事）：
 * - 设为已完成的 settle（规格 1.3 留痕迹一类）：设为已完成立即生效、settled_at 留空；满 10 秒（5 秒窗口 + 5 秒宽限）没被撤销的，
 *   逐张锁住后条件更新置 settled_at（还是已完成、还没 settle），同一事务里发 aftersales.completed。撤销先提交的已回到进行中，
 *   条件不中，不发（规格 5.3「撤销留痕迹操作 vs settle」）。每轮最多 SETTLE_LIMIT 张，剩下的下一分钟接着来。
 * 比例协商、待升级、补发、等客户反馈的时限与工厂提交的对账随对应的待办加进来。
 */

// 每分钟的扫描（规格 1.4）：同时最多一个排队、一个在跑；失败了下一分钟照常再扫
export const aftersalesTimeLimitsJob = defineScan('aftersales.time_limits', '* * * * *');

/** 每轮最多 settle 多少张（规格 1.4 aftersales.time_limits 每轮上限） */
export const SETTLE_LIMIT = 500;

/** 该 settle 的条件：已完成、还没 settle、完成已过 10 秒 */
function settleDue(now: Date) {
  return and(
    eq(aftersales.status, 'completed'),
    isNull(aftersales.settledAt),
    settleDueCondition(aftersales.completedAt, now),
  );
}

/** 锁住一张，条件更新置 settled_at 并发 aftersales.completed；条件不中（已撤销、已 settle）返回 false */
async function settleCompletion(tx: Tx, aftersalesId: string): Promise<boolean> {
  await lockForUpdate(tx, 'aftersales', aftersales, aftersalesId);
  const [row] = await tx.db
    .update(aftersales)
    .set({ settledAt: tx.now })
    .where(and(eq(aftersales.id, aftersalesId), settleDue(tx.now)))
    .returning({ id: aftersales.id, completedAt: aftersales.completedAt });
  if (!row?.completedAt) return false;
  await tx.publish(aftersalesCompletedEvent, {
    aftersalesId: row.id,
    completedAt: row.completedAt.toISOString(),
  });
  return true;
}

/** 按给定的「当前时间」扫一遍（任务处理器传运行时时钟的当前时间），返回 settle 了的张数 */
export async function scanAftersalesTimeLimits(
  runtime: Runtime,
  now: Date,
  logger: Logger,
): Promise<{ readonly settled: number }> {
  // 事务的「当前时间」（tx.now，settled_at）就是这次扫描的时间
  const at: Runtime = { ...runtime, clock: { now: () => now } };
  const due = await runtime.db
    .select({ id: aftersales.id })
    .from(aftersales)
    .where(settleDue(now))
    .orderBy(asc(aftersales.completedAt), asc(aftersales.id))
    .limit(SETTLE_LIMIT);
  let settled = 0;
  for (const { id } of due) {
    if (await transaction(at, (tx) => settleCompletion(tx, id))) settled += 1;
  }
  if (settled > 0) logger.info({ settled }, '售后时限扫描：设为已完成的 settle');
  return { settled };
}
