import { and, eq, gte, inArray } from 'drizzle-orm';
import { z } from 'zod';
import {
  defineObjectJob,
  handleJob,
  transaction,
  type AnyJobHandler,
  type JobContext,
  type Runtime,
  type Tx,
} from '../core';
import {
  AI_DRAFTING_USES,
  aiUnavailableSince,
  unavailableModelUses,
  type ModelAvailabilityChanged,
} from '../integration';
import { notifyByRule } from '../org';
import { listRecoverableTickets } from '../ticket';
import { LIVE_STATUSES, startPipelineRun } from './pipeline';
import { pipelineRun } from './schema';

/*
 * 恢复补跑（规格 3.8、4.0「兜底」③、4.6，PRD E-03、AC-AI-16；合并期待办 18）：模型恢复后，把「转人工 · AI 未处理」里满足三个条件的
 * 工单（ticket.listRecoverableTickets）排进补跑队列，走同一条流水线（触发原因 recovery_rerun，每封来信只补跑一次）。
 * - 两处排：integration.model_availability_changed{available:true} → 任务 ai.recovery_rerun（加速）；看门狗 ③ 每 5 分钟
 *   rerunRecoverable（保证，事件丢了、或没满 10 分钟没发过通知的短故障也补得上）。两处撞上由运行记录的唯一约束挡掉。
 * - 任务 ai.recovery_rerun：先排这一批，之后每分钟看一次这批跑完没有，跑完发「AI 起草已恢复」（原型 G10 ⑭，只站内），说明写补出的
 *   草稿数。期间又报了不可用的就停下（下次恢复再补跑、再通知）；满 RECOVERY_NOTICE_WITHIN_MS 还没跑完的照当时的数发。
 * - 三个条件在补跑任务真正开始时再核一次（pipeline.ts 的起始事务）：排着的这段时间里坐席开始写的、已回复的不补跑。
 */

/** 每隔这么久看一次这批跑完没有 */
export const RECOVERY_CHECK_SECONDS = 60;
/** 最多等这么久（E-03 的重试用尽要 15 分钟） */
export const RECOVERY_NOTICE_WITHIN_MS = 60 * 60_000;

export const recoveryRerunJob = defineObjectJob(
  'ai.recovery_rerun',
  z.object({
    /** 这次故障的起始时刻：其后排的恢复补跑都算这一批 */
    since: z.iso.datetime(),
    /** 恢复的时刻 */
    at: z.iso.datetime(),
    /** 这一批排过了，只等跑完 */
    queued: z.boolean(),
  }),
  (payload) => payload.since,
);

type RecoveryPayload = z.infer<typeof recoveryRerunJob.payload>;

/** 通知的写法（原型 GlobalStates G10 ⑭） */
export const RECOVERED_NOTICE = {
  title: 'AI 起草已恢复',
  body: (drafts: number) => `已补出草稿 ${drafts} 张`,
  object: { type: 'setting', id: 'health', label: 'P26 · 模型调用' },
} as const;

/** 把满足条件、还没补跑过的来信排进补跑队列；返回排了几封 */
async function queueRecoverable(tx: Tx): Promise<number> {
  const tickets = await listRecoverableTickets(tx.db, tx.now);
  if (tickets.length === 0) return 0;
  const reran = await tx.db
    .select({ messageId: pipelineRun.messageId })
    .from(pipelineRun)
    .where(
      and(
        eq(pipelineRun.trigger, 'recovery_rerun'),
        inArray(
          pipelineRun.messageId,
          tickets.map((t) => t.messageId),
        ),
      ),
    );
  const done = new Set(reran.map((r) => r.messageId));
  let queued = 0;
  for (const { ticketId, messageId } of tickets) {
    if (done.has(messageId)) continue;
    if (await startPipelineRun(tx, { ticketId, messageId, trigger: 'recovery_rerun' })) queued += 1;
  }
  return queued;
}

/** 看门狗 ③：模型可用时，满足条件、还没补跑过的「AI 未处理」排进补跑队列；返回排了几封 */
export async function rerunRecoverable(runtime: Runtime): Promise<number> {
  const down = await unavailableModelUses(runtime.db, AI_DRAFTING_USES);
  return down.length > 0 ? 0 : transaction(runtime, queueRecoverable);
}

/** 接 model-jobs.ts 的 onRecovered：「AI 起草」恢复 → 排恢复补跑 */
export async function onModelRecovered(
  event: ModelAvailabilityChanged,
  { runtime }: Pick<JobContext, 'runtime'>,
): Promise<void> {
  await transaction(runtime, (tx) =>
    tx.enqueue(recoveryRerunJob, { since: event.since, at: event.at, queued: false }),
  );
}

async function recoveryRerun(
  payload: RecoveryPayload,
  { runtime, logger }: JobContext,
): Promise<void> {
  const checkLater = (tx: Tx) =>
    tx.enqueue(
      recoveryRerunJob,
      { ...payload, queued: true },
      { startAfter: RECOVERY_CHECK_SECONDS },
    );
  if (await aiUnavailableSince(runtime.db)) {
    logger.warn(
      { since: payload.since },
      '恢复补跑期间 AI 起草又不可用：停下，下次恢复再补跑、再通知',
    );
    return;
  }
  if (!payload.queued) {
    const queued = await transaction(runtime, async (tx) => {
      const count = await queueRecoverable(tx);
      await checkLater(tx);
      return count;
    });
    logger.info({ since: payload.since, queued }, '模型已恢复：「AI 未处理」的来信排进补跑队列');
    return;
  }
  await transaction(runtime, async (tx) => {
    const batch = await tx.db
      .select({ status: pipelineRun.status, result: pipelineRun.result })
      .from(pipelineRun)
      .where(
        and(
          eq(pipelineRun.trigger, 'recovery_rerun'),
          gte(pipelineRun.createdAt, new Date(payload.since)),
        ),
      );
    const waited = tx.now.getTime() - Date.parse(payload.at);
    if (batch.some((r) => LIVE_STATUSES.includes(r.status)) && waited < RECOVERY_NOTICE_WITHIN_MS) {
      await checkLater(tx);
      return;
    }
    const drafts = batch.filter((r) => r.status === 'done' && r.result?.kind === 'reply').length;
    await notifyByRule(
      tx,
      'ai_recovered',
      {},
      {
        title: RECOVERED_NOTICE.title,
        body: RECOVERED_NOTICE.body(drafts),
        object: { ...RECOVERED_NOTICE.object },
      },
    );
  });
}

export function createRecoveryHandlers(): AnyJobHandler[] {
  return [handleJob(recoveryRerunJob, recoveryRerun)];
}
