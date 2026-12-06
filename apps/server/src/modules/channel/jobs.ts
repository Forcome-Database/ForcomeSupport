import { z } from 'zod';
import { defineJob, handleJob, type AnyJobHandler, type AppEnv, type Feed } from '../core';
import type { IntegrationClients } from '../integration';
import {
  createGmailPushFeed,
  gmailPollJob,
  gmailRenewWatchJob,
  gmailSyncJob,
  pollMailboxes,
  renewWatches,
  syncMailbox,
} from './gmail-sync';
import {
  deliverReportAcceptance,
  deliverRiskSample,
  reportAcceptanceJob,
  riskSampleJob,
} from './dev-acceptance';
import { deliverDevFakeMail, devFakeMailJob } from './dev-fake-mail';
import {
  createImapIdleFeed,
  imapPollJob,
  imapSyncJob,
  pollImapMailboxes,
  syncImapMailbox,
} from './imap-sync';
import { verifyStoreMailboxSends } from './mailbox-send-check';
import { attemptSend, flushOutbox, type OutboundDeps } from './outbound';
import type { ManualSyncWait, OutboundGate } from './outbound-gate';
import { flushOutboxJob, sendOutboundJob } from './outbound-jobs';
import { outboundWatchdogJob, watchOutbounds } from './outbound-watchdog';
import { placeMatchingMail } from './unassigned';

/**
 * 未归属店铺来信的兜底归位（待办 15）：每 5 分钟（worker 启动时也一次）再扫一次队列，收件地址已登记的归位。
 * 「店铺已变更」时已立即归位过；这里补上收信与登记邮箱同时进行、信在新邮箱生效前入队的那几封
 */
export const placeUnassignedJob = defineJob(
  'channel.place_unassigned',
  z.object({}),
  { policy: 'stately', retryLimit: 0 },
  { cron: '*/5 * * * *', tz: 'Asia/Shanghai', runAtStartup: true },
);

/**
 * 领域事件「店铺已变更」（待办 07 发出）：新增或编辑店铺后，在同一事务里排入。
 * addedMailboxes 是这次新登记的进线邮箱（新增店铺时为全部）：有新登记的地址时，未归属队列中收件地址已登记的来信
 * 按 R-ST-02 重新识别并归位（E-13、AC-P1-16，unassigned.ts 的 placeMatchingMail，待办 15）。新登记的邮箱由收信的常驻拉取
 * 自动开始监听（Gmail 为 gmail-sync.ts，163 企业邮箱为 imap-sync.ts；后者改了服务器、端口或授权码也由常驻拉取立即重连）。
 * 另外这个店铺里发信一侧有连续失败的进线邮箱各校验一次发信（mailbox-send-check.ts，待办 09 验收返工）：重新填写授权码即恢复（AC-TK-26）。
 */
export const storeChangedJob = defineJob(
  'channel.store_changed',
  z.object({ storeId: z.uuid(), addedMailboxes: z.array(z.string()) }),
);

/**
 * channel 的后台任务处理器（由 apps/server/src/jobs.ts 汇总）；「来信已接收」由 ticket 处理。
 * 运行环境决定没有切换记录时实时收信开不开（生产环境待切换，待办 26 的 mail-cutover.ts）。
 * gate 是发出前复核新来信的端口（ticket 实现，组装根注入，待办 11）；outboundSyncWait 为坐席手动发送开头等邮箱同步的节奏，不给为
 * 5 秒、每 0.5 秒（测试换成不等）
 */
export function createChannelJobHandlers(deps: {
  clients: IntegrationClients;
  config: { appEnv: AppEnv };
  gate: OutboundGate;
  outboundSyncWait?: ManualSyncWait;
}): AnyJobHandler[] {
  const outboundDeps = (context: Pick<OutboundDeps, 'runtime' | 'logger'>): OutboundDeps => ({
    ...context,
    clients: deps.clients,
    appEnv: deps.config.appEnv,
    gate: deps.gate,
    ...(deps.outboundSyncWait ? { syncWait: deps.outboundSyncWait } : {}),
  });
  return [
    // 有新登记的进线邮箱时，未归属队列里收件地址匹配的来信自动归位（待办 15）
    // 发信一侧有连续失败的进线邮箱各校验一次：重新填写授权码后即恢复，不用再点「重新检测」（AC-TK-26，待办 09 验收返工）
    handleJob(storeChangedJob, async (payload, { runtime, logger }) => {
      const verified = await verifyStoreMailboxSends(
        runtime,
        deps.clients,
        payload.storeId,
        logger,
      );
      if (verified > 0) logger.info({ ...payload, verified }, '店铺已变更：发信一侧校验通过');
      if (payload.addedMailboxes.length === 0) return;
      const placed = await placeMatchingMail(runtime, logger);
      logger.info({ ...payload, placed }, '店铺已变更：未归属来信自动归位');
    }),
    handleJob(placeUnassignedJob, async (_payload, { runtime, logger }) => {
      const placed = await placeMatchingMail(runtime, logger);
      if (placed > 0) logger.info({ placed }, '兜底扫描：未归属来信自动归位');
    }),
    handleJob(gmailSyncJob, (payload, context) =>
      syncMailbox(deps.clients, deps.config.appEnv, payload, context),
    ),
    handleJob(gmailPollJob, (_payload, { runtime, logger }) => pollMailboxes(runtime, logger)),
    handleJob(gmailRenewWatchJob, (_payload, context) => renewWatches(deps.clients, context)),
    // 163 企业邮箱（待办 35，ADR 0015）
    handleJob(imapSyncJob, (payload, context) =>
      syncImapMailbox(deps.clients, deps.config.appEnv, payload, context),
    ),
    handleJob(imapPollJob, (_payload, { runtime, logger }) => pollImapMailboxes(runtime, logger)),
    // 发信（待办 09）：单封发信（E-04 的重试与 163 补写「已发送」也走它），邮箱恢复后冲刷待发队列（E-02）；
    // 每次真正发出前过发出前复核，看门狗每分钟接住停住的发信（待办 11）
    handleJob(sendOutboundJob, async (payload, { runtime, logger }) => {
      await attemptSend(outboundDeps({ runtime, logger }), payload.outboundId);
    }),
    handleJob(flushOutboxJob, async (payload, { runtime, logger }) => {
      await flushOutbox(outboundDeps({ runtime, logger }), payload.mailbox);
    }),
    handleJob(outboundWatchdogJob, async (_payload, { runtime, logger }) => {
      await watchOutbounds(runtime, runtime.clock.now(), logger);
    }),
    // AC-P1-14 的验收夹具（只在非生产环境由开发接口排入，待办 24）
    handleJob(reportAcceptanceJob, (_payload, context) =>
      deliverReportAcceptance(deps.clients, context),
    ),
    // 开发投信（只在非生产环境由开发接口排入，合并期待办 14）
    handleJob(devFakeMailJob, (payload, context) =>
      deliverDevFakeMail(deps.clients, payload, context),
    ),
    // 风险样例来信（同上，合并期待办 16）
    handleJob(riskSampleJob, (payload, context) =>
      deliverRiskSample(deps.clients, context, payload.kind),
    ),
  ];
}

/** channel 的常驻拉取（由 apps/server/src/jobs.ts 汇总）：Gmail 推送、163 企业邮箱的 IDLE 常驻连接 */
export function createChannelFeeds(deps: {
  clients: IntegrationClients;
  config: { appEnv: AppEnv };
}): Feed[] {
  return [createGmailPushFeed(deps.clients), createImapIdleFeed(deps.clients, deps.config.appEnv)];
}
