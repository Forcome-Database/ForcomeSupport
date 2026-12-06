import { z } from 'zod';
import { defineObjectJob } from '../core';

/*
 * 发信的两个任务的定义（规格 3.5「任务」、1.2 队列策略，待办 09）。单独成文件：发信（outbound.ts）排、邮箱恢复时
 * （mailbox-health.ts 的 recordMailboxSuccess）排待发队列的冲刷，两边都只依赖这里，不互相引用。处理器在 jobs.ts。
 */

/**
 * 单封发信（singleton，singletonKey = 发信记录 id）：建发信记录时排一次；E-04 失败后按 1、5、15 分钟延后再排；163 SMTP 已接受、
 * 补写「已发送」没成功的 1 分钟后再排（补写，ACCEPTED_RESUME_AFTER）。任务到点前被取到（时钟误差）时不做事，由发信看门狗
 * （第 11 张）接住过了下次尝试时刻还在排队的
 */
export const sendOutboundJob = defineObjectJob(
  'channel.send_outbound',
  z.object({ outboundId: z.uuid() }),
  (payload) => payload.outboundId,
);

/**
 * 待发队列的冲刷（E-02，singleton，singletonKey = 邮箱）：邮箱恢复、且恢复后第一轮收信同步完成之后（recordMailboxSuccess 在同步成功的
 * 同一事务里排），把这个邮箱待发队列里的信按提交（建立）先后一封封发出
 */
export const flushOutboxJob = defineObjectJob(
  'channel.flush_outbox',
  z.object({ mailbox: z.string() }),
  (payload) => payload.mailbox,
);
