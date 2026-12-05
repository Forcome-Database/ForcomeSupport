import { z } from 'zod';
import { defineEvent } from '../core';

/*
 * ticket 发出的领域事件（ADR 0008：任务表即发件箱，在业务事务里 tx.publish；规格 1.2 事件扇出：每个订阅方各有自己的队列，
 * 由组装根 apps/server/src/jobs.ts 的注册表登记；合并期规格 3.6「事件」）。单独成文件：归并（merge.ts）发，订阅方（ai）只经
 * ticket/index.ts 拿到定义。
 */

/**
 * 领域事件「来信已归并到工单」（新建、重开或追加进分诊中；回放期间不发）：ai 订阅启动流水线。流水线接上之前由 ai 的流水线桩处理
 * （待办 02：订阅队列 ai.on_inbound_ready，分诊中的工单直接转人工，原因 pipeline_stub；第 13 张接手这个订阅，接上流水线的那一片
 * 删掉桩）。合并时为主工单发的一条（触发原因 merged_inbound 与 trigger_ref，规格 3.6 合并第 3 条）随合并那一张补
 */
export const ticketInboundReadyEvent = defineEvent(
  'ticket.inbound_ready',
  z.object({ ticketId: z.uuid(), messageId: z.uuid() }),
);
