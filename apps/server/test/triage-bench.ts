import { randomUUID } from 'node:crypto';
import {
  amazonDomains,
  inboxQueueSchema,
  inboxTicketSchema,
  type InboxQueue,
  type InboxTicket,
  type Site,
} from '@forcome/contracts';
import { getDemoFixture } from '@forcome/fixtures';
import { sql } from 'drizzle-orm';
import { expect } from 'vitest';
import { createJobHandlers } from '../src/jobs';
import {
  createPipelineHandlers,
  onInboundReady,
  pipelineBackfillJob,
  pipelineJob,
  startPipelineRun,
  triage,
  triageWatchdogJob,
  withRiskSignals,
  withShortCircuit,
  type PipelineCompute,
  type PipelineDeps,
} from '../src/modules/ai';
import type { TriageOutput } from '../src/modules/ai/prompts/triage';
import {
  silentLogger,
  systemActor,
  transaction,
  type AnyJobHandler,
  type JobContext,
} from '../src/modules/core';
import {
  amazonOrdersClient,
  gmailClient,
  modelClient,
  track17Client,
  type ChatRequest,
  type FakeModels,
} from '../src/modules/integration';
import { modelAvailability, modelBreaker, modelCall } from '../src/modules/integration/schema';
import { applyTransition } from '../src/modules/ticket';
import type { ApiClient } from './api-client';
import { startTestHarness, type TestHarness } from './harness';

/*
 * 分诊与恢复补跑的集成测试共用的台子（合并期待办 18；triage.int.test.ts、ai-recovery.int.test.ts）：示例店铺、Fake Gmail 收信、
 * Fake 模型按用例给分诊结果（或主备都不可用），流水线任务可以跑到空闲，也可以一次一次地直接调处理者（不经 pg-boss 取任务）。
 */

const fixture = getDemoFixture();
const AUTO = fixture.stores.find((s) => s.name === 'Forcome Auto')!;

export const iso = (value: string | Date) => new Date(value).toISOString();
export const plus = (value: string | Date, minutes: number) =>
  new Date(new Date(value).getTime() + minutes * 60_000);

const slug = (buyer: string) => buyer.toLowerCase().replace(/\W+/g, '.');
const rfcOf = (buyer: string, n: number) => `<${slug(buyer)}-${n}@buyer.example>`;

/** 没给的字段取默认：产品咨询、中性、没有期限与风险 */
const DEFAULT_OUTPUT: TriageOutput = {
  primaryIntent: 'product_inquiry',
  primaryExcerpt: '',
  secondaryIntent: 'none',
  secondaryExcerpt: '',
  certainty: 'certain',
  reason: '（测试）',
  sentiment: 'neutral',
  language: 'en',
  deadline: { kind: 'none', excerpt: '', date: null, weekday: null, days: null },
  riskSignals: [],
  missingFacts: [],
  customerMaterials: [],
  reportsNotReceived: false,
};

/** 同生产的计算段：① 短路 ② 代码风险信号 ③ 分诊 */
export const REAL_COMPUTE: PipelineCompute = withShortCircuit(withRiskSignals(triage));

export interface LetterInput {
  readonly buyer: string;
  readonly text: string;
  readonly at: string | Date;
  /** 这位客户的第几封 */
  readonly n?: number;
  readonly store?: { readonly mailbox: string };
  /** 亚马逊站点；null 为直邮 */
  readonly site?: Site | null;
}

export interface Letter {
  readonly ticketId: string;
  readonly number: string;
  readonly messageId: string;
}

export interface RunRow {
  id: string;
  message_id: string;
  trigger: string;
  status: string;
  discarded_premise: string | null;
  model_attempt: number;
  next_attempt_at: string | null;
  result: Record<string, unknown> | null;
}

export class TriageBench {
  /** 本用例 Fake 模型的分诊结果 */
  answer: (request: ChatRequest) => Partial<TriageOutput> = () => ({});
  /** triage 主备都不可用 */
  down = false;
  /** 本用例的计算段；默认同生产，要补出草稿（第 21 张）的用例换掉 */
  compute: PipelineCompute = REAL_COMPUTE;
  commitReply: NonNullable<PipelineDeps['commitReply']> = () =>
    Promise.reject(new Error('本用例没有给 commitReply'));

  t!: TestHarness;
  fake!: FakeModels;
  agent!: ApiClient;
  admin!: ApiClient;
  #handlers: AnyJobHandler[] = [];
  #queues: string[] = [];

  async start(now: string): Promise<void> {
    this.t = await startTestHarness({
      now,
      jobHandlers: (deps) => {
        this.#handlers = createPipelineHandlers({
          clients: deps.clients,
          compute: (context) => this.compute(context),
          commitReply: (tx, input) => this.commitReply(tx, input),
        });
        const replaced = [onInboundReady.name, pipelineJob.name, pipelineBackfillJob.name];
        const handlers = [
          ...createJobHandlers(deps).filter((h) => !replaced.includes(h.job.name)),
          ...this.#handlers,
        ];
        this.#queues = handlers.map((h) => h.job.name);
        return handlers;
      },
    });
    const { t } = this;
    await t.loadFixtures();
    await t.useGmailForFixtureMailboxes();
    this.fake = t.clients.fake(modelClient);
    t.clients.fake(amazonOrdersClient).replay(fixture);
    t.clients.fake(track17Client).replay(fixture);
    await t.runJobs();
  }

  /** 每个用例开始时复位；时钟跨好几天，会话会过期，重新登录 */
  async reset(): Promise<void> {
    this.agent = await this.t.loginAs({ member: 'liting' });
    this.admin = await this.t.loginAs('管理员');
    this.compute = REAL_COMPUTE;
    this.commitReply = () => Promise.reject(new Error('本用例没有给 commitReply'));
    this.answer = () => ({});
    this.down = false;
    this.fake.reset();
    this.fake.respondWith((request) => {
      if (request.tool?.name !== 'submit_triage') return undefined;
      if (this.down) return { error: 'server_error', status: 503 };
      return { output: { ...DEFAULT_OUTPUT, ...this.answer(request) } };
    });
    const { db } = this.t.runtime;
    await db.delete(modelBreaker);
    await db.delete(modelCall);
    await db.delete(modelAvailability);
    // 前面的用例留下的「AI 未处理」不要被这一条的看门狗 ③、恢复补跑带上
    await db.execute(sql`
      UPDATE ticket.ticket SET ai_unprocessed = false, handoff_reason = 'triage_result'
       WHERE ai_unprocessed`);
    await this.t.dropJobs(pipelineJob, pipelineBackfillJob);
  }

  mail(input: LetterInput): void {
    const { buyer, text, n = 1, store = AUTO } = input;
    const domain = input.site === null ? 'buyer.example' : amazonDomains[input.site ?? 'US'].relay;
    this.t.clients.fake(gmailClient).deliver({
      to: store.mailbox,
      from: { name: buyer, address: `${slug(buyer)}@${domain}` },
      subject: 'Question about my order',
      text,
      at: input.at,
      messageId: rfcOf(buyer, n),
      ...(n > 1 ? { headers: { 'In-Reply-To': rfcOf(buyer, 1) } } : {}),
    });
  }

  async letterOf(buyer: string, n = 1): Promise<Letter> {
    const { rows } = await this.t.runtime.db.execute<{
      message_id: string;
      ticket_id: string;
      number: string;
    }>(sql`
      SELECT m.id AS message_id, k.id AS ticket_id, k.number
        FROM channel.message m
        JOIN ticket.ticket_message tm ON tm.channel_message_id = m.id
        JOIN ticket.ticket k ON k.id = tm.ticket_id
       WHERE m.rfc_message_id = ${rfcOf(buyer, n)} AND m.direction = 'inbound'`);
    expect(rows, `${buyer} 的第 ${n} 封没有归到工单`).toHaveLength(1);
    return {
      messageId: rows[0]!.message_id,
      ticketId: rows[0]!.ticket_id,
      number: rows[0]!.number,
    };
  }

  /** 到达一封来信，2 分钟后把 worker 跑到空闲（流水线跑完） */
  async deliver(input: LetterInput): Promise<Letter> {
    this.t.clock.set(plus(input.at, 2));
    this.mail(input);
    await this.t.runJobs({ allowFailures: true });
    return this.letterOf(input.buyer, input.n ?? 1);
  }

  /** 除了这些队列之外的全部队列 */
  except(...queues: { readonly name: string }[]): string[] {
    return this.#queues.filter((name) => !queues.some((q) => q.name === name));
  }

  /** 到达一封来信，只归并、写好运行记录，流水线不跑（排着的任务丢掉，由 runPipeline 直接调） */
  async pending(input: LetterInput): Promise<Letter & { readonly runId: string }> {
    this.t.clock.set(iso(input.at));
    this.mail(input);
    await this.t.runJobs({ only: this.except(pipelineJob, pipelineBackfillJob) });
    const letter = await this.letterOf(input.buyer, input.n ?? 1);
    const run = (await this.runsOf(letter.ticketId)).findLast(
      (r) => r.message_id === letter.messageId,
    )!;
    return { ...letter, runId: run.id };
  }

  /** 直接跑一次流水线任务 */
  async runPipeline(
    run: { readonly ticketId: string; readonly runId: string },
    queue = pipelineJob.name,
  ): Promise<void> {
    await this.t.dropJobs(pipelineJob, pipelineBackfillJob);
    const handler = this.#handlers.find((h) => h.job.name === queue)!;
    const context: JobContext = {
      jobId: randomUUID(),
      runtime: this.t.runtime,
      logger: silentLogger,
      signal: new AbortController().signal,
      lastAttempt: false,
    };
    await handler.handle({ ticketId: run.ticketId, runId: run.runId }, context);
  }

  /** 把一封来信做成「转人工 · AI 未处理」：主备都不可用，四次用尽（第一次失败后 1、5、15 分钟） */
  async unprocessed(input: LetterInput): Promise<Letter> {
    const letter = await this.pending(input);
    this.down = true;
    for (const minutes of [0, 1, 5, 15]) {
      this.t.clock.set(plus(input.at, minutes));
      await this.runPipeline(letter);
    }
    expect(await this.ticketRow(letter.ticketId)).toMatchObject({
      status: 'handoff',
      handoff_reason: 'ai_unprocessed',
      ai_unprocessed: true,
    });
    await this.t.runtime.db.delete(modelBreaker);
    await this.t.dropJobs(pipelineJob, pipelineBackfillJob);
    return letter;
  }

  /** 把分诊过的来信标回「AI 未处理」再补跑一次（测再次分析同一封来信） */
  async rerun(letter: Letter): Promise<void> {
    const { runtime } = this.t;
    await runtime.db.execute(sql`
      UPDATE ticket.ticket SET ai_unprocessed = true, handoff_reason = 'ai_unprocessed'
       WHERE id = ${letter.ticketId}`);
    const runId = (await transaction(runtime, (tx) =>
      startPipelineRun(tx, {
        ticketId: letter.ticketId,
        messageId: letter.messageId,
        trigger: 'recovery_rerun',
      }),
    ))!;
    await this.runPipeline({ ticketId: letter.ticketId, runId }, pipelineBackfillJob.name);
  }

  /** 之后的计算给出草稿（起草随第 21 张）：分诊照真的跑，结果换成待审草稿 */
  withDrafts(): void {
    this.compute = async (context) => {
      await REAL_COMPUTE(context);
      return { kind: 'reply', flow: 'order_status', sendMode: 'pending_review', data: {} };
    };
    this.commitReply = async (tx, { run }) => {
      await applyTransition(tx, run.ticketId, 'triage_draft_ready', {
        actor: systemActor,
        cause: { messageId: run.messageId },
      });
    };
  }

  async runsOf(ticketId: string): Promise<RunRow[]> {
    const { rows } = await this.t.runtime.db.execute<RunRow & Record<string, unknown>>(sql`
      SELECT id, message_id, trigger, status, discarded_premise, model_attempt, next_attempt_at, result
        FROM ai.pipeline_run WHERE ticket_id = ${ticketId} ORDER BY created_at, id`);
    return rows;
  }

  async triggersOf(ticketId: string) {
    return (await this.runsOf(ticketId)).map((r) => [r.trigger, r.status]);
  }

  async ticketRow(ticketId: string) {
    const { rows } = await this.t.runtime.db.execute<{
      status: string;
      handoff_reason: string | null;
      handoff_note: string | null;
      ai_unprocessed: boolean;
      priority: string;
      urgency: string | null;
      due_date: string | null;
    }>(sql`
      SELECT status, handoff_reason, handoff_note, ai_unprocessed, priority, urgency, due_date::text
        FROM ticket.ticket WHERE id = ${ticketId}`);
    return rows[0]!;
  }

  async inboxTicket(number: string): Promise<InboxTicket> {
    const res = await this.agent.get(`/api/inbox/tickets/${number}`);
    expect(res.status, await res.clone().text()).toBe(200);
    return inboxTicketSchema.parse(await res.json());
  }

  async inboxQueue(): Promise<InboxQueue> {
    const res = await this.agent.get('/api/inbox/queue?segment=all');
    expect(res.status).toBe(200);
    return inboxQueueSchema.parse(await res.json());
  }

  async queueItem(number: string) {
    return (await this.inboxQueue()).items.find((item) => item.number === number);
  }

  async holdEditLock(number: string): Promise<void> {
    const res = await this.agent.post(`/api/inbox/tickets/${number}/edit-lock`, {});
    expect(res.status, await res.clone().text()).toBe(200);
  }

  triageCalls(): ChatRequest[] {
    return this.fake.calls.filter((c) => c.tool?.name === 'submit_triage');
  }

  /** 在给定时刻像 worker 那样跑一次 ai.triage_watchdog */
  async watchdog(when: string | Date): Promise<void> {
    this.t.clock.set(iso(when));
    await this.t.enqueue(triageWatchdogJob, {});
    await this.t.runJobs({ only: [triageWatchdogJob.name] });
  }
}

export async function startTriageBench(now: string): Promise<TriageBench> {
  const bench = new TriageBench();
  await bench.start(now);
  return bench;
}
