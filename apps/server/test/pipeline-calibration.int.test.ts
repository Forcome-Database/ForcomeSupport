import { randomUUID } from 'node:crypto';
import { amazonDomains } from '@forcome/contracts';
import { getDemoFixture } from '@forcome/fixtures';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createJobHandlers } from '../src/jobs';
import {
  createPipelineHandlers,
  onInboundReady,
  PIPELINE_STALE_AFTER,
  pipelineBackfillJob,
  pipelineJob,
  triageWatchdogJob,
  type PipelineCompute,
  type PipelineComputeContext,
} from '../src/modules/ai';
import { silentLogger, toMilliseconds, type AnyJobHandler } from '../src/modules/core';
import { gmailClient, modelClient, type FakeModels } from '../src/modules/integration';
import { startTestHarness, type TestHarness } from './harness';

/*
 * 判死阈值的标定（合并期待办 13；规格 4.1 ⓪、ADR 0008 修订（第 10 片落地））：用 Fake 模型注入延迟，量一步里最长的「没有活动」。
 * 计算段每一步开始、结束各记一次活动（运行记录的 last_activity_at），所以最长的空档是最慢的一步。最慢的一步是第 2 次起的起草：
 * 主模型校验不过、按校验错误重试一次仍不过 → 当场改备用（E-03），备用同样重试一次——4 次调用，每次都卡满起草的时限 120 秒，共 8 分钟。
 * 分诊（30 秒）、检查（45 秒）按同样的最坏情形各 4 次。断言：最慢的一步 8 分钟 < running 判死的 15 分钟，跑在中途时看门狗不判死、不补排。
 */

const fixture = getDemoFixture();
const AUTO = fixture.stores.find((s) => s.name === 'Forcome Auto')!;
const PRIMARY = 'deepseek-v4.1-flash';
const FALLBACK = 'gemini-3.5-flash';
/** 各用途的单次时限（迁移 0053 的起点值） */
const TIMEOUT_SECONDS = { triage: 30, draft: 120, check: 45 } as const;

let t: TestHarness;
let fake: FakeModels;
let compute: PipelineCompute = () => Promise.reject(new Error('没有给计算段'));
let pipelineHandlers: AnyJobHandler[] = [];
let queues: string[] = [];

beforeAll(async () => {
  t = await startTestHarness({
    now: '2026-10-20T09:00:00+08:00',
    jobHandlers: (deps) => {
      pipelineHandlers = createPipelineHandlers({
        clients: deps.clients,
        compute: (context) => compute(context),
      });
      const replaced = new Set([onInboundReady.name, pipelineJob.name, pipelineBackfillJob.name]);
      const handlers = [
        ...createJobHandlers(deps).filter((h) => !replaced.has(h.job.name)),
        ...pipelineHandlers,
      ];
      queues = handlers.map((h) => h.job.name);
      return handlers;
    },
  });
  await t.loadFixtures();
  await t.useGmailForFixtureMailboxes();
  fake = t.clients.fake(modelClient);
  // 最坏情形要备用可用：分诊、起草、检查的备用还要它的硬规则层已过（规格 4.6）
  await t.runtime.db.execute(sql`
    UPDATE integration.model_use
       SET fallback_hard_rule = 'passed', fallback_hard_rule_at = now(), fallback_hard_rule_model = fallback_model
     WHERE use IN ('triage', 'draft', 'check')`);
  await t.runJobs();
});

afterAll(async () => {
  await t.close();
});

const answerSchema = z.object({ reply: z.string().min(1) });

/**
 * 一步里最坏的模型调用链：每次调用都卡满这个用途的时限（Fake 应答时把手动时钟往前拨），前三次校验不过、第四次（备用的重试）才过。
 * 第 2 次尝试（E-03）：主模型失败当场改备用
 */
async function worstCase(
  context: PipelineComputeContext,
  use: keyof typeof TIMEOUT_SECONDS,
): Promise<void> {
  let calls = 0;
  fake.respondWith(() => {
    calls += 1;
    t.clock.advance({ seconds: TIMEOUT_SECONDS[use] });
    return { output: calls < 4 ? { reply: '' } : { reply: 'Hi' } };
  });
  const result = await context.gateway.callModel(use, {
    attempt: context.run.modelAttempt,
    signal: context.signal,
    context: { pipelineRunId: context.run.id, ticketId: context.run.ticketId },
    prompt: () => ({
      messages: [{ role: 'user', content: 'Where is my order?' }],
      output: { name: 'answer', description: '回复', schema: answerSchema },
    }),
  });
  fake.respondWith(null);
  expect(result).toMatchObject({ ok: true, fallback: true });
  expect(calls).toBe(4);
}

describe('判死阈值的标定（Fake 模型注入延迟）', () => {
  it('第 2 次尝试的最坏情形：最慢的一步（起草）8 分钟没有活动，跑在中途时看门狗不判死、不补排；整段计算超过 15 分钟也照常出结果', async () => {
    const T = '2026-10-20T10:00:00+08:00';
    t.clock.set(T);
    t.clients.fake(gmailClient).deliver({
      to: AUTO.mailbox,
      from: { name: 'Calib Buyer', address: `calib.buyer@${amazonDomains.US.relay}` },
      subject: 'Where is my order',
      text: 'Where is my order?',
      at: T,
      messageId: '<calib-buyer-1@buyer.example>',
    });
    await t.runJobs({ only: queues.filter((q) => q !== pipelineJob.name) });
    const { rows } = await t.runtime.db.execute<{ id: string; ticket_id: string }>(sql`
      SELECT id, ticket_id FROM ai.pipeline_run
       WHERE message_id = (SELECT id FROM channel.message WHERE rfc_message_id = '<calib-buyer-1@buyer.example>')`);
    const run = rows[0]!;
    // 这次已是第 2 次模型尝试（第 1 次主模型失败，按 E-03 1 分钟后重试）：直接把运行记录拨到第 2 次
    await t.runtime.db.execute(
      sql`UPDATE ai.pipeline_run SET model_attempt = 2 WHERE id = ${run.id}`,
    );

    let paused!: () => void;
    let resume!: () => void;
    const reachedDraftEnd = new Promise<void>((resolve) => (paused = resolve));
    const resumed = new Promise<void>((resolve) => (resume = resolve));
    compute = async (context) => {
      expect(context.run.modelAttempt).toBe(2);
      await context.step('triage', () => worstCase(context, 'triage'));
      await context.step('draft', async () => {
        await worstCase(context, 'draft');
        // 起草的四次调用都卡满时限、还没记结束：这时是最长的空档
        paused();
        await resumed;
      });
      await context.step('check', () => worstCase(context, 'check'));
      return { kind: 'handoff', reason: 'pipeline_stub' };
    };
    const job = pipelineHandlers
      .find((h) => h.job.name === pipelineJob.name)!
      .handle(
        { ticketId: run.ticket_id, runId: run.id },
        {
          jobId: randomUUID(),
          runtime: t.runtime,
          logger: silentLogger,
          signal: new AbortController().signal,
          lastAttempt: false,
        },
      );
    await reachedDraftEnd;
    expect(t.clock.now().toISOString()).toBe(new Date('2026-10-20T02:10:00Z').toISOString());
    await t.enqueue(triageWatchdogJob, {});
    await t.runJobs({ only: [triageWatchdogJob.name] });
    const live = await t.runtime.db.execute<{ status: string; n: number }>(sql`
      SELECT status, (SELECT count(*)::int FROM ai.pipeline_run WHERE ticket_id = ${run.ticket_id}) AS n
        FROM ai.pipeline_run WHERE id = ${run.id}`);
    expect(live.rows[0]).toEqual({ status: 'running', n: 1 });
    resume();
    await job;

    const { rows: done } = await t.runtime.db.execute<{
      status: string;
      steps: { step: string; startedAt: string; endedAt: string }[];
      compute_started_at: string;
      finished_at: string;
    }>(
      sql`SELECT status, steps, compute_started_at, finished_at FROM ai.pipeline_run WHERE id = ${run.id}`,
    );
    const record = done[0]!;
    expect(record.status).toBe('done');
    const gaps = Object.fromEntries(
      record.steps.map((s) => [
        s.step,
        (new Date(s.endedAt).getTime() - new Date(s.startedAt).getTime()) / 60_000,
      ]),
    );
    // 量出来的每一步最长空档（分钟）：分诊 2、起草 8、检查 3；整段计算 13 分钟
    expect(gaps).toEqual({ triage: 2, draft: 8, check: 3 });
    expect(Math.max(...Object.values(gaps)) * 60_000).toBeLessThan(
      toMilliseconds(PIPELINE_STALE_AFTER.sinceLastActivity),
    );
    expect(
      (new Date(record.finished_at).getTime() - new Date(record.compute_started_at).getTime()) /
        60_000,
    ).toBe(13);
    // 起草那一步：主、主（校验重试）、备、备（校验重试）
    const draftCalls = await t.runtime.db.execute<{ requested_model: string; fallback: boolean }>(
      sql`SELECT requested_model, fallback FROM integration.model_call
           WHERE use = 'draft' AND pipeline_run_id = ${run.id} ORDER BY started_at, id`,
    );
    expect(draftCalls.rows.map((r) => [r.requested_model, r.fallback])).toEqual([
      [PRIMARY, false],
      [PRIMARY, false],
      [FALLBACK, true],
      [FALLBACK, true],
    ]);
  });
});
