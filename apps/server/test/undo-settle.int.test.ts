import {
  amazonDomains,
  emptyRegistrationInput,
  ledgerItemSchema,
  noReplyMessages,
  ticketDetailSchema,
  ticketListSchema,
  type LedgerItem,
  type RegistrationInput,
  type TicketDetail,
  type TicketMessage,
} from '@forcome/contracts';
import { getDemoFixture } from '@forcome/fixtures';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createJobHandlers, eventRegistry } from '../src/jobs';
import {
  aftersalesCompletedEvent,
  aftersalesTimeLimitsJob,
  scanAftersalesTimeLimits,
} from '../src/modules/aftersales';
import {
  createEventRegistry,
  handleJob,
  silentLogger,
  subscribe,
  systemActor,
  transaction,
  UndoConflictError,
  type Actor,
  type JobDefinition,
} from '../src/modules/core';
import { gmailClient, type FakeGmail, type FakeMailInput } from '../src/modules/integration';
import {
  applyTransition,
  publishStatusChanged,
  ticketNoReplyMarkedEvent,
  ticketStatusChangedEvent,
  ticketTimeLimitsJob,
} from '../src/modules/ticket';
import { settleUndoable } from '../src/modules/ticket/time-limits';
import type { ApiClient } from './api-client';
import { startTestHarness, type TestHarness } from './harness';
import { handOffAsUnknownIntent } from './pipeline-handoff';
import { interleave } from './tx-barrier';

/*
 * 留痕迹操作的 settle 与撤销（规格 1.3 留痕迹一类、5.3「撤销留痕迹操作 vs settle」「撤销与之后的迁移」、1.8「留痕迹操作 · 已生效未
 * settle」；合并期待办 04）：
 * - 标记无需回复、标记解决、设为已完成立即生效，对外的事件（ticket.no_reply_marked、ticket.status_changed、aftersales.completed）
 *   等生效满 10 秒由各模块的 time_limits settle 时才发，撤销了整组不发；
 * - 撤销与 settle 交错（两事务屏障）：谁先提交谁算数，撤销输了返回 409；
 * - 补偿迁移从操作的目标状态出发（C-1）：工单之后又迁移过的撤销返回 409，不覆盖之后的迁移；
 * - deferPublish 与 publishStatusChanged（撤回审批单的写法，机制测试）。
 * 发出的事件用测试自己的订阅（testobs.*）收下来核对；其余订阅、任务处理器同生产。
 */

const fixture = getDemoFixture();
const AUTO = fixture.stores.find((s) => s.name === 'Forcome Auto')!;
const COM = fixture.stores.find((s) => s.name === 'forcome.com')!;
const WANG = fixture.members.find((m) => m.key === 'wanglei')!;
const liTing = fixture.members.find((m) => m.name === '李婷')!;
/** 坐席李婷：标记解决、关闭等还没有接口的操作直接经迁移表的写入口做 */
const LI_TING: Actor = {
  kind: 'member',
  memberId: liTing.id,
  name: liTing.name,
  roles: ['agent'],
  ip: null,
  source: 'intranet',
};
const RELAY_US = amazonDomains.US.relay;
const slug = (buyer: string) => buyer.toLowerCase().replace(/\W+/g, '.');
const at = (iso: string, plusMs = 0) => new Date(new Date(iso).getTime() + plusMs);

const onStatusChanged = subscribe(ticketStatusChangedEvent, 'testobs');
const onNoReplyMarked = subscribe(ticketNoReplyMarkedEvent, 'testobs');
const onCompleted = subscribe(aftersalesCompletedEvent, 'testobs');

/** 收到的事件：队列名与载荷（不含信封） */
const received: { queue: string; payload: Record<string, unknown> }[] = [];

function recorder<T extends object>(job: JobDefinition<T>) {
  return handleJob(job, (payload) => {
    const { _event: _envelope, ...rest } = payload as Record<string, unknown>;
    received.push({ queue: job.name, payload: rest });
    return Promise.resolve();
  });
}

let t: TestHarness;
let gmail: FakeGmail;
let agent: ApiClient;
let supervisor: ApiClient;

beforeAll(async () => {
  t = await startTestHarness({
    now: '2026-09-10T09:00:00+08:00',
    events: createEventRegistry([
      ...eventRegistry.subscriptions,
      onStatusChanged,
      onNoReplyMarked,
      onCompleted,
    ]),
    jobHandlers: (deps) => [
      ...createJobHandlers(deps),
      recorder(onStatusChanged),
      recorder(onNoReplyMarked),
      recorder(onCompleted),
    ],
  });
  await t.loadFixtures();
  await t.useGmailForFixtureMailboxes();
  gmail = t.clients.fake(gmailClient);
  // 标记无需回复、标记解决都从转人工出发（不从待审草稿）：来信由流水线按无法识别意图转人工
  handOffAsUnknownIntent(t);
  await t.runJobs();
  agent = await t.loginAs('坐席');
  supervisor = await t.loginAs('客服主管');
});

afterAll(async () => {
  await t.close();
});

beforeEach(() => {
  received.length = 0;
});

/** 发到某张工单 / 某张售后单上的事件（队列短名 + 载荷；各订阅队列处理的先后不定，按字面排序） */
function eventsOf(objectId: string): string[] {
  return received
    .filter((e) => e.payload.ticketId === objectId || e.payload.aftersalesId === objectId)
    .map((e) => {
      const p = e.payload;
      if (e.queue === onStatusChanged.name)
        return `status_changed ${String(p.event)} ${String(p.from)} → ${String(p.to)}`;
      if (e.queue === onNoReplyMarked.name) return `no_reply_marked ${String(p.messageId)}`;
      return `completed ${String(p.completedAt)}`;
    })
    .sort();
}

function letter(buyer: string, n: number, sentAt: string): FakeMailInput {
  return {
    to: AUTO.mailbox,
    from: { name: buyer, address: `${slug(buyer)}@${RELAY_US}` },
    subject: 'Question about my order',
    text: `Hello from ${buyer} (${n})`,
    at: sentAt,
    messageId: `<${slug(buyer)}-${n}@buyer.example>`,
  };
}

async function detailOf(number: string): Promise<TicketDetail> {
  const res = await agent.get(`/api/tickets/${number}`);
  expect(res.status, await res.clone().text()).toBe(200);
  return ticketDetailSchema.parse(await res.json());
}

/** 一张转人工工单（流水线按无法识别意图转的），带 count 封未回复来信（每封隔 10 秒）；时钟停在第一封之后一分钟 */
async function handoffTicket(buyer: string, firstAt: string, count = 1): Promise<TicketDetail> {
  for (let n = 1; n <= count; n += 1) {
    gmail.deliver(letter(buyer, n, at(firstAt, (n - 1) * 10_000).toISOString()));
  }
  t.clock.set(at(firstAt, 60_000).toISOString());
  await t.runJobs();
  const res = await agent.get('/api/tickets');
  const [item] = ticketListSchema
    .parse(await res.json())
    .tickets.filter((x) => x.customer.name === buyer);
  const detail = await detailOf(item!.number);
  expect(detail.ticket.status).toBe('handoff');
  received.length = 0;
  return detail;
}

const inbound = (detail: TicketDetail) => detail.messages.filter((m) => m.direction === 'inbound');

function mark(number: string, message: TicketMessage) {
  return agent.post(`/api/tickets/${number}/messages/${message.id}/no-reply`, {});
}

function undo(number: string, message: TicketMessage) {
  return agent.post(`/api/tickets/${number}/messages/${message.id}/undo-no-reply`, {});
}

async function ok(res: Response): Promise<TicketDetail> {
  expect(res.status, await res.clone().text()).toBe(200);
  return ticketDetailSchema.parse(await res.json());
}

/** 把此刻之前到期的 settle 先做掉（示例数据与前面用例留下的），屏障测试里第一个 settle 事务就是本用例的对象 */
async function settleEarlier(now: string): Promise<void> {
  await settleUndoable(t.runtime, at(now));
  await scanAftersalesTimeLimits(t.runtime, at(now), silentLogger);
  await t.runJobs();
  received.length = 0;
}

describe('标记无需回复的 settle（规格 1.3、1.8）', () => {
  it('标记立即生效，ticket.no_reply_marked 与那次迁移的 ticket.status_changed 等满 10 秒由 ticket.time_limits 发；恰好 10 秒还能撤销、不 settle', async () => {
    const T = '2026-09-10T10:00:00+08:00';
    const detail = await handoffTicket('Ada Settle', '2026-09-10T09:58:00+08:00');
    const number = detail.ticket.number;
    const [first] = inbound(detail);
    t.clock.set(T);
    expect((await ok(await mark(number, first!))).ticket.status).toBe('resolved');
    await t.runJobs();
    // 普通迁移照常在同一事务里发（新建、转人工在 handoffTicket 里已发过），留痕迹的这一次先不发
    expect(eventsOf(detail.ticket.id)).toEqual([]);

    // 恰好 10 秒：扫描不取（只取超过 10 秒的）
    t.clock.set(at(T, 10_000).toISOString());
    await t.scanTimeLimits();
    expect(eventsOf(detail.ticket.id)).toEqual([]);

    t.clock.set(at(T, 10_001).toISOString());
    await t.scanTimeLimits();
    expect(eventsOf(detail.ticket.id)).toEqual([
      `no_reply_marked ${first!.id}`,
      'status_changed all_marked_no_reply handoff → resolved',
    ]);
    // 再扫不重复发
    t.clock.set(at(T, 70_000).toISOString());
    await t.scanTimeLimits();
    expect(eventsOf(detail.ticket.id)).toHaveLength(2);
  });

  it('1.8 兜底：生效后第一轮扫描丢了（任务没跑），下一分钟的扫描照样 settle 并发出事件', async () => {
    const T = '2026-09-10T10:10:00+08:00';
    const detail = await handoffTicket('Bo Dropped', '2026-09-10T10:08:00+08:00');
    t.clock.set(T);
    await ok(await mark(detail.ticket.number, inbound(detail)[0]!));
    // 掐掉正常推进：生效 10 秒后的那一轮扫描排上了却没跑（像 worker 那一分钟挂了）
    t.clock.set(at(T, 30_000).toISOString());
    await t.enqueue(ticketTimeLimitsJob, {});
    expect(await t.dropJobs(ticketTimeLimitsJob)).toBe(1);
    await t.runJobs();
    expect(eventsOf(detail.ticket.id)).toEqual([]);

    t.clock.set(at(T, 90_000).toISOString());
    await t.scanTimeLimits();
    expect(eventsOf(detail.ticket.id)).toEqual([
      `no_reply_marked ${inbound(detail)[0]!.id}`,
      'status_changed all_marked_no_reply handoff → resolved',
    ]);
  });

  it('10 秒内撤销：补偿迁移生效，整组不发（来信的标记与那次迁移都不 settle）', async () => {
    const T = '2026-09-10T10:20:00+08:00';
    const detail = await handoffTicket('Cy Undo', '2026-09-10T10:18:00+08:00');
    const number = detail.ticket.number;
    t.clock.set(T);
    await ok(await mark(number, inbound(detail)[0]!));
    t.clock.set(at(T, 10_000).toISOString());
    expect((await ok(await undo(number, inbound(detail)[0]!))).ticket.status).toBe('handoff');
    t.clock.set(at(T, 70_000).toISOString());
    await t.scanTimeLimits();
    // 撤销那次迁移（undo_mark_no_reply）是补偿迁移，也不发
    expect(eventsOf(detail.ticket.id)).toEqual([]);
  });
});

describe('5.3 撤销留痕迹操作 vs settle：两事务交错，只有一方生效', () => {
  it('标记无需回复：settle 先提交 → 撤销 409，标记与已解决保留，事件发了一次', async () => {
    const T = '2026-09-10T10:30:00+08:00';
    const detail = await handoffTicket('Di Race', '2026-09-10T10:28:00+08:00');
    const number = detail.ticket.number;
    const [first] = inbound(detail);
    await settleEarlier(T);
    t.clock.set(T);
    await ok(await mark(number, first!));

    // 两个进程时钟有偏差：撤销的进程还在 9 秒，settle 的进程已过 11 秒（同一个时钟下两边碰不上）
    t.clock.set(at(T, 9_000).toISOString());
    const result = await interleave(t.runtime, {
      first: () => settleUndoable(t.runtime, at(T, 11_000)),
      second: () => undo(number, first!),
    });
    expect(result.secondBlocked).toBe(true);
    expect(result.first).toEqual({ status: 'fulfilled', value: { marks: 1, changes: 1 } });
    const res = (result.second as PromiseFulfilledResult<Response>).value;
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: 'undo_conflict',
      message: noReplyMessages.undoExpired,
    });

    const after = await detailOf(number);
    expect(after.ticket.status).toBe('resolved');
    expect(inbound(after)[0]!.noReply?.by).toBe('李婷');
    await t.runJobs();
    expect(eventsOf(detail.ticket.id)).toEqual([
      `no_reply_marked ${first!.id}`,
      'status_changed all_marked_no_reply handoff → resolved',
    ]);
  });

  it('标记无需回复：撤销先提交 → settle 影响 0 行，什么都不发，工单回到转人工', async () => {
    const T = '2026-09-10T10:40:00+08:00';
    const detail = await handoffTicket('Ed Race', '2026-09-10T10:38:00+08:00');
    const number = detail.ticket.number;
    const [first] = inbound(detail);
    await settleEarlier(T);
    t.clock.set(T);
    await ok(await mark(number, first!));

    t.clock.set(at(T, 9_000).toISOString());
    const result = await interleave(t.runtime, {
      first: () => undo(number, first!),
      second: () => settleUndoable(t.runtime, at(T, 11_000)),
    });
    expect(result.secondBlocked).toBe(true);
    expect((result.first as PromiseFulfilledResult<Response>).value.status).toBe(200);
    expect(result.second).toEqual({ status: 'fulfilled', value: { marks: 0, changes: 0 } });

    const after = await detailOf(number);
    expect(after.ticket.status).toBe('handoff');
    expect(inbound(after)[0]!.noReply).toBeNull();
    await t.runJobs();
    expect(eventsOf(detail.ticket.id)).toEqual([]);
  });
});

describe('5.3 撤销与之后的迁移：补偿迁移从操作的目标状态出发（C-1）', () => {
  it('标记解决后客户又来信回到分诊中，再撤销 → 409「工单已有新的变化」，分诊中保持不变（机制测试，两事务屏障）', async () => {
    const T = '2026-09-10T11:00:00+08:00';
    const detail = await handoffTicket('Fay Moved', '2026-09-10T10:58:00+08:00');
    const ticketId = detail.ticket.id;
    t.clock.set(T);
    await transaction(t.runtime, (tx) =>
      applyTransition(tx, ticketId, 'mark_resolved', { actor: LI_TING }),
    );

    t.clock.set(at(T, 3_000).toISOString());
    const result = await interleave(t.runtime, {
      // 第 3 秒客户来信：工单按 6.1 回到分诊中
      first: () =>
        transaction(t.runtime, (tx) =>
          applyTransition(tx, ticketId, 'inbound', { actor: systemActor }),
        ),
      // 坐席第 3 秒点撤销：等来信那一事务提交后，工单已不在「已解决」
      second: () =>
        transaction(t.runtime, (tx) =>
          applyTransition(tx, ticketId, 'undo_mark_resolved', { actor: LI_TING }),
        ),
    });
    expect(result.secondBlocked).toBe(true);
    expect(result.first.status).toBe('fulfilled');
    expect(result.second.status).toBe('rejected');
    const reason = (result.second as PromiseRejectedResult).reason as Error;
    expect(reason).toBeInstanceOf(UndoConflictError);
    expect(reason.message).toBe('工单已有新的变化');

    const after = await detailOf(detail.ticket.number);
    expect(after.ticket.status).toBe('triage');
    expect(after.statusFlow.slice(-2).map((s) => [s.event, s.to])).toEqual([
      ['mark_resolved', 'resolved'],
      ['inbound', 'triage'],
    ]);
    // 被撤销不了的标记解决照常 settle、发出
    t.clock.set(at(T, 70_000).toISOString());
    await t.scanTimeLimits();
    expect(eventsOf(ticketId)).toContain('status_changed mark_resolved handoff → resolved');
  });

  it('已 settle 的标记解决不能再撤销：409「已超过撤销时限，工单保持已解决」', async () => {
    const T = '2026-09-10T11:10:00+08:00';
    const detail = await handoffTicket('Gil Settled', '2026-09-10T11:08:00+08:00');
    const ticketId = detail.ticket.id;
    await settleEarlier(T);
    t.clock.set(T);
    await transaction(t.runtime, (tx) =>
      applyTransition(tx, ticketId, 'mark_resolved', { actor: LI_TING }),
    );
    await settleUndoable(t.runtime, at(T, 11_000));
    t.clock.set(at(T, 9_000).toISOString());
    await expect(
      transaction(t.runtime, (tx) =>
        applyTransition(tx, ticketId, 'undo_mark_resolved', { actor: LI_TING }),
      ),
    ).rejects.toThrow(new UndoConflictError('已超过撤销时限，工单保持已解决'));
    expect((await detailOf(detail.ticket.number)).ticket.status).toBe('resolved');
  });

  it('标记无需回复引起了迁移、工单之后又迁移：撤销整体 409「工单已有新的变化」，标记保留、状态不动（两事务屏障）', async () => {
    const T = '2026-09-10T11:20:00+08:00';
    const detail = await handoffTicket('Hu Inbound', '2026-09-10T11:18:00+08:00');
    const number = detail.ticket.number;
    const [first] = inbound(detail);
    t.clock.set(T);
    expect((await ok(await mark(number, first!))).ticket.status).toBe('resolved');

    t.clock.set(at(T, 3_000).toISOString());
    const result = await interleave(t.runtime, {
      first: () =>
        transaction(t.runtime, (tx) =>
          applyTransition(tx, detail.ticket.id, 'inbound', { actor: systemActor }),
        ),
      second: () => undo(number, first!),
    });
    expect(result.secondBlocked).toBe(true);
    const res = (result.second as PromiseFulfilledResult<Response>).value;
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'undo_conflict', message: '工单已有新的变化' });

    const after = await detailOf(number);
    expect(after.ticket.status).toBe('triage');
    expect(inbound(after)[0]!.noReply?.by).toBe('李婷');
    expect(after.events.filter((e) => e.kind === 'no_reply').map((e) => e.action)).toEqual([
      'mark',
    ]);
  });

  it('标记无需回复没引起迁移：撤销只清标记（200），不撤回别的来信的标记引起的迁移（第一期「最近一次迁移是全部标记就撤回」被 C-1 取代）', async () => {
    const T = '2026-09-10T11:30:00+08:00';
    const detail = await handoffTicket('Ivo Two', '2026-09-10T11:28:00+08:00', 2);
    const number = detail.ticket.number;
    const [first, second] = inbound(detail);
    t.clock.set(T);
    // 第一封：还有第二封未回复，工单不变；第二封：全部标记 → 已解决
    expect((await ok(await mark(number, first!))).ticket.status).toBe('handoff');
    t.clock.set(at(T, 1_000).toISOString());
    expect((await ok(await mark(number, second!))).ticket.status).toBe('resolved');

    t.clock.set(at(T, 3_000).toISOString());
    const undone = await ok(await undo(number, first!));
    expect(undone.ticket.status).toBe('resolved');
    expect(inbound(undone).map((m) => m.noReply?.by ?? null)).toEqual([null, '李婷']);
    expect(undone.events.filter((e) => e.kind === 'no_reply').map((e) => [e.action, e.to])).toEqual(
      [
        ['mark', null],
        ['mark', 'resolved'],
        ['undo', null],
      ],
    );
  });
});

describe('deferPublish 与 publishStatusChanged（撤回审批单的写法，规格 1.3 C-1）', () => {
  it('延后的迁移不在事务里发；publishStatusChanged 补发一次；撤销（compensates）后整组不发、补发返回 false', async () => {
    const T = '2026-09-10T12:00:00+08:00';
    t.clock.set(T);
    const detail = await handoffTicket('Jo Defer', '2026-09-10T11:58:00+08:00');
    const ticketId = detail.ticket.id;
    // 要一张「待审批」的工单：转人工 → 分诊中 → 待审草稿 → 待审批（流水线与审批还没接上，经写入口造）
    await transaction(t.runtime, (tx) =>
      applyTransition(tx, ticketId, 'inbound', { actor: systemActor }),
    );
    await transaction(t.runtime, (tx) =>
      applyTransition(tx, ticketId, 'triage_draft_ready', { actor: systemActor }),
    );
    await transaction(t.runtime, (tx) =>
      applyTransition(tx, ticketId, 'submit_approval', { actor: LI_TING }),
    );
    await t.runJobs();
    received.length = 0;

    // 撤回：待审批 → 待审草稿，延后发
    const withdrawn = await transaction(t.runtime, (tx) =>
      applyTransition(tx, ticketId, 'approval_returned', { actor: LI_TING, deferPublish: true }),
    );
    expect(withdrawn.status).toBe('draft_review');
    expect(withdrawn.statusChangeId).toEqual(expect.any(String));
    await t.runJobs();
    expect(eventsOf(ticketId)).toEqual([]);
    // ticket 自己的 settle 不管延后的（归调用方）
    t.clock.set(at(T, 70_000).toISOString());
    await t.scanTimeLimits();
    expect(eventsOf(ticketId)).toEqual([]);

    expect(
      await transaction(t.runtime, (tx) => publishStatusChanged(tx, withdrawn.statusChangeId!)),
    ).toBe(true);
    expect(
      await transaction(t.runtime, (tx) => publishStatusChanged(tx, withdrawn.statusChangeId!)),
    ).toBe(false);
    await t.runJobs();
    expect(eventsOf(ticketId)).toEqual([
      'status_changed approval_returned approval → draft_review',
    ]);

    // 再提交、再撤回，这次撤销撤回：补偿迁移带 compensates，两次都不发，之后补发返回 false
    received.length = 0;
    await transaction(t.runtime, (tx) =>
      applyTransition(tx, ticketId, 'submit_approval', { actor: LI_TING }),
    );
    const again = await transaction(t.runtime, (tx) =>
      applyTransition(tx, ticketId, 'approval_returned', { actor: LI_TING, deferPublish: true }),
    );
    const restored = await transaction(t.runtime, (tx) =>
      applyTransition(tx, ticketId, 'approval_withdraw_undone', {
        actor: LI_TING,
        compensates: again.statusChangeId!,
      }),
    );
    expect(restored.status).toBe('approval');
    expect(
      await transaction(t.runtime, (tx) => publishStatusChanged(tx, again.statusChangeId!)),
    ).toBe(false);
    await t.runJobs();
    expect(eventsOf(ticketId)).toEqual(['status_changed submit_approval draft_review → approval']);
  });

  it('撤回之后工单又迁移了：带 compensates 的撤销 409「工单已有新的变化」', async () => {
    const T = '2026-09-10T12:10:00+08:00';
    t.clock.set(T);
    const detail = await handoffTicket('Kai Moved', '2026-09-10T12:08:00+08:00');
    const ticketId = detail.ticket.id;
    for (const [event, actor] of [
      ['inbound', systemActor],
      ['triage_draft_ready', systemActor],
      ['submit_approval', LI_TING],
    ] as const) {
      await transaction(t.runtime, (tx) => applyTransition(tx, ticketId, event, { actor }));
    }
    const withdrawn = await transaction(t.runtime, (tx) =>
      applyTransition(tx, ticketId, 'approval_returned', { actor: LI_TING, deferPublish: true }),
    );
    // 撤回之后客户又来信：待审草稿 → 分诊中
    await transaction(t.runtime, (tx) =>
      applyTransition(tx, ticketId, 'inbound', { actor: systemActor }),
    );
    await expect(
      transaction(t.runtime, (tx) =>
        applyTransition(tx, ticketId, 'approval_withdraw_undone', {
          actor: LI_TING,
          compensates: withdrawn.statusChangeId!,
        }),
      ),
    ).rejects.toThrow(new UndoConflictError('工单已有新的变化'));
  });
});

describe('设为已完成的 settle（aftersales.time_limits）', () => {
  /** 一张登记齐全的调整安装方式（forcome.com，王磊负责） */
  function registration(customerName: string): RegistrationInput {
    return {
      ...emptyRegistrationInput(),
      method: 'adjust_installation',
      storeId: COM.id,
      site: 'US',
      orderNumber: '#1063',
      customerName,
      feeDate: '2026-09-10',
      ownerId: WANG.id,
      responsibility: 'customer_use',
      ratios: {
        product: { fsh: 100, factory: 0 },
        freight: { fsh: 100, factory: 0 },
        other: { fsh: 100, factory: 0 },
      },
      fees: {
        productCost: { amount: '0.00', currency: 'USD' },
        freight: { amount: '0.00', currency: 'USD' },
        compensation: { amount: '10.00', currency: 'USD' },
        otherCost: { amount: '0.00', currency: 'USD' },
      },
    };
  }

  async function completed(customerName: string): Promise<LedgerItem> {
    const res = await supervisor.post('/api/aftersales/registrations', registration(customerName));
    expect(res.status, await res.clone().text()).toBe(201);
    const item = ledgerItemSchema.parse(await res.json());
    const done = await supervisor.post(`/api/aftersales/${item.number}/complete`, {
      version: item.version,
    });
    expect(done.status, await done.clone().text()).toBe(200);
    return ledgerItemSchema.parse(await done.json());
  }

  const undoComplete = (item: LedgerItem) =>
    supervisor.post(`/api/aftersales/${item.number}/undo-complete`, { version: item.version });

  async function statusOf(number: string): Promise<string> {
    const res = await supervisor.get(`/api/aftersales/${number}`);
    return ((await res.json()) as { status: string }).status;
  }

  it('满 10 秒没撤销：aftersales.time_limits settle 并发 aftersales.completed 一次；1.8 兜底——第一轮扫描丢了，下一轮照样发', async () => {
    const T = '2026-09-10T13:00:00+08:00';
    t.clock.set(T);
    const item = await completed('Lia Settle');
    await t.runJobs();
    expect(eventsOf(item.id)).toEqual([]);

    t.clock.set(at(T, 30_000).toISOString());
    await t.enqueue(aftersalesTimeLimitsJob, {});
    expect(await t.dropJobs(aftersalesTimeLimitsJob)).toBe(1);
    await t.runJobs();
    expect(eventsOf(item.id)).toEqual([]);

    t.clock.set(at(T, 90_000).toISOString());
    await t.enqueue(aftersalesTimeLimitsJob, {});
    await t.runJobs();
    expect(eventsOf(item.id)).toEqual([`completed ${at(T).toISOString()}`]);
    await t.enqueue(aftersalesTimeLimitsJob, {});
    await t.runJobs();
    expect(eventsOf(item.id)).toHaveLength(1);
  });

  it('settle 先提交 → 撤销 409「已超过撤销时限，这张单保持已完成」，保持已完成', async () => {
    const T = '2026-09-10T13:10:00+08:00';
    await settleEarlier(T);
    t.clock.set(T);
    const item = await completed('Mo Race');
    t.clock.set(at(T, 9_000).toISOString());
    const result = await interleave(t.runtime, {
      first: () => scanAftersalesTimeLimits(t.runtime, at(T, 11_000), silentLogger),
      second: () => undoComplete(item),
    });
    expect(result.secondBlocked).toBe(true);
    expect(result.first).toEqual({ status: 'fulfilled', value: { settled: 1 } });
    const res = (result.second as PromiseFulfilledResult<Response>).value;
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: 'undo_conflict',
      message: '已超过撤销时限，这张单保持已完成',
    });
    expect(await statusOf(item.number)).toBe('completed');
    await t.runJobs();
    expect(eventsOf(item.id)).toHaveLength(1);
  });

  it('撤销先提交 → settle 影响 0 行，不发 aftersales.completed，回到进行中', async () => {
    const T = '2026-09-10T13:20:00+08:00';
    await settleEarlier(T);
    t.clock.set(T);
    const item = await completed('Ned Race');
    t.clock.set(at(T, 9_000).toISOString());
    const result = await interleave(t.runtime, {
      first: () => undoComplete(item),
      second: () => scanAftersalesTimeLimits(t.runtime, at(T, 11_000), silentLogger),
    });
    expect(result.secondBlocked).toBe(true);
    expect((result.first as PromiseFulfilledResult<Response>).value.status).toBe(200);
    expect(result.second).toEqual({ status: 'fulfilled', value: { settled: 0 } });
    expect(await statusOf(item.number)).toBe('in_progress');
    await t.runJobs();
    expect(eventsOf(item.id)).toEqual([]);
  });
});
