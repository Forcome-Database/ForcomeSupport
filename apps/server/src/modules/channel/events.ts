import { z } from 'zod';
import { defineEvent } from '../core';

/*
 * channel 发出的领域事件（ADR 0008：任务表即发件箱，在业务事务里 tx.publish；规格 1.2 事件扇出：每个订阅方各有自己的队列，
 * 由组装根 apps/server/src/jobs.ts 的注册表登记）。单独成文件：收信（mail-ingest.ts）与未归属店铺来信的指定、自动归位
 * （unassigned.ts）都发「来信已接收」，两边都只依赖这里，不互相引用。
 */

/**
 * 领域事件「来信已接收」：一封来信入库并识别出店铺（不是别的邮箱已收过的同一封信，来源也不是归档的平台通知与营销），
 * 或未归属店铺的来信被指定店铺、自动归位（待办 15），ticket 据此归并成工单。autoPlaced：自动归位的（带命中的进线邮箱），
 * 归并成工单后通知客服主管「客户 · 该地址 已归入 店铺」
 */
export const inboundReceivedEvent = defineEvent(
  'channel.inbound_received',
  z.object({
    messageId: z.uuid(),
    autoPlaced: z.object({ address: z.string() }).optional(),
  }),
);

/**
 * 领域事件「我方发信已同步」：店铺邮箱「已发送」里的一封我方邮件入库（不是别的邮箱已收过的同一封），
 * ticket 据此按 In-Reply-To、References、Gmail 线程把它归到工单（回复识别，R-SL-08，待办 16）
 */
export const outboundSyncedEvent = defineEvent(
  'channel.outbound_synced',
  z.object({ messageId: z.uuid() }),
);

/** 发信记录事件的公共部分（规格 3.5「事件」：带发信记录 id、草稿 id、审批单 id、自动发送记录 id；订阅方读不了 channel 的表，放进载荷） */
const outboundRef = {
  outboundId: z.uuid(),
  ticketId: z.uuid(),
  /** 回复的那封来信（channel.message） */
  inboundMessageId: z.uuid(),
  /** 发送人（成员 id）；系统替人发的为空 */
  senderId: z.uuid().nullable(),
  draftId: z.uuid().nullable(),
  approvalId: z.uuid().nullable(),
  autoSendId: z.uuid().nullable(),
};

/**
 * 领域事件「回复已发出」（规格 3.5、3.6 M-03，待办 09）：发信记录置已发送的同一事务发。ticket 订阅：结束这封回复覆盖的来信的 SLA、
 * 按「回复已发出」规则迁移（不当普通迁移）、发 ticket.reply_sent；ai 订阅随第 9、11 片（写草稿与自动发送记录的最终处置）。
 * createdAt 是发信记录建立（提交）的时刻：在它之前归入工单的来信算这封回复覆盖的
 */
export const outboundSentEvent = defineEvent(
  'channel.outbound_sent',
  z.object({
    ...outboundRef,
    sentAt: z.iso.datetime({ offset: true }),
    createdAt: z.iso.datetime({ offset: true }),
  }),
);

/**
 * 发信失败的原因：E-04 的 1、5、15 分钟重试用尽（exhausted）；不可重试的（permanent：发信白名单拦下、发件邮箱已不在店铺里）；
 * 发出后被退信（bounced：AC-TK-30、E-31，退信关联回原发信记录，PRD E-04「或亚马逊中转退信」同属发送失败，不自动重发）
 */
export const outboundFailureCauses = ['exhausted', 'permanent', 'bounced'] as const;
export type OutboundFailureCause = (typeof outboundFailureCauses)[number];

/**
 * 领域事件「回复发送失败」（规格 3.5、5.3 去向表「发信失败」，待办 09）：发信记录置失败的同一事务发。ticket 订阅：通知发送人
 * （E-04 用尽为「回复发送失败」，退信为「回复被退信」，11.4）；ai（自动发送的草稿转待审草稿）、approval（绑定回复暂停待确认，
 * send_failed）随第 9 片之后、第 27 张接上。error 为失败的说明（退信为拒收原因，E-31）
 */
export const outboundFailedEvent = defineEvent(
  'channel.outbound_failed',
  z.object({
    ...outboundRef,
    cause: z.enum(outboundFailureCauses),
    error: z.string(),
  }),
);

/**
 * 领域事件「回复发送结果不明」（规格 3.5 M-05、E-35，待办 11）：超时、连接在提交后断开等分不出对方收没收的，先在「已发送」里按
 * Message-ID 查，查不到（或一直查不成）才置结果不明，同一事务发；不自动重发。ticket 订阅：标「发送结果不明」并通知发送人
 * （自动发送的通知工单负责人，没有负责人通知客服主管）；ai、approval 的订阅随各自的待办
 */
export const outboundUnknownEvent = defineEvent(
  'channel.outbound_unknown',
  z.object({ ...outboundRef, error: z.string() }),
);

/**
 * 发出前复核没过的原因（规格 3.5 OutboundGate，待办 11）：提交之后客户又来信（new_inbound，所有发信），或系统替人发的回复
 * 等邮箱同步到参照时刻满 15 分钟（mailbox_unsynced）
 */
export const outboundHeldReasons = ['new_inbound', 'mailbox_unsynced'] as const;
export type OutboundHeldReason = (typeof outboundHeldReasons)[number];

/**
 * 领域事件「回复未发出」（规格 3.5 OutboundGate、5.3「发出前复核」，待办 11）：发信记录置 held_new_inbound / held_unsynced 的同一事务发。
 * newMessageId 为拦下它的那封新来信（channel.message；邮箱未同步的为空）。ticket 订阅：原因为客户又来信、发送人是坐席时通知发送人
 * （11.4「回复未发出 · 客户又来信」）；自动发送与绑定回复由 ai、approval 订阅（4.7、5.1）
 */
export const outboundHeldEvent = defineEvent(
  'channel.outbound_held',
  z.object({
    ...outboundRef,
    reason: z.enum(outboundHeldReasons),
    newMessageId: z.uuid().nullable(),
  }),
);

/**
 * 领域事件「邮箱已按需同步」（规格 3.5 requestMailboxSync，第五轮 C-3，待办 11）：有人在等（sync_requested_at）的那一轮同步成功才发，
 * 定时与推送的同步没人等就不发。带邮箱地址与新水位（这一轮取清单的时刻）。ai、approval 订阅，只加速等邮箱同步的到点核对；
 * channel 自己等这个邮箱的发信在同一事务里立即再排（不经订阅）
 */
export const mailboxSyncedEvent = defineEvent(
  'channel.mailbox_synced',
  z.object({ mailbox: z.string(), syncedThrough: z.iso.datetime({ offset: true }) }),
);
