import { and, eq } from 'drizzle-orm';
import { inboundReceivedEvent, outboundSyncedEvent } from '../channel';
import {
  handleJob,
  subscribe,
  transaction,
  type AnyJobHandler,
  type AppEnv,
  type Runtime,
} from '../core';
import type { IntegrationClients, ReplayNoReplyMark } from '../integration';
import { trackingUpdatedEvent } from '../order';
import { ticketsChanged } from './changes';
import { applyFixtureMark } from './fixture-marks';
import { mergeInbound } from './merge';
import {
  handleOutboundFailed,
  handleOutboundHeld,
  handleOutboundSent,
  handleOutboundUnknown,
  onOutboundFailed,
  onOutboundHeld,
  onOutboundSent,
  onOutboundUnknown,
} from './outbound-replies';
import { attributeReply, attributeReplyJob } from './replies';
import { ticket } from './schema';
import { scanTimeLimits, ticketTimeLimitsJob } from './time-limits';

/** 订阅 channel「来信已接收」：归并成工单（队列 ticket.on_inbound_received） */
export const onInboundReceived = subscribe(inboundReceivedEvent, 'ticket');

/** 订阅 channel「我方发信已同步」：回复识别（队列 ticket.on_outbound_synced） */
export const onOutboundSynced = subscribe(outboundSyncedEvent, 'ticket');

/** 订阅 order「物流轨迹更新了」：等外部 · 承运商查件的工单推送刷新（队列 ticket.on_tracking_updated；合并期待办 14） */
export const onTrackingUpdated = subscribe(trackingUpdatedEvent, 'ticket');

/**
 * 物流轨迹更新了（第 17 张发）：有在等承运商查件的等外部工单时推送一次工单变化，开着的 P01–P05 刷新订单卡的轨迹（协调者定：
 * 不加文案、不改状态，不另开推送通道）。等外部不因轨迹自动推进（D-27：推进由客户来信与人工操作）
 */
async function refreshCarrierWaits(runtime: Runtime): Promise<void> {
  const [waiting] = await runtime.db
    .select({ id: ticket.id })
    .from(ticket)
    .where(and(eq(ticket.status, 'awaiting_external'), eq(ticket.waitingOn, 'carrier_inquiry')))
    .limit(1);
  if (waiting) await transaction(runtime, (tx) => ticketsChanged(tx));
}

/**
 * ticket 的后台任务处理器（由 apps/server/src/jobs.ts 汇总）：
 * - channel「来信已接收」→ 归并成工单。按订单归并要在订单镜像里查不到时去平台补拉（order 的 findOrder），
 *   外部客户端由组装根给出（测试里是 Fake）；示例回放里被标记无需回复的来信归并后随即标记（fixtureMarks，非生产环境，17）；
 * - channel「我方发信已同步」与等着的回复重新识别 → 回复识别（16）；
 * - channel「回复已发出」→ 结束 SLA、按「回复已发出」规则迁移、发 ticket.reply_sent；「回复发送失败」→ 通知发送人（合并期待办 09）；
 *   「回复发送结果不明」→ 标记工单、通知发送人；「回复未发出」→ 客户又来信的手动发送通知发送人（待办 11）；
 * - order「物流轨迹更新了」→ 有在等承运商查件的工单时推送刷新（合并期待办 14）；
 * - 每分钟的时限扫描：SLA 到期、按时关闭、不再等的回复（16），「当前时间」取运行时的时钟。
 */
export function createTicketJobHandlers(deps: {
  appEnv: AppEnv;
  clients: IntegrationClients;
  fixtureMarks: readonly ReplayNoReplyMark[];
}): AnyJobHandler[] {
  return [
    handleJob(onInboundReceived, async (payload, context) => {
      await mergeInbound(deps.clients, payload, context);
      await applyFixtureMark(deps.fixtureMarks, payload.messageId, context);
    }),
    handleJob(onOutboundSynced, (payload, context) => attributeReply(payload, context)),
    handleJob(attributeReplyJob, (payload, context) => attributeReply(payload, context, true)),
    handleJob(onOutboundSent, (payload, context) => handleOutboundSent(payload, context)),
    handleJob(onOutboundFailed, (payload, context) => handleOutboundFailed(payload, context)),
    handleJob(onTrackingUpdated, (_payload, { runtime }) => refreshCarrierWaits(runtime)),
    handleJob(onOutboundUnknown, (payload, context) => handleOutboundUnknown(payload, context)),
    handleJob(onOutboundHeld, (payload, context) => handleOutboundHeld(payload, context)),
    handleJob(ticketTimeLimitsJob, async (_payload, { runtime, logger }) => {
      await scanTimeLimits(runtime, deps.appEnv, runtime.clock.now(), logger);
    }),
  ];
}
