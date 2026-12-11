import {
  EDIT_LOCK_IDLE_MS,
  modelBreakerCardSchema,
  notificationListSchema,
  type InboxTicket,
} from '@forcome/contracts';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  onModelAvailabilityChanged,
  pipelineBackfillJob,
  pipelineBacklog,
  pipelineJob,
  RECOVERED_NOTICE,
  recoveryRerunJob,
  startPipelineRun,
  type PipelineOutcome,
} from '../src/modules/ai';
import { riskSignalConfig } from '../src/modules/ai/schema';
import { transaction } from '../src/modules/core';
import { modelAvailabilityWatchJob } from '../src/modules/integration';
import { modelBreaker } from '../src/modules/integration/schema';
import type { ApiClient } from './api-client';
import { iso, plus, REAL_COMPUTE, startTriageBench, type TriageBench } from './triage-bench';

/*
 * 模型不可用、「AI 未处理」与恢复补跑（合并期待办 18；规格 4.6、4.0 看门狗 ② ③、3.8 ai.recovery_rerun、1.8「工单 · 分诊中（SLA 将
 * 到）」「工单 · 转人工 · AI 未处理」，PRD E-03、AC-AI-13、15、16，口径 #75）。主备都不可用由 Fake 模型注入（triage 的备用还没过硬
 * 规则层，等于没有备用）；流水线任务由用例一次一次直接跑，时钟按 E-03 的 1、5、15 分钟推。时钟只往前走，各用例隔开几天。
 */

let b: TriageBench;

beforeAll(async () => {
  b = await startTriageBench('2026-09-12T09:00:00+08:00');
});

afterAll(async () => {
  await b.t.close();
});

beforeEach(async () => {
  await b.reset();
});

async function watchModels(when: string | Date) {
  b.t.clock.set(iso(when));
  await b.t.enqueue(modelAvailabilityWatchJob, {});
  await b.t.runJobs({ only: [modelAvailabilityWatchJob.name] });
}

/** triage 的主模型熔断（没有备用）满 10 分钟：报「AI 起草暂不可用」 */
async function outage(since: string) {
  b.down = true;
  await b.t.runtime.db
    .insert(modelBreaker)
    .values({
      use: 'triage',
      model: 'deepseek-v4.1-flash',
      state: 'open',
      openedAt: new Date(since),
      probeAt: plus(since, 5),
      updatedAt: new Date(since),
    })
    .onConflictDoNothing();
  await watchModels(since);
  await watchModels(plus(since, 10));
}

/** 模型恢复：熔断关上，每分钟的扫描看到、发「已恢复」的事件（订阅还没处理） */
async function restored(when: string) {
  b.down = false;
  await b.t.runtime.db.delete(modelBreaker);
  await watchModels(when);
}

async function noticesOf(client: ApiClient, type: string, since: string) {
  const res = await client.get('/api/notifications');
  expect(res.status).toBe(200);
  return notificationListSchema
    .parse(await res.json())
    .items.filter((n) => n.type === type && Date.parse(n.createdAt) >= Date.parse(since));
}

const attemptsOf = (handoff: InboxTicket['handoff']) =>
  handoff?.ai?.attempts.map((a) => [
    a.attempt,
    iso(a.at),
    a.tried.map((m) => `${m.model} ${m.outcome}`),
  ]);

describe('模型不可用（E-03、AC-AI-13、AC-AI-15）', () => {
  it('AC-AI-13：关键词照常拦截，不等模型；没命中的保持分诊中，1、5、15 分钟后重试，用尽转人工标「AI 未处理」，可人工回复；P26 写排队等 AI 的来信', async () => {
    b.down = true;
    const smoke = await b.pending({
      buyer: 'Dan Smoke',
      text: 'My vacuum caught fire.',
      at: '2026-09-12T10:00:00+08:00',
    });
    await b.runPipeline(smoke);
    expect(await b.ticketRow(smoke.ticketId)).toMatchObject({
      status: 'handoff',
      handoff_reason: 'risk_signal',
      ai_unprocessed: false,
    });
    expect(await pipelineBacklog.backlog(b.t.runtime.db)).toBeNull();

    const T = '2026-09-12T10:10:00+08:00';
    const letter = await b.pending({ buyer: 'Dee Down', text: 'Has my order shipped?', at: T });
    await b.runPipeline(letter);
    expect((await b.ticketRow(letter.ticketId)).status).toBe('triage');
    expect(await b.queueItem(letter.number)).toMatchObject({
      status: 'triage',
      aiRetryAt: iso(plus(T, 1)),
      aiUnprocessed: false,
    });
    // P26 模型熔断卡最后一行：在等模型重试的来信封数与最早到达时刻
    const card = async () => {
      const res = await b.admin.get('/api/system/model-breakers');
      expect(res.status).toBe(200);
      return modelBreakerCardSchema.parse(await res.json()).backlog;
    };
    expect(await card()).toEqual({ count: 1, earliest: iso(T) });

    const retries: string[] = [];
    for (const minutes of [1, 5, 15]) {
      b.t.clock.set(plus(T, minutes));
      await b.runPipeline(letter);
      const run = (await b.runsOf(letter.ticketId))[0]!;
      retries.push(run.next_attempt_at ? iso(run.next_attempt_at) : run.status);
    }
    expect(retries).toEqual([iso(plus(T, 5)), iso(plus(T, 15)), 'done']);
    expect(await b.ticketRow(letter.ticketId)).toMatchObject({
      status: 'handoff',
      handoff_reason: 'ai_unprocessed',
      ai_unprocessed: true,
    });
    expect((await b.queueItem(letter.number))?.aiUnprocessed).toBe(true);
    expect(await card()).toBeNull();

    // 收件箱横幅的明细：四次尝试、每次打过的模型
    const { handoff } = await b.inboxTicket(letter.number);
    expect(handoff).toMatchObject({ reason: 'ai_unprocessed' });
    expect(attemptsOf(handoff)).toEqual(
      [0, 1, 5, 15].map((minutes, i) => [
        i + 1,
        iso(plus(T, minutes)),
        ['deepseek-v4.1-flash server_error'],
      ]),
    );
    await b.holdEditLock(letter.number);
  });

  it('SLA 剩余不足 2 小时：失败一次就转人工「AI 未处理」，不再等', async () => {
    b.down = true;
    const T = '2026-09-12T11:00:00+08:00';
    const letter = await b.pending({ buyer: 'Sal Sla', text: 'Has my order shipped?', at: T });
    // 亚马逊 SLA 24 小时：22 小时 1 分后才轮到它跑
    b.t.clock.set(plus(T, 22 * 60 + 1));
    await b.runPipeline(letter);
    expect(await b.ticketRow(letter.ticketId)).toMatchObject({
      status: 'handoff',
      ai_unprocessed: true,
    });
    expect((await b.runsOf(letter.ticketId))[0]).toMatchObject({
      status: 'done',
      model_attempt: 1,
    });
  });

  it('AC-AI-15：主备都不可用满 10 分钟，收件箱挂黄色横幅，管理员与客服主管收到一次通知；恢复后撤下', async () => {
    const T = '2026-09-13T12:00:00+08:00';
    b.t.clock.set(T);
    expect((await b.inboxQueue()).aiUnavailable).toBe(false);
    await outage(T);
    expect((await b.inboxQueue()).aiUnavailable).toBe(true);
    await b.t.runJobs({ only: b.except(pipelineJob, pipelineBackfillJob) });
    const supervisor = await b.t.loginAs('客服主管');
    for (const client of [b.admin, supervisor]) {
      expect(await noticesOf(client, 'ai_unavailable', T)).toHaveLength(1);
    }
    await restored('2026-09-13T12:30:00+08:00');
    expect((await b.inboxQueue()).aiUnavailable).toBe(false);
    await b.t.runJobs();
  });
});

describe('恢复补跑 ai.recovery_rerun（E-03、AC-AI-16；口径 #75 的三个条件）', () => {
  it('AC-AI-16：没人处理的回到分诊中补跑、去掉「AI 未处理」；坐席在写的不补跑；跑完发「AI 起草已恢复」，写补出的草稿数（只站内）', async () => {
    const T = '2026-09-14T10:00:00+08:00';
    const free = await b.unprocessed({ buyer: 'Rose Rerun', text: 'Has it shipped?', at: T });
    const busy = await b.unprocessed({
      buyer: 'Ben Busy',
      text: 'Has it shipped?',
      at: plus(T, 30),
    });
    await outage('2026-09-14T11:00:00+08:00');
    await b.t.runJobs();
    b.t.clock.set('2026-09-14T11:29:00+08:00');
    await b.holdEditLock(busy.number);
    b.withDrafts();
    await restored('2026-09-14T11:30:00+08:00');
    await b.t.runJobs();

    expect(await b.ticketRow(free.ticketId)).toMatchObject({
      status: 'draft_review',
      ai_unprocessed: false,
    });
    expect(await b.triggersOf(free.ticketId)).toEqual([
      ['inbound', 'done'],
      ['recovery_rerun', 'done'],
    ]);
    const { rows } = await b.t.runtime.db.execute<{ event: string; to_status: string }>(sql`
      SELECT event, to_status FROM ticket.status_change
       WHERE ticket_id = ${free.ticketId} ORDER BY id`);
    expect(rows.map((r) => `${r.event} → ${r.to_status}`).slice(-2)).toEqual([
      'recovery_rerun → triage',
      'triage_draft_ready → draft_review',
    ]);
    expect(await b.ticketRow(busy.ticketId)).toMatchObject({
      status: 'handoff',
      handoff_reason: 'ai_unprocessed',
      ai_unprocessed: true,
    });
    expect(await b.triggersOf(busy.ticketId)).toEqual([['inbound', 'done']]);

    const supervisor = await b.t.loginAs('客服主管');
    for (const client of [b.admin, supervisor]) {
      const notices = await noticesOf(client, 'ai_recovered', T);
      expect(notices.map((n) => [n.title, n.body, n.object.label])).toEqual([
        ['AI 起草已恢复', '已补出草稿 1 张', 'P26 · 模型调用'],
      ]);
    }
    expect(await noticesOf(b.agent, 'ai_recovered', T)).toEqual([]);
    const { rows: ding } = await b.t.runtime.db.execute<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM core.work_notification WHERE type = 'ai_recovered'`);
    expect(ding).toEqual([{ n: 0 }]);
  });

  it('这一批还没跑完就不发：每分钟再看一次，跑完才发', async () => {
    const T = '2026-09-15T10:00:00+08:00';
    const letter = await b.unprocessed({ buyer: 'Wanda Wait', text: 'Has it shipped?', at: T });
    await outage('2026-09-15T10:30:00+08:00');
    await b.t.runJobs({ only: b.except(recoveryRerunJob, pipelineBackfillJob) });
    await restored('2026-09-15T11:00:00+08:00');
    await b.t.runJobs({ only: [onModelAvailabilityChanged.name] });
    await b.t.runJobs({ only: [recoveryRerunJob.name], limit: 3 });
    expect(await b.triggersOf(letter.ticketId)).toContainEqual(['recovery_rerun', 'running']);
    expect(await noticesOf(b.admin, 'ai_recovered', T)).toEqual([]);
    const { rows } = await b.t.runtime.db.execute<{ delay: number }>(sql`
      SELECT round(extract(epoch FROM start_after - created_on))::int AS delay FROM pgboss.job
       WHERE name = ${recoveryRerunJob.name} AND state = 'created'`);
    expect(rows).toEqual([{ delay: 60 }]);
    await b.t.runJobs();
    expect((await noticesOf(b.admin, 'ai_recovered', T)).map((n) => n.body)).toEqual([
      RECOVERED_NOTICE.body(0),
    ]);
  });

  it('条件：没有未回复的来信 → 留在转人工、保留「AI 未处理」', async () => {
    const T = '2026-09-16T10:00:00+08:00';
    const letter = await b.unprocessed({ buyer: 'Rob Replied', text: 'Has it shipped?', at: T });
    b.down = false;
    await b.t.runtime.db.execute(sql`
      UPDATE ticket.ticket_message SET first_reply_at = ${iso(plus(T, 25))}
       WHERE channel_message_id = ${letter.messageId}`);
    await b.watchdog(plus(T, 30));
    expect(await b.triggersOf(letter.ticketId)).toEqual([['inbound', 'done']]);
    expect(await b.ticketRow(letter.ticketId)).toMatchObject({
      status: 'handoff',
      handoff_reason: 'ai_unprocessed',
      ai_unprocessed: true,
    });
  });

  it('条件：有人持编辑锁（坐席开始手写就是持锁）→ 留在转人工、保留「AI 未处理」；满 5 分钟没有操作才算放下', async () => {
    const T = '2026-09-17T10:00:00+08:00';
    const letter = await b.unprocessed({ buyer: 'Lee Locked', text: 'Has it shipped?', at: T });
    b.down = false;
    b.t.clock.set(plus(T, 30));
    await b.holdEditLock(letter.number);
    await b.watchdog(plus(T, 34));
    expect(await b.triggersOf(letter.ticketId)).toEqual([['inbound', 'done']]);
    expect(await b.ticketRow(letter.ticketId)).toMatchObject({
      status: 'handoff',
      ai_unprocessed: true,
    });
    await b.watchdog(plus(T, 31 + EDIT_LOCK_IDLE_MS / 60_000));
    expect(await b.triggersOf(letter.ticketId)).toContainEqual(['recovery_rerun', 'running']);
    await b.t.runJobs();
    expect((await b.ticketRow(letter.ticketId)).ai_unprocessed).toBe(false);
  });

  it('条件：坐席在排上之后、开始之前才动手写 → 补跑任务开始时再核一次，丢弃、保留「AI 未处理」', async () => {
    const T = '2026-09-18T10:00:00+08:00';
    const letter = await b.unprocessed({ buyer: 'Rae Race', text: 'Has it shipped?', at: T });
    b.down = false;
    await b.watchdog(plus(T, 30));
    expect(await b.triggersOf(letter.ticketId)).toContainEqual(['recovery_rerun', 'running']);
    await b.holdEditLock(letter.number);
    await b.t.runJobs();
    expect((await b.runsOf(letter.ticketId)).at(-1)).toMatchObject({
      trigger: 'recovery_rerun',
      status: 'discarded',
      discarded_premise: 'not_in_triage',
    });
    expect(await b.ticketRow(letter.ticketId)).toMatchObject({
      status: 'handoff',
      handoff_reason: 'ai_unprocessed',
      ai_unprocessed: true,
    });
  });

  it('补跑隔了一周：「next Tuesday」仍从来信到达那天起算', async () => {
    // 2026-09-21 是周一；补跑在 09-28 之后
    const T = '2026-09-21T22:00:00+08:00';
    const letter = await b.unprocessed({
      buyer: 'Tess Tuesday',
      text: 'I need it by next Tuesday.',
      at: T,
    });
    b.down = false;
    b.answer = () => ({
      primaryIntent: 'order_status',
      deadline: {
        kind: 'weekday',
        excerpt: 'by next Tuesday',
        date: null,
        weekday: 'tuesday',
        days: null,
      },
    });
    await b.watchdog(plus(T, 8 * 24 * 60));
    await b.t.runJobs();
    expect(await b.ticketRow(letter.ticketId)).toMatchObject({
      due_date: '2026-09-22',
      urgency: 'high',
      handoff_reason: 'triage_result',
      ai_unprocessed: false,
    });
  });
});

describe('ai.triage_watchdog ②；1.8「工单 · 分诊中（SLA 将到）」', () => {
  it('事件没送到（流水线任务丢了）：SLA 剩余不足 2 小时，没有草稿也没有排队中的自动发送 → 转人工「AI 未处理」；还有 2 小时以上的不动', async () => {
    const T = '2026-10-01T10:00:00+08:00';
    const letter = await b.pending({ buyer: 'Wes Watch', text: 'Has it shipped?', at: T });
    await b.t.dropJobs(pipelineJob);
    await b.watchdog(plus(T, 10));
    expect((await b.ticketRow(letter.ticketId)).status).toBe('triage');
    await b.watchdog(plus(T, 22 * 60 + 1));
    expect(await b.ticketRow(letter.ticketId)).toMatchObject({
      status: 'handoff',
      handoff_reason: 'ai_unprocessed',
      ai_unprocessed: true,
    });
    // 在人手上：收件箱的转人工里，标着「AI 未处理」
    expect(await b.queueItem(letter.number)).toMatchObject({
      status: 'handoff',
      aiUnprocessed: true,
    });
  });

  it('处理者抛错直到重试用尽：同样由扫描交给人', async () => {
    const T = '2026-10-03T10:00:00+08:00';
    b.t.clock.set(T);
    b.mail({ buyer: 'Xan Exhaust', text: 'Has it shipped?', at: T });
    await b.t.runJobs({ only: b.except(pipelineJob, pipelineBackfillJob) });
    const letter = await b.letterOf('Xan Exhaust');
    expect((await b.t.exhaustJobs(pipelineJob)).jobs).toBeGreaterThan(0);
    await b.watchdog(plus(T, 22 * 60 + 1));
    expect(await b.ticketRow(letter.ticketId)).toMatchObject({
      status: 'handoff',
      ai_unprocessed: true,
    });
    expect((await b.inboxTicket(letter.number)).handoff).toMatchObject({
      reason: 'ai_unprocessed',
    });
  });

  it('正在算的（running、最近一次活动在 15 分钟内）不抢：流水线自己提交，结果照常写上', async () => {
    const T = '2026-10-06T10:00:00+08:00';
    const letter = await b.pending({ buyer: 'Rae Running', text: 'Has it shipped?', at: T });
    b.t.clock.set(plus(T, 22 * 60 + 1));
    const seen: string[] = [];
    b.compute = async (context) => {
      await b.watchdog(b.t.clock.now());
      seen.push((await b.ticketRow(letter.ticketId)).status);
      return REAL_COMPUTE(context);
    };
    await b.runPipeline(letter);
    expect(seen).toEqual(['triage']);
    expect(await b.ticketRow(letter.ticketId)).toMatchObject({
      status: 'handoff',
      handoff_reason: 'triage_result',
      ai_unprocessed: false,
    });
  });

  it('正在算的停住了：满 15 分钟没有活动判死，同一轮 ② 照转；停住的计算之后不再提交', async () => {
    const T = '2026-10-07T10:00:00+08:00';
    const letter = await b.pending({ buyer: 'Sid Stuck', text: 'Has it shipped?', at: T });
    b.t.clock.set(plus(T, 22 * 60 + 1));
    let reached!: () => void;
    const started = new Promise<void>((resolve) => (reached = resolve));
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    b.compute = async (context) => {
      reached();
      await held;
      return REAL_COMPUTE(context);
    };
    const job = b.runPipeline(letter);
    await started;
    await b.watchdog(plus(T, 22 * 60 + 10));
    expect((await b.ticketRow(letter.ticketId)).status).toBe('triage');
    await b.watchdog(plus(T, 22 * 60 + 17));
    expect(await b.triggersOf(letter.ticketId)).toEqual([['inbound', 'degraded']]);
    expect(await b.ticketRow(letter.ticketId)).toMatchObject({
      status: 'handoff',
      handoff_reason: 'ai_unprocessed',
      ai_unprocessed: true,
    });
    release();
    await job;
    expect(await b.ticketRow(letter.ticketId)).toMatchObject({
      handoff_reason: 'ai_unprocessed',
      ai_unprocessed: true,
    });
  });

  it('在等模型重试（waiting_model）的照旧直接转：模型那边几时好不知道，SLA 不等', async () => {
    const T = '2026-10-08T10:00:00+08:00';
    const letter = await b.pending({ buyer: 'Wyn Waiting', text: 'Has it shipped?', at: T });
    b.t.clock.set(plus(T, 21 * 60 + 50));
    b.compute = () =>
      Promise.resolve<PipelineOutcome>({
        kind: 'model_unavailable',
        step: 'triage',
        message: '模拟：429',
        retryAfterMs: 20 * 60_000,
      });
    await b.runPipeline(letter);
    expect(await b.triggersOf(letter.ticketId)).toEqual([['inbound', 'waiting_model']]);
    await b.t.dropJobs(pipelineJob);
    await b.watchdog(plus(T, 22 * 60 + 1));
    // 运行记录还没过下次重试时刻，没判死；工单照转
    expect(await b.triggersOf(letter.ticketId)).toEqual([['inbound', 'waiting_model']]);
    expect(await b.ticketRow(letter.ticketId)).toMatchObject({
      status: 'handoff',
      handoff_reason: 'ai_unprocessed',
      ai_unprocessed: true,
    });
  });

  it('SLA 早已过期的工单客户再来信（risk-banner「高价值 · Marcus Lee」的时序）：流水线算的时候看门狗跑一轮也不抢，高价值信号与优先级照常写上', async () => {
    // 示例订单 113-9988776-5544332（Marcus Lee，$59.99）；阈值先改到 $50（同 e2e），用完改回
    const T = '2026-10-09T10:00:00+08:00';
    const first = await b.deliver({
      buyer: 'Marcus Lee',
      text: 'Received the wrong color, I ordered black. Order 113-9988776-5544332.',
      at: T,
    });
    expect((await b.ticketRow(first.ticketId)).status).toBe('handoff');
    await b.t.runtime.db.update(riskSignalConfig).set({ highValueThresholdUsd: 50 });
    try {
      // 第一封没人回、SLA 早过了；客户 26 小时后又来信
      const second = await b.pending({
        buyer: 'Marcus Lee',
        n: 2,
        text: 'Just checking in: I still have the grey one here. When will the black V2 ship? Order 113-9988776-5544332.',
        at: plus(T, 26 * 60),
      });
      expect(second.ticketId).toBe(first.ticketId);
      const seen: string[] = [];
      b.compute = async (context) => {
        await b.watchdog(plus(T, 26 * 60 + 0.05));
        seen.push((await b.ticketRow(second.ticketId)).status);
        return REAL_COMPUTE(context);
      };
      await b.runPipeline(second);
      expect(seen).toEqual(['triage']);
      expect(await b.ticketRow(second.ticketId)).toMatchObject({
        status: 'handoff',
        handoff_reason: 'risk_signal',
        priority: 'high',
        ai_unprocessed: false,
      });
      expect((await b.inboxTicket(second.number)).handoff?.signals).toEqual([
        expect.objectContaining({ code: 'high_value' }),
      ]);
    } finally {
      await b.t.runtime.db.update(riskSignalConfig).set({ highValueThresholdUsd: 300 });
    }
  });

  it('正在恢复补跑的（运行记录没结束）等它出结果，不按 SLA 再转一次', async () => {
    const T = '2026-10-05T10:00:00+08:00';
    const letter = await b.unprocessed({ buyer: 'Yan Short', text: 'Has it shipped?', at: T });
    b.down = false;
    b.t.clock.set(plus(T, 23 * 60));
    const runId = (await transaction(b.t.runtime, (tx) =>
      startPipelineRun(tx, {
        ticketId: letter.ticketId,
        messageId: letter.messageId,
        trigger: 'recovery_rerun',
      }),
    ))!;
    const seen: string[] = [];
    b.compute = async (context) => {
      await b.watchdog(b.t.clock.now());
      seen.push((await b.ticketRow(letter.ticketId)).status);
      return REAL_COMPUTE(context);
    };
    await b.runPipeline({ ticketId: letter.ticketId, runId }, pipelineBackfillJob.name);
    expect(seen).toEqual(['triage']);
    expect(await b.ticketRow(letter.ticketId)).toMatchObject({
      status: 'handoff',
      handoff_reason: 'triage_result',
      ai_unprocessed: false,
    });
  });
});

describe('ai.triage_watchdog ③；1.8「工单 · 转人工 · AI 未处理」', () => {
  it('掐掉模型恢复的事件：看门狗把满足条件、没补跑过的排进补跑队列；模型还不可用时不排；每封只补跑一次', async () => {
    const T = '2026-10-10T10:00:00+08:00';
    const letter = await b.unprocessed({ buyer: 'Zoe Third', text: 'Has it shipped?', at: T });
    await outage('2026-10-10T11:00:00+08:00');
    await b.t.runJobs();
    await b.watchdog('2026-10-10T11:15:00+08:00');
    expect(await b.triggersOf(letter.ticketId)).toEqual([['inbound', 'done']]);

    await restored('2026-10-10T11:30:00+08:00');
    expect(await b.t.dropJobs(onModelAvailabilityChanged)).toBe(1);
    await b.watchdog('2026-10-10T11:35:00+08:00');
    expect(await b.triggersOf(letter.ticketId)).toEqual([
      ['inbound', 'done'],
      ['recovery_rerun', 'running'],
    ]);
    const { rows } = await b.t.runtime.db.execute<{ name: string }>(sql`
      SELECT name FROM pgboss.job WHERE state = 'created' AND name LIKE 'ai.pipeline%'
         AND data->>'ticketId' = ${letter.ticketId}`);
    expect(rows).toEqual([{ name: pipelineBackfillJob.name }]);
    await b.t.runJobs();
    expect(await b.ticketRow(letter.ticketId)).toMatchObject({
      status: 'handoff',
      handoff_reason: 'triage_result',
      ai_unprocessed: false,
    });
    await b.watchdog('2026-10-10T11:40:00+08:00');
    expect(await b.triggersOf(letter.ticketId)).toHaveLength(2);
  });

  it('恢复补跑的处理者抛错直到重试用尽：看门狗 ③ 照样排上', async () => {
    const T = '2026-10-12T10:00:00+08:00';
    const letter = await b.unprocessed({ buyer: 'Abe Exhaust', text: 'Has it shipped?', at: T });
    await outage('2026-10-12T11:00:00+08:00');
    await b.t.runJobs();
    await restored('2026-10-12T11:30:00+08:00');
    await b.t.runJobs({ only: [onModelAvailabilityChanged.name] });
    expect((await b.t.exhaustJobs(recoveryRerunJob)).jobs).toBe(1);
    expect(await b.triggersOf(letter.ticketId)).toEqual([['inbound', 'done']]);
    await b.watchdog('2026-10-12T11:35:00+08:00');
    await b.t.runJobs();
    expect(await b.triggersOf(letter.ticketId)).toEqual([
      ['inbound', 'done'],
      ['recovery_rerun', 'done'],
    ]);
  });

  it('补跑自己卡住（处理者抛错用尽）：工单回到分诊中没人接，由看门狗 ① 补排、再卡住转人工，仍标「AI 未处理」', async () => {
    const T = '2026-10-14T10:00:00+08:00';
    const letter = await b.unprocessed({ buyer: 'Amy Again', text: 'Has it shipped?', at: T });
    b.down = false;
    await b.watchdog(plus(T, 30));
    b.compute = () => Promise.reject(new Error('模拟：处理者抛错'));
    await b.t.runJobs({ allowFailures: true });
    expect((await b.ticketRow(letter.ticketId)).status).toBe('triage');
    await b.t.exhaustJobs(pipelineBackfillJob);
    await b.watchdog(plus(T, 46));
    expect(await b.triggersOf(letter.ticketId)).toEqual([
      ['inbound', 'done'],
      ['recovery_rerun', 'degraded'],
      ['stuck_retrigger', 'running'],
    ]);
    await b.t.exhaustJobs(pipelineJob);
    await b.watchdog(plus(T, 62));
    expect(await b.ticketRow(letter.ticketId)).toMatchObject({
      status: 'handoff',
      handoff_reason: 'ai_unprocessed',
      ai_unprocessed: true,
    });
  });
});
