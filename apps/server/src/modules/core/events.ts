import type { z } from 'zod';
import { DEAD_LETTER_QUEUE, defineJob, type JobDefinition, type JobQueueSettings } from './jobs';

export { DEAD_LETTER_QUEUE, DEAD_LETTER_RETENTION_SECONDS, EVENT_ENVELOPE_KEY } from './jobs';

/*
 * 领域事件的扇出（规格 1.2「事件扇出」，ADR 0008 第四批修订）：
 * - 事件在发布方模块里用 defineEvent 定义（名为「模块.事件」），业务事务里 tx.publish(事件, 载荷) 发出；
 * - 订阅方模块用 subscribe(事件, '订阅模块') 定义自己的订阅队列「订阅模块.on_事件」，再照旧 handleJob 绑处理者——每个订阅方一个队列，
 *   各有自己的处理者、重试与死信，一个订阅方失败重试不影响别的订阅方；
 * - 组装根（apps/server/src/jobs.ts）把全部订阅交给 createEventRegistry，挂在运行时上（startRuntime 的 events），
 *   tx.publish 按它对每个订阅队列各 send 一条，与业务事务一起提交；发布方不知道谁订阅，没有订阅方的事件照样可以发布。
 * 不用 pg-boss 自带的 publish / subscribe：它把订阅存在库里，与代码发版对不上（独立审阅 C-05 不采纳）。
 * 订阅处理者不假设事件先后（N-S2）：同一对象的几个事件到达各订阅方的先后没有保证，处理者按对象当前状态与事件内容幂等合并。
 */

/** 一个领域事件：名字与载荷模式。在发布方模块里定义，发布与订阅两端共用同一个模式 */
export interface EventDefinition<T extends object> {
  readonly name: string;
  readonly payload: z.ZodType<T>;
}

const EVENT_NAME = /^([a-z][a-z0-9_]*)\.([a-z][a-z0-9_]*)$/;
const MODULE_NAME = /^[a-z][a-z0-9_]*$/;

/** 定义领域事件（名为「模块.事件」，小写 snake_case，如 channel.inbound_received） */
export function defineEvent<T extends object>(
  name: string,
  payload: z.ZodType<T>,
): EventDefinition<T> {
  if (!EVENT_NAME.test(name)) {
    throw new Error(`事件名必须是「模块.事件」形式的小写 snake_case：${name}`);
  }
  return { name, payload };
}

/** 订阅队列可调的重试与过期设置；策略固定 standard、死信固定进 DEAD_LETTER_QUEUE */
export type SubscriptionQueueSettings = Pick<
  JobQueueSettings,
  'retryLimit' | 'retryDelay' | 'retryBackoff' | 'retryDelayMax' | 'expireInSeconds'
>;

/** 订阅队列的默认重试：5 次，10 秒起指数退避（同第一期的事件任务） */
export const SUBSCRIPTION_RETRY: SubscriptionQueueSettings = {
  retryLimit: 5,
  retryDelay: 10,
  retryBackoff: true,
};

/** 一个订阅：订阅方自己的队列（就是一个任务定义），记着它订阅的事件与订阅模块 */
export interface Subscription<T extends object> extends JobDefinition<T> {
  readonly kind: 'subscription';
  readonly event: EventDefinition<T>;
  readonly subscriber: string;
}

// 注册表里各订阅的载荷类型不同，这里只关心名字
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnySubscription = Subscription<any>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyEventDefinition = EventDefinition<any>;

/**
 * 订阅一个事件：返回订阅方自己的队列「订阅模块.on_事件」（例 approval.on_inbound_appended），处理者照旧 handleJob(订阅, 处理函数)。
 * 队列策略 standard（不带 singletonKey）、默认重试 5 次 10 秒起指数退避，重试用尽进死信；同一对象只处理一次靠数据库（1.2 S-10），
 * 处理者要幂等。要在组装根的注册表里登记才收得到事件
 */
export function subscribe<T extends object>(
  event: EventDefinition<T>,
  subscriber: string,
  settings: SubscriptionQueueSettings = SUBSCRIPTION_RETRY,
): Subscription<T> {
  const match = EVENT_NAME.exec(event.name);
  if (!match) throw new Error(`事件名不合法：${event.name}`);
  if (!MODULE_NAME.test(subscriber)) throw new Error(`订阅模块名不合法：${subscriber}`);
  const job = defineJob(`${subscriber}.on_${match[2]}`, event.payload, {
    ...settings,
    policy: 'standard',
    deadLetter: DEAD_LETTER_QUEUE,
  });
  return { ...job, kind: 'subscription', event, subscriber };
}

/** 组装根的「事件 → 订阅队列」注册表 */
export interface EventRegistry {
  /** 登记的全部订阅（按登记顺序） */
  readonly subscriptions: readonly AnySubscription[];
  /** 某个事件的订阅队列；没有订阅方时为空 */
  subscriptionsOf(event: AnyEventDefinition): readonly AnySubscription[];
}

/** 组装根登记订阅：队列名不能重复（同一模块重复订阅同一事件、或两个事件的短名撞了，都在这里报错） */
export function createEventRegistry(subscriptions: readonly AnySubscription[]): EventRegistry {
  const byEvent = new Map<string, AnySubscription[]>();
  const names = new Set<string>();
  for (const subscription of subscriptions) {
    if (names.has(subscription.name)) {
      throw new Error(`订阅队列重复：${subscription.name}`);
    }
    names.add(subscription.name);
    const list = byEvent.get(subscription.event.name) ?? [];
    list.push(subscription);
    byEvent.set(subscription.event.name, list);
  }
  return {
    subscriptions: [...subscriptions],
    subscriptionsOf: (event) => byEvent.get(event.name) ?? [],
  };
}

/** 没有任何订阅的注册表：只给不发布事件的进程与测试用 */
export const NO_SUBSCRIPTIONS: EventRegistry = createEventRegistry([]);
