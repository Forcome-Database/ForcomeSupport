import { randomUUID } from 'node:crypto';
import { amazonDomains } from '@forcome/contracts';
import { getDemoFixture } from '@forcome/fixtures';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createJobHandlers } from '../src/jobs';
import {
  aiSelfCheckProbe,
  createPipelineHandlers,
  onInboundReady,
  pipelineBackfillJob,
  pipelineJob,
  reassessSendMode,
  startPipelineRun,
  triageWatchdogJob,
  type PipelineCompute,
  type PipelineDeps,
  type PipelineOutcome,
} from '../src/modules/ai';
import { sendOutboundJob } from '../src/modules/channel';
import {
  DEFAULT_ALERT_SETTINGS,
  silentLogger,
  systemActor,
  transaction,
  type Actor,
  type AnyJobHandler,
  type JobContext,
} from '../src/modules/core';
import { gmailClient, type FakeGmail, type FakeMailInput } from '../src/modules/integration';
import {
  applyTransition,
  claimTicket,
  lockTicketForPipeline,
  onInboundReceived,
  onOutboundSent,
  reassignTicket,
  sendReply,
} from '../src/modules/ticket';
import { mergeInbound } from '../src/modules/ticket/merge';
import { handleOutboundSent } from '../src/modules/ticket/outbound-replies';
import { startTestHarness, type TestHarness } from './harness';
import { interleave } from './tx-barrier';

/*
 * AI 流水线骨架（合并期待办 13；规格 4.0、4.1 ⓪、5.3 两行、1.8 前两行，PRD AC-AI-52）：
 * - 第 02 张流水线桩的订阅由 ai.on_inbound_ready 接手：写运行记录、排进 ai.pipeline，提交段转人工（计算段由测试注入，一律转人工）；
 * - 提交段三条前提逐条（计算期间转人工、又来信、我方回复发出），与无关改动并存；提交时重判发送方式的挂点；
 * - ai.triage_watchdog ①：补排一次再转人工；运行记录判死只看它自己（running 15 分钟没有活动、waiting_model 过下次重试时刻 2 分钟）；
 *   自动发送在 E-04 重试期间不补排（S-2）；
 * - 补跑让出实时（N-C1、S-7）；等模型（E-03 时间线，用尽转人工）；
 * - 5.3「流水线进行中 vs 客户又来信」「vs 我方回复发出」「vs 认领、改派」（待办 14）的两事务屏障测试；
 * - 1.8「工单 · 分诊中（流水线未出结果）」「流水线运行记录 · running、waiting_model」：掐掉正常推进，断言兜底扫描推进或交给人。
 * 计算段由测试注入（compute）：要「计算期间」做点什么的，计算段停在一道闸上，测试做完再放行；流水线任务直接调处理者（不经 runJobs），
 * 免得与测试里同时跑的其余任务抢同一个队列。来信与回复都是示例店铺 Forcome Auto 的亚马逊买家消息（Fake Gmail）。
 */

const fixture = getDemoFixture();
const AUTO = fixture.stores.find((s) => s.name === 'Forcome Auto')!;
const RELAY_US = amazonDomains.US.relay;
const liTing = fixture.members.find((m) => m.name === '李婷')!;
const chenChen = fixture.members.find((m) => m.name === '陈晨')!;
const zhouMin = fixture.members.find((m) => m.name === '周敏')!;
type MemberActor = Extract<Actor, { kind: 'member' }>;
const LI_TING: MemberActor = {
  kind: 'member',
  memberId: liTing.id,
  name: liTing.name,
  roles: ['agent'],
  ip: null,
  source: 'intranet',
};
/** 客服主管周敏（改派） */
const ZHOU_MIN: MemberActor = {
  kind: 'member',
  memberId: zhouMin.id,
  name: zhouMin.name,
  roles: ['supervisor'],
  ip: null,
  source: 'intranet',
};
const slug = (buyer: string) => buyer.toLowerCase().replace(/\W+/g, '.');
const relayOf = (buyer: string) => `${slug(buyer)}@${RELAY_US}`;
const rfcOf = (buyer: string, n: number) => `<${slug(buyer)}-${n}@buyer.example>`;
const at = (iso: string, minutes = 0, seconds = 0) =>
  new Date(new Date(iso).getTime() + minutes * 60_000 + seconds * 1000);
const iso = (value: Date | string) => new Date(value).toISOString();

function letter(buyer: string, n: number, sentAt: Date | string): FakeMailInput {
  return {
    to: AUTO.mailbox,
    from: { name: buyer, address: relayOf(buyer) },
    subject: 'Question about my order',
    text: `Hello from ${buyer} (${n})`,
    at: sentAt,
    messageId: rfcOf(buyer, n),
  };
}

/** 店铺邮箱「已发送」里回第 n 封来信的我方回信（系统外回复：坐席在店铺邮箱里直接回的） */
function externalReply(buyer: string, n: number, sentAt: Date | string) {
  return {
    from: AUTO.mailbox,
    to: relayOf(buyer),
    subject: 'Re: Question about my order',
    text: `Hi ${buyer}`,
    at: sentAt,
    headers: { 'In-Reply-To': rfcOf(buyer, n) },
  };
}

/** 一道闸：计算段走到 wait() 停住，测试 await reached 之后做事，再 release() 放行 */
function gate() {
  let reach!: () => void;
  let release!: () => void;
  const reached = new Promise<void>((resolve) => (reach = resolve));
  const opened = new Promise<void>((resolve) => (release = resolve));
  return {
    reached,
    release,
    async wait() {
      reach();
      await opened;
    },
  };
}

let t: TestHarness;
let gmail: FakeGmail;
let pipelineHandlers: AnyJobHandler[] = [];
let allQueues: string[] = [];
/** 只测流水线的骨架：不分诊，一律转人工（真实的分诊在 triage.int.test.ts） */
const handOff: PipelineCompute = () =>
  Promise.resolve({ kind: 'handoff', reason: 'triage_result' });
/** 本用例的计算段与「写回复」的提交（第 21 张给）；每个用例开始时复位为一律转人工 */
let compute: PipelineCompute = handOff;
let commitReply: NonNullable<PipelineDeps['commitReply']> = () =>
  Promise.reject(new Error('本用例没有给 commitReply'));

const PIPELINE_QUEUES: readonly string[] = [
  onInboundReady.name,
  pipelineJob.name,
  pipelineBackfillJob.name,
];

beforeAll(async () => {
  t = await startTestHarness({
    now: '2026-10-12T09:00:00+08:00',
    jobHandlers: (deps) => {
      pipelineHandlers = createPipelineHandlers({
        clients: deps.clients,
        compute: (context) => compute(context),
        commitReply: (tx, input) => commitReply(tx, input),
      });
      const handlers = [
        ...createJobHandlers(deps).filter((h) => !PIPELINE_QUEUES.includes(h.job.name)),
        ...pipelineHandlers,
      ];
      allQueues = handlers.map((h) => h.job.name);
      return handlers;
    },
  });
  await t.loadFixtures();
  await t.useGmailForFixtureMailboxes();
  gmail = t.clients.fake(gmailClient);
  await t.runJobs();
});

afterAll(async () => {
  await t.close();
});

beforeEach(() => {
  compute = handOff;
  commitReply = () => Promise.reject(new Error('本用例没有给 commitReply'));
});

/** 除了这些队列之外都跑到空闲（默认不跑两个流水线队列：流水线任务由用例直接调处理者） */
function exceptQueues(...excluded: string[]): string[] {
  const skip = new Set([pipelineJob.name, pipelineBackfillJob.name, ...excluded]);
  return allQueues.filter((name) => !skip.has(name));
}

function context(): JobContext {
  return {
    jobId: randomUUID(),
    runtime: t.runtime,
    logger: silentLogger,
    signal: new AbortController().signal,
    lastAttempt: false,
  };
}

function handlerOf(queue: string): AnyJobHandler {
  const handler = pipelineHandlers.find((h) => h.job.name === queue);
  if (!handler) throw new Error(`没有处理者：${queue}`);
  return handler;
}

/** 直接跑一次流水线任务（实时或补跑），不经 pg-boss 取任务 */
function runPipeline(run: { ticketId: string; runId: string }, queue = pipelineJob.name) {
  return handlerOf(queue).handle({ ticketId: run.ticketId, runId: run.runId }, context());
}

interface Letter {
  readonly ticketId: string;
  readonly number: string;
  readonly messageId: string;
}

/** 认领、改派的目标（示例店铺 Forcome Auto 的工单） */
function ownerTarget(found: { ticketId: string; number: string }) {
  return { id: found.ticketId, number: found.number, storeId: AUTO.id };
}

/** 某封来信（按 Message-ID）：入库的 id、所在工单 */
async function letterOf(rfcMessageId: string): Promise<Letter> {
  const { rows } = await t.runtime.db.execute<{
    message_id: string;
    ticket_id: string;
    number: string;
  }>(sql`
    SELECT m.id AS message_id, k.id AS ticket_id, k.number
      FROM channel.message m
      JOIN ticket.ticket_message tm ON tm.channel_message_id = m.id
      JOIN ticket.ticket k ON k.id = tm.ticket_id
     WHERE m.rfc_message_id = ${rfcMessageId} AND m.direction = 'inbound'`);
  expect(rows, `来信 ${rfcMessageId} 没有归到工单`).toHaveLength(1);
  return { messageId: rows[0]!.message_id, ticketId: rows[0]!.ticket_id, number: rows[0]!.number };
}

/** 收进来但还没归并的来信（channel.message 的 id） */
async function receivedOnly(rfcMessageId: string): Promise<string> {
  const { rows } = await t.runtime.db.execute<{ id: string }>(sql`
    SELECT id FROM channel.message WHERE rfc_message_id = ${rfcMessageId} AND direction = 'inbound'`);
  expect(rows).toHaveLength(1);
  return rows[0]!.id;
}

interface RunRow {
  id: string;
  message_id: string;
  trigger: string;
  status: string;
  discarded_premise: string | null;
  model_attempt: number;
  next_attempt_at: string | null;
  compute_started_at: string | null;
  last_activity_at: string;
  created_at: string;
  result: Record<string, unknown> | null;
  steps: { step: string; startedAt: string; endedAt: string | null }[];
  degradation: { step: string; reason: string; at: string }[];
}

/** 工单的运行记录，按建立先后 */
async function runsOf(ticketId: string): Promise<RunRow[]> {
  const { rows } = await t.runtime.db.execute<RunRow & Record<string, unknown>>(sql`
    SELECT id, message_id, trigger, status, discarded_premise, model_attempt, next_attempt_at,
           compute_started_at, last_activity_at, created_at, result, steps, degradation
      FROM ai.pipeline_run WHERE ticket_id = ${ticketId} ORDER BY created_at, id`);
  return rows;
}

async function ticketRow(ticketId: string) {
  const { rows } = await t.runtime.db.execute<{
    status: string;
    handoff_reason: string | null;
    ai_unprocessed: boolean;
    owner_id: string | null;
    priority: string;
  }>(sql`SELECT status, handoff_reason, ai_unprocessed, owner_id, priority
           FROM ticket.ticket WHERE id = ${ticketId}`);
  return rows[0]!;
}

/** 一封来信的首次回复时刻（SLA 结束逻辑写下的，sla.ts）；还没有为 null */
async function firstReplyOf(messageId: string): Promise<string | null> {
  const { rows } = await t.runtime.db.execute<{ first_reply_at: string | null }>(sql`
    SELECT first_reply_at FROM ticket.ticket_message
     WHERE channel_message_id = ${messageId} AND direction = 'inbound'`);
  expect(rows).toHaveLength(1);
  return rows[0]!.first_reply_at;
}

/** 状态变更：事件、来源状态、目标状态、引起迁移的消息 */
async function statusChanges(ticketId: string) {
  const { rows } = await t.runtime.db.execute<{
    event: string;
    from_status: string | null;
    to_status: string;
    channel_message_id: string | null;
  }>(sql`SELECT event, from_status, to_status, channel_message_id FROM ticket.status_change
          WHERE ticket_id = ${ticketId} ORDER BY id`);
  return rows.map((r) => [r.event, r.from_status, r.to_status, r.channel_message_id]);
}

/** 一封来信到达、归并进分诊中，运行记录写好、ai.pipeline 排上（还没跑） */
async function pending(buyer: string, n: number, sentAt: Date | string) {
  gmail.deliver(letter(buyer, n, sentAt));
  await t.runJobs({ only: exceptQueues() });
  const found = await letterOf(rfcOf(buyer, n));
  const runs = await runsOf(found.ticketId);
  const run = runs.find((r) => r.message_id === found.messageId && r.trigger === 'inbound');
  expect(run, '来信归并后应有一条 inbound 的运行记录').toBeDefined();
  expect(run!.status).toBe('running');
  return { ...found, runId: run!.id };
}

/** 在当前时钟（或给定时刻）像 worker 那样排一次 ai.triage_watchdog 并跑完 */
async function watchdog(when?: Date | string) {
  if (when) t.clock.set(when);
  await t.enqueue(triageWatchdogJob, {});
  await t.runJobs({ only: [triageWatchdogJob.name] });
}

/** 运维告警（worker 自检的 AI 流水线一项）里这张工单的那一条 */
async function stuckAlertOf(ticketId: string) {
  const findings = await aiSelfCheckProbe.check({
    db: t.runtime.db,
    now: t.clock.now(),
    appEnv: 'test',
    settings: DEFAULT_ALERT_SETTINGS,
  });
  return findings.find((f) => f.key === `pipeline_stuck:${ticketId}`) ?? null;
}

const STUB_HANDOFF = { kind: 'handoff', reason: 'triage_result' };

describe('流水线骨架接手桩的订阅（review-05 S3）', () => {
  it('新来信：ai.on_inbound_ready 写运行记录、排进 ai.pipeline，提交段转人工；译文与摘要照排', async () => {
    const T = '2026-10-12T10:05:00+08:00';
    t.clock.set(T);
    gmail.deliver(letter('Ana Pipe', 1, '2026-10-12T10:00:00+08:00'));
    await t.runJobs();
    const l1 = await letterOf(rfcOf('Ana Pipe', 1));
    expect(await ticketRow(l1.ticketId)).toMatchObject({
      status: 'handoff',
      handoff_reason: 'triage_result',
      ai_unprocessed: false,
    });
    expect(await statusChanges(l1.ticketId)).toEqual([
      ['inbound', null, 'triage', l1.messageId],
      ['triage_handoff', 'triage', 'handoff', l1.messageId],
    ]);
    const [run, ...rest] = await runsOf(l1.ticketId);
    expect(rest).toEqual([]);
    expect(run).toMatchObject({
      message_id: l1.messageId,
      trigger: 'inbound',
      status: 'done',
      discarded_premise: null,
      model_attempt: 1,
      next_attempt_at: null,
      result: STUB_HANDOFF,
    });
    expect(iso(run!.compute_started_at!)).toBe(iso(T));
    // 第 6 片的译文与摘要仍在同一个订阅里排
    const { rows } = await t.runtime.db.execute<{ name: string }>(sql`
      SELECT DISTINCT name FROM pgboss.job
       WHERE name IN ('ai.translate', 'ai.summarize') AND data->>'ticketId' = ${l1.ticketId}
       ORDER BY name`);
    expect(rows.map((r) => r.name)).toEqual(['ai.summarize', 'ai.translate']);
  });

  it('「来信 + 触发原因 + trigger_ref」唯一：事件重投不重复建运行记录；兜底补排是另一种触发原因，同一封也只补一次', async () => {
    const l1 = await letterOf(rfcOf('Ana Pipe', 1));
    const start = (trigger: 'inbound' | 'stuck_retrigger') =>
      transaction(t.runtime, (tx) =>
        startPipelineRun(tx, { ticketId: l1.ticketId, messageId: l1.messageId, trigger }),
      );
    expect(await start('inbound')).toBeNull();
    expect(await start('stuck_retrigger')).toEqual(expect.any(String));
    expect(await start('stuck_retrigger')).toBeNull();
    expect((await runsOf(l1.ticketId)).map((r) => r.trigger)).toEqual([
      'inbound',
      'stuck_retrigger',
    ]);
    // 补排的那次照常跑：工单已不在分诊中，开始计算前就记丢弃
    await t.runJobs({ only: [pipelineJob.name] });
    expect((await runsOf(l1.ticketId))[1]).toMatchObject({
      status: 'discarded',
      discarded_premise: 'not_in_triage',
      compute_started_at: null,
    });
  });
});

describe('提交段三条前提逐条（4.0；AC-AI-52）', () => {
  it('① 计算期间坐席转人工 → 这次结果作废（not_in_triage），工单留在坐席转人工的原因', async () => {
    t.clock.set('2026-10-12T11:01:00+08:00');
    const l1 = await pending('Bo Hand', 1, '2026-10-12T11:00:00+08:00');
    const g = gate();
    compute = async () => {
      await g.wait();
      return { kind: 'handoff', reason: 'triage_result' };
    };
    const job = runPipeline(l1);
    await g.reached;
    await transaction(t.runtime, (tx) =>
      applyTransition(tx, l1.ticketId, 'handoff', {
        actor: LI_TING,
        cause: { handoffReason: 'needs_follow_up' },
      }),
    );
    g.release();
    await job;
    expect(await ticketRow(l1.ticketId)).toMatchObject({
      status: 'handoff',
      handoff_reason: 'needs_follow_up',
    });
    expect((await runsOf(l1.ticketId))[0]).toMatchObject({
      status: 'discarded',
      discarded_premise: 'not_in_triage',
    });
  });

  it('② 计算期间客户又来信 → 这次结果作废（new_inbound），按新来信重新处理（AC-AI-52 第二张）', async () => {
    t.clock.set('2026-10-12T12:01:00+08:00');
    const l1 = await pending('Cy Again', 1, '2026-10-12T12:00:00+08:00');
    const g = gate();
    compute = async () => {
      await g.wait();
      return { kind: 'handoff', reason: 'triage_result' };
    };
    const job = runPipeline(l1);
    await g.reached;
    // 计算期间第二封到达、归并（同一时刻的手动时钟：按归入的先后判，不按时刻比）
    gmail.deliver(letter('Cy Again', 2, '2026-10-12T12:01:00+08:00'));
    await t.runJobs({ only: exceptQueues() });
    g.release();
    await job;
    const l2 = await letterOf(rfcOf('Cy Again', 2));
    expect(l2.ticketId).toBe(l1.ticketId);
    let runs = await runsOf(l1.ticketId);
    expect(runs.map((r) => [r.message_id, r.status, r.discarded_premise])).toEqual([
      [l1.messageId, 'discarded', 'new_inbound'],
      [l2.messageId, 'running', null],
    ]);
    expect((await ticketRow(l1.ticketId)).status).toBe('triage');

    // 新来信那次紧接着跑（同一工单串行）：按新来信出结果
    compute = handOff;
    await t.runJobs();
    runs = await runsOf(l1.ticketId);
    expect(runs.map((r) => r.status)).toEqual(['discarded', 'done']);
    expect(await statusChanges(l1.ticketId)).toEqual([
      ['inbound', null, 'triage', l1.messageId],
      ['triage_handoff', 'triage', 'handoff', l2.messageId],
    ]);
  });

  it('③ 计算期间识别到系统外回复 → 作废，工单按回复转等客户（AC-AI-52 第三张）', async () => {
    t.clock.set('2026-10-12T13:01:00+08:00');
    const l1 = await pending('Di Outside', 1, '2026-10-12T13:00:00+08:00');
    const g = gate();
    compute = async () => {
      await g.wait();
      return { kind: 'handoff', reason: 'triage_result' };
    };
    const job = runPipeline(l1);
    await g.reached;
    // 坐席在店铺邮箱里直接回了（系统外回复），同步进来、识别到
    t.clock.set('2026-10-12T13:03:00+08:00');
    gmail.send(externalReply('Di Outside', 1, '2026-10-12T13:02:00+08:00'));
    await t.runJobs({ only: exceptQueues() });
    expect((await ticketRow(l1.ticketId)).status).toBe('awaiting_customer');
    g.release();
    await job;
    expect((await ticketRow(l1.ticketId)).status).toBe('awaiting_customer');
    expect((await runsOf(l1.ticketId))[0]).toMatchObject({
      status: 'discarded',
      discarded_premise: 'not_in_triage',
    });
    expect((await statusChanges(l1.ticketId)).map((c) => c[0])).toEqual([
      'inbound',
      'reply_detected',
    ]);
  });

  /*
   * 本封到达前提交、计算期间才确认发出的回复：排着等 E-04 重试的那种，客户又来信后发出前复核会拦下、不再发出（待办 11，AC-TK-34，
   * 见 outbound-gate.int.test.ts）；这里用已发出、响应前断开（2 分钟后查「已发送」才确认）的演示同一件事
   */
  it('③ 只算覆盖本封的回复：本封到达前就已提交（已发出、响应前断开，等查「已发送」）的回复计算期间才确认发出、只覆盖前一封 → 不算，照常提交（PRD D-06）', async () => {
    const T = '2026-10-12T14:00:00+08:00';
    t.clock.set(at(T, 1));
    gmail.deliver(letter('Eve Queued', 1, T));
    await t.runJobs();
    const l1 = await letterOf(rfcOf('Eve Queued', 1));
    expect((await ticketRow(l1.ticketId)).status).toBe('handoff');
    // 李婷回第一封：Gmail 已发出、响应前断开，结果不明，2 分钟后查「已发送」
    gmail.faults.failNext(
      { kind: 'lost_after_effect' },
      { operation: 'users.messages.send', times: 1 },
    );
    const { outboundId } = await transaction(t.runtime, (tx) =>
      sendReply(tx, {
        ticketId: l1.ticketId,
        inReplyTo: l1.messageId,
        body: 'Hi, we are checking.',
        replyType: 'conclusive',
        senderId: liTing.id,
        idempotencyKey: 'req-eve-1',
        // 测的是发信通道与流水线，不经编辑锁（坐席手动发送的锁核对见 reply-send.int.test.ts）
        manual: false,
      }),
    );
    await t.runJobs({ only: exceptQueues(), allowFailures: true });
    // 客户又来一封（在回复提交之后）：工单回到分诊中
    t.clock.set(at(T, 3));
    const l2 = await pending('Eve Queued', 2, at(T, 2, 30));
    expect((await ticketRow(l1.ticketId)).status).toBe('triage');

    const g = gate();
    compute = async () => {
      await g.wait();
      return { kind: 'handoff', reason: 'triage_result' };
    };
    const job = runPipeline(l2);
    await g.reached;
    // 计算期间，到点查「已发送」查到、记已发出：只结束第一封的 SLA（提交它之前归入的来信），第二封仍未回复，工单留在分诊中（M-03）
    t.clock.set(at(T, 4));
    await t.enqueue(sendOutboundJob, { outboundId });
    await t.runJobs({ only: exceptQueues() });
    expect((await ticketRow(l1.ticketId)).status).toBe('triage');
    expect(iso((await firstReplyOf(l1.messageId))!)).toBe(iso(at(T, 4)));
    expect(await firstReplyOf(l2.messageId)).toBeNull();
    g.release();
    await job;
    // 那封回复不是对本封的回复：本封这次照常提交
    expect((await runsOf(l1.ticketId)).find((r) => r.id === l2.runId)).toMatchObject({
      status: 'done',
      discarded_premise: null,
      result: STUB_HANDOFF,
    });
    expect(await ticketRow(l1.ticketId)).toMatchObject({
      status: 'handoff',
      handoff_reason: 'triage_result',
    });
    expect((await statusChanges(l1.ticketId)).at(-1)).toEqual([
      'triage_handoff',
      'triage',
      'handoff',
      l2.messageId,
    ]);
  });

  it('③ 覆盖本封的回复（在本封之后提交、E-04 重试中）计算期间才发出 → 作废；工单按「回复已发出」转等客户', async () => {
    const T = '2026-10-12T14:30:00+08:00';
    t.clock.set(at(T, 1));
    const l1 = await pending('Ida Covered', 1, T);
    // 坐席在分诊中直接回了本封（提交在本封归入之后），Gmail 503：按 E-04 1 分钟后重试
    t.clock.set(at(T, 2));
    gmail.faults.failNext(
      { kind: 'error', status: 503, message: 'Backend Error' },
      { operation: 'users.messages.send', times: 1 },
    );
    const { outboundId } = await transaction(t.runtime, (tx) =>
      sendReply(tx, {
        ticketId: l1.ticketId,
        inReplyTo: l1.messageId,
        body: 'Hi, your order is on the way.',
        replyType: 'conclusive',
        senderId: liTing.id,
        idempotencyKey: 'req-ida-1',
        // 测的是发信通道与流水线，不经编辑锁（坐席手动发送的锁核对见 reply-send.int.test.ts）
        manual: false,
      }),
    );
    await t.runJobs({ only: exceptQueues(), allowFailures: true });
    expect((await ticketRow(l1.ticketId)).status).toBe('triage');
    expect(await firstReplyOf(l1.messageId)).toBeNull();

    const g = gate();
    compute = async () => {
      await g.wait();
      return { kind: 'handoff', reason: 'triage_result' };
    };
    const job = runPipeline(l1);
    await g.reached;
    // 计算期间重试发出：覆盖本封，结束它的 SLA，没有未回复来信 → 按「回复已发出」转等客户
    t.clock.set(at(T, 3));
    await t.enqueue(sendOutboundJob, { outboundId });
    await t.runJobs({ only: exceptQueues() });
    expect((await ticketRow(l1.ticketId)).status).toBe('awaiting_customer');
    expect(iso((await firstReplyOf(l1.messageId))!)).toBe(iso(at(T, 3)));
    g.release();
    await job;
    // 回复事件先处理完、工单已不在分诊中：照 4.0 表记在前提 ① 下（③ 的情形）
    expect((await runsOf(l1.ticketId))[0]).toMatchObject({
      status: 'discarded',
      discarded_premise: 'not_in_triage',
    });
    expect((await ticketRow(l1.ticketId)).status).toBe('awaiting_customer');
    expect((await statusChanges(l1.ticketId)).map((c) => c[0])).toEqual(['inbound', 'reply_sent']);
  });

  it('计算期间认领、改优先级（改了工单的 version）→ 不碰三条前提，照常提交，负责人与优先级取当前值', async () => {
    t.clock.set('2026-10-12T15:01:00+08:00');
    const l1 = await pending('Fay Claim', 1, '2026-10-12T15:00:00+08:00');
    const g = gate();
    compute = async () => {
      await g.wait();
      return { kind: 'handoff', reason: 'triage_result' };
    };
    const job = runPipeline(l1);
    await g.reached;
    // 计算期间李婷认领（待办 14 的认领，AC-AI-52 补核：负责人保留）；改优先级的接口随第 55 张，这里直接改并加 version
    await claimTicket(t.runtime, LI_TING, ownerTarget(l1));
    await t.runtime.db.execute(sql`
      UPDATE ticket.ticket SET priority = 'high', version = version + 1 WHERE id = ${l1.ticketId}`);
    g.release();
    await job;
    expect(await ticketRow(l1.ticketId)).toMatchObject({
      status: 'handoff',
      handoff_reason: 'triage_result',
      owner_id: liTing.id,
      priority: 'high',
    });
    expect((await runsOf(l1.ticketId))[0]).toMatchObject({ status: 'done', result: STUB_HANDOFF });
  });

  it('提交时按当前值重判发送方式的挂点：计算段判自动发送，发送配置（第 47 张）建好前一律改为待审草稿、不丢弃', async () => {
    expect(
      await transaction(t.runtime, (tx) =>
        reassessSendMode(tx, {
          ticketId: randomUUID(),
          flow: 'order_status',
          computed: 'auto_send',
        }),
      ),
    ).toBe('pending_review');

    t.clock.set('2026-10-12T16:01:00+08:00');
    const l1 = await pending('Gus Mode', 1, '2026-10-12T16:00:00+08:00');
    compute = () =>
      Promise.resolve<PipelineOutcome>({
        kind: 'reply',
        flow: 'order_status',
        sendMode: 'auto_send',
        data: { versions: 1 },
      });
    const committed: string[] = [];
    // 第 21 张的「写草稿」在这里由测试代替：记下重判后的发送方式，按待审草稿迁移
    commitReply = async (tx, { run, sendMode }) => {
      committed.push(sendMode);
      await applyTransition(tx, run.ticketId, 'triage_draft_ready', {
        actor: systemActor,
        cause: { messageId: run.messageId },
      });
    };
    await runPipeline(l1);
    expect(committed).toEqual(['pending_review']);
    expect((await ticketRow(l1.ticketId)).status).toBe('draft_review');
    expect((await runsOf(l1.ticketId))[0]).toMatchObject({
      status: 'done',
      result: {
        kind: 'reply',
        flow: 'order_status',
        sendMode: 'pending_review',
        computedSendMode: 'auto_send',
      },
    });
  });

  it('水位：归入本工单的来信封数；本封是否已被回复取 SLA 结束逻辑记下的首次回复（回前一封的不算本封）；本封之后有来信归入即不是最后一封', async () => {
    t.clock.set('2026-10-12T17:01:00+08:00');
    gmail.deliver(letter('Hal Mark', 1, '2026-10-12T17:00:00+08:00'));
    await t.runJobs();
    const l1 = await letterOf(rfcOf('Hal Mark', 1));
    await transaction(t.runtime, (tx) =>
      sendReply(tx, {
        ticketId: l1.ticketId,
        inReplyTo: l1.messageId,
        body: 'Hi, here is an update.',
        replyType: 'conclusive',
        senderId: liTing.id,
        idempotencyKey: 'req-hal-1',
        // 测的是发信通道与流水线，不经编辑锁（坐席手动发送的锁核对见 reply-send.int.test.ts）
        manual: false,
      }),
    );
    t.clock.set('2026-10-12T17:05:00+08:00');
    await t.runJobs();
    t.clock.set('2026-10-12T17:11:00+08:00');
    gmail.deliver(letter('Hal Mark', 2, '2026-10-12T17:10:00+08:00'));
    await t.runJobs();
    const l2 = await letterOf(rfcOf('Hal Mark', 2));
    // 「已发送」里的系统回信已同步、挂进工单（不另算回复）
    const { rows } = await t.runtime.db.execute<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM ticket.ticket_message
       WHERE ticket_id = ${l1.ticketId} AND direction = 'outbound'`);
    expect(rows[0]!.n).toBe(1);
    const state = (messageId: string) =>
      transaction(t.runtime, (tx) =>
        lockTicketForPipeline(tx, { ticketId: l1.ticketId, messageId }),
      );
    expect(await state(l2.messageId)).toMatchObject({
      inbound: 2,
      replied: false,
      newerInbound: false,
    });
    expect(await state(l1.messageId)).toMatchObject({ replied: true, newerInbound: true });
    expect(await state(randomUUID())).toMatchObject({ replied: false, newerInbound: true });
  });
});

describe('ai.triage_watchdog ①（4.0 兜底；1.8 前两行）', () => {
  it('1.8 分诊中（流水线未出结果）· 事件不发：满 15 分钟补排一次、写日志并告警运维；补排那次也卡住，再满 15 分钟 → 转人工「AI 未处理」', async () => {
    const T = '2026-10-13T10:00:00+08:00';
    t.clock.set(T);
    gmail.deliver(letter('Ivy Lost', 1, T));
    // 掐掉正常推进：ticket.inbound_ready 扇到 ai 的那一条丢了
    await t.runJobs({ only: exceptQueues(onInboundReady.name) });
    expect(await t.dropJobs(onInboundReady)).toBe(1);
    const l1 = await letterOf(rfcOf('Ivy Lost', 1));
    expect(await runsOf(l1.ticketId)).toEqual([]);

    await watchdog(at(T, 14, 59));
    expect(await runsOf(l1.ticketId)).toEqual([]);

    await watchdog(at(T, 15));
    const [retrigger] = await runsOf(l1.ticketId);
    expect(retrigger).toMatchObject({
      trigger: 'stuck_retrigger',
      message_id: l1.messageId,
      status: 'running',
    });
    expect(await stuckAlertOf(l1.ticketId)).toMatchObject({
      subject: `工单 ${l1.number}`,
      problem: expect.stringContaining('10:15 已兜底补排一次') as string,
    });
    // 补排的任务也丢了
    expect(await t.dropJobs(pipelineJob)).toBe(1);

    await watchdog(at(T, 29));
    expect((await ticketRow(l1.ticketId)).status).toBe('triage');
    expect((await runsOf(l1.ticketId)).map((r) => r.status)).toEqual(['running']);

    await watchdog(at(T, 31));
    expect(await ticketRow(l1.ticketId)).toMatchObject({
      status: 'handoff',
      handoff_reason: 'ai_unprocessed',
      ai_unprocessed: true,
    });
    expect((await statusChanges(l1.ticketId)).at(-1)).toEqual([
      'ai_unprocessed',
      'triage',
      'handoff',
      l1.messageId,
    ]);
    expect(await runsOf(l1.ticketId)).toMatchObject([
      { trigger: 'stuck_retrigger', status: 'degraded' },
    ]);
    // 补排满 30 分钟，告警自动恢复（已交给人）
    t.clock.set(at(T, 46));
    expect(await stuckAlertOf(l1.ticketId)).toBeNull();
  });

  it('1.8 流水线运行记录 · running · 处理者抛错直到重试用尽：最近一次活动满 15 分钟判死置 degraded、补排；补排的也用尽 → 转人工', async () => {
    const T = '2026-10-13T11:00:00+08:00';
    t.clock.set(T);
    const l1 = await pending('Jon Throw', 1, T);
    const exhausted = await t.exhaustJobs(pipelineJob);
    expect(exhausted.jobs).toBe(1);

    // 恰好 15 分钟不算「超过」：还算活着，不补排
    await watchdog(at(T, 15));
    expect((await runsOf(l1.ticketId)).map((r) => r.status)).toEqual(['running']);

    await watchdog(at(T, 20));
    let runs = await runsOf(l1.ticketId);
    expect(runs.map((r) => [r.trigger, r.status])).toEqual([
      ['inbound', 'degraded'],
      ['stuck_retrigger', 'running'],
    ]);
    expect(runs[0]!.degradation).toEqual([
      expect.objectContaining({
        step: 'watchdog',
        reason: expect.stringContaining('running') as string,
      }),
    ]);

    await t.exhaustJobs(pipelineJob);
    await watchdog(at(T, 35));
    expect((await ticketRow(l1.ticketId)).status).toBe('triage');
    await watchdog(at(T, 40));
    expect(await ticketRow(l1.ticketId)).toMatchObject({
      status: 'handoff',
      handoff_reason: 'ai_unprocessed',
      ai_unprocessed: true,
    });
    runs = await runsOf(l1.ticketId);
    expect(runs.map((r) => r.status)).toEqual(['degraded', 'degraded']);
  });

  it('1.8 流水线运行记录 · waiting_model · 等重试的任务丢了：过下次重试时刻 2 分钟判死（恰好 2 分钟不算），满 15 分钟补排', async () => {
    const T = '2026-10-13T12:00:00+08:00';
    t.clock.set(T);
    const l1 = await pending('Kim Wait', 1, T);
    compute = () =>
      Promise.resolve<PipelineOutcome>({
        kind: 'model_unavailable',
        step: 'triage',
        message: '模拟：主备都不可用',
        retryAfterMs: null,
      });
    await runPipeline(l1);
    const [waiting] = await runsOf(l1.ticketId);
    expect(waiting).toMatchObject({ status: 'waiting_model', model_attempt: 2 });
    expect(iso(waiting!.next_attempt_at!)).toBe(iso(at(T, 1)));
    // 等重试的任务丢了
    expect(await t.dropJobs(pipelineJob)).toBe(2);

    await watchdog(at(T, 3));
    expect((await runsOf(l1.ticketId))[0]!.status).toBe('waiting_model');
    await watchdog(at(T, 3, 1));
    const [dead] = await runsOf(l1.ticketId);
    expect(dead!.status).toBe('degraded');
    expect(dead!.degradation.at(-1)).toMatchObject({
      reason: expect.stringContaining('waiting_model') as string,
    });

    compute = handOff;
    await watchdog(at(T, 15));
    expect((await runsOf(l1.ticketId)).map((r) => r.trigger)).toEqual([
      'inbound',
      'stuck_retrigger',
    ]);
    await t.runJobs();
    expect((await ticketRow(l1.ticketId)).status).toBe('handoff');
  });

  it('waiting_model 下次重试时刻还没过 2 分钟：最近一次活动早于 15 分钟也不判死、不补排（Retry-After 20 分钟）', async () => {
    const T = '2026-10-13T13:00:00+08:00';
    t.clock.set(T);
    const l1 = await pending('Lou Later', 1, T);
    compute = () =>
      Promise.resolve<PipelineOutcome>({
        kind: 'model_unavailable',
        step: 'draft',
        message: '模拟：429',
        retryAfterMs: 20 * 60_000,
      });
    await runPipeline(l1);
    expect(iso((await runsOf(l1.ticketId))[0]!.next_attempt_at!)).toBe(iso(at(T, 20)));
    await t.dropJobs(pipelineJob);

    await watchdog(at(T, 21));
    expect((await runsOf(l1.ticketId)).map((r) => [r.trigger, r.status])).toEqual([
      ['inbound', 'waiting_model'],
    ]);
    await watchdog(at(T, 22, 1));
    expect((await runsOf(l1.ticketId)).map((r) => [r.trigger, r.status])).toEqual([
      ['inbound', 'degraded'],
      ['stuck_retrigger', 'running'],
    ]);
    compute = handOff;
    await t.runJobs();
  });

  it('判死只看运行记录自己：计算中每一步都有活动的不判死、不补排；停住满 15 分钟判死、补排，判死后的计算不再提交', async () => {
    const T = '2026-10-13T14:00:00+08:00';
    t.clock.set(T);
    const l1 = await pending('Max Slow', 1, T);
    const g = gate();
    compute = async (context) => {
      await context.step('triage', () => {
        t.clock.advance({ minutes: 10 });
        return Promise.resolve();
      });
      await context.step('draft', async () => {
        await g.wait();
      });
      return { kind: 'handoff', reason: 'triage_result' };
    };
    const job = runPipeline(l1);
    await g.reached;
    // 分诊中 24 分钟、计算开始 24 分钟，但最近一次活动（起草开始）在 14 分钟前：还活着
    await watchdog(at(T, 24));
    let runs = await runsOf(l1.ticketId);
    expect(runs.map((r) => [r.trigger, r.status])).toEqual([['inbound', 'running']]);
    expect(runs[0]!.steps.map((s) => [s.step, s.endedAt === null])).toEqual([
      ['triage', false],
      ['draft', true],
    ]);
    await watchdog(at(T, 25, 1));
    runs = await runsOf(l1.ticketId);
    expect(runs.map((r) => [r.trigger, r.status])).toEqual([
      ['inbound', 'degraded'],
      ['stuck_retrigger', 'running'],
    ]);
    // 停住的计算这时才继续：发现已被判死，停下、不提交
    g.release();
    await job;
    expect((await runsOf(l1.ticketId))[0]!.status).toBe('degraded');
    expect((await ticketRow(l1.ticketId)).status).toBe('triage');

    compute = handOff;
    await t.runJobs();
    expect((await runsOf(l1.ticketId)).map((r) => r.status)).toEqual(['degraded', 'done']);
    expect(await ticketRow(l1.ticketId)).toMatchObject({
      status: 'handoff',
      handoff_reason: 'triage_result',
    });
  });

  it('自动发送在 E-04 重试期间（排队中、等下次尝试）看门狗不补排（S-2）', async () => {
    const T = '2026-10-13T15:00:00+08:00';
    t.clock.set(T);
    const l1 = await pending('Ned Auto', 1, T);
    await t.dropJobs(pipelineJob);
    // 自动发送（ai.auto_send 随第 49 张）已交给发信：系统替人发的、带自动发送记录 id；Gmail 503 → E-04 1 分钟后重试
    gmail.faults.failNext(
      { kind: 'error', status: 503, message: 'Backend Error' },
      { operation: 'users.messages.send', times: 1 },
    );
    const { outboundId } = await transaction(t.runtime, (tx) =>
      sendReply(tx, {
        ticketId: l1.ticketId,
        inReplyTo: l1.messageId,
        body: 'Hi, your order is on the way.',
        replyType: 'conclusive',
        senderId: null,
        idempotencyKey: 'auto-ned-1',
        autoSendId: randomUUID(),
        // 测的是发信通道与流水线，不经编辑锁（坐席手动发送的锁核对见 reply-send.int.test.ts）
        manual: false,
      }),
    );
    await t.runJobs({ only: [sendOutboundJob.name], allowFailures: true });
    const { rows } = await t.runtime.db.execute<{ status: string; next_attempt_at: string | null }>(
      sql`SELECT status, next_attempt_at FROM channel.outbound WHERE id = ${outboundId}`,
    );
    expect(rows[0]).toMatchObject({
      status: 'queued',
      next_attempt_at: expect.anything() as unknown,
    });
    await t.dropJobs(sendOutboundJob);

    await watchdog(at(T, 20));
    // 运行记录判死照常，但有排队中的自动发送：不补排、不转人工
    expect((await runsOf(l1.ticketId)).map((r) => [r.trigger, r.status])).toEqual([
      ['inbound', 'degraded'],
    ]);
    expect((await ticketRow(l1.ticketId)).status).toBe('triage');
    await watchdog(at(T, 40));
    expect((await runsOf(l1.ticketId)).map((r) => r.trigger)).toEqual(['inbound']);
    expect((await ticketRow(l1.ticketId)).status).toBe('triage');
  });
});

describe('补跑让出实时（4.1 ⓪；N-C1、S-7）', () => {
  it('同一工单有实时来源、未判死的运行记录 → 补跑延后 1 分钟重排、不算重试、不开始计算；实时那次先跑，补跑随后按当时的工单判', async () => {
    const T = '2026-10-14T10:00:00+08:00';
    t.clock.set(T);
    const l1 = await pending('Ola Yield', 1, T);
    const backfillRunId = (await transaction(t.runtime, (tx) =>
      startPipelineRun(tx, {
        ticketId: l1.ticketId,
        messageId: l1.messageId,
        trigger: 'launch_rerun',
      }),
    ))!;
    await t.dropJobs(pipelineBackfillJob);
    let computed = 0;
    compute = (context) => {
      computed += 1;
      return handOff(context);
    };

    await runPipeline({ ticketId: l1.ticketId, runId: backfillRunId }, pipelineBackfillJob.name);
    expect(computed).toBe(0);
    const backfill = (await runsOf(l1.ticketId)).find((r) => r.id === backfillRunId)!;
    expect(backfill).toMatchObject({
      trigger: 'launch_rerun',
      status: 'running',
      compute_started_at: null,
    });
    const { rows } = await t.runtime.db.execute<{ retry_count: number; delay: number }>(sql`
      SELECT retry_count, round(extract(epoch FROM start_after - created_on))::int AS delay
        FROM pgboss.job WHERE name = ${pipelineBackfillJob.name} AND state = 'created'
         AND data->>'runId' = ${backfillRunId}`);
    expect(rows).toEqual([{ retry_count: 0, delay: 60 }]);

    // 实时的先跑：转人工；补跑随后开始时工单已不在分诊中，丢弃
    await t.runJobs();
    expect(computed).toBe(1);
    expect(
      (await runsOf(l1.ticketId)).map((r) => [r.trigger, r.status, r.discarded_premise]),
    ).toEqual([
      ['inbound', 'done', null],
      ['launch_rerun', 'discarded', 'not_in_triage'],
    ]);
  });

  it('实时的运行记录已判死（running 15 分钟没有活动）→ 补跑不让，照常开始', async () => {
    const T = '2026-10-14T11:00:00+08:00';
    t.clock.set(T);
    const l1 = await pending('Pia Stale', 1, T);
    await t.dropJobs(pipelineJob);
    const backfillRunId = (await transaction(t.runtime, (tx) =>
      startPipelineRun(tx, {
        ticketId: l1.ticketId,
        messageId: l1.messageId,
        trigger: 'recovery_rerun',
      }),
    ))!;
    t.clock.set(at(T, 15, 1));
    await runPipeline({ ticketId: l1.ticketId, runId: backfillRunId }, pipelineBackfillJob.name);
    expect((await runsOf(l1.ticketId)).find((r) => r.id === backfillRunId)).toMatchObject({
      status: 'done',
      result: STUB_HANDOFF,
    });
  });
});

describe('等模型（E-03 时间线；运行记录可直接给第 18、21 张用）', () => {
  it('主备都不可用 → waiting_model，尝试次数加 1、下次重试时刻按 nextModelAttemptAt，同一事务排任务；四次用尽 → 按 AI 未处理转人工', async () => {
    const T = '2026-10-14T12:00:00+08:00';
    t.clock.set(T);
    const l1 = await pending('Quin Down', 1, T);
    const attempts: number[] = [];
    compute = ({ run }) => {
      attempts.push(run.modelAttempt);
      return Promise.resolve({
        kind: 'model_unavailable',
        step: 'triage',
        message: '模拟：主备都不可用',
        retryAfterMs: null,
      });
    };
    await runPipeline(l1);
    const [first] = await runsOf(l1.ticketId);
    expect(first).toMatchObject({ status: 'waiting_model', model_attempt: 2 });
    expect(iso(first!.next_attempt_at!)).toBe(iso(at(T, 1)));
    const { rows } = await t.runtime.db.execute<{ delay: number }>(sql`
      SELECT round(extract(epoch FROM start_after - created_on))::int AS delay
        FROM pgboss.job WHERE name = ${pipelineJob.name} AND state = 'created'
         AND data->>'runId' = ${l1.runId} ORDER BY created_on DESC LIMIT 1`);
    expect(rows[0]!.delay).toBe(60);

    // 到点再试：5 分钟、15 分钟的两次也失败 → 用尽
    for (const minutes of [1, 6, 21]) {
      t.clock.set(at(T, minutes));
      await t.dropJobs(pipelineJob);
      await runPipeline(l1);
    }
    expect(attempts).toEqual([1, 2, 3, 4]);
    expect((await runsOf(l1.ticketId))[0]).toMatchObject({
      status: 'done',
      model_attempt: 4,
      result: { kind: 'handoff', reason: 'ai_unprocessed' },
    });
    expect(await ticketRow(l1.ticketId)).toMatchObject({
      status: 'handoff',
      handoff_reason: 'ai_unprocessed',
      ai_unprocessed: true,
    });
  });

  it('SLA 剩余不足 2 小时时不再等重试 → 按 AI 未处理转人工', async () => {
    // 来信 22 小时前到达（例如邮箱同步积压），亚马逊 SLA 24 小时，只剩 2 小时不到
    const T = '2026-10-15T10:00:00+08:00';
    t.clock.set(T);
    const l1 = await pending('Rae Late', 1, at(T, -22 * 60 - 1));
    compute = () =>
      Promise.resolve<PipelineOutcome>({
        kind: 'model_unavailable',
        step: 'triage',
        message: '模拟：主备都不可用',
        retryAfterMs: null,
      });
    await runPipeline(l1);
    expect((await runsOf(l1.ticketId))[0]).toMatchObject({
      status: 'done',
      model_attempt: 1,
      result: { kind: 'handoff', reason: 'ai_unprocessed' },
    });
    expect((await ticketRow(l1.ticketId)).ai_unprocessed).toBe(true);
  });
});

describe('5.3 两事务屏障（流水线提交段 vs 来信、vs 回复发出、vs 认领与改派）', () => {
  it('流水线进行中 vs 客户又来信（来信先提交）：计算开始后归入的来信让提交段前提 ② 不过、丢弃；新来信那次紧接着跑', async () => {
    const T = '2026-10-16T10:00:00+08:00';
    t.clock.set(T);
    const l1 = await pending('Sam Race', 1, T);
    await t.dropJobs(pipelineJob);
    // 第二封已收进来、还没归并（归并由屏障的第二方做）
    gmail.deliver(letter('Sam Race', 2, T));
    await t.runJobs({ only: exceptQueues(onInboundReceived.name) });
    const second = await receivedOnly(rfcOf('Sam Race', 2));
    await t.dropJobs(onInboundReceived);

    // 第一方：流水线停在开始计算的事务提交前（锁着工单）；第二方：归并第二封，等工单行锁。放行后第二方先拿到锁、先提交，
    // 第一方的提交段再锁工单时看到多了一封（同一时刻的手动时钟，按时刻比看不出来）
    const result = await interleave(
      t.runtime,
      {
        first: () => runPipeline(l1),
        second: () => mergeInbound(t.clients, { messageId: second }, context()),
      },
      { pauseAt: { first: 1, second: 99 } },
    );
    expect(result.secondBlocked).toBe(true);
    expect(result.first.status).toBe('fulfilled');
    expect(result.second.status).toBe('fulfilled');
    // 归并发的「来信已归并到工单」由 ai.on_inbound_ready 接：建新来信的运行记录
    await t.runJobs({ only: [onInboundReady.name] });
    const l2 = await letterOf(rfcOf('Sam Race', 2));
    const runs = await runsOf(l1.ticketId);
    expect(runs.map((r) => [r.message_id, r.status, r.discarded_premise])).toEqual([
      [l1.messageId, 'discarded', 'new_inbound'],
      [l2.messageId, 'running', null],
    ]);
    expect(runs[0]!.compute_started_at).not.toBeNull();

    await t.runJobs();
    expect((await runsOf(l1.ticketId)).map((r) => r.status)).toEqual(['discarded', 'done']);
    expect((await statusChanges(l1.ticketId)).at(-1)).toEqual([
      'triage_handoff',
      'triage',
      'handoff',
      l2.messageId,
    ]);
  });

  it('流水线进行中 vs 客户又来信（流水线先提交）：照常提交；来信等锁、随后把工单带回分诊中，按新来信再跑一次', async () => {
    const T = '2026-10-16T11:00:00+08:00';
    t.clock.set(T);
    const l1 = await pending('Tia Race', 1, T);
    await t.dropJobs(pipelineJob);
    gmail.deliver(letter('Tia Race', 2, T));
    await t.runJobs({ only: exceptQueues(onInboundReceived.name) });
    const second = await receivedOnly(rfcOf('Tia Race', 2));
    await t.dropJobs(onInboundReceived);

    const result = await interleave(
      t.runtime,
      {
        first: () => runPipeline(l1),
        second: () => mergeInbound(t.clients, { messageId: second }, context()),
      },
      { pauseAt: { first: 2, second: 99 } },
    );
    expect(result.secondBlocked).toBe(true);
    expect(result.first.status).toBe('fulfilled');
    expect(result.second.status).toBe('fulfilled');
    await t.runJobs({ only: [onInboundReady.name] });
    const l2 = await letterOf(rfcOf('Tia Race', 2));
    expect((await runsOf(l1.ticketId)).map((r) => [r.message_id, r.status])).toEqual([
      [l1.messageId, 'done'],
      [l2.messageId, 'running'],
    ]);
    await t.runJobs();
    expect((await statusChanges(l1.ticketId)).map((c) => [c[0], c[3]])).toEqual([
      ['inbound', l1.messageId],
      ['triage_handoff', l1.messageId],
      ['inbound', l2.messageId],
      ['triage_handoff', l2.messageId],
    ]);
  });

  it('流水线进行中 vs 我方回复发出（回复先提交）：工单按「回复已发出」转等客户，提交段核对不过、丢弃', async () => {
    const T = '2026-10-16T12:00:00+08:00';
    t.clock.set(T);
    const l1 = await pending('Uma Sent', 1, T);
    await t.dropJobs(pipelineJob);
    // 此前提交的回复这时才真正发出：channel 已记发出，ticket 这一侧（ticket.on_outbound_sent）由屏障的第二方处理
    await transaction(t.runtime, (tx) =>
      sendReply(tx, {
        ticketId: l1.ticketId,
        inReplyTo: l1.messageId,
        body: 'Hi, your order is on the way.',
        replyType: 'conclusive',
        senderId: liTing.id,
        idempotencyKey: 'req-uma-1',
        // 测的是发信通道与流水线，不经编辑锁（坐席手动发送的锁核对见 reply-send.int.test.ts）
        manual: false,
      }),
    );
    await t.runJobs({ only: [sendOutboundJob.name] });
    const { rows } = await t.runtime.db.execute<{ data: Record<string, unknown> }>(sql`
      SELECT data FROM pgboss.job WHERE name = ${onOutboundSent.name} AND state = 'created'
         AND data->>'ticketId' = ${l1.ticketId}`);
    expect(rows).toHaveLength(1);
    const { _event: _envelope, ...payload } = rows[0]!.data;
    await t.dropJobs(onOutboundSent);

    const result = await interleave(
      t.runtime,
      {
        first: () => runPipeline(l1),
        second: () =>
          handleOutboundSent(payload as Parameters<typeof handleOutboundSent>[0], context()),
      },
      { pauseAt: { first: 1, second: 99 } },
    );
    expect(result.secondBlocked).toBe(true);
    expect(result.first.status).toBe('fulfilled');
    expect(result.second.status).toBe('fulfilled');
    expect((await ticketRow(l1.ticketId)).status).toBe('awaiting_customer');
    expect((await runsOf(l1.ticketId))[0]).toMatchObject({
      status: 'discarded',
      discarded_premise: 'not_in_triage',
    });
    expect((await statusChanges(l1.ticketId)).map((c) => c[0])).toEqual(['inbound', 'reply_sent']);
  });

  it('流水线进行中 vs 认领（流水线开始计算的事务先提交）：认领等锁后生效；提交段照常提交，负责人保留（AC-AI-52）', async () => {
    const T = '2026-10-16T13:00:00+08:00';
    t.clock.set(T);
    const l1 = await pending('Vic Claim', 1, T);
    await t.dropJobs(pipelineJob);

    const result = await interleave(
      t.runtime,
      {
        first: () => runPipeline(l1),
        second: () => claimTicket(t.runtime, LI_TING, ownerTarget(l1)),
      },
      { pauseAt: { first: 1, second: 99 } },
    );
    expect(result.secondBlocked).toBe(true);
    expect(result.first.status).toBe('fulfilled');
    expect(result.second.status).toBe('fulfilled');
    expect(await ticketRow(l1.ticketId)).toMatchObject({
      status: 'handoff',
      handoff_reason: 'triage_result',
      owner_id: liTing.id,
    });
    expect((await runsOf(l1.ticketId))[0]).toMatchObject({
      status: 'done',
      discarded_premise: null,
      result: STUB_HANDOFF,
    });
  });

  it('流水线进行中 vs 改派（改派先提交）：提交段等锁后照常提交，不改负责人；负责人取改派后的人', async () => {
    const T = '2026-10-16T14:00:00+08:00';
    t.clock.set(T);
    const l1 = await pending('Wes Move', 1, T);
    await t.dropJobs(pipelineJob);
    await claimTicket(t.runtime, LI_TING, ownerTarget(l1));

    // 第一方：周敏改派给陈晨，停在提交前（锁着工单）；第二方：流水线开始计算的事务等工单行锁
    const result = await interleave(
      t.runtime,
      {
        first: () => reassignTicket(t.runtime, ZHOU_MIN, ownerTarget(l1), chenChen.id, 'reassign'),
        second: () => runPipeline(l1),
      },
      { pauseAt: { first: 1, second: 99 } },
    );
    expect(result.secondBlocked).toBe(true);
    expect(result.first.status).toBe('fulfilled');
    expect(result.second.status).toBe('fulfilled');
    expect(await ticketRow(l1.ticketId)).toMatchObject({
      status: 'handoff',
      handoff_reason: 'triage_result',
      owner_id: chenChen.id,
    });
    expect((await runsOf(l1.ticketId))[0]).toMatchObject({ status: 'done', result: STUB_HANDOFF });
  });

  it('流水线进行中 vs 改派（提交段先提交）：改派等锁后生效；流水线的结果不因改派作废', async () => {
    const T = '2026-10-16T15:00:00+08:00';
    t.clock.set(T);
    const l1 = await pending('Xia Move', 1, T);
    await t.dropJobs(pipelineJob);
    await claimTicket(t.runtime, LI_TING, ownerTarget(l1));

    const result = await interleave(
      t.runtime,
      {
        first: () => runPipeline(l1),
        second: () => reassignTicket(t.runtime, ZHOU_MIN, ownerTarget(l1), chenChen.id, 'reassign'),
      },
      { pauseAt: { first: 2, second: 99 } },
    );
    expect(result.secondBlocked).toBe(true);
    expect(result.first.status).toBe('fulfilled');
    expect(result.second.status).toBe('fulfilled');
    expect(await ticketRow(l1.ticketId)).toMatchObject({
      status: 'handoff',
      handoff_reason: 'triage_result',
      owner_id: chenChen.id,
    });
    expect((await runsOf(l1.ticketId))[0]).toMatchObject({ status: 'done', result: STUB_HANDOFF });
  });
});
