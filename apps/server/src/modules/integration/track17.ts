import { z } from 'zod';
import type { DemoFixture } from '@forcome/fixtures';
import type { Clock } from '../core';
import { defineClient, type FakeClient, type RealClientContext } from './definition';
import { ClientNotConfiguredError, ExternalCallFailedError, FaultInjector } from './faults';
import { createHttpClient, type HttpClient } from './http';
import { RateLimiter, takeToken } from './rate-limit';

/*
 * 17TRACK（全局客户端，规格 6.2「17TRACK」，待办 23 建客户端，协调者 2026-12-05 答 Q3）：查物流（tracking_lookup）的适配器；
 * 第 17 张在它上面做 integration.tracking_poll、轨迹表与 17TRACK 的连接状态。
 * 接口 v2.4（https://api.17track.net/en/doc?version=v2.4 ）：POST /track/v2.4/register 注册单号（占额度）、/gettrackinfo 取轨迹、
 * /getquota 查额度；请求头 17token；每秒 3 次（超了返回 429）。响应 {code: 0, data: {accepted, rejected}}，单号级的错误在 rejected。
 * 幂等：同一单号重复注册返回「已注册」的 rejected（错误码 -18019901），不再占额度——适配器把它当注册成功。
 * Fake 照文档仿真：单号注册后轨迹按时间推进（测试与开发放入事件），每秒 3 次（simulateRateLimit 打开时）、额度。
 */

export const TRACK17_BASE_URL = 'https://api.17track.net/track/v2.4';

/** 17TRACK 每秒 3 次（文档「Rate limit」） */
export const TRACK17_RATE_PLAN = { rate: 3, burst: 3 } as const;

/** 已注册过的单号（v2.4 错误码表） */
export const TRACK17_ALREADY_REGISTERED = -18019901;

/** 一条轨迹事件；stage 为 17TRACK 的事件阶段（InfoReceived、PickedUp、Departure、Arrival、OutForDelivery、Delivered…），没有为 null */
export interface TrackEvent {
  readonly at: string;
  readonly description: string;
  readonly location: string | null;
  readonly stage: string | null;
}

/**
 * 一个单号的轨迹：主状态（NotFound、InfoReceived、InTransit、Expired、AvailableForPickup、OutForDelivery、DeliveryFailure、Delivered、Exception）；
 * 事件从新到旧。estimatedDelivery 为承运商预计送达（time_metrics.estimated_delivery_date 的起止，第 17 张），没有为 null
 */
export interface TrackInfo {
  readonly number: string;
  readonly carrier: number | null;
  readonly status: string;
  readonly events: readonly TrackEvent[];
  readonly estimatedDelivery: { readonly from: string | null; readonly to: string | null } | null;
}

export interface Track17Quota {
  readonly total: number;
  readonly used: number;
  readonly remaining: number;
}

export interface Track17Client {
  /** 注册单号（已注册过的算成功）；返回没注册上的单号与原因 */
  register(
    numbers: readonly { readonly number: string; readonly carrier?: number }[],
  ): Promise<{ readonly rejected: readonly { number: string; reason: string }[] }>;
  /** 取轨迹（只返回已注册的单号） */
  trackInfo(numbers: readonly string[]): Promise<readonly TrackInfo[]>;
  /** 查额度（P18「本月额度 3,100 / 10,000」；没有在途运单时 tracking_poll 用它兼作连接状态） */
  quota(): Promise<Track17Quota>;
}

const envelopeSchema = z.object({ code: z.number(), data: z.unknown() });
const rejectedSchema = z.array(
  z.object({
    number: z.string(),
    error: z.object({ code: z.number(), message: z.string() }),
  }),
);
const trackSchema = z.object({
  accepted: z
    .array(
      z.object({
        number: z.string(),
        carrier: z.number().nullish(),
        track_info: z
          .object({
            latest_status: z.object({ status: z.string() }).nullish(),
            time_metrics: z
              .object({
                estimated_delivery_date: z
                  .object({ from: z.string().nullish(), to: z.string().nullish() })
                  .nullish(),
              })
              .nullish(),
            tracking: z
              .object({
                providers: z
                  .array(
                    z.object({
                      events: z
                        .array(
                          z.object({
                            time_iso: z.string().nullish(),
                            description: z.string().nullish(),
                            location: z.string().nullish(),
                            stage: z.string().nullish(),
                          }),
                        )
                        .nullish(),
                    }),
                  )
                  .nullish(),
              })
              .nullish(),
          })
          .nullish(),
      }),
    )
    .nullish(),
});
const quotaSchema = z.object({
  quota_total: z.number(),
  quota_used: z.number(),
  quota_remain: z.number(),
});

export function createRealTrack17(
  context: RealClientContext,
  options: { http?: HttpClient; limiter?: RateLimiter } = {},
): Track17Client {
  const http = options.http ?? createHttpClient('track17', { recorder: context.callRecorder });
  const limiter = options.limiter ?? new RateLimiter('track17', context.clock);

  async function call(path: string, operation: string, body: unknown): Promise<unknown> {
    if (!context.track17) {
      throw new ClientNotConfiguredError(
        'track17',
        operation,
        '17TRACK 没有配置（TRACK17_API_KEY）',
      );
    }
    await takeToken(limiter, 'track17', operation, TRACK17_RATE_PLAN);
    const raw = await http.postJson(`${TRACK17_BASE_URL}${path}`, body, {
      operation,
      headers: { '17token': context.track17.apiKey },
    });
    const envelope = envelopeSchema.parse(raw);
    if (envelope.code !== 0) {
      throw new ExternalCallFailedError('track17', operation, {
        status: 400,
        code: String(envelope.code),
        message: `17TRACK 返回错误（${envelope.code}）`,
        retryable: false,
      });
    }
    return envelope.data;
  }

  return {
    async register(numbers) {
      const data = z.object({ rejected: rejectedSchema.nullish() }).parse(
        await call(
          '/register',
          'register',
          numbers.map((n) => ({ number: n.number, ...(n.carrier ? { carrier: n.carrier } : {}) })),
        ),
      );
      return {
        rejected: (data.rejected ?? [])
          .filter((r) => r.error.code !== TRACK17_ALREADY_REGISTERED)
          .map((r) => ({ number: r.number, reason: r.error.message })),
      };
    },
    async trackInfo(numbers) {
      const data = trackSchema.parse(
        await call(
          '/gettrackinfo',
          'gettrackinfo',
          numbers.map((number) => ({ number })),
        ),
      );
      return (data.accepted ?? []).map((item) => {
        const estimate = item.track_info?.time_metrics?.estimated_delivery_date;
        return {
          number: item.number,
          carrier: item.carrier ?? null,
          status: item.track_info?.latest_status?.status ?? 'NotFound',
          events: (item.track_info?.tracking?.providers ?? []).flatMap((provider) =>
            (provider.events ?? []).map((event) => ({
              at: event.time_iso ?? '',
              description: event.description ?? '',
              location: event.location ?? null,
              stage: event.stage ?? null,
            })),
          ),
          estimatedDelivery:
            estimate && (estimate.from || estimate.to)
              ? { from: estimate.from ?? null, to: estimate.to ?? null }
              : null,
        };
      });
    },
    async quota() {
      const data = quotaSchema.parse(await call('/getquota', 'getquota', {}));
      return { total: data.quota_total, used: data.quota_used, remaining: data.quota_remain };
    },
  };
}

interface FakeEvent {
  readonly at: Date;
  readonly description: string;
  readonly location: string | null;
  /** 事件阶段（里程碑，InfoReceived、PickedUp、Departure…）；主状态由最后一条事件的阶段推出（STAGE_MAIN_STATUS） */
  readonly status: string;
}

/**
 * 事件阶段对应的主状态（17TRACK v2.4 `latest_status.status`：NotFound、InfoReceived、InTransit、AvailableForPickup、
 * OutForDelivery、DeliveryFailure、Delivered、Exception、Expired）：Fake 按最后一条事件推出；表里没有的照写阶段
 */
const STAGE_MAIN_STATUS: Readonly<Record<string, string>> = {
  PickedUp: 'InTransit',
  Departure: 'InTransit',
  Arrival: 'InTransit',
  Returning: 'Exception',
  Returned: 'Exception',
};

/**
 * Fake 17TRACK：单号的轨迹（putEvents）与注册分开存——注册了的才取得到轨迹（同真实：没注册的单号 gettrackinfo 不返回），
 * 注册一个占一次额度、重复注册不占。承运商预计送达用 setEstimate 放入
 */
export class FakeTrack17 implements FakeClient<Track17Client> {
  readonly faults = new FaultInjector('track17');
  readonly #registered = new Map<string, { readonly carrier: number | null }>();
  readonly #events = new Map<string, FakeEvent[]>();
  readonly #estimates = new Map<string, { from: string | null; to: string | null }>();
  readonly #clock: Clock;
  quotaTotal = 10_000;
  quotaUsed = 0;
  simulateRateLimit = false;
  #window = { second: 0, count: 0 };

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  #rate(operation: string): void {
    if (!this.simulateRateLimit) return;
    const second = Math.floor(this.#clock.now().getTime() / 1000);
    this.#window =
      this.#window.second === second
        ? { second, count: this.#window.count + 1 }
        : { second, count: 1 };
    if (this.#window.count > TRACK17_RATE_PLAN.rate) {
      throw new ExternalCallFailedError('track17', operation, { status: 429 });
    }
  }

  client(): Track17Client {
    return {
      register: async (numbers) => {
        await this.faults.check('register');
        this.#rate('register');
        const rejected: { number: string; reason: string }[] = [];
        for (const n of numbers) {
          if (this.#registered.has(n.number)) continue;
          if (this.quotaUsed >= this.quotaTotal) {
            rejected.push({ number: n.number, reason: '额度不足' });
            continue;
          }
          this.#registered.set(n.number, { carrier: n.carrier ?? null });
          this.quotaUsed += 1;
        }
        return { rejected };
      },
      trackInfo: async (numbers) => {
        await this.faults.check('gettrackinfo');
        this.#rate('gettrackinfo');
        const now = this.#clock.now().getTime();
        return numbers.flatMap((number) => {
          const track = this.#registered.get(number);
          if (!track) return [];
          // 轨迹按时间推进：只给出已经发生的事件
          const happened = (this.#events.get(number) ?? []).filter((e) => e.at.getTime() <= now);
          const latest = happened.at(-1);
          return [
            {
              number,
              carrier: track.carrier,
              status: latest ? (STAGE_MAIN_STATUS[latest.status] ?? latest.status) : 'NotFound',
              events: happened
                .map((e) => ({
                  at: e.at.toISOString(),
                  description: e.description,
                  location: e.location,
                  stage: e.status,
                }))
                .reverse(),
              estimatedDelivery: this.#estimates.get(number) ?? null,
            },
          ];
        });
      },
      quota: async () => {
        await this.faults.check('getquota');
        this.#rate('getquota');
        return {
          total: this.quotaTotal,
          used: this.quotaUsed,
          remaining: this.quotaTotal - this.quotaUsed,
        };
      },
    };
  }

  /** 测试与开发：给单号放入轨迹事件（at 在未来的到时才出现；要注册了才取得到） */
  putEvents(
    number: string,
    events: readonly { at: Date; description: string; location?: string | null; status: string }[],
  ): void {
    const list = this.#events.get(number) ?? [];
    list.push(...events.map((e) => ({ ...e, location: e.location ?? null })));
    list.sort((a, b) => a.at.getTime() - b.at.getTime());
    this.#events.set(number, list);
  }

  /** 测试与开发：承运商预计送达（ISO 时刻） */
  setEstimate(number: string, estimate: { from: string | null; to: string | null } | null): void {
    if (estimate) this.#estimates.set(number, estimate);
    else this.#estimates.delete(number);
  }

  /** 这个单号注册过没有（测试断言「只注册一次」） */
  isRegistered(number: string): boolean {
    return this.#registered.has(number);
  }

  /** 示例数据夹具里的轨迹（data.py 的 TRACKING_P2，第 17 张）：放入事件与承运商预计送达，注册仍由系统按需发起 */
  replay(fixture: DemoFixture): void {
    for (const track of fixture.trackings) {
      this.putEvents(
        track.number,
        track.events.map((e) => ({
          at: new Date(e.at),
          description: e.description,
          location: e.location,
          status: e.stage,
        })),
      );
      if (track.estimate) this.setEstimate(track.number, track.estimate);
    }
  }

  reset(): void {
    this.faults.reset();
    this.#registered.clear();
    this.#events.clear();
    this.#estimates.clear();
    this.quotaTotal = 10_000;
    this.quotaUsed = 0;
    this.simulateRateLimit = false;
  }
}

/** 17TRACK（全局客户端）：按 CLIENT_MODE_TRACK17 选择，生产默认真实现 */
export const track17Client = defineClient({
  system: 'track17',
  scope: 'global',
  createReal: (context) => createRealTrack17(context),
  createFake: (context) => new FakeTrack17(context.clock),
});
