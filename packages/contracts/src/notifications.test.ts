/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  notificationTimeWords,
  notificationTypeDefinitions,
  notificationTypes,
  recipientRoles,
  type NotificationRecipient,
  type NotificationType,
} from './notifications';
import { roleLabels } from './roles';

/*
 * 通知类型、接收人与渠道（PRD 11.4 正文表，合并期规格 2.3、2.6）逐格核对：
 * - 事件：11.4 的每一行都有通知类型，常量里没有表外的类型；同一行的接收人或渠道分几种时拆成几种类型（如「未归属店铺来信；
 *   登记新店铺后来信自动归位」），其余一行一种；
 * - 接收人、渠道：下面的对照表照 11.4 手写（独立的出处），常量与它一致；再把 PRD 的表读出来，核对每格的写法没有漂移——
 *   PRD 加了、改了一行或一格而常量没跟上，这里会失败。
 */

const PRD_D = readFileSync(new URL('../../../design/spec/prd_d.md', import.meta.url), 'utf8');

interface PrdRow {
  readonly event: string;
  readonly recipients: string;
  readonly channels: string;
  readonly stage: string;
}

/** PRD 11.4 的表：事件 · 接收人 · 渠道 · 阶段（「### 11.4」里第一张表） */
function prdNotificationRows(): PrdRow[] {
  const section = PRD_D.slice(PRD_D.indexOf('### 11.4'), PRD_D.indexOf('## 12'));
  const lines = section.slice(section.indexOf('| 事件 |')).split('\n');
  const end = lines.findIndex((line) => !line.startsWith('|'));
  return lines.slice(2, end).map((line) => {
    const [event = '', recipients = '', channels = '', stage = ''] = line
      .split('|')
      .slice(1, -1)
      .map((cell) => cell.trim());
    return { event, recipients, channels, stage };
  });
}

/** 接收人在 11.4「接收人」一格里的写法 */
function recipientWord(recipient: NotificationRecipient): string {
  switch (recipient.kind) {
    case 'role':
      return roleLabels[recipient.role];
    case 'ticket_owner':
      return '工单负责人';
    case 'sender':
      return '发送人';
    case 'submitter':
      return '发起人';
    case 'eligible_approver':
      return '有权审批的人';
    case 'approver':
      return '审批人';
    case 'other_approver':
      return '其他审批人';
    case 'backup_approver':
      return '备用审批人';
    case 'executor':
      return '执行人';
    case 'original_approver':
      return '原审批人';
    case 'confirmer':
      return '原确认人';
    case 'aftersales_assignee':
      return '售后单负责人';
    case 'sales_contact':
      return '销售对接人';
    case 'safety_designee':
      return '安全事故通知';
    case 'knowledge_reviewer':
      return '审核人';
    case 'entry_owner':
      return '条目负责人';
  }
}

/** 一种通知的全部接收人（含「没有负责人时为客服主管」之类的改发对象），按写的顺序 */
function recipientWords(recipients: readonly NotificationRecipient[]): string[] {
  return recipients.flatMap((recipient) => [
    recipientWord(recipient),
    ...('fallback' in recipient && recipient.fallback ? recipientWords([recipient.fallback]) : []),
  ]);
}

/** 11.4 各行的事件原文（照表抄，作为对照表的键） */
const ROW = {
  channelDown: '渠道连接异常（钉钉除外；店铺邮箱分收信异常与只有发信异常两种说明，见下方写法）',
  channelUp: '渠道连接恢复（钉钉除外）',
  dingtalkSync: '钉钉同步失败（E-32）',
  unassigned: '未归属店铺来信（E-13）；登记新店铺后来信自动归位',
  reassign: '成员停用后其工单与售后单进入改派队列',
  sla: '来信 SLA 已超时',
  repeat: '重复联系 2 次，工单升为紧急（R-TK-03）',
  sendFailed: '回复发送失败，自动重试用尽（E-04；审批单的绑定回复见下一行）',
  boundPaused:
    '绑定回复暂停待确认：提交后客户又来信、出现新风险信号、邮箱 15 分钟仍未同步，或发送失败自动重试用尽（6.3、R-AP-06，v2.54）',
  sendUnknown: '回复发送结果不明（E-35，v2.53）',
  heldNewInbound: '回复未发出 · 客户又来信（6.1 补充说明 8，v2.53）',
  bounced: '发出的回复被退信（退信关联回原发信记录，18-3，v2.46）',
  awaitingExternal: '等外部已满 3 个工作日，之后每满 3 个工作日一次（R-SL-09，v2.46）',
  safety: '安全事故命中（18-6，v2.46）',
  injection: '疑似提示注入：同一发件人 24 小时内命中 ≥ 3 次（不逐条通知，18-12，v2.46）',
  wholesale: '「批发与合作」回复发出后的内部摘要（18-8，v2.46）',
  aftersalesReply: '关联售后单需要回复客户（单号已回传、待发指导，6.5）',
  approvalNew: '新审批单',
  approvalDue: '审批剩 1 小时、已超时（1 小时、4 小时为默认值，取 P23）',
  approvalReminder: '审批催办（每张每小时最多 1 次）',
  approvalResult: '审批通过、驳回、执行失败',
  manualTask:
    '人工操作清单待操作、超时（含查件清单，指派给发送人，6.4；含动作结果不明的「核对后确认」，指派给发起人，E-35，v2.53；v2.50 起不叫「待执行」）',
  manualDiscrepancy: '人工操作清单回填差异待确认；原审批人不认可、退回重新回填（6.4，D-34 ③）',
  aftersalesPending: '售后单待确认',
  aftersalesProgress: '售后单进展（报备批准或驳回、单号回传、完成）',
  outOfStock: '易仓缺货，转易仓无货（R-AS-04、E-06）',
  factoryTask: '生产厂新任务、催办、FSH 留言、报价被退回、任务已取消（D-35 ⑦）',
  factorySubmission: '生产厂提交报价、单号、比例答复、留言',
  factoryUnable: '生产厂无法供货（6.8，D-34 ①）',
  factoryStuck: '生产厂任务「卡住」（E-07）',
  negotiation: '协商待升级；待升级 3 个工作日到期（6.6）',
  settlement: '生产厂对结算批次有异议',
  autoSendBreaker: '自动发送熔断（R-SD-03）',
  tierBreaker: '动作分级熔断，某格降回主管审批（R-AP-09 ②，v2.48）',
  oneStepDowngraded:
    '一步确认待执行的单因该格降回或熔断转主管审批：「这一格已降回主管审批，AP-… 已转给 X 审批」（R-AP-09 ③，v2.49；审批人照常收到新审批单通知）',
  releaseReady: '意图满足放开条件；试运行满足升档条件、可升为全量（17-9，v2.46）',
  regression:
    '自动发送或动作分级因改动暂停（发版改到意图或关键词清单删改、实际型号变化、P25 改了模型设置；客服主管自己在 P19 发布处理说明或改 K24 模板的不另通知）；回归一轮通过、已恢复原档位；回归一轮没过（写没过的样例与原因）；同一意图或格连续 2 晚没过（R-SD-06、R-AP-09，v2.55，D-45 ③）',
  samplingDaily:
    '今日待抽检：自动发送 N 封 · 一步确认 M 单 · 往日未标 K 条（每天 09:30，R-SD-03、R-AP-09 ⑥；往日未标是前几天挑中、还没标注的两类样本合计；哪一部分为 0 不写哪一部分，三部分都为 0 不发；v2.46，v2.52 并入一步确认，D-42 ②；v2.55 加往日未标，D-45 ②）',
  samplingShort: '抽检不足，请补抽（R-SD-03，v2.46）',
  targetedSampling: '定向抽检连续 3 封需修改（17-3，v2.46）',
  aiAvailability:
    'AI 起草暂不可用（主备都不可用连续超过 10 分钟，同一次故障只发一次，E-03）；AI 起草已恢复（16-14，v2.46）',
  modelDrift:
    '模型实际型号变了（响应返回的实际型号与 P25 的配置名不一致，同一用途的同一模型每变一次发一次，规-10；triage、draft、check 的变化按改模型暂停并跑回归、备用重跑硬规则层，由那两类通知告知，不发这一条；v2.60）',
  knowledgeReview: '知识库待审核汇总（每天 09:30，没有新增不发，19-13，v2.46）',
  knowledgeGap: '知识缺口周汇总（每周一 09:30，19-13，v2.46）',
  entryExpiring: '知识条目 7 天后过期',
} as const;

interface Expected {
  readonly row: string;
  /** 接收人（11.4 的写法，含改发对象，按写的顺序） */
  readonly recipients: readonly string[];
  readonly inApp: boolean;
  readonly dingtalk: boolean;
}

const both = { inApp: true, dingtalk: true } as const;
const inAppOnly = { inApp: true, dingtalk: false } as const;
const dingtalkOnly = { inApp: false, dingtalk: true } as const;

/** 每种通知对应 11.4 的哪一行、接收人与渠道（照表手写） */
const EXPECTED: Record<NotificationType, Expected> = {
  channel_disconnected: { row: ROW.channelDown, recipients: ['管理员', '客服主管'], ...both },
  channel_recovered: { row: ROW.channelUp, recipients: ['管理员', '客服主管'], ...inAppOnly },
  dingtalk_sync_failed: { row: ROW.dingtalkSync, recipients: ['管理员'], ...inAppOnly },
  // 一行两种：渠道写「站内 + 钉钉工作通知；自动归位只发站内」
  unassigned_mail: { row: ROW.unassigned, recipients: ['客服主管'], ...both },
  unassigned_mail_placed: { row: ROW.unassigned, recipients: ['客服主管'], ...inAppOnly },
  reassign_queue: { row: ROW.reassign, recipients: ['客服主管'], ...inAppOnly },
  sla_breached: { row: ROW.sla, recipients: ['客服主管', '工单负责人'], ...both },
  repeat_contact_urgent: { row: ROW.repeat, recipients: ['客服主管'], ...inAppOnly },
  reply_send_failed: { row: ROW.sendFailed, recipients: ['发送人'], ...inAppOnly },
  bound_reply_paused: { row: ROW.boundPaused, recipients: ['发起人'], ...inAppOnly },
  // 「发送人（自动发送的为工单负责人，没有负责人时为客服主管）」
  reply_send_unknown: {
    row: ROW.sendUnknown,
    recipients: ['发送人', '工单负责人', '客服主管'],
    ...inAppOnly,
  },
  reply_held_new_inbound: { row: ROW.heldNewInbound, recipients: ['发送人'], ...inAppOnly },
  reply_bounced: { row: ROW.bounced, recipients: ['发送人'], ...inAppOnly },
  awaiting_external_due: {
    row: ROW.awaitingExternal,
    recipients: ['工单负责人', '客服主管'],
    ...inAppOnly,
  },
  safety_incident: {
    row: ROW.safety,
    recipients: ['客服主管', '售后负责人', '安全事故通知'],
    ...both,
  },
  injection_suspected: { row: ROW.injection, recipients: ['管理员'], ...inAppOnly },
  wholesale_summary: { row: ROW.wholesale, recipients: ['销售对接人'], ...dingtalkOnly },
  aftersales_reply_needed: {
    row: ROW.aftersalesReply,
    recipients: ['工单负责人', '客服主管'],
    ...inAppOnly,
  },
  approval_new: { row: ROW.approvalNew, recipients: ['有权审批的人', '备用审批人'], ...both },
  // 一行两种：剩 1 小时同时提醒备用审批人；超时另通知发起人与其他审批人
  approval_due_soon: { row: ROW.approvalDue, recipients: ['审批人', '备用审批人'], ...both },
  approval_overdue: {
    row: ROW.approvalDue,
    recipients: ['审批人', '发起人', '其他审批人'],
    ...both,
  },
  approval_reminder: { row: ROW.approvalReminder, recipients: ['审批人'], ...both },
  approval_result: { row: ROW.approvalResult, recipients: ['发起人'], ...both },
  manual_task: { row: ROW.manualTask, recipients: ['执行人'], ...both },
  // 一行两种：差异待确认发原审批人；原审批人不认可、退回重新回填时发执行人
  manual_task_discrepancy: { row: ROW.manualDiscrepancy, recipients: ['原审批人'], ...both },
  manual_task_refill: { row: ROW.manualDiscrepancy, recipients: ['执行人'], ...both },
  aftersales_pending_confirmation: {
    row: ROW.aftersalesPending,
    recipients: ['售后负责人'],
    ...inAppOnly,
  },
  aftersales_progress: { row: ROW.aftersalesProgress, recipients: ['发起人'], ...inAppOnly },
  aftersales_out_of_stock: { row: ROW.outOfStock, recipients: ['售后负责人'], ...inAppOnly },
  factory_task: { row: ROW.factoryTask, recipients: ['生产厂对接人'], ...dingtalkOnly },
  factory_submission: {
    row: ROW.factorySubmission,
    recipients: ['售后单负责人'],
    ...inAppOnly,
  },
  factory_unable_to_supply: { row: ROW.factoryUnable, recipients: ['售后单负责人'], ...both },
  factory_task_stuck: { row: ROW.factoryStuck, recipients: ['售后负责人'], ...both },
  negotiation_escalation: {
    row: ROW.negotiation,
    recipients: ['售后负责人', '客服主管'],
    ...both,
  },
  settlement_disputed: { row: ROW.settlement, recipients: ['售后负责人'], ...both },
  auto_send_breaker: { row: ROW.autoSendBreaker, recipients: ['客服主管'], ...both },
  action_tier_breaker: { row: ROW.tierBreaker, recipients: ['客服主管'], ...both },
  one_step_downgraded: { row: ROW.oneStepDowngraded, recipients: ['原确认人'], ...inAppOnly },
  release_ready: { row: ROW.releaseReady, recipients: ['客服主管'], ...inAppOnly },
  // 一行两种：渠道写「站内；连续 2 晚没过：站内 + 钉钉工作通知」
  regression_update: { row: ROW.regression, recipients: ['客服主管'], ...inAppOnly },
  regression_failed_twice: { row: ROW.regression, recipients: ['客服主管'], ...both },
  sampling_daily: { row: ROW.samplingDaily, recipients: ['客服主管'], ...inAppOnly },
  sampling_insufficient: { row: ROW.samplingShort, recipients: ['客服主管'], ...inAppOnly },
  targeted_sampling_alert: { row: ROW.targetedSampling, recipients: ['客服主管'], ...inAppOnly },
  // 一行两种：渠道写「暂不可用：站内 + 钉钉工作通知；已恢复：站内」
  ai_unavailable: { row: ROW.aiAvailability, recipients: ['管理员', '客服主管'], ...both },
  ai_recovered: { row: ROW.aiAvailability, recipients: ['管理员', '客服主管'], ...inAppOnly },
  model_drift: { row: ROW.modelDrift, recipients: ['管理员'], ...inAppOnly },
  knowledge_review_digest: { row: ROW.knowledgeReview, recipients: ['审核人'], ...inAppOnly },
  knowledge_gap_weekly: { row: ROW.knowledgeGap, recipients: ['知识库负责人'], ...inAppOnly },
  knowledge_entry_expiring: { row: ROW.entryExpiring, recipients: ['条目负责人'], ...inAppOnly },
};

/** 一格里出现的接收人写法（长的先认，「原审批人」不会被认成「审批人」） */
const RECIPIENT_WORDS = [
  ...Object.values(roleLabels),
  '工单负责人',
  '发送人',
  '发起人',
  '有权审批的人',
  '审批人',
  '其他审批人',
  '备用审批人',
  '执行人',
  '原审批人',
  '原确认人',
  '售后单负责人',
  '销售对接人',
  '安全事故通知',
  '审核人',
  '条目负责人',
].sort((a, b) => b.length - a.length);

function wordsIn(cell: string): string[] {
  const found: string[] = [];
  for (let i = 0; i < cell.length;) {
    const word = RECIPIENT_WORDS.find((w) => cell.startsWith(w, i));
    if (word) {
      found.push(word);
      i += word.length;
    } else {
      i += 1;
    }
  }
  return found;
}

/** 一格里出现、但不是接收人的写法（照表读出来的说明文字） */
const NOT_RECIPIENTS: Partial<Record<string, readonly string[]>> = {
  // 「管理员可在 P20「安全事故通知」另加人」：管理员是加人的一方
  [ROW.safety]: ['管理员'],
  // 「有权审批的人（发起人除外；…）」：发起人是被排除的一方
  [ROW.approvalNew]: ['发起人'],
  // 「原审批人（一步确认的单为该店铺主管审批档的审批人，…）」：括号里解释原审批人是谁
  [ROW.manualDiscrepancy]: ['审批人'],
};

describe('通知类型、接收人与渠道（PRD 11.4）', () => {
  const rows = prdNotificationRows();
  const rowsByEvent = new Map(rows.map((row) => [row.event, row]));
  const typesOf = (event: string) =>
    notificationTypes.filter((type) => notificationTypeDefinitions[type].event === event);

  it('11.4 正文共 45 行，每行都是「上线」（D-36，不再分阶段）', () => {
    expect(rows).toHaveLength(45);
    expect(new Set(rows.map((row) => row.stage))).toEqual(new Set(['上线']));
    expect(new Set(Object.values(ROW))).toEqual(new Set(rows.map((row) => row.event)));
  });

  it('11.4 的每一行都有通知类型，没有表外的类型', () => {
    expect([...notificationTypes].sort()).toEqual(Object.keys(EXPECTED).sort());
    for (const row of rows) expect(typesOf(row.event), row.event).not.toHaveLength(0);
    for (const type of notificationTypes) {
      expect(rowsByEvent.has(notificationTypeDefinitions[type].event), type).toBe(true);
    }
  });

  it.each(notificationTypes)('%s：事件、接收人与渠道照 11.4', (type) => {
    const definition = notificationTypeDefinitions[type];
    const expected = EXPECTED[type];
    expect(definition.event).toBe(expected.row);
    expect(recipientWords(definition.recipients)).toEqual(expected.recipients);
    expect({ inApp: definition.inApp, dingtalk: definition.dingtalk }).toEqual({
      inApp: expected.inApp,
      dingtalk: expected.dingtalk,
    });
    // 每个接收人都写在这一行的「接收人」一格里
    const cell = rowsByEvent.get(definition.event)?.recipients ?? '';
    for (const word of expected.recipients) expect(cell, `${type}：${word}`).toContain(word);
  });

  it.each(rows.map((row) => [row.event, row] as const))('「%s」一格不漏：接收人', (event, row) => {
    const covered = new Set(
      typesOf(event).flatMap((type) =>
        recipientWords(notificationTypeDefinitions[type].recipients),
      ),
    );
    const mentioned = wordsIn(row.recipients).filter(
      (word) => !(NOT_RECIPIENTS[event] ?? []).includes(word),
    );
    expect(covered).toEqual(new Set(mentioned));
  });

  it.each(rows.map((row) => [row.event, row] as const))('「%s」一格不漏：渠道', (event, row) => {
    const types = typesOf(event);
    const anyInApp = types.some((type) => notificationTypeDefinitions[type].inApp);
    const anyDingtalk = types.some((type) => notificationTypeDefinitions[type].dingtalk);
    expect(anyInApp).toBe(row.channels.includes('站内'));
    expect(anyDingtalk).toBe(row.channels.includes('钉钉工作通知'));
    if (types.length === 1) return;
    // 一行拆成几种的，渠道那一格逐字核对（写明了哪一种走哪个渠道）
    expect(row.channels).toBe(
      {
        [ROW.unassigned]: '站内 + 钉钉工作通知；自动归位只发站内',
        [ROW.approvalDue]:
          '站内 + 钉钉工作通知（发给审批人与备用审批人的带「在钉钉中打开」，v2.48）',
        [ROW.manualDiscrepancy]: '站内 + 钉钉工作通知',
        [ROW.regression]: '站内；连续 2 晚没过：站内 + 钉钉工作通知',
        [ROW.aiAvailability]: '暂不可用：站内 + 钉钉工作通知；已恢复：站内',
      }[event],
    );
  });

  it('按角色发的接收人：第一期已有的几种照旧（org 按角色取在职成员）', () => {
    expect(recipientRoles('channel_disconnected')).toEqual(['admin', 'supervisor']);
    expect(recipientRoles('unassigned_mail')).toEqual(['supervisor']);
    expect(recipientRoles('reassign_queue')).toEqual(['supervisor']);
    expect(recipientRoles('safety_incident')).toEqual(['supervisor', 'aftersales_owner']);
    expect(recipientRoles('reply_send_failed')).toEqual([]);
  });

  it('关联对象属于店铺的类型按店铺发（11.4 表后「接收人与店铺数据范围」）', () => {
    const storeScoped = notificationTypes.filter(
      (type) => notificationTypeDefinitions[type].storeScoped,
    );
    // 渠道连接、钉钉同步、未归属店铺来信按角色发给全部
    for (const type of [
      'channel_disconnected',
      'channel_recovered',
      'dingtalk_sync_failed',
      'unassigned_mail',
    ] as const) {
      expect(storeScoped).not.toContain(type);
    }
    // 对象为工单、审批单、售后单、生产厂任务的取其店铺
    for (const type of [
      'unassigned_mail_placed',
      'reassign_queue',
      'sla_breached',
      'approval_new',
      'aftersales_pending_confirmation',
      'factory_task',
    ] as const) {
      expect(storeScoped).toContain(type);
    }
  });
});

describe('通知的时间写法（G10）', () => {
  // 演示时刻 2026-09-11 周五 10:20 北京时间
  const now = new Date('2026-09-11T02:20:00Z');

  it('当天只写时:分（原型「10:14」）', () => {
    expect(notificationTimeWords('2026-09-11T02:14:00Z', now)).toBe('10:14');
    // 北京时间当天 00:05，UTC 还是前一天
    expect(notificationTimeWords('2026-09-10T16:05:00Z', now)).toBe('00:05');
  });

  it('之前的日子写「月-日 时:分」，不在今年的写全年份（同 P27 时间列）', () => {
    expect(notificationTimeWords('2026-09-10T09:20:00Z', now)).toBe('09-10 17:20');
    expect(notificationTimeWords('2025-12-31T15:59:00Z', now)).toBe('2025-12-31 23:59');
  });
});
