import { handoffReasonSchema, ticketEventSchema, ticketStatusSchema } from '@forcome/contracts';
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

/**
 * 领域事件「工单状态变了」（规格 1.2、1.3、3.6「事件」，合并期待办 04）：一次状态变更一条，带变更记录的 id 与这次的前后状态、事件
 * （事后读得回来，但订阅方读不了 ticket 的表，放进载荷）。普通迁移在迁移的同一事务里发；留痕迹的迁移（全部标记无需回复、标记解决、
 * 关闭）等撤销窗口过了、由 ticket.time_limits settle 时才发，撤销了不发；撤回审批单引起的迁移由 approval settle 撤回时经
 * publishStatusChanged 补发。回放期间不发。迁入转人工的另带这次的转人工原因（订阅方处理时工单可能已经离开转人工、原因清掉了）；
 * 延后发的没有转人工这一种，为 null。订阅方 ai：知识缺口与 FAQ 系统提议（待办 20）；草稿转已失效（规格 3.8）随对应的待办接上
 */
export const ticketStatusChangedEvent = defineEvent(
  'ticket.status_changed',
  z.object({
    ticketId: z.uuid(),
    statusChangeId: z.uuid(),
    from: ticketStatusSchema.nullable(),
    to: ticketStatusSchema,
    event: ticketEventSchema,
    handoffReason: handoffReasonSchema.nullable(),
  }),
);

/**
 * 领域事件「来信被标记无需回复」（规格 1.3、3.6「事件」，合并期待办 04）：留痕迹的操作，标记满 10 秒、没被撤销时由 ticket.time_limits
 * settle 时发；撤销了不发。订阅方 ai（这封来信的待审草稿转已失效）随对应的待办接上。messageId 是 channel.message 的 id
 */
export const ticketNoReplyMarkedEvent = defineEvent(
  'ticket.no_reply_marked',
  z.object({ ticketId: z.uuid(), messageId: z.uuid() }),
);

/**
 * 领域事件「回复已发出」（规格 3.6「回复已发出」M-03、「事件」，合并期待办 09）：订阅 channel.outbound_sent 后，结束该回复覆盖的来信的
 * SLA、按迁移表能迁就迁（不能迁不迁、记日志），同一事务里一律发这一条——工单这时已转回分诊中也照发。带发信记录、回复的来信、草稿、
 * 审批单、自动发送记录与发送人的 id。订阅方 approval（执行「发出后 · 不需审批」组，6.2）与 ai（写草稿处置）随对应的待办接上
 */
export const ticketReplySentEvent = defineEvent(
  'ticket.reply_sent',
  z.object({
    ticketId: z.uuid(),
    outboundId: z.uuid(),
    inboundMessageId: z.uuid(),
    senderId: z.uuid().nullable(),
    draftId: z.uuid().nullable(),
    approvalId: z.uuid().nullable(),
    autoSendId: z.uuid().nullable(),
    /** 真正发出的时刻（ISO，带时区） */
    sentAt: z.iso.datetime({ offset: true }),
  }),
);
