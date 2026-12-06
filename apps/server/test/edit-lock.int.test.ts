import {
  EDIT_LOCK_HEARTBEAT_MS,
  EDIT_LOCK_IDLE_MS,
  editLockMessages,
  editLockSchema,
  editLockStateSchema,
  replyComposerSchema,
  type EditLockState,
  type ReplyComposer,
} from '@forcome/contracts';
import { getDemoFixture } from '@forcome/fixtures';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { gmailClient, type FakeGmail } from '../src/modules/integration';
import type { ApiClient } from './api-client';
import { startTestHarness, type TestHarness } from './harness';

/*
 * 编辑锁（R-TK-06、E-12、AC-TK-06，合并期待办 10；规格 3.6 `ticket` 编辑锁、Testing「并发」编辑锁强制接手；ADR 0006、0008「锁」）：
 * - 坐席开始编辑回复即加锁，别人打开同一工单只读并看到「谁在处理」，加锁被拒（409）；
 * - 锁按最后一次用户操作判超时：心跳每 30 秒只证明在线，带上距最后一次用户操作的时长，心跳本身不续期；5 分钟无操作即视为释放
 *   （读时按时刻判），每分钟的 ticket.time_limits 删掉超时的锁；
 * - 客服主管可强制接手（记审计），被接手的人转只读、看到是谁接手的；没人在编辑时强制接手 409；坐席没有强制接手的能力（403）。
 * 工单经 Fake Gmail 来信归并出来（亚马逊买家消息）。
 */

const fixture = getDemoFixture();
const DIRECT = fixture.stores.find((s) => s.key === 'amz-direct')!;
const memberNamed = (name: string) => fixture.members.find((m) => m.name === name)!;
const LI_TING = memberNamed('李婷');
const CHEN_CHEN = memberNamed('陈晨');
const ZHOU_MIN = memberNamed('周敏');

const NOW = '2026-09-11T10:00:00+08:00';

let t: TestHarness;
let gmail: FakeGmail;
let liting: ApiClient;
let chenchen: ApiClient;
let zhoumin: ApiClient;
let letterCount = 0;

/** 一位买家的一封亚马逊来信，归并成工单，返回工单号 */
async function newTicket(buyer: string): Promise<string> {
  letterCount += 1;
  const slug = buyer.toLowerCase().replace(/\W+/g, '.');
  gmail.deliver({
    to: DIRECT.mailbox,
    from: { name: buyer, address: `${slug}@marketplace.amazon.com` },
    subject: `Question from ${buyer}`,
    text: 'Hello, where is my order?',
    at: t.clock.now(),
    messageId: `<${slug}-${letterCount}@buyer.example>`,
  });
  await t.runJobs();
  const { rows } = await t.runtime.db.execute<{ number: string }>(sql`
    SELECT k.number FROM ticket.ticket k JOIN ticket.customer c ON c.id = k.customer_id
     WHERE c.name = ${buyer}`);
  expect(rows).toHaveLength(1);
  return rows[0]!.number;
}

const lockPath = (number: string) => `/api/inbox/tickets/${number}/edit-lock`;

async function acquire(client: ApiClient, number: string) {
  const res = await client.post(lockPath(number), {});
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function heartbeat(
  client: ApiClient,
  number: string,
  idleMs: number,
): Promise<EditLockState> {
  const res = await client.post(`${lockPath(number)}/heartbeat`, { idleMs });
  expect(res.status, await res.clone().text()).toBe(200);
  return editLockStateSchema.parse(await res.json());
}

async function composer(client: ApiClient, number: string): Promise<ReplyComposer> {
  const res = await client.get(`/api/inbox/tickets/${number}/reply`);
  expect(res.status, await res.clone().text()).toBe(200);
  return replyComposerSchema.parse(await res.json());
}

async function lockRows(number: string) {
  const { rows } = await t.runtime.db.execute<{ holder_id: string }>(sql`
    SELECT l.holder_id FROM ticket.edit_lock l JOIN ticket.ticket k ON k.id = l.ticket_id
     WHERE k.number = ${number}`);
  return rows;
}

beforeAll(async () => {
  t = await startTestHarness({ now: NOW });
  await t.loadFixtures();
  await t.useGmailForFixtureMailboxes();
  gmail = t.clients.fake(gmailClient);
  await t.runJobs();
  liting = await t.loginAs({ member: 'liting' });
  chenchen = await t.loginAs({ member: 'chenchen' });
  zhoumin = await t.loginAs({ member: 'zhoumin' });
});

afterAll(async () => {
  await t.close();
});

beforeEach(() => {
  t.clock.set(NOW);
});

describe('后来者只读（AC-TK-06、E-12）', () => {
  it('李婷开始编辑即加锁；陈晨打开同一工单看到「李婷正在处理」，加锁被拒', async () => {
    const number = await newTicket('Lock Lena');
    // 打开工单（只读取）不加锁
    expect((await composer(chenchen, number)).editLock).toBeNull();

    const mine = await acquire(liting, number);
    expect(mine.status).toBe(200);
    const state = editLockStateSchema.parse(mine.body);
    expect(state.editLock).toMatchObject({
      holder: { id: LI_TING.id, name: '李婷' },
      since: new Date(NOW).toISOString(),
      takenOverFrom: null,
    });

    const seen = await composer(chenchen, number);
    expect(seen.editLock?.holder).toEqual({ id: LI_TING.id, name: '李婷' });

    const refused = await acquire(chenchen, number);
    expect(refused.status).toBe(409);
    expect(refused.body.message).toBe(editLockMessages.heldByOther('李婷'));
    expect(editLockSchema.parse(refused.body.editLock).holder.name).toBe('李婷');

    // 持锁人自己再加锁是续期：加锁时刻不变，最后一次操作前进
    t.clock.advance({ minutes: 2 });
    const again = editLockStateSchema.parse((await acquire(liting, number)).body);
    expect(again.editLock?.since).toBe(new Date(NOW).toISOString());
    expect(again.editLock?.lastActivityAt).toBe(t.clock.now().toISOString());
  });

  it('持锁人释放后别人可以加锁', async () => {
    const number = await newTicket('Release Rita');
    expect((await acquire(liting, number)).status).toBe(200);
    const released = await liting.delete(lockPath(number));
    expect(released.status).toBe(200);
    expect(editLockStateSchema.parse(await released.json()).editLock).toBeNull();
    // 别人释放不了李婷的锁
    expect((await acquire(chenchen, number)).status).toBe(200);
    const notMine = await liting.delete(lockPath(number));
    expect(editLockStateSchema.parse(await notMine.json()).editLock?.holder.name).toBe('陈晨');
  });
});

describe('按最后一次用户操作判超时，心跳只证明在线', () => {
  it('页面开着但不操作：心跳照常，满 5 分钟释放，陈晨可以加锁', async () => {
    const number = await newTicket('Idle Ivan');
    expect((await acquire(liting, number)).status).toBe(200);
    // 每 30 秒一次心跳，带上距最后一次用户操作的时长（一直没操作）
    let idle = 0;
    while (idle + EDIT_LOCK_HEARTBEAT_MS < EDIT_LOCK_IDLE_MS) {
      t.clock.advance({ milliseconds: EDIT_LOCK_HEARTBEAT_MS });
      idle += EDIT_LOCK_HEARTBEAT_MS;
      const beat = await heartbeat(liting, number, idle);
      expect(beat.editLock?.holder.name, `第 ${idle / 1000} 秒`).toBe('李婷');
      expect(beat.editLock?.lastActivityAt).toBe(new Date(NOW).toISOString());
    }
    t.clock.advance({ milliseconds: EDIT_LOCK_HEARTBEAT_MS });
    idle += EDIT_LOCK_HEARTBEAT_MS;
    expect(idle).toBe(EDIT_LOCK_IDLE_MS);
    // 满 5 分钟：心跳不再续上，锁已释放（读时按时刻判，不等扫描）
    expect((await heartbeat(liting, number, idle)).editLock).toBeNull();
    expect((await composer(chenchen, number)).editLock).toBeNull();
    const taken = await acquire(chenchen, number);
    expect(taken.status).toBe(200);
    expect(editLockStateSchema.parse(taken.body).editLock?.holder.name).toBe('陈晨');
  });

  it('一直在输入：心跳带上的操作时刻让锁保持，超过 5 分钟仍在', async () => {
    const number = await newTicket('Typing Tara');
    expect((await acquire(liting, number)).status).toBe(200);
    for (let i = 0; i < 14; i += 1) {
      t.clock.advance({ milliseconds: EDIT_LOCK_HEARTBEAT_MS });
      // 10 秒前还在输入
      await heartbeat(liting, number, 10_000);
    }
    const state = await composer(chenchen, number);
    expect(state.editLock?.holder.name).toBe('李婷');
    expect(state.editLock?.lastActivityAt).toBe(
      new Date(t.clock.now().getTime() - 10_000).toISOString(),
    );
    // 心跳带的时长不会把操作时刻往回拨（先前的操作时刻更晚时不变）
    await heartbeat(liting, number, 4 * 60_000);
    expect((await composer(chenchen, number)).editLock?.lastActivityAt).toBe(
      state.editLock?.lastActivityAt,
    );
    expect((await acquire(chenchen, number)).status).toBe(409);
  });

  it('每分钟的时限扫描删掉超时的锁', async () => {
    const number = await newTicket('Scan Sam');
    expect((await acquire(liting, number)).status).toBe(200);
    t.clock.advance({ minutes: 4, seconds: 59 });
    await t.scanTimeLimits();
    expect(await lockRows(number)).toHaveLength(1);
    t.clock.advance({ seconds: 1 });
    await t.scanTimeLimits();
    expect(await lockRows(number)).toHaveLength(0);
  });
});

describe('客服主管强制接手（I6 ②、G7，Testing「并发」）', () => {
  it('周敏强制接手陈晨编辑中的工单：周敏持锁，陈晨转只读并看到是谁接手的；记审计', async () => {
    const number = await newTicket('Force Fiona');
    expect((await acquire(chenchen, number)).status).toBe(200);
    t.clock.advance({ minutes: 4 });

    const res = await zhoumin.post(`${lockPath(number)}/take-over`, {});
    expect(res.status, await res.clone().text()).toBe(200);
    const taken = editLockStateSchema.parse(await res.json());
    expect(taken.editLock).toMatchObject({
      holder: { id: ZHOU_MIN.id, name: '周敏' },
      since: t.clock.now().toISOString(),
      takenOverFrom: { id: CHEN_CHEN.id, name: '陈晨' },
    });

    // 陈晨的心跳看到锁已归周敏（G7「周敏已强制接手这张工单」），不再续他的锁；再加锁被拒
    const beat = await heartbeat(chenchen, number, 0);
    expect(beat.editLock?.holder.name).toBe('周敏');
    expect(beat.editLock?.takenOverFrom?.name).toBe('陈晨');
    expect((await acquire(chenchen, number)).status).toBe(409);

    const [record] = await t.auditRecords({ action: 'ticket.force_take_over' });
    expect(record).toMatchObject({
      actorName: '周敏',
      objectType: 'ticket',
      objectLabel: number,
      before: { holder: '陈晨' },
      after: { holder: '周敏' },
    });
  });

  it('没有别人在编辑时强制接手 409；坐席没有强制接手的能力 403', async () => {
    const number = await newTicket('Nobody Nora');
    const none = await zhoumin.post(`${lockPath(number)}/take-over`, {});
    expect(none.status).toBe(409);
    expect(((await none.json()) as { message: string }).message).toBe(
      editLockMessages.nobodyEditing,
    );
    // 自己持锁时也没有「别人」
    expect((await acquire(zhoumin, number)).status).toBe(200);
    expect((await zhoumin.post(`${lockPath(number)}/take-over`, {})).status).toBe(409);

    expect((await acquire(liting, number)).status).toBe(409);
    expect((await liting.post(`${lockPath(number)}/take-over`, {})).status).toBe(403);
  });

  it('锁已超时的不算有人在编辑', async () => {
    const number = await newTicket('Stale Stan');
    expect((await acquire(chenchen, number)).status).toBe(200);
    t.clock.advance({ milliseconds: EDIT_LOCK_IDLE_MS });
    expect((await zhoumin.post(`${lockPath(number)}/take-over`, {})).status).toBe(409);
  });
});
