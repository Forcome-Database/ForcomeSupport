import { addWorkingDays } from '@forcome/calendar';
import { AWAITING_EXTERNAL_REMIND_WORKING_DAYS, awaitingExternalNotice } from '@forcome/contracts';
import { and, asc, eq, isNotNull, isNull, lte } from 'drizzle-orm';
import { lockForUpdate, transaction, workCalendarAt, type Runtime, type Tx } from '../core';
import { notifyByRule } from '../org';
import { customer, ticket } from './schema';

/*
 * 等外部的跟进提醒（PRD R-SL-09、AC-TK-33；合并期规格 1.4 ticket.time_limits、1.8「工单 · 等外部」；合并期待办 14）：
 * 工单从进入等外部起，每满 3 个工作日（按工作日历，R-CL）站内提醒一次负责人，没有负责人时提醒客服主管（11.4 awaiting_external_due，
 * 只发站内），直到离开等外部；不自动关闭（D-27）。等外部正常由客户来信、人工操作推进，没人推进时这个扫描就是兜底：把工单交给人。
 * - 下一次提醒时刻记在工单上（waiting_remind_at）：迁入等外部时留空，这里按进入时刻与那一刻生效的工作日历补算（规格 1.5：算出的
 *   时刻落在对象上，改了工作时间不重算）；
 * - 到点（≤ 扫描时刻）就提醒，并按「满 3 个工作日」往后推到扫描时刻之后——扫描停了很久再恢复时只补一次提醒，不连发；
 * - 一张工单一个事务，锁住后再核一次状态与时刻（并发的来信可能刚把它带离等外部）。提醒时刻只是记账，不改工单版本。
 */

/** 每轮最多处理多少张（同 settle 的上限，规格 1.4 ticket.time_limits 500） */
const REMIND_LIMIT = 500;

/** from 之后再满 3 个工作日（按 from 那一刻生效的工作日历） */
async function nextRemindAt(tx: Tx, from: Date): Promise<Date> {
  const calendar = await workCalendarAt(tx.db, from);
  return addWorkingDays(from, AWAITING_EXTERNAL_REMIND_WORKING_DAYS, calendar);
}

/** 补算还没有提醒时刻的等外部工单；返回补了几张 */
async function scheduleMissing(runtime: Runtime): Promise<number> {
  const rows = await runtime.db
    .select({ id: ticket.id })
    .from(ticket)
    .where(
      and(
        eq(ticket.status, 'awaiting_external'),
        isNull(ticket.waitingRemindAt),
        isNotNull(ticket.waitingSince),
      ),
    )
    .limit(REMIND_LIMIT);
  let scheduled = 0;
  for (const { id } of rows) {
    const done = await transaction(runtime, async (tx) => {
      const [row] = await lockForUpdate(tx, 'ticket', ticket, id);
      if (!row || row.status !== 'awaiting_external' || row.waitingRemindAt || !row.waitingSince) {
        return false;
      }
      await tx.db
        .update(ticket)
        .set({ waitingRemindAt: await nextRemindAt(tx, row.waitingSince) })
        .where(eq(ticket.id, id));
      return true;
    });
    if (done) scheduled += 1;
  }
  return scheduled;
}

/** 提醒一张到点的等外部工单（已锁住后再核）；返回提醒了没有 */
async function remindOne(tx: Tx, id: string, now: Date): Promise<boolean> {
  const [row] = await lockForUpdate(tx, 'ticket', ticket, id);
  if (
    !row ||
    row.status !== 'awaiting_external' ||
    !row.waitingOn ||
    !row.waitingSince ||
    !row.waitingRemindAt ||
    row.waitingRemindAt > now
  ) {
    return false;
  }
  let next = row.waitingRemindAt;
  while (next <= now) next = await nextRemindAt(tx, next);
  await tx.db.update(ticket).set({ waitingRemindAt: next }).where(eq(ticket.id, id));
  const [who] = await tx.db
    .select({ name: customer.name })
    .from(customer)
    .where(eq(customer.id, row.customerId))
    .limit(1);
  await notifyByRule(
    tx,
    'awaiting_external_due',
    { storeId: row.storeId, people: { ticket_owner: row.ownerId ? [row.ownerId] : [] } },
    {
      title: awaitingExternalNotice.title,
      body: awaitingExternalNotice.body(who?.name ?? '客户', row.waitingOn, row.waitingSince, now),
      object: { type: 'ticket', id: row.number, label: row.number },
    },
  );
  return true;
}

/** ticket.time_limits 的一步：补算提醒时刻、提醒到点的等外部工单；返回提醒了几张 */
export async function remindAwaitingExternal(runtime: Runtime, now: Date): Promise<number> {
  const at: Runtime = { ...runtime, clock: { now: () => now } };
  await scheduleMissing(at);
  const due = await runtime.db
    .select({ id: ticket.id })
    .from(ticket)
    .where(and(eq(ticket.status, 'awaiting_external'), lte(ticket.waitingRemindAt, now)))
    .orderBy(asc(ticket.waitingRemindAt))
    .limit(REMIND_LIMIT);
  let reminded = 0;
  for (const { id } of due) {
    if (await transaction(at, (tx) => remindOne(tx, id, now))) reminded += 1;
  }
  return reminded;
}
