import { modelUses, type ModelUse } from '@forcome/contracts';
import { and, eq, inArray, isNotNull } from 'drizzle-orm';
import { z } from 'zod';
import {
  announceChange,
  defineEvent,
  defineScan,
  transaction,
  type DbExecutor,
  type Runtime,
} from '../core';
import { breakerKey, breakerStates } from './model-breaker';
import { fallbackConfigured } from './model-gateway';
import { modelAvailability, modelUse } from './schema';

/*
 * AI 起草的可用（规格 4.6、PRD E-03、11.4；协调者 2026-12-05 定）：triage 或 draft 任一用途「主备都不可用」——主模型熔断没关上，
 * 且没有能用的备用（没配、硬规则层没过、备用自己熔断没关上）——连续满 10 分钟发 integration.model_availability_changed
 * { available: false }，恢复（两个用途都至少有一个模型能用）时发 { available: true }；同一次故障只发一次。check 不可用只是退到规则项，
 * 不算。模型可用只看熔断（规格 3.2：NewAPI 不进连接状态）。由每分钟的扫描 integration.model_availability_watch 判。
 */

export const AI_DRAFTING_USES = ['triage', 'draft'] as const satisfies readonly ModelUse[];
export const MODEL_UNAVAILABLE_NOTICE_MS = 10 * 60_000;
const ROW_ID = 'ai_drafting';

export const modelAvailabilityChangedEvent = defineEvent(
  'integration.model_availability_changed',
  z.object({
    available: z.boolean(),
    /** 主备都不可用的起始时刻 */
    since: z.iso.datetime(),
    /** 发出的时刻（满 10 分钟或恢复的那一轮扫描） */
    at: z.iso.datetime(),
    /** 不可用的用途（恢复时为恢复前不可用的那些） */
    uses: z.array(z.enum(modelUses)),
  }),
);
export type ModelAvailabilityChanged = z.infer<typeof modelAvailabilityChangedEvent.payload>;

export const modelAvailabilityWatchJob = defineScan(
  'integration.model_availability_watch',
  '* * * * *',
);

/** 这些用途里主备都不可用的 */
export async function unavailableModelUses(
  db: DbExecutor,
  uses: readonly ModelUse[],
): Promise<ModelUse[]> {
  const configs = await db
    .select()
    .from(modelUse)
    .where(inArray(modelUse.use, [...uses]));
  const keys = configs.flatMap((c) => {
    const fallback = fallbackConfigured(c);
    return [
      { use: c.use, model: c.primaryModel },
      ...(fallback ? [{ use: c.use, model: fallback }] : []),
    ];
  });
  const states = await breakerStates(db, keys);
  return configs
    .filter((c) => {
      const primary = states.get(breakerKey(c.use, c.primaryModel))?.state ?? 'closed';
      if (primary === 'closed') return false;
      const fallback = fallbackConfigured(c);
      if (!fallback) return true;
      return (states.get(breakerKey(c.use, fallback))?.state ?? 'closed') !== 'closed';
    })
    .map((c) => c.use);
}

/**
 * AI 起草暂不可用的起始时刻（收件箱黄色横幅，AC-AI-15）：主备都不可用满 10 分钟、已经通知过，到恢复为止；没有为 null。
 * 与「AI 起草暂不可用」的通知同一个判断（watchModelAvailability 每分钟写）
 */
export async function aiUnavailableSince(db: DbExecutor): Promise<Date | null> {
  const [row] = await db
    .select({ since: modelAvailability.unavailableSince })
    .from(modelAvailability)
    .where(and(eq(modelAvailability.id, ROW_ID), isNotNull(modelAvailability.announcedAt)));
  return row?.since ?? null;
}

/** 一轮扫描：记起始时刻；满 10 分钟发「不可用」，恢复时发「已恢复」 */
export async function watchModelAvailability(
  runtime: Runtime,
): Promise<'unavailable' | 'recovered' | null> {
  return transaction(runtime, async (tx) => {
    await tx.db
      .insert(modelAvailability)
      .values({ id: ROW_ID, updatedAt: tx.now })
      .onConflictDoNothing();
    const [row] = await tx.db
      .select()
      .from(modelAvailability)
      .where(eq(modelAvailability.id, ROW_ID))
      .for('update');
    if (!row) return null;
    const down = await unavailableModelUses(tx.db, AI_DRAFTING_USES);
    if (down.length > 0) {
      const since = row.unavailableSince ?? tx.now;
      const due =
        !row.announcedAt && tx.now.getTime() - since.getTime() >= MODEL_UNAVAILABLE_NOTICE_MS;
      await tx.db
        .update(modelAvailability)
        .set({
          unavailableSince: since,
          uses: [...new Set([...(row.uses as ModelUse[]), ...down])],
          ...(due ? { announcedAt: tx.now } : {}),
          updatedAt: tx.now,
        })
        .where(eq(modelAvailability.id, ROW_ID));
      if (!due) return null;
      // 收件箱的「AI 暂不可用」横幅随之出现
      await announceChange(tx, { topic: 'tickets' });
      await tx.publish(modelAvailabilityChangedEvent, {
        available: false,
        since: since.toISOString(),
        at: tx.now.toISOString(),
        uses: down,
      });
      return 'unavailable';
    }
    if (!row.unavailableSince) return null;
    await tx.db
      .update(modelAvailability)
      .set({ unavailableSince: null, announcedAt: null, uses: [], updatedAt: tx.now })
      .where(eq(modelAvailability.id, ROW_ID));
    if (!row.announcedAt) return null;
    await announceChange(tx, { topic: 'tickets' });
    await tx.publish(modelAvailabilityChangedEvent, {
      available: true,
      since: row.unavailableSince.toISOString(),
      at: tx.now.toISOString(),
      uses: row.uses as ModelUse[],
    });
    return 'recovered';
  });
}
