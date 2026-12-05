import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  createEventRegistry,
  DEAD_LETTER_QUEUE,
  defineEvent,
  subscribe,
  SUBSCRIPTION_RETRY,
} from './events';
import {
  defineObjectJob,
  definePeriodicJob,
  defineScan,
  LONG_TASK_HEARTBEAT_SECONDS,
  PERIODIC_RETRY,
  SCHEDULE_TIME_ZONE,
} from './queues';

/*
 * 队列策略的预设（规格 1.2「队列策略」S-10、1.4「扫描任务」三条前提；合并期待办 03）：定义上的单例方式、重试、死信与定时。
 * 实际建出的队列与取任务的行为见 queues.int.test.ts；注册表里每条业务队列按种类逐项核对见 apps/server/test/jobs.test.ts
 */

describe('扫描（defineScan）', () => {
  it('stately、不带 singletonKey、不重试，时区上海，worker 启动时也排一次', () => {
    const scan = defineScan('test.scan', '*/5 * * * *');
    expect(scan).toMatchObject({
      name: 'test.scan',
      kind: 'scan',
      queue: { policy: 'stately', retryLimit: 0 },
      schedule: { cron: '*/5 * * * *', tz: SCHEDULE_TIME_ZONE, runAtStartup: true },
    });
    expect(scan.singletonKeyOf).toBeUndefined();
    expect(scan.queue?.deadLetter).toBeUndefined();
    expect(scan.payload.parse({})).toEqual({});
  });

  it('只能每分钟或每 N 分钟', () => {
    expect(() => defineScan('test.scan', '0 * * * *')).toThrow('扫描的周期是每分钟或每 N 分钟');
    expect(() => defineScan('test.scan', '* * * * 1')).toThrow();
    expect(defineScan('test.scan', '* * * * *').schedule?.cron).toBe('* * * * *');
  });
});

describe('周期任务（definePeriodicJob）', () => {
  it('stately、不带 singletonKey、重试 3 次间隔 30 分钟，时区上海；启动时不排（停机错过的由 pg-boss 补排一次）', () => {
    const job = definePeriodicJob('test.daily', { cron: '30 9 * * *' });
    expect(job).toMatchObject({
      kind: 'periodic',
      queue: { policy: 'stately', retryLimit: 3, retryDelay: 1800 },
      schedule: { cron: '30 9 * * *', tz: SCHEDULE_TIME_ZONE },
    });
    expect(PERIODIC_RETRY).toEqual({ retryLimit: 3, retryDelay: 1800 });
    expect(job.schedule?.runAtStartup).toBeFalsy();
    expect(job.singletonKeyOf).toBeUndefined();
    expect(job.businessDate).toBeUndefined();
  });

  it('前提 ②：过期时间默认 15 分钟；给了更长的就是长任务，另加 heartbeatSeconds = 60', () => {
    expect(definePeriodicJob('test.daily', { cron: '0 8 * * *' }).queue).not.toHaveProperty(
      'heartbeatSeconds',
    );
    expect(
      definePeriodicJob('test.short', { cron: '0 8 * * *', expireInSeconds: 600 }).queue,
    ).toEqual({ policy: 'stately', retryLimit: 3, retryDelay: 1800, expireInSeconds: 600 });
    expect(
      definePeriodicJob('test.weekly', { cron: '30 9 * * 1', expireInSeconds: 7200 }).queue,
    ).toMatchObject({ expireInSeconds: 7200, heartbeatSeconds: LONG_TASK_HEARTBEAT_SECONDS });
    expect(LONG_TASK_HEARTBEAT_SECONDS).toBe(60);
  });

  it('每小时及更低频：分钟一位要是定值；业务日期的 offset 与回看窗口是非负整数', () => {
    expect(() => definePeriodicJob('test.p', { cron: '* * * * *' })).toThrow('每小时及更低频');
    expect(() => definePeriodicJob('test.p', { cron: '*/5 * * * *' })).toThrow();
    expect(definePeriodicJob('test.p', { cron: '5 * * * *' }).schedule?.cron).toBe('5 * * * *');
    expect(() =>
      definePeriodicJob('test.p', {
        cron: '30 9 * * *',
        businessDate: { unit: 'day', offset: -1, lookback: 7 },
      }),
    ).toThrow('offset');
    expect(() =>
      definePeriodicJob('test.p', {
        cron: '30 9 * * *',
        businessDate: { unit: 'day', offset: 1, lookback: 1.5 },
      }),
    ).toThrow('回看窗口');
    expect(
      definePeriodicJob('test.p', {
        cron: '30 9 * * *',
        businessDate: { unit: 'day', offset: 1, lookback: 7 },
      }).businessDate,
    ).toEqual({ unit: 'day', offset: 1, lookback: 7 });
  });
});

describe('单张对象的执行（defineObjectJob）', () => {
  it('singleton，按载荷算出对象 id 作 singletonKey；重试、过期与并发各自定', () => {
    const job = defineObjectJob(
      'test.execute',
      z.object({ approvalId: z.uuid() }),
      (payload) => payload.approvalId,
      { retryLimit: 2, retryDelay: 60, concurrency: 4 },
    );
    expect(job).toMatchObject({
      kind: 'object',
      concurrency: 4,
      queue: { policy: 'singleton', retryLimit: 2, retryDelay: 60 },
    });
    expect(job.queue).not.toHaveProperty('concurrency');
    expect(job.schedule).toBeUndefined();
    expect(job.singletonKeyOf?.({ approvalId: 'a1' })).toBe('a1');
  });
});

describe('事件与订阅（events.ts）', () => {
  const event = defineEvent('testpub.inbound_appended', z.object({ ticketId: z.uuid() }));

  it('事件名是「模块.事件」的小写 snake_case', () => {
    expect(() => defineEvent('Inbound', z.object({}))).toThrow('模块.事件');
    expect(() => defineEvent('a.b.c', z.object({}))).toThrow();
  });

  it('订阅队列名为「订阅模块.on_事件」：standard、默认重试 5 次 10 秒起退避，用尽进共用的死信队列', () => {
    const subscription = subscribe(event, 'approval');
    expect(subscription).toMatchObject({
      name: 'approval.on_inbound_appended',
      kind: 'subscription',
      subscriber: 'approval',
      event,
      queue: { ...SUBSCRIPTION_RETRY, policy: 'standard', deadLetter: DEAD_LETTER_QUEUE },
    });
    expect(SUBSCRIPTION_RETRY).toEqual({ retryLimit: 5, retryDelay: 10, retryBackoff: true });
    expect(subscription.payload).toBe(event.payload);
    expect(() => subscribe(event, 'Approval')).toThrow('订阅模块名不合法');
  });

  it('注册表：按事件查订阅队列；队列名重复（同一模块重复订阅、两个事件短名相撞）报错', () => {
    const other = defineEvent('otherpub.inbound_appended', z.object({ ticketId: z.uuid() }));
    const registry = createEventRegistry([subscribe(event, 'approval'), subscribe(event, 'ai')]);
    expect(registry.subscriptionsOf(event).map((s) => s.name)).toEqual([
      'approval.on_inbound_appended',
      'ai.on_inbound_appended',
    ]);
    expect(registry.subscriptionsOf(other)).toEqual([]);
    expect(() =>
      createEventRegistry([subscribe(event, 'approval'), subscribe(other, 'approval')]),
    ).toThrow('订阅队列重复：approval.on_inbound_appended');
  });
});
