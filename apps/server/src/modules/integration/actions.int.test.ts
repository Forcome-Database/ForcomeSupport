import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { MockAgent } from 'undici';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createTestDatabase,
  createTestRuntime,
  type TestDatabase,
  type TestRuntime,
} from '../../../test/database';
import { interleave } from '../../../test/tx-barrier';
import { createEventRegistry, ensureQueues, subscribe, transaction } from '../core';
import {
  actionSettledEvent,
  approvalItemKey,
  createActionRunner,
  defineAction,
  IdempotencyConflictError,
  postSendKey,
  settleAttempt,
  type ActionRunner,
  type ActionStoreSource,
} from './actions';
import type { CallRecordEntry } from './call-records';
import { IntegrationClients } from './clients';
import { defineClient, type FakeClient } from './definition';
import { FaultInjector } from './faults';
import { createHttpClient } from './http';
import { actionAttempt } from './schema';

/*
 * 统一动作框架（规格 1.2「外部写动作先记意图再调用」、3.2、6.1；Testing「结果不明」；待办 08 验收）。
 * 本张还没有真实的动作（10 个动作随第 09、17、23 张），用一个测试客户端（订单备注式的写接口）与两个测试动作验框架：
 * test_note 重做无害（redo = safe），test_refund 重做有损失（redo = lossy）。Fake 照「同一幂等键只执行一次」与
 * 「我们的键写进对方的外部参考号、对账按它查」的约定实现（协调者过审第 3 条）；真实现发往 Shopify 式的平台主机，
 * 用 MockAgent 回放、没登记的请求直接失败（不连外网），验写操作守卫。
 */

interface TestOrdersClient {
  /** 给订单写一条（对方按外部参考号去重：同一个参考号只执行一次） */
  addNote(input: { orderId: string; note: string; reference: string }): Promise<{ noteId: string }>;
  /** 按外部参考号查 */
  findNote(reference: string): Promise<{ noteId: string } | null>;
}

interface StoredNote {
  readonly noteId: string;
  readonly storeId: string | undefined;
  readonly orderId: string;
}

class FakeTestOrders implements FakeClient<TestOrdersClient> {
  readonly faults = new FaultInjector('test_orders');
  readonly notes = new Map<string, StoredNote>();
  /** 真的执行（写进对方）的次数 */
  effects = 0;
  /** 调用进行中时测试想看一眼的（例：意图记录是不是已经提交） */
  onCall: (() => Promise<void>) | null = null;

  client(storeId?: string): TestOrdersClient {
    return {
      addNote: async (input) => {
        await this.faults.check('addNote');
        await this.onCall?.();
        const existing = this.notes.get(input.reference);
        if (existing) return { noteId: existing.noteId };
        const noteId = `N-${this.notes.size + 1}`;
        this.notes.set(input.reference, { noteId, storeId, orderId: input.orderId });
        this.effects += 1;
        await this.faults.afterEffect('addNote');
        return { noteId };
      },
      findNote: async (reference) => {
        await this.faults.check('findNote');
        const found = this.notes.get(reference);
        return found ? { noteId: found.noteId } : null;
      },
    };
  }

  reset(): void {
    this.faults.reset();
    this.notes.clear();
    this.effects = 0;
    this.onCall = null;
  }
}

const SHOP = 'forcome-test.myshopify.com';
const ACCESS_TOKEN = 'shpat_test_secret_token';
let agent: MockAgent;

/** 真实现：发往平台主机（*.myshopify.com），出站 HTTP 工厂按写操作守卫拦 */
const testOrdersClient = defineClient({
  system: 'test_orders',
  scope: 'store',
  createReal: (context): TestOrdersClient => {
    const http = createHttpClient('test_orders', {
      dispatcher: agent,
      recorder: context.callRecorder,
      ...(context.storeId ? { storeId: context.storeId } : {}),
      writeGuard: { guard: context.writeGuard, storePlatformId: context.storePlatformId ?? null },
    });
    const base = `https://${context.storePlatformId ?? ''}/admin/api/test`;
    const headers = { 'X-Shopify-Access-Token': ACCESS_TOKEN };
    return {
      async addNote(input) {
        const body = await http.postJson(`${base}/notes.json`, input, {
          operation: 'notes.create',
          orderId: input.orderId,
          headers,
        });
        return z.object({ noteId: z.string() }).parse(body);
      },
      async findNote(reference) {
        const body = await http.getJson(`${base}/notes.json?reference=${reference}`, {
          operation: 'notes.list',
          headers,
        });
        return z.object({ note: z.object({ noteId: z.string() }).nullable() }).parse(body).note;
      },
    };
  },
  createFake: () => new FakeTestOrders(),
});

const noteInput = z.object({ orderId: z.string(), note: z.string() });

/** 测试里模拟进程崩溃：抛一个不是外部错误的异常（框架不回写，记录停在 submitting） */
let crash: 'before_call' | 'after_effect' | null = null;

function testAction(name: string, redo: 'safe' | 'lossy') {
  return defineAction({
    name,
    riskLevel: redo === 'safe' ? 'low' : 'high',
    redo,
    client: testOrdersClient,
    input: noteInput,
    callTimeout: { seconds: 30 },
    reconcileAfter: { minutes: 5 },
    notProcessed: (error) => error.status === 503,
    async execute(ctx, input) {
      if (crash === 'before_call') throw new Error('进程崩溃（模拟）：调用之前');
      const { noteId } = await ctx.client.addNote({ ...input, reference: ctx.idempotencyKey });
      if (crash === 'after_effect') throw new Error('进程崩溃（模拟）：调用之后、回写之前');
      return { status: 'succeeded', receipt: { noteId } };
    },
    async reconcile(ctx) {
      const found = await ctx.client.findNote(ctx.idempotencyKey);
      return found
        ? { found: true, result: { status: 'succeeded', receipt: { noteId: found.noteId } } }
        : { found: false };
    },
  });
}

const noteAction = testAction('test_note', 'safe');
const refundAction = testAction('test_refund', 'lossy');

const FAKE_STORE = randomUUID();
const REAL_STORE = randomUUID();
const stores: ActionStoreSource = (_db, id) =>
  Promise.resolve(
    id === FAKE_STORE
      ? { id, adapterMode: 'fake', platformId: 'fake-store.myshopify.com' }
      : id === REAL_STORE
        ? { id, adapterMode: 'real', platformId: SHOP }
        : null,
  );

const settledSubscription = subscribe(actionSettledEvent, 'testsettle');

let database: TestDatabase;
let t: TestRuntime;
let records: CallRecordEntry[];
let clients: IntegrationClients;
let fake: FakeTestOrders;
let runner: ActionRunner;

function makeRunner(writeAllowlist: readonly string[] = []) {
  clients = new IntegrationClients({
    appEnv: 'test',
    definitions: [testOrdersClient],
    writeGuard: { allowlistOnly: true, allowlist: writeAllowlist },
    callRecorder: {
      record: (entry) => {
        records.push(entry);
        return Promise.resolve();
      },
    },
  });
  fake = clients.fake(testOrdersClient);
  runner = createActionRunner({
    runtime: t.runtime,
    clients,
    stores,
    actions: [noteAction, refundAction],
  });
}

beforeAll(async () => {
  database = await createTestDatabase();
  t = await createTestRuntime(database.url, {
    events: createEventRegistry([settledSubscription]),
  });
  await ensureQueues(t.runtime.boss, [settledSubscription]);
});

afterAll(async () => {
  await t.close();
  await database.drop();
});

beforeEach(() => {
  agent = new MockAgent();
  agent.disableNetConnect();
  records = [];
  crash = null;
  t.clock.set('2026-09-11T02:20:00Z');
  makeRunner();
});

afterEach(async () => {
  await agent.close();
});

function subjectOf(itemId: string) {
  return { type: 'approval_item' as const, id: itemId };
}

function run(
  action: typeof noteAction,
  options: {
    key?: string;
    itemId?: string;
    storeId?: string;
    input?: z.infer<typeof noteInput>;
  } = {},
) {
  const itemId = options.itemId ?? randomUUID();
  return runner.runAction(
    action,
    options.input ?? { orderId: '114-0000000-0000001', note: '已退款' },
    {
      idempotencyKey: options.key ?? approvalItemKey(itemId, 0),
      storeId: options.storeId ?? FAKE_STORE,
      actorId: null,
      subject: subjectOf(itemId),
      ticketId: null,
    },
  );
}

async function attemptOf(key: string) {
  const [row] = await t.runtime.db
    .select()
    .from(actionAttempt)
    .where(eq(actionAttempt.idempotencyKey, key));
  return row;
}

describe('先记意图再调用（1.8「意图记录 · submitting」的正常推进）', () => {
  it('调用前已在独立事务里提交 submitting 的意图记录；调用返回后在另一个事务里回写成功与外部回执', async () => {
    const itemId = randomUUID();
    const key = approvalItemKey(itemId, 0);
    let duringCall: string | undefined;
    fake.onCall = async () => {
      // 别的连接看得到：意图记录在调用之前已经提交
      const { rows } = await t.runtime.db.execute<{ status: string }>(
        sql`SELECT status FROM integration.action_attempt WHERE idempotency_key = ${key}`,
      );
      duringCall = rows[0]?.status;
    };

    const result = await run(noteAction, { itemId, key });

    expect(duringCall).toBe('submitting');
    expect(result).toMatchObject({
      outcome: 'succeeded',
      receipt: { noteId: 'N-1' },
      needsReview: false,
      called: true,
    });
    expect(await attemptOf(key)).toMatchObject({
      action: 'test_note',
      subjectType: 'approval_item',
      subjectId: itemId,
      storeId: FAKE_STORE,
      status: 'succeeded',
      tries: 1,
      receipt: { noteId: 'N-1' },
      request: { note: '已退款', orderId: '114-0000000-0000001' },
      completedAt: new Date('2026-09-11T02:20:00Z'),
    });
    // 我们的幂等键写进了对方的外部参考号
    expect([...fake.notes.keys()]).toEqual([key]);
  });

  it('同一个键再来：返回存下的结果，不再调用；输入键的先后不同不算不同输入', async () => {
    const key = approvalItemKey(randomUUID(), 0);
    await run(noteAction, { key });
    const again = await runner.runAction(
      noteAction,
      { note: '已退款', orderId: '114-0000000-0000001' },
      { idempotencyKey: key, storeId: FAKE_STORE, actorId: null, subject: subjectOf(randomUUID()) },
    );
    expect(again).toMatchObject({
      outcome: 'succeeded',
      receipt: { noteId: 'N-1' },
      called: false,
    });
    expect(fake.faults.calls).toEqual(['addNote']);
  });

  it('同一个键配了不同的输入或动作：编程错误，不调用', async () => {
    const key = approvalItemKey(randomUUID(), 0);
    await run(noteAction, { key });
    await expect(
      run(noteAction, { key, input: { orderId: '114-0000000-0000001', note: '改了' } }),
    ).rejects.toBeInstanceOf(IdempotencyConflictError);
    await expect(run(refundAction, { key })).rejects.toBeInstanceOf(IdempotencyConflictError);
    expect(fake.faults.calls).toEqual(['addNote']);
  });

  it('幂等键写法：审批项 id + 人工重试序号；发出后组为发信记录 id + 行号', () => {
    expect(approvalItemKey('i-1', 0)).toBe('approval_item:i-1:0');
    expect(approvalItemKey('i-1', 1)).toBe('approval_item:i-1:1');
    expect(postSendKey('o-1', 2)).toBe('post_send:o-1:2');
  });

  it('可重试的失败：同一个键抢回 submitting、tries + 1 再调（自动重试复用同一个键）', async () => {
    const key = approvalItemKey(randomUUID(), 0);
    fake.faults.failNext({ kind: 'error', status: 429 });
    expect(await run(noteAction, { key })).toMatchObject({ outcome: 'failed_retryable' });
    expect(await attemptOf(key)).toMatchObject({ status: 'failed_retryable', tries: 1 });

    expect(await run(noteAction, { key })).toMatchObject({ outcome: 'succeeded', called: true });
    expect(await attemptOf(key)).toMatchObject({ status: 'succeeded', tries: 2, lastError: null });
  });

  it('异步回执：pending 的动作由轮询补写终态，同一事务发 integration.action_settled；已是终态的不再补写', async () => {
    const itemId = randomUUID();
    const key = approvalItemKey(itemId, 0);
    const asyncAction = defineAction({
      ...noteAction,
      name: 'test_feed',
      async execute(ctx, input) {
        await ctx.client.addNote({ ...input, reference: ctx.idempotencyKey });
        return { status: 'pending', receipt: { feedId: 'F-1' } };
      },
    });
    const asyncRunner = createActionRunner({
      runtime: t.runtime,
      clients,
      stores,
      actions: [asyncAction],
    });
    const result = await asyncRunner.runAction(
      asyncAction,
      { orderId: '1', note: 'x' },
      { idempotencyKey: key, storeId: FAKE_STORE, actorId: null, subject: subjectOf(itemId) },
    );
    expect(result).toMatchObject({ outcome: 'pending', receipt: { feedId: 'F-1' } });

    const settled = await transaction(t.runtime, (tx) =>
      settleAttempt(tx, result.attemptId, { status: 'succeeded', receipt: { report: 'done' } }),
    );
    expect(settled).toBe(true);
    expect(await attemptOf(key)).toMatchObject({
      status: 'succeeded',
      receipt: { feedId: 'F-1', report: 'done' },
    });
    const { rows } = await t.runtime.db.execute<{ data: Record<string, unknown> }>(
      sql`SELECT data FROM pgboss.job WHERE name = ${settledSubscription.name}`,
    );
    expect(rows.map((r) => r.data)).toMatchObject([
      {
        attemptId: result.attemptId,
        action: 'test_feed',
        idempotencyKey: key,
        subjectType: 'approval_item',
        subjectId: itemId,
        status: 'succeeded',
      },
    ]);
    expect(
      await transaction(t.runtime, (tx) =>
        settleAttempt(tx, result.attemptId, { status: 'failed_permanent', error: 'x' }),
      ),
    ).toBe(false);
  });
});

describe('结果不明（Testing「结果不明」：调用前崩溃、调用后回写前崩溃两个窗口）', () => {
  it('调用前崩溃：记录停在 submitting；调用超时 + 宽限之内是在路上（in_progress，不调用、不对账）', async () => {
    const key = approvalItemKey(randomUUID(), 0);
    crash = 'before_call';
    await expect(run(noteAction, { key })).rejects.toThrow('调用之前');
    expect(await attemptOf(key)).toMatchObject({ status: 'submitting', tries: 1 });

    crash = null;
    t.clock.advance({ minutes: 2 });
    expect(await run(noteAction, { key })).toMatchObject({
      outcome: 'in_progress',
      called: false,
    });
    expect(fake.faults.calls).toEqual([]);
  });

  it('调用前崩溃、重做无害：判死后先对账，查不到且提交已满 reconcileAfter 的同一个键再调一次', async () => {
    const key = approvalItemKey(randomUUID(), 0);
    crash = 'before_call';
    await expect(run(noteAction, { key })).rejects.toThrow();
    crash = null;
    t.clock.advance({ minutes: 6 });

    expect(await run(noteAction, { key })).toMatchObject({
      outcome: 'succeeded',
      receipt: { noteId: 'N-1' },
      called: true,
    });
    expect(fake.faults.calls).toEqual(['findNote', 'addNote']);
    expect(fake.effects).toBe(1);
    expect(await attemptOf(key)).toMatchObject({
      status: 'succeeded',
      tries: 2,
      reconcileResult: 'not_found',
    });
  });

  it('调用前崩溃、重做有损失：查不到不自动重提，记 unknown、needsReview（交人核对）', async () => {
    const key = approvalItemKey(randomUUID(), 0);
    crash = 'before_call';
    await expect(run(refundAction, { key })).rejects.toThrow();
    crash = null;
    t.clock.advance({ minutes: 6 });

    expect(await run(refundAction, { key })).toMatchObject({
      outcome: 'unknown',
      needsReview: true,
      called: false,
    });
    expect(fake.faults.calls).toEqual(['findNote']);
    expect(fake.effects).toBe(0);
    expect(await attemptOf(key)).toMatchObject({ status: 'unknown', reconcileResult: 'not_found' });
  });

  it('提交后不满 reconcileAfter：对账查不到不下结论（in_progress），满了才按 redo 走', async () => {
    const key = approvalItemKey(randomUUID(), 0);
    crash = 'before_call';
    await expect(run(refundAction, { key })).rejects.toThrow();
    crash = null;
    // 判死要过调用超时 30 秒 + 宽限 2 分钟；reconcileAfter 是 5 分钟
    t.clock.advance({ minutes: 3 });
    expect(await run(refundAction, { key })).toMatchObject({
      outcome: 'in_progress',
      needsReview: false,
    });
    expect(await attemptOf(key)).toMatchObject({ status: 'unknown', reconcileResult: null });

    t.clock.advance({ minutes: 3 });
    expect(await run(refundAction, { key })).toMatchObject({
      outcome: 'unknown',
      needsReview: true,
    });
    expect(fake.effects).toBe(0);
  });

  it('调用已生效但响应前断开（Fake 故障注入）：当次记 unknown、不当场对账；下一次运行对账查到，按查到的写，不再调用', async () => {
    for (const action of [noteAction, refundAction]) {
      fake.reset();
      const key = approvalItemKey(randomUUID(), 0);
      fake.faults.failNext({ kind: 'lost_after_effect' }, { operation: 'addNote' });

      expect(await run(action, { key })).toMatchObject({
        outcome: 'unknown',
        needsReview: false,
        called: true,
      });
      expect(fake.faults.calls).toEqual(['addNote']);
      expect(fake.effects).toBe(1);

      expect(await run(action, { key })).toMatchObject({
        outcome: 'succeeded',
        receipt: { noteId: 'N-1' },
        called: false,
      });
      expect(fake.faults.calls).toEqual(['addNote', 'findNote']);
      expect(fake.effects).toBe(1);
      expect(await attemptOf(key)).toMatchObject({
        status: 'succeeded',
        tries: 1,
        reconcileResult: 'found',
      });
    }
  });

  it('调用后、回写前崩溃：记录停在 submitting；判死后对账查到，按查到的写，不重复执行', async () => {
    const key = approvalItemKey(randomUUID(), 0);
    crash = 'after_effect';
    await expect(run(refundAction, { key })).rejects.toThrow('回写之前');
    crash = null;
    expect(await attemptOf(key)).toMatchObject({ status: 'submitting' });
    expect(fake.effects).toBe(1);

    t.clock.advance({ minutes: 1 });
    expect(await run(refundAction, { key })).toMatchObject({ outcome: 'in_progress' });

    t.clock.advance({ minutes: 2 });
    expect(await run(refundAction, { key })).toMatchObject({
      outcome: 'succeeded',
      receipt: { noteId: 'N-1' },
    });
    expect(fake.effects).toBe(1);
    expect(fake.faults.calls).toEqual(['addNote', 'findNote']);
  });

  it('reconcileAction：抢到才对账，查到按查到的写；查不到只记「查不到」，不重提', async () => {
    const lost = approvalItemKey(randomUUID(), 0);
    fake.faults.failNext({ kind: 'lost_after_effect' });
    const first = await run(noteAction, { key: lost });
    expect(await runner.reconcileAction(first.attemptId)).toMatchObject({
      outcome: 'succeeded',
      receipt: { noteId: 'N-1' },
    });

    const never = approvalItemKey(randomUUID(), 0);
    fake.faults.failNext({ kind: 'timeout' });
    const second = await run(noteAction, { key: never });
    t.clock.advance({ minutes: 6 });
    expect(await runner.reconcileAction(second.attemptId)).toMatchObject({ outcome: 'unknown' });
    expect(await attemptOf(never)).toMatchObject({
      status: 'unknown',
      reconcileResult: 'not_found',
    });
    expect(fake.faults.calls.filter((c) => c === 'addNote')).toHaveLength(2);
  });
});

describe('错误换成结果（协调者过审第 2 条：5xx 按动作的 redo 分开判断）', () => {
  it('没拿到响应（超时、断线）→ unknown；429 → failed_retryable', async () => {
    fake.faults.failNext({ kind: 'timeout' });
    expect(await run(noteAction)).toMatchObject({ outcome: 'unknown' });
    fake.faults.disconnect();
    expect(await run(refundAction)).toMatchObject({ outcome: 'unknown' });
    fake.faults.reconnect();
    fake.faults.failNext({ kind: 'error', status: 429 });
    expect(await run(refundAction)).toMatchObject({ outcome: 'failed_retryable' });
  });

  it('5xx：重做无害的可重试；重做有损失的记 unknown（对方可能已执行），只有对方文档写明「未处理」的错误码可重试', async () => {
    fake.faults.failNext({ kind: 'error', status: 502 });
    expect(await run(noteAction)).toMatchObject({ outcome: 'failed_retryable' });
    fake.faults.failNext({ kind: 'error', status: 502 });
    expect(await run(refundAction)).toMatchObject({ outcome: 'unknown' });
    fake.faults.failNext({ kind: 'error', status: 503 });
    expect(await run(refundAction)).toMatchObject({ outcome: 'failed_retryable' });
  });

  it('其余 4xx → failed_permanent；同一个键再来不再调用', async () => {
    const key = approvalItemKey(randomUUID(), 0);
    fake.faults.failNext({ kind: 'error', status: 422, message: '订单已关闭' });
    expect(await run(noteAction, { key })).toMatchObject({
      outcome: 'failed_permanent',
      error: expect.stringContaining('订单已关闭') as unknown,
    });
    expect(await run(noteAction, { key })).toMatchObject({
      outcome: 'failed_permanent',
      called: false,
    });
    expect(fake.faults.calls).toEqual(['addNote']);
  });
});

describe('同一个键并发（协调者过审第 1 条）：外部只被调一次', () => {
  it('两个运行者同时插入同一个键：后到的看到在路上的记录，不调用', async () => {
    const key = approvalItemKey(randomUUID(), 0);
    const { first, second, secondBlocked } = await interleave(t.runtime, {
      first: () => run(noteAction, { key }),
      second: () => run(noteAction, { key }),
    });
    expect(secondBlocked).toBe(true);
    expect(first).toMatchObject({ status: 'fulfilled', value: { called: true } });
    expect(second).toMatchObject({ status: 'fulfilled', value: { called: false } });
    expect(fake.effects).toBe(1);
    expect(fake.faults.calls).toEqual(['addNote']);
  });

  it('两个运行者同时抢一条可重试的失败：条件更新只让一个抢到，另一个不调用', async () => {
    const key = approvalItemKey(randomUUID(), 0);
    fake.faults.failNext({ kind: 'error', status: 429 });
    await run(noteAction, { key });
    // 各自的第 1 个事务是插入（键已在、什么都不插），第 2 个是抢占
    const { first, second, secondBlocked } = await interleave(
      t.runtime,
      { first: () => run(noteAction, { key }), second: () => run(noteAction, { key }) },
      { pauseAt: { first: 2, second: 2 } },
    );
    expect(secondBlocked).toBe(true);
    expect(first).toMatchObject({ status: 'fulfilled', value: { called: true } });
    expect(second).toMatchObject({ status: 'fulfilled', value: { called: false } });
    expect(fake.faults.calls).toEqual(['addNote', 'addNote']);
    expect(await attemptOf(key)).toMatchObject({ status: 'succeeded', tries: 2 });
  });

  it('两个运行者同时抢一条判死的 submitting：只有一个对账、调用', async () => {
    const key = approvalItemKey(randomUUID(), 0);
    crash = 'before_call';
    await expect(run(noteAction, { key })).rejects.toThrow();
    crash = null;
    t.clock.advance({ minutes: 6 });
    const { first, second } = await interleave(
      t.runtime,
      { first: () => run(noteAction, { key }), second: () => run(noteAction, { key }) },
      { pauseAt: { first: 2, second: 2 } },
    );
    expect(first).toMatchObject({ status: 'fulfilled', value: { outcome: 'succeeded' } });
    expect(second).toMatchObject({ status: 'fulfilled', value: { called: false } });
    expect(fake.faults.calls).toEqual(['findNote', 'addNote']);
  });
});

describe('写操作守卫（规格 1.7、ADR 0013 修订；待办 08 验收）', () => {
  it('非生产环境、店铺不在白名单：以 failed_permanent 结束、不发请求，调用记录 blocked 并带幂等键与审批项', async () => {
    const itemId = randomUUID();
    const key = approvalItemKey(itemId, 0);
    // MockAgent 没登记任何请求且关了真实网络：真发出去会是网络错误（unknown），而不是守卫的 failed_permanent
    const result = await run(noteAction, { key, itemId, storeId: REAL_STORE });
    expect(result).toMatchObject({
      outcome: 'failed_permanent',
      error: expect.stringContaining('不在写操作白名单里') as unknown,
      called: true,
    });
    expect(records).toMatchObject([
      {
        system: 'test_orders',
        operation: 'notes.create',
        storeId: REAL_STORE,
        outcome: 'blocked',
        idempotencyKey: key,
        approvalItemId: itemId,
      },
    ]);
    expect(await attemptOf(key)).toMatchObject({ status: 'failed_permanent' });
    agent.assertNoPendingInterceptors();
  });

  it('白名单里的店铺（或「平台标识/平台订单号」）放行，照常发出', async () => {
    makeRunner([`${SHOP}/114-0000000-0000001`]);
    agent
      .get(`https://${SHOP}`)
      .intercept({ path: '/admin/api/test/notes.json', method: 'POST' })
      .reply(200, { noteId: 'R-1' });
    expect(await run(noteAction, { storeId: REAL_STORE })).toMatchObject({
      outcome: 'succeeded',
      receipt: { noteId: 'R-1' },
    });
    expect(
      await run(noteAction, {
        storeId: REAL_STORE,
        input: { orderId: '114-0000000-0000002', note: '别的订单' },
      }),
    ).toMatchObject({ outcome: 'failed_permanent' });
    expect(records.map((r) => r.outcome)).toEqual(['ok', 'blocked']);
  });

  it('请求摘要与调用记录不存凭证、令牌；输入里带像凭证的键直接拒绝、不写意图记录', async () => {
    makeRunner([SHOP]);
    agent
      .get(`https://${SHOP}`)
      .intercept({ path: '/admin/api/test/notes.json', method: 'POST' })
      .reply(200, { noteId: 'R-2' });
    const key = approvalItemKey(randomUUID(), 0);
    await run(noteAction, { key, storeId: REAL_STORE });
    const row = await attemptOf(key);
    expect(JSON.stringify(row)).not.toContain(ACCESS_TOKEN);
    expect(JSON.stringify(records)).not.toContain(ACCESS_TOKEN);

    const withToken = defineAction({
      name: 'test_with_token',
      riskLevel: 'low',
      redo: 'safe',
      client: testOrdersClient,
      input: noteInput.extend({ accessToken: z.string() }),
      callTimeout: { seconds: 30 },
      reconcileAfter: { minutes: 5 },
      execute: () => Promise.resolve({ status: 'succeeded' }),
      reconcile: () => Promise.resolve({ found: false }),
    });
    const tokenRunner = createActionRunner({
      runtime: t.runtime,
      clients,
      stores,
      actions: [withToken],
    });
    const bad = approvalItemKey(randomUUID(), 0);
    await expect(
      tokenRunner.runAction(
        withToken,
        { orderId: '1', note: 'x', accessToken: ACCESS_TOKEN },
        {
          idempotencyKey: bad,
          storeId: FAKE_STORE,
          actorId: null,
          subject: subjectOf(randomUUID()),
        },
      ),
    ).rejects.toThrow(/不能带凭证或令牌/);
    expect(await attemptOf(bad)).toBeUndefined();
  });
});
