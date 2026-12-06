import { and, asc, eq, gt, inArray, isNull, lt, notInArray, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  defineEvent,
  defineObjectJob,
  transaction,
  type DbExecutor,
  type JobContext,
  type Logger,
  type Runtime,
  type Tx,
} from '../core';
import {
  ClientNotConfiguredError,
  ExternalServiceError,
  track17Client,
  type IntegrationClients,
  type TrackInfo,
} from '../integration';
import type { MirroredOrder } from './mirror';
import { tracking, trackingEvent } from './schema';

/*
 * 物流轨迹（规格 3.4 `order.tracking`、`order.tracking_event`、registerTracking、refreshTracking、recordTrackingEvents、
 * `order.tracking_updated`，第 17 张）。
 * - 按需注册（协调者 2026-12-06 定 Q1：17TRACK 额度每月硬上限，按需注册不论发货量多大都不会超；注册时 17TRACK 会把之前的全部轨迹一次拉回）：
 *   ① 来信归入工单、关联到订单时（ticket 的归并事务，排在流水线计算之前）requestTrackingRegistration 记下待注册的单号并排
 *   order.register_tracking；② 工单打开订单卡时 refreshTracking 把没注册过的注册上、注册过的即时查一次（限流内，15 分钟内查过的不再查）；
 *   ③ 售后单号回传由后面的待办调 registerTracking；④ 回补与夜间对账带进来的历史单号不注册；⑤ 同一单号只注册一次（tracking 的唯一键）。
 *   「还没签收或签收不满 30 天才注册」：注册前不知道签收时间，按下单不满 60 天算（跨境运输在 30 天内签收，签收不满 30 天的都在这里面）。
 * - 注册后即时取一次轨迹；17TRACK 刚注册时往往还没取回（NotFound），order.refresh_tracking 隔 2、4、6 分钟再取，最多 3 次；
 *   还没取回的由 integration.tracking_poll 每 4 小时一轮接着取（它也兜底补注册注册任务丢了的单号）。
 * - 按需的注册与查询不计入 17TRACK 的连接状态（只看 tracking_poll 的周期调用，规格 3.2 第五轮）；失败只记日志，等下一轮。
 * - 轨迹写入（recordTrackingEvents）：事件按「单号 + 时间 + 描述」去重；签收时刻取签收事件的时间；有新事件或主状态变了发
 *   order.tracking_updated（ticket 订阅：等外部「承运商」时更新显示，由后面的待办接上）。
 */

/** 下单超过这么多天的订单不再注册（≈ 签收超过 30 天，协调者 Q1） */
export const TRACKING_REGISTER_WINDOW_DAYS = 60;
/** 在途运单注册超过这么多天还没签收的不再轮询（17TRACK 自己也会停止跟踪，主状态 Expired） */
export const TRACKING_POLL_WINDOW_DAYS = 60;
/** 工单打开订单卡时：这么久之内查过的不再查（限流内的即时查询） */
export const TRACKING_REFRESH_THROTTLE_MS = 15 * 60_000;
/** 17TRACK 一次请求最多 40 个单号（v2.4 文档） */
export const TRACK17_BATCH = 40;
/** 注册后还没取回轨迹时再取几次 */
const REFRESH_ATTEMPTS = 3;
/** 待注册超过这么久还没注册上的，由 tracking_poll 兜底补注册（注册任务丢了或 17TRACK 当时不可用） */
const PENDING_GRACE_MS = 10 * 60_000;
/** 不再轮询的主状态：已签收、17TRACK 停止跟踪 */
const FINISHED_STATUSES = ['Delivered', 'Expired'];

/** 领域事件：运单的轨迹有了新事件或主状态变了（ticket 订阅） */
export const trackingUpdatedEvent = defineEvent(
  'order.tracking_updated',
  z.object({
    trackingId: z.uuid(),
    number: z.string(),
    status: z.string().nullable(),
    deliveredAt: z.iso.datetime().nullable(),
    /** 这次新记下的事件数 */
    events: z.number().int().nonnegative(),
  }),
);
export type TrackingUpdated = z.infer<typeof trackingUpdatedEvent.payload>;

/** 注册一个单号（对象任务：同一单号串行） */
export const registerTrackingJob = defineObjectJob(
  'order.register_tracking',
  z.object({ number: z.string().min(1) }),
  (payload) => payload.number,
  { retryLimit: 3, retryDelay: 60, retryBackoff: true },
);

/** 注册后还没取回轨迹时再取一次 */
export const refreshTrackingJob = defineObjectJob(
  'order.refresh_tracking',
  z.object({ number: z.string().min(1), attempt: z.number().int().min(1) }),
  (payload) => payload.number,
  { retryLimit: 0 },
);

/** 一笔订单上的单号（去重、去空） */
export function trackingNumbersOf(order: Pick<MirroredOrder, 'tracking'>): string[] {
  return [...new Set(order.tracking.flatMap((t) => (t.number?.trim() ? [t.number.trim()] : [])))];
}

function carrierOf(order: Pick<MirroredOrder, 'tracking'>, number: string): string | null {
  return order.tracking.find((t) => t.number?.trim() === number)?.company ?? null;
}

/**
 * 记下待注册的单号并排注册（registerTracking，在调用方的事务里）：已有的单号不动（只注册一次）。返回这次新记下的单号
 */
export async function registerTracking(
  tx: Tx,
  numbers: readonly { readonly number: string; readonly carrier: string | null }[],
): Promise<string[]> {
  if (numbers.length === 0) return [];
  const inserted = await tx.db
    .insert(tracking)
    .values(
      numbers.map((n) => ({
        number: n.number,
        carrier: n.carrier,
        registration: 'pending' as const,
        createdAt: tx.now,
        updatedAt: tx.now,
      })),
    )
    .onConflictDoNothing({ target: tracking.number })
    .returning({ number: tracking.number });
  for (const row of inserted) await tx.enqueue(registerTrackingJob, { number: row.number });
  return inserted.map((row) => row.number);
}

/**
 * 来信关联到订单时（ticket 的归并事务里、排流水线之前，协调者 Q1 ①）：订单有单号、下单不满 60 天的，没注册过的记下并排注册。
 * 返回这次新记下的单号
 */
export async function requestTrackingRegistration(
  tx: Tx,
  order: Pick<MirroredOrder, 'tracking' | 'placedAt'>,
): Promise<string[]> {
  const windowStart = tx.now.getTime() - TRACKING_REGISTER_WINDOW_DAYS * 86_400_000;
  if (order.placedAt.getTime() < windowStart) return [];
  return registerTracking(
    tx,
    trackingNumbersOf(order).map((number) => ({ number, carrier: carrierOf(order, number) })),
  );
}

/** 注册的结果写回（在调用方的事务里）：没受理的记原因，其余记已注册 */
export async function markTrackingRegistered(
  tx: Tx,
  numbers: readonly string[],
  rejected: readonly { readonly number: string; readonly reason: string }[],
): Promise<void> {
  const refused = new Map(rejected.map((r) => [r.number, r.reason]));
  for (const number of numbers) {
    const reason = refused.get(number);
    await tx.db
      .update(tracking)
      .set(
        reason === undefined
          ? {
              registration: 'registered',
              registeredAt: tx.now,
              rejectedReason: null,
              updatedAt: tx.now,
            }
          : { registration: 'rejected', rejectedReason: reason, updatedAt: tx.now },
      )
      .where(and(eq(tracking.number, number), eq(tracking.registration, 'pending')));
  }
}

/** 一个时刻（17TRACK 的 time_iso 带时区；解析不了的为 null） */
function instantOf(value: string | null | undefined): Date | null {
  if (!value) return null;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? null : at;
}

/**
 * 写入取回的轨迹（规格 3.4 recordTrackingEvents，在调用方的事务里）：事件去重写入，单号行更新主状态、承运商代码、最后一条事件、
 * 签收时刻、承运商预计送达与查询时刻；有新事件或主状态变了发 order.tracking_updated。返回更新了几个单号
 */
export async function recordTrackingEvents(tx: Tx, infos: readonly TrackInfo[]): Promise<number> {
  let updated = 0;
  for (const info of infos) {
    const [row] = await tx.db
      .select()
      .from(tracking)
      .where(eq(tracking.number, info.number))
      .for('update');
    if (!row) continue;
    const events = info.events.flatMap((event) => {
      const at = instantOf(event.at);
      return at ? [{ ...event, at }] : [];
    });
    const inserted =
      events.length === 0
        ? []
        : await tx.db
            .insert(trackingEvent)
            .values(
              events.map((event) => ({
                trackingId: row.id,
                at: event.at,
                description: event.description,
                location: event.location,
                stage: event.stage,
                recordedAt: tx.now,
              })),
            )
            .onConflictDoNothing()
            .returning({ id: trackingEvent.id });
    const latest = events.reduce<(typeof events)[number] | null>(
      (last, event) => (!last || event.at > last.at ? event : last),
      null,
    );
    const delivered =
      info.status === 'Delivered'
        ? (events
            .filter((event) => event.stage === 'Delivered')
            .reduce<Date | null>(
              (last, event) => (!last || event.at > last ? event.at : last),
              null,
            ) ??
          latest?.at ??
          row.deliveredAt ??
          tx.now)
        : null;
    await tx.db
      .update(tracking)
      .set({
        registration: 'registered',
        registeredAt: row.registeredAt ?? tx.now,
        carrierCode: info.carrier ?? row.carrierCode,
        trackStatus: info.status,
        deliveredAt: delivered,
        estimatedDeliveryFrom: instantOf(info.estimatedDelivery?.from),
        estimatedDeliveryTo: instantOf(info.estimatedDelivery?.to),
        lastEventAt: latest?.at ?? row.lastEventAt,
        lastEventLocation: latest ? latest.location : row.lastEventLocation,
        lastEventDescription: latest ? latest.description : row.lastEventDescription,
        lastQueriedAt: tx.now,
        updatedAt: tx.now,
      })
      .where(eq(tracking.id, row.id));
    updated += 1;
    if (inserted.length > 0 || row.trackStatus !== info.status) {
      await tx.publish(trackingUpdatedEvent, {
        trackingId: row.id,
        number: row.number,
        status: info.status,
        deliveredAt: delivered?.toISOString() ?? null,
        events: inserted.length,
      });
    }
  }
  return updated;
}

/** tracking_poll 这一轮要做的：待注册超过 10 分钟的（兜底补注册）与在途的（按注册先后） */
export async function trackingDue(
  db: DbExecutor,
  now: Date,
): Promise<{ readonly pending: string[]; readonly inTransit: string[] }> {
  const pending = await db
    .select({ number: tracking.number })
    .from(tracking)
    .where(
      and(
        eq(tracking.registration, 'pending'),
        lt(tracking.createdAt, new Date(now.getTime() - PENDING_GRACE_MS)),
      ),
    )
    .orderBy(asc(tracking.createdAt));
  const inTransit = await db
    .select({ number: tracking.number })
    .from(tracking)
    .where(
      and(
        eq(tracking.registration, 'registered'),
        isNull(tracking.deliveredAt),
        or(isNull(tracking.trackStatus), notInArray(tracking.trackStatus, FINISHED_STATUSES)),
        gt(tracking.registeredAt, new Date(now.getTime() - TRACKING_POLL_WINDOW_DAYS * 86_400_000)),
      ),
    )
    .orderBy(asc(tracking.registeredAt));
  return { pending: pending.map((r) => r.number), inTransit: inTransit.map((r) => r.number) };
}

function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** 17TRACK 不可用（没配置、调用失败）：按需的注册与查询只记日志，等下一轮或下一次 */
function isTrack17Unavailable(error: unknown): boolean {
  return error instanceof ExternalServiceError || error instanceof ClientNotConfiguredError;
}

/** 注册任务：注册待注册的单号，注册上了即时取一次轨迹，还没取回的隔几分钟再取 */
async function registerOne(
  clients: IntegrationClients,
  payload: { readonly number: string },
  { runtime, logger }: JobContext,
): Promise<void> {
  const [row] = await runtime.db
    .select({ registration: tracking.registration })
    .from(tracking)
    .where(eq(tracking.number, payload.number));
  if (row?.registration !== 'pending') return;
  const client = clients.global(track17Client);
  let rejected: readonly { number: string; reason: string }[];
  try {
    ({ rejected } = await client.register([{ number: payload.number }]));
  } catch (error) {
    if (error instanceof ClientNotConfiguredError) {
      logger.info({ err: error }, '17TRACK 没有配置，单号留待注册');
      return;
    }
    throw error;
  }
  await transaction(runtime, (tx) => markTrackingRegistered(tx, [payload.number], rejected));
  if (rejected.length > 0) return;
  await refreshOne(clients, { number: payload.number, attempt: 0 }, { runtime, logger });
}

/** 取一个单号的轨迹；还没取回（没有事件）且没取够次数的隔几分钟再取 */
async function refreshOne(
  clients: IntegrationClients,
  payload: { readonly number: string; readonly attempt: number },
  { runtime, logger }: Pick<JobContext, 'runtime' | 'logger'>,
): Promise<void> {
  let infos: readonly TrackInfo[];
  try {
    infos = await clients.global(track17Client).trackInfo([payload.number]);
  } catch (error) {
    if (!isTrack17Unavailable(error)) throw error;
    logger.warn(
      { err: error, number: payload.number },
      '17TRACK 取轨迹失败，等 tracking_poll 下一轮',
    );
    return;
  }
  await transaction(runtime, async (tx) => {
    await recordTrackingEvents(tx, infos);
    const fetched = infos.some((info) => info.events.length > 0);
    if (!fetched && payload.attempt < REFRESH_ATTEMPTS) {
      const attempt = payload.attempt + 1;
      await tx.enqueue(
        refreshTrackingJob,
        { number: payload.number, attempt },
        { startAfter: attempt * 120 },
      );
    }
  });
}

export const handleRegisterTracking = (
  clients: IntegrationClients,
  payload: { readonly number: string },
  context: JobContext,
) => registerOne(clients, payload, context);

export const handleRefreshTracking = (
  clients: IntegrationClients,
  payload: { readonly number: string; readonly attempt: number },
  context: JobContext,
) => refreshOne(clients, payload, context);

/**
 * 工单打开订单卡时的即时查询（规格 3.4 refreshTracking，协调者 Q1 ②）：没注册过的注册上（下单不满 60 天的），注册过的 15 分钟内没查过就
 * 查一次（17TRACK 限流内：适配器每秒 3 次）。17TRACK 不可用时只记日志、返回 false（订单卡照显示已有的轨迹）。返回查到了没有
 * （17TRACK 返回了这些单号、写进了运单表）
 */
export async function refreshTracking(
  runtime: Runtime,
  clients: IntegrationClients,
  order: Pick<MirroredOrder, 'tracking' | 'placedAt'>,
  logger: Logger,
): Promise<boolean> {
  const numbers = trackingNumbersOf(order);
  if (numbers.length === 0) return false;
  await transaction(runtime, (tx) => requestTrackingRegistration(tx, order));
  const rows = await runtime.db
    .select({
      number: tracking.number,
      registration: tracking.registration,
      lastQueriedAt: tracking.lastQueriedAt,
    })
    .from(tracking)
    .where(inArray(tracking.number, numbers));
  const now = runtime.clock.now().getTime();
  const pending = rows.filter((r) => r.registration === 'pending').map((r) => r.number);
  const due = rows
    .filter(
      (r) =>
        r.registration === 'registered' &&
        (!r.lastQueriedAt || now - r.lastQueriedAt.getTime() >= TRACKING_REFRESH_THROTTLE_MS),
    )
    .map((r) => r.number);
  if (pending.length === 0 && due.length === 0) return false;
  const client = clients.global(track17Client);
  try {
    if (pending.length > 0) {
      const { rejected } = await client.register(pending.map((number) => ({ number })));
      await transaction(runtime, (tx) => markTrackingRegistered(tx, pending, rejected));
      const refused = new Set(rejected.map((r) => r.number));
      due.push(...pending.filter((n) => !refused.has(n)));
    }
    let recorded = 0;
    for (const batch of chunks(due, TRACK17_BATCH)) {
      const infos = await client.trackInfo(batch);
      recorded += await transaction(runtime, (tx) => recordTrackingEvents(tx, infos));
    }
    return recorded > 0;
  } catch (error) {
    if (!isTrack17Unavailable(error)) throw error;
    logger.warn({ err: error }, '17TRACK 即时查询失败，订单卡照显示已有的轨迹');
    return false;
  }
}

/** 单号行（订单卡与事实用） */
export type TrackingRow = typeof tracking.$inferSelect;

/**
 * 轨迹取回来了没有：已注册、查过，且 17TRACK 给出了事件或给出了 NotFound 以外的主状态。
 * 刚注册时 17TRACK 往往还没从承运商取到（NotFound、没有事件）——照实算「轨迹查询中」，不当成没有轨迹（协调者 Q1）
 */
export function trackingFetched(row: TrackingRow): boolean {
  if (row.registration !== 'registered' || !row.lastQueriedAt) return false;
  return row.lastEventAt !== null || (row.trackStatus !== null && row.trackStatus !== 'NotFound');
}

/** 按单号取运单行 */
export async function trackingRows(
  db: DbExecutor,
  numbers: readonly string[],
): Promise<Map<string, TrackingRow>> {
  if (numbers.length === 0) return new Map();
  const rows = await db.select().from(tracking).where(inArray(tracking.number, numbers));
  return new Map(rows.map((row) => [row.number, row]));
}

/** 截到某时刻的轨迹事件（从旧到新） */
export async function trackingEventsUntil(
  db: DbExecutor,
  trackingIds: readonly string[],
  asOf: Date,
) {
  if (trackingIds.length === 0) return [];
  return db
    .select()
    .from(trackingEvent)
    .where(
      and(
        inArray(trackingEvent.trackingId, trackingIds),
        sql`${trackingEvent.at} <= ${asOf.toISOString()}`,
      ),
    )
    .orderBy(asc(trackingEvent.at), asc(trackingEvent.id));
}

/** tracking_poll 用：按批注册与取轨迹（integration 经组装根注入的 TrackingStore 的实现，见 index.ts） */
export const trackingBatches = { size: TRACK17_BATCH, chunks };
