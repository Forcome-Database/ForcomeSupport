// 后台任务的总表（ADR 0008）：各模块在自己的待办里把任务定义加到 jobDefinitions（migrate 据此建队列；定时任务带 schedule，
// worker 启动时登记），
// 把处理器加到 createJobHandlers（worker 据此订阅，测试据此「跑完任务」）。两边必须一一对应，
// test/jobs.test.ts 核对。处理器要用外部客户端时从 deps 取，测试里拿到的就是 Fake。
// 常驻拉取（Gmail 推送等）加到 createFeeds：worker 为每个起一个循环，测试的「跑完任务」每轮先拉一次。
// 领域事件的订阅登记在 eventRegistry（规格 1.2 事件扇出）：各入口把它交给 startRuntime，tx.publish 按它对每个订阅队列各插一条；
// 订阅队列本身也是任务定义，并入 jobDefinitions。test/jobs.test.ts 把它与规格的「事件 → 订阅方」清单逐项比对。
import { getDemoFixture } from '@forcome/fixtures';
import type { ServerDeps } from './deps';
import {
  aftersalesTimeLimitsJob,
  createAftersalesJobHandlers,
  onMemberDisabled,
} from './modules/aftersales';
import {
  aiSelfCheckProbe,
  createDraftJobHandlers,
  createKnowledgeAiHandlers,
  createModelJobHandlers,
  createPipelineHandlers,
  faqProposalJob,
  instructionSuggestJob,
  knowledgeDraftJob,
  knowledgeWeeklyJob,
  createRecoveryHandlers,
  createTriageWatchdogHandlers,
  onInboundReady,
  onModelAvailabilityChanged,
  onModelDriftDetected,
  onTicketStatusChanged,
  onModelRecovered,
  pipelineBackfillJob,
  pipelineJob,
  recoveryRerunJob,
  summarizeTicketJob,
  translateDraftJob,
  translateMessageJob,
  triageWatchdogJob,
} from './modules/ai';
import { approvalTimeLimitsJob, createApprovalJobHandlers } from './modules/approval';
import {
  channelSelfCheckProbe,
  createChannelFeeds,
  createChannelJobHandlers,
  gmailPollJob,
  gmailRenewWatchJob,
  gmailSyncJob,
  imapPollJob,
  imapSyncJob,
  findActionStore,
  flushOutboxJob,
  listOrderStores,
  outboundWatchdogJob,
  placeUnassignedJob,
  reportAcceptanceJob,
  devFakeMailJob,
  riskSampleJob,
  sendOutboundJob,
  storeChangedJob,
  storeNamesById,
} from './modules/channel';
import {
  createCoreJobHandlers,
  createEventRegistry,
  DEFAULT_ALERT_SETTINGS,
  periodicRunProbe,
  selfCheckJob,
  sendWorkNotificationsJob,
  syncExchangeRatesJob,
  type AnyJobDefinition,
  type AnyJobHandler,
  type Feed,
} from './modules/core';
import {
  createIntegrationJobHandlers,
  dingtalkClient,
  dingtalkRobotClient,
  exchangeRateClient,
  feedsPollJob,
  fixtureNoReplyMarks,
  integrationSelfCheckProbe,
  jijiaPollJob,
  modelAvailabilityWatchJob,
  purgeCallRecordsJob,
  trackingPollJob,
} from './modules/integration';
import {
  createKnowledgeJobHandlers,
  embedEntriesJob,
  expiryRemindersJob,
  reviewDigestJob,
} from './modules/knowledge';
import {
  createConnectionNoticeHandlers,
  createOrgFeeds,
  createOrgJobHandlers,
  dingtalkEventJob,
  dingtalkReconcileJob,
  onConnectionChanged,
  orgSelfCheckProbe,
} from './modules/org';
import {
  amazonOrderChangedJob,
  amazonPollJob,
  amazonSyncJob,
  createOrderFeeds,
  createOrderJobHandlers,
  createOrderSelfCheckProbes,
  orderReconcileJob,
  orderSweepPageJob,
  orderSweepResumeJob,
  orderTrackingStore,
  refreshTrackingJob,
  registerTrackingJob,
  shopifyPollJob,
  shopifySyncJob,
} from './modules/order';
import {
  applyFixtureMark,
  attributeReplyJob,
  createTicketJobHandlers,
  onInboundReceived,
  onOutboundFailed,
  onOutboundHeld,
  onOutboundSent,
  onOutboundSynced,
  onTrackingUpdated,
  onOutboundUnknown,
  ticketOutboundGate,
  ticketTimeLimitsJob,
} from './modules/ticket';

/**
 * 「事件 → 订阅队列」注册表（组装根）：每个订阅方各一个队列（订阅模块.on_事件），各自重试、各自进死信。
 * 后续待办接上新的订阅时加在这里，并把 test/jobs.test.ts 的「还没接上」名单划掉对应一行
 */
export const eventRegistry = createEventRegistry([
  // channel「来信已接收」→ 归并成工单；「我方发信已同步」→ 回复识别
  onInboundReceived,
  onOutboundSynced,
  // channel「回复已发出」→ 结束 SLA、按「回复已发出」迁移；「回复发送失败」→ 通知发送人（合并期待办 09；ai、approval 的订阅随后续待办）
  onOutboundSent,
  onOutboundFailed,
  // channel「回复发送结果不明」→ 标记工单、通知发送人；「回复未发出」→ 客户又来信的手动发送通知发送人（待办 11；ai、approval 的订阅随后续待办）
  onOutboundUnknown,
  onOutboundHeld,
  // org「成员已停用」→ 售后单进入改派队列（待办 23）
  onMemberDisabled,
  // ticket「来信已归并到工单」→ 译文与摘要、AI 流水线（第 13 张接手第 02 张流水线桩的订阅）
  onInboundReady,
  // integration「积加、17TRACK 连接异常 / 恢复」→ org 按 11.4 选人通知（合并期第 7 片；approval 的订阅随第 26 张）
  onConnectionChanged,
  // integration「实际型号变了」「AI 起草主备都不可用满 10 分钟 / 恢复」→ ai 通知（第 6 片；暂停与重跑随第 45、48 张，恢复补跑随第 18 张）
  onModelDriftDetected,
  onModelAvailabilityChanged,
  // order「物流轨迹更新了」→ 在等承运商查件的工单推送刷新（合并期待办 14）
  onTrackingUpdated,
  // ticket「工单状态变了」→ ai：转人工记知识缺口、已解决排 FAQ 系统提议、重开撤下（待办 20）；草稿转已失效随第 21、22 张
  onTicketStatusChanged,
]);

export const jobDefinitions: readonly AnyJobDefinition[] = [
  ...eventRegistry.subscriptions,
  syncExchangeRatesJob,
  sendWorkNotificationsJob,
  selfCheckJob,
  dingtalkReconcileJob,
  dingtalkEventJob,
  storeChangedJob,
  placeUnassignedJob,
  reportAcceptanceJob,
  devFakeMailJob,
  riskSampleJob,
  gmailSyncJob,
  gmailPollJob,
  gmailRenewWatchJob,
  imapSyncJob,
  imapPollJob,
  sendOutboundJob,
  flushOutboxJob,
  outboundWatchdogJob,
  attributeReplyJob,
  ticketTimeLimitsJob,
  aftersalesTimeLimitsJob,
  approvalTimeLimitsJob,
  shopifyPollJob,
  shopifySyncJob,
  amazonPollJob,
  amazonSyncJob,
  amazonOrderChangedJob,
  orderSweepPageJob,
  orderSweepResumeJob,
  orderReconcileJob,
  registerTrackingJob,
  refreshTrackingJob,
  purgeCallRecordsJob,
  jijiaPollJob,
  feedsPollJob,
  trackingPollJob,
  modelAvailabilityWatchJob,
  translateMessageJob,
  summarizeTicketJob,
  translateDraftJob,
  pipelineJob,
  pipelineBackfillJob,
  triageWatchdogJob,
  expiryRemindersJob,
  reviewDigestJob,
  embedEntriesJob,
  knowledgeWeeklyJob,
  knowledgeDraftJob,
  faqProposalJob,
  instructionSuggestJob,
  recoveryRerunJob,
];

/**
 * worker 的数据库连接池上限（规格 4.1 ⓪ M-07 起点 20）：流水线实时与补跑两个队列的并发合计不超过它的一半（test/jobs.test.ts 核对），
 * 余下留给别的任务与常驻拉取。上线演练实测调整（第 61 张）
 */
export const WORKER_POOL_MAX = 20;

export function createJobHandlers(deps: ServerDeps): readonly AnyJobHandler[] {
  const fixtureMarks =
    deps.config.appEnv === 'production' ? [] : fixtureNoReplyMarks(getDemoFixture());
  return [
    // 汇率的两个来源（欧洲央行、Frankfurter）与发工作通知的钉钉都是全局外部客户端，按 CLIENT_MODE_<系统> 给真实现或 Fake
    ...createCoreJobHandlers({
      exchangeRates: () => deps.clients.global(exchangeRateClient),
      workNotifications: () => deps.clients.global(dingtalkClient),
      // 每分钟自检（待办 28）：各模块的自检项在这里组装，告警经运维群的钉钉机器人发出
      selfCheck: {
        alerts: () => deps.clients.global(dingtalkRobotClient),
        probes: [
          channelSelfCheckProbe,
          ...createOrderSelfCheckProbes({ storeNames: storeNamesById }),
          orgSelfCheckProbe,
          integrationSelfCheckProbe,
          // 分诊中兜底补排过的来信（第 13 张，规格 4.0「告警运维」）
          aiSelfCheckProbe,
          // 按业务日期幂等的周期任务：窗口内失败的期、过了回看窗口仍没做完的期（规格 1.4、1.8）
          periodicRunProbe(jobDefinitions),
        ],
        appEnv: deps.config.appEnv,
        settings: deps.config.alerts ?? DEFAULT_ALERT_SETTINGS,
      },
    }),
    ...createOrgJobHandlers({ dingtalk: () => deps.clients.global(dingtalkClient) }),
    // 积加、17TRACK 连接异常与恢复 → 通知管理员与客服主管（第 7 片）
    ...createConnectionNoticeHandlers(),
    // 每天 03:30 清理 90 天前的调用记录（第 7 片）；积加与 Feeds 的回执轮询（待办 23），店铺来自 channel 的店铺配置
    // 17TRACK 轮询把轨迹写进 order 的运单表（integration 不依赖 order，第 17 张）
    ...createIntegrationJobHandlers({
      clients: deps.clients,
      stores: findActionStore,
      tracking: orderTrackingStore,
    }),
    // 发出前复核新来信的端口由 ticket 实现（规格 3.5 OutboundGate，同 MemberHandover 的写法；待办 11）
    ...createChannelJobHandlers({ ...deps, gate: ticketOutboundGate }),
    // 「成员已停用」→ 售后单进入改派队列（待办 23）
    ...createAftersalesJobHandlers(),
    // 审批的每分钟时限扫描（待办 23 起：人工操作清单的到时提醒）
    ...createApprovalJobHandlers(),
    // 订单同步要的店铺来自 channel 的店铺配置（order 不依赖 channel）
    ...createOrderJobHandlers({ clients: deps.clients, stores: listOrderStores }),
    // 按订单归并：镜像没有时经 order 去平台补拉，用同一组外部客户端；非生产环境的示例回放另按示例数据标记无需回复（待办 17）
    ...createTicketJobHandlers({ appEnv: deps.config.appEnv, clients: deps.clients, fixtureMarks }),
    // 来信已归并到工单 → AI 流水线（短路、风险信号、分诊、起草与检查）；处理完再按示例数据标记无需回复
    ...createPipelineHandlers({
      clients: deps.clients,
      afterTriage: (messageId, context) => applyFixtureMark(fixtureMarks, messageId, context),
    }),
    // 分诊中的兜底：判死、补排一次、再卡住或 SLA 将到转人工「AI 未处理」（第 13 张），恢复补跑的兜底（第 18 张）
    ...createTriageWatchdogHandlers(),
    // 模型恢复后补跑「AI 未处理」的来信，跑完发「AI 起草已恢复」（第 18 张）
    ...createRecoveryHandlers(),
    // 来信的译文与摘要、模型的通知（第 6 片）：模型经 NewAPI 网关这个全局外部客户端调用
    ...createModelJobHandlers({ clients: deps.clients, onRecovered: onModelRecovered }),
    // 草稿的中文回译（第 21 张）：草稿写下后逐版排一条
    ...createDraftJobHandlers({ clients: deps.clients }),
    // 知识库（待办 20）：到期提醒、待审核汇总、补算嵌入
    ...createKnowledgeJobHandlers({ clients: deps.clients }),
    // 知识缺口的聚类与 ✦ 起草、FAQ 系统提议（待办 20）：「大改后发送」的挂点 heavilyEdited 由第 22 张接上
    ...createKnowledgeAiHandlers({ clients: deps.clients }),
  ];
}

export function createFeeds(deps: ServerDeps): readonly Feed[] {
  return [
    ...createChannelFeeds(deps),
    ...createOrgFeeds({ dingtalk: () => deps.clients.global(dingtalkClient) }),
    // 亚马逊订单变化通知（SQS）：要的店铺同样来自 channel 的店铺配置
    ...createOrderFeeds({ clients: deps.clients, stores: listOrderStores }),
  ];
}

/**
 * 历史邮件回放的流水线（待办 26）：回放每推进一封邮件，就在回放的运行时里把这几个队列跑到空闲——来信归并、我方发信与等着的回复
 * 识别。其余队列（订单同步、钉钉、汇率等）留给 worker，回放不碰
 */
export const mailReplayPipelineJobs: readonly string[] = [
  onInboundReceived.name,
  onOutboundSynced.name,
  attributeReplyJob.name,
];
