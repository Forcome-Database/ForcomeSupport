import { intentSchema, platformSchema } from '@forcome/contracts';
import { z } from 'zod';
import { defineEvent } from '../core';

/*
 * ai 发出的领域事件（ADR 0008：任务表即发件箱，在业务事务里 tx.publish；订阅方各有自己的队列，由组装根 jobs.ts 登记）。
 */

/**
 * 领域事件「处理说明已发布」（合并期待办 43，规格 4.4「该意图发布新版处理说明 → 暂停已放开的自动发送与已升档的格」）：
 * 发布草稿、回滚（用某一版的内容发布新版本）都发，与发布同一事务。全局与店铺覆盖的发布都发（店铺覆盖改了该店铺 AI 写的内容，
 * 带 storeId）。第 45 张（暂停对象与门）、第 47 张（发送配置的暂停）订阅；本张不做暂停
 */
export const intentFlowPublishedEvent = defineEvent(
  'ai.intent_flow_published',
  z.object({
    intent: intentSchema,
    /** 范围：全局两者都空；店铺覆盖带 storeId（平台层的写入接口不收，留着与 ConfigScope 一致） */
    platform: platformSchema.nullable(),
    storeId: z.uuid().nullable(),
    versionId: z.uuid(),
    versionNo: z.int().positive(),
    /** 被取代的那一版；第一次发布为空 */
    previousVersionId: z.uuid().nullable(),
    /** 回滚：取的是哪一版的内容（不是回滚为空） */
    rolledBackFromId: z.uuid().nullable(),
    /** 发布人（成员 id） */
    publishedById: z.uuid().nullable(),
  }),
);
export type IntentFlowPublished = z.infer<typeof intentFlowPublishedEvent.payload>;
