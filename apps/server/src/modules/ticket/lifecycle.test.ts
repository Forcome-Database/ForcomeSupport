import {
  isOpenStatus,
  ticketEvents,
  ticketStatuses,
  ticketTriggers,
  type HandoffReason,
  type TicketCloseReason,
  type TicketEvent,
  type TicketStatus,
  type TicketTrigger,
} from '@forcome/contracts';
import { describe, expect, it } from 'vitest';
import {
  findTransition,
  IllegalTransitionError,
  transition,
  type TransitionContext,
} from './lifecycle';

/*
 * 工单迁移表（PRD 6.1 完整表含补充说明 1–6、回放与上线补跑的显式行，合并期规格 2.5；ADR 0008 要求单元测试覆盖全部合法迁移与
 * 非法迁移）。LEGAL 逐行照 6.1 写（一行 = 当前状态 · 事件 · 触发方 · 守卫上下文 → 目标状态），与实现的迁移表逐条核对；
 * 表外的（状态 × 事件 × 触发方）组合在各种上下文下都拒绝；守卫不满足的另逐条断言拒绝。
 */

const OPEN = ticketStatuses.filter(isOpenStatus);
const WAITING = ['awaiting_customer', 'awaiting_internal', 'awaiting_external'] as const;

interface Row {
  readonly from: TicketStatus | null;
  readonly event: TicketEvent;
  readonly triggers: readonly TicketTrigger[];
  readonly ctx?: TransitionContext;
  readonly to: TicketStatus;
  readonly closeReason?: TicketCloseReason;
  /** 迁移表定死的转人工原因（回放、AI 未处理、抽检需更正）；其余进转人工的行由调用方给原因 */
  readonly handoffReason?: HandoffReason;
  /** 进转人工时必须由调用方给原因（生产厂与其他供应商来源、R-SD 判转人工、坐席手动转人工） */
  readonly needsReason?: true;
  readonly aiUnprocessed?: boolean;
}

const rows = (
  froms: readonly (TicketStatus | null)[],
  event: TicketEvent,
  triggers: readonly TicketTrigger[],
  to: TicketStatus | ((from: TicketStatus | null) => TicketStatus),
  extra: Omit<Row, 'from' | 'event' | 'triggers' | 'to'> = {},
): Row[] =>
  froms.map((from) => ({
    from,
    event,
    triggers,
    to: typeof to === 'function' ? to(from) : to,
    ...extra,
  }));

const SYSTEM = ['system'] as const;
const MEMBER = ['member'] as const;
const BOTH = ['system', 'member'] as const;

/** 6.1 的合法迁移（「等客户 或 等内部」的行按补充说明 5 再拆成三种后续事项） */
const LEGAL: readonly Row[] = [
  // 新建 / 已关闭（30 天内同订单来信）· 进入处理 → 分诊中
  ...rows([null], 'inbound', SYSTEM, 'triage'),
  ...rows(['closed'], 'inbound_reopen', SYSTEM, 'triage'),
  // （无）· 坐席新建工单并发出首封消息 → 等客户
  ...rows([null], 'manual_create', MEMBER, 'awaiting_customer'),
  // 分诊中 · 后台起草重试用尽或 SLA 剩余不足 2 小时仍未生成 → 转人工，标「AI 未处理」
  ...rows(['triage'], 'ai_unprocessed', SYSTEM, 'handoff', {
    handoffReason: 'ai_unprocessed',
    aiUnprocessed: true,
  }),
  // 分诊中 · 识别为致谢与确认 → 已解决；转人工、等客户、等内部、等外部 · 识别为致谢 → 已解决
  ...rows(['triage', 'handoff', ...WAITING], 'thanks_detected', SYSTEM, 'resolved'),
  // 分诊中 · 来源为已登记生产厂或其他供应商 → 转人工（原因写来源）
  ...rows(['triage'], 'supplier_source', SYSTEM, 'handoff', { needsReason: true }),
  // 转人工 · AI 未处理 · 恢复补跑 → 分诊中（补完去掉「AI 未处理」）
  ...rows(['handoff'], 'recovery_rerun', SYSTEM, 'triage', {
    ctx: { aiUnprocessed: true },
    aiUnprocessed: false,
  }),
  // （回放）新建、开着的工单遇到回放来信、已关闭 30 天内重开 → 转人工 · 上线前来信
  ...rows([null, ...OPEN], 'replay_inbound', SYSTEM, 'handoff', { handoffReason: 'pre_launch' }),
  ...rows(['closed'], 'replay_reopen', SYSTEM, 'handoff', { handoffReason: 'pre_launch' }),
  // （回放）转人工 · 上线前来信 · 识别到我方回复 → 等客户（有进行中的售后单时等内部）
  ...rows(['handoff'], 'replay_reply_detected', SYSTEM, 'awaiting_customer', {
    ctx: { handoffReason: 'pre_launch' },
  }),
  ...rows(['handoff'], 'replay_reply_detected', SYSTEM, 'awaiting_internal', {
    ctx: { handoffReason: 'pre_launch', hasOpenAftersales: true },
  }),
  // 转人工 · 上线前来信 · 上线补跑 → 分诊中
  ...rows(['handoff'], 'launch_rerun', SYSTEM, 'triage', { ctx: { handoffReason: 'pre_launch' } }),
  // 分诊中 · R-SD 判定 → 待审草稿 / 转人工 / 保持分诊中（自动发送排队）
  ...rows(['triage'], 'triage_draft_ready', SYSTEM, 'draft_review'),
  ...rows(['triage'], 'triage_handoff', SYSTEM, 'handoff', { needsReason: true }),
  ...rows(['triage'], 'auto_send_queued', SYSTEM, 'triage'),
  // 分诊中（自动发送排队中）· 截下、熔断或降回、15 分钟仍未同步 → 待审草稿
  ...rows(['triage'], 'auto_send_intercepted', BOTH, 'draft_review'),
  // 回复发出（补充说明 5）：分诊中（系统，含排队到时发出）；待审草稿发送；转人工发送（没有挂着未结束的审批单）
  ...rows(['triage'], 'reply_sent', SYSTEM, 'awaiting_customer'),
  ...rows(['draft_review', 'handoff'], 'reply_sent', BOTH, 'awaiting_customer'),
  ...rows(['triage', 'draft_review', 'handoff'], 'reply_sent', ['system'], 'awaiting_internal', {
    ctx: { hasOpenAftersales: true },
  }),
  ...rows(['draft_review', 'handoff'], 'reply_sent', MEMBER, 'awaiting_external', {
    ctx: { waitingOn: 'carrier_inquiry' },
  }),
  // 售后单在「回复客户」环节：发出后不转等内部（补充说明 5「且不在『回复客户』环节」）
  ...rows(['draft_review'], 'reply_sent', MEMBER, 'awaiting_customer', {
    ctx: { hasOpenAftersales: true, aftersalesReplyStage: true },
  }),
  // 识别到系统外回复，按「坐席发送回复」迁移（补充说明 6，R-SL-08）
  ...rows(['triage', 'draft_review', 'handoff'], 'reply_detected', SYSTEM, 'awaiting_customer'),
  ...rows(['handoff'], 'reply_detected', SYSTEM, 'awaiting_internal', {
    ctx: { hasOpenAftersales: true },
  }),
  // 待审草稿、转人工、分诊中（排队）· 发出带「转销售」的回复 → 已解决（已转销售）
  ...rows(['draft_review', 'handoff', 'triage'], 'sales_handoff_sent', BOTH, 'resolved'),
  // 提交审批：待审草稿 → 待审批；转人工保持；等客户、等内部、等外部、已解决（I20）→ 转人工（原因留空：坐席自己接手）
  ...rows(['draft_review'], 'submit_approval', MEMBER, 'approval'),
  ...rows(['handoff', ...WAITING, 'resolved'], 'submit_approval', MEMBER, 'handoff'),
  // 待审草稿 · 一步确认档「确认执行并发送」→ 待审批
  ...rows(['draft_review'], 'one_step_confirm', MEMBER, 'approval'),
  // 待审批、转人工（挂审批单）· 执行成功、绑定回复发出 → 等客户 或 等内部
  ...rows(['approval', 'handoff'], 'approval_reply_sent', SYSTEM, 'awaiting_customer'),
  ...rows(['approval', 'handoff'], 'approval_reply_sent', SYSTEM, 'awaiting_internal', {
    ctx: { hasOpenAftersales: true },
  }),
  // 待审批、转人工（挂审批单）· 动作执行失败 → 保持（工单标「执行失败」）
  ...rows(['approval', 'handoff'], 'approval_execution_failed', SYSTEM, (from) => from!),
  // 待审批 · 驳回 / 撤回 / 一步确认撤销 → 待审草稿；转人工（挂审批单）保持
  ...rows(['approval'], 'approval_returned', MEMBER, 'draft_review'),
  ...rows(['handoff'], 'approval_returned', MEMBER, 'handoff'),
  // （撤回之后 5 秒内）撤销撤回 → 待审批；转人工保持
  ...rows(['draft_review'], 'approval_withdraw_undone', MEMBER, 'approval'),
  ...rows(['handoff'], 'approval_withdraw_undone', MEMBER, 'handoff'),
  // 待审批（一步确认待执行）· 该格降回或熔断 → 保持待审批
  ...rows(['approval'], 'one_step_downgraded', BOTH, 'approval'),
  // 任一未关闭状态 · 坐席转人工 → 转人工
  ...rows(OPEN, 'handoff', MEMBER, 'handoff', { needsReason: true }),
  // 等客户、等内部、等外部、已解决 · 抽检需更正 → 转人工（原因「抽检需更正」）
  ...rows([...WAITING, 'resolved'], 'sample_correction', MEMBER, 'handoff', {
    handoffReason: 'sample_correction',
  }),
  // 等内部 · 关联售后单退回继续排查 → 分诊中
  ...rows(['awaiting_internal'], 'aftersales_returned', MEMBER, 'triage'),
  // 任一未关闭状态 · 转售后确认 / P07 以该工单为来源新建售后单 → 等内部
  ...rows(OPEN, 'escalate_aftersales', MEMBER, 'awaiting_internal'),
  // 任一未关闭状态 · 关联售后单需要回复客户 → 分诊中
  ...rows(OPEN, 'aftersales_reply_needed', SYSTEM, 'triage'),
  // 转人工、等内部 · 全部未回复来信都被标记无需回复 → 已解决；有进行中的售后单为等内部；挂着未结束的审批单保持转人工
  ...rows(['handoff', 'awaiting_internal'], 'all_marked_no_reply', MEMBER, 'resolved'),
  ...rows(['handoff', 'awaiting_internal'], 'all_marked_no_reply', MEMBER, 'awaiting_internal', {
    ctx: { hasOpenAftersales: true },
  }),
  ...rows(['handoff'], 'all_marked_no_reply', MEMBER, 'handoff', {
    ctx: { hasOpenApproval: true },
  }),
  // （5 秒内）撤销标记无需回复 → 回到标记前的状态
  ...rows(['resolved'], 'undo_mark_no_reply', MEMBER, 'handoff', { ctx: { previous: 'handoff' } }),
  ...rows(['resolved'], 'undo_mark_no_reply', MEMBER, 'awaiting_internal', {
    ctx: { previous: 'awaiting_internal' },
  }),
  ...rows(['awaiting_internal'], 'undo_mark_no_reply', MEMBER, 'handoff', {
    ctx: { previous: 'handoff' },
  }),
  // 转人工、等客户、等内部、等外部 · 标记解决 → 已解决；（5 秒内）撤销 → 回到标记前的状态
  ...rows(['handoff', ...WAITING], 'mark_resolved', MEMBER, 'resolved'),
  ...(['handoff', ...WAITING] as const).flatMap((previous) =>
    rows(['resolved'], 'undo_mark_resolved', MEMBER, previous, { ctx: { previous } }),
  ),
  // 已解决、等客户 · 进入该状态起 7 天无来信 → 已关闭（R-TK-05）
  ...rows(['awaiting_customer'], 'idle_7_days', SYSTEM, 'closed', {
    closeReason: 'customer_no_reply',
  }),
  ...rows(['resolved'], 'idle_7_days', SYSTEM, 'closed', { closeReason: 'resolved_no_inbound' }),
  // 任一未关闭状态 · 关闭工单（选原因）→ 已关闭（手动关闭）；（5 秒内）撤销关闭 → 回到关闭前的状态（协调者 2026-12-05 补）
  ...rows(OPEN, 'close', MEMBER, 'closed', { closeReason: 'manual' }),
  ...OPEN.flatMap((previous) =>
    rows(['closed'], 'undo_close', MEMBER, previous, { ctx: { previous } }),
  ),
  // 任一未关闭状态（没有未结束的审批单）· 合并到其他工单 → 已合并
  ...rows(OPEN, 'merge', MEMBER, 'merged'),
  // 已解决、已关闭（≤ 30 天）· 重新打开 → 分诊中
  ...rows(['resolved', 'closed'], 'reopen', MEMBER, 'triage'),
  // 任一未关闭状态 · 客户来信 → 分诊中（分诊中又来信为追加，状态不变）
  ...rows(OPEN, 'inbound', SYSTEM, 'triage'),
];

const key = (from: TicketStatus | null, event: TicketEvent, trigger: TicketTrigger) =>
  `${from}|${event}|${trigger}`;

describe('合法迁移（PRD 6.1 完整表）', () => {
  const cases = LEGAL.flatMap((row) => row.triggers.map((trigger) => ({ ...row, trigger })));

  it.each(cases)(
    '$from + $event（$trigger）→ $to',
    ({ from, event, trigger, ctx, to, closeReason, handoffReason, needsReason, aiUnprocessed }) => {
      expect(transition(from, event, trigger, ctx)).toEqual({
        from,
        to,
        changed: from !== to,
        closeReason: closeReason ?? null,
        handoffReason: handoffReason ?? null,
        needsHandoffReason: needsReason === true,
        aiUnprocessed: aiUnprocessed ?? null,
      });
    },
  );

  it('只有到已关闭的行带关闭原因：等客户、已解决 7 天各有原因，手动关闭为 manual', () => {
    for (const row of cases) {
      const result = transition(row.from, row.event, row.trigger, row.ctx);
      expect(result.closeReason !== null).toBe(row.to === 'closed');
    }
  });

  it('分诊中又来信是追加（状态不变，不记迁移）；坐席在转人工上再点转人工也不变', () => {
    expect(transition('triage', 'inbound', 'system').changed).toBe(false);
    expect(transition('handoff', 'handoff', 'member').changed).toBe(false);
  });
});

describe('非法迁移一律拒绝', () => {
  const legal = new Set(LEGAL.flatMap((r) => r.triggers.map((t) => key(r.from, r.event, t))));
  const all = [null, ...ticketStatuses].flatMap((from) =>
    ticketEvents.flatMap((event) =>
      ticketTriggers.map((trigger) => [from, event, trigger] as const),
    ),
  );
  const illegal = all.filter(([from, event, trigger]) => !legal.has(key(from, event, trigger)));
  /** 守卫可能放行的各种上下文：表外的组合在哪一种下都不能迁移 */
  const contexts: TransitionContext[] = [
    {},
    { hasOpenApproval: true },
    { hasOpenAftersales: true },
    { aiUnprocessed: true },
    { handoffReason: 'pre_launch' },
    { waitingOn: 'platform_appeal' },
    ...ticketStatuses.map((previous) => ({ previous })),
  ];

  it('表外的组合（状态 × 事件 × 触发方）在各种上下文下都抛 IllegalTransitionError', () => {
    expect(illegal.length).toBeGreaterThan(0);
    for (const [from, event, trigger] of illegal) {
      for (const ctx of contexts) {
        expect(
          () => transition(from, event, trigger, ctx),
          `${from} + ${event}（${trigger}）${JSON.stringify(ctx)}`,
        ).toThrow(IllegalTransitionError);
        expect(findTransition(from, event, trigger, ctx)).toBeNull();
      }
    }
  });

  it('终态：已关闭只能重开（同订单来信、回放、坐席重新打开）或撤销关闭；已合并不接受任何事件', () => {
    expect(() => transition('closed', 'inbound', 'system')).toThrow(
      '工单状态不能这样改变：已关闭 遇到「inbound」',
    );
    expect(() => transition('closed', 'idle_7_days', 'system')).toThrow(IllegalTransitionError);
    for (const event of ticketEvents) {
      for (const trigger of ticketTriggers) {
        expect(findTransition('merged', event, trigger, { previous: 'handoff' })).toBeNull();
      }
    }
  });

  it('第一期的「待回复」与 14 天规则不再存在', () => {
    expect(ticketStatuses).not.toContain('awaiting_reply');
    expect(ticketEvents).not.toContain('idle_14_days');
  });

  it('7 天自动关闭只对等客户、已解决；等内部、等外部不自动关闭（补充说明 5）', () => {
    for (const from of ticketStatuses) {
      const found = findTransition(from, 'idle_7_days', 'system');
      expect(found !== null, from).toBe(from === 'awaiting_customer' || from === 'resolved');
    }
  });

  it('新建只经新来信、坐席新建工单与回放来信', () => {
    const creating = ticketEvents.filter((event) =>
      ticketTriggers.some((trigger) => findTransition(null, event, trigger) !== null),
    );
    expect(creating).toEqual(['inbound', 'manual_create', 'replay_inbound']);
    expect(() => transition(null, 'reply_detected', 'system')).toThrow(
      '工单状态不能这样改变：新建 遇到「reply_detected」',
    );
  });
});

describe('守卫不满足时拒绝', () => {
  it('转人工挂着未结束的审批单：发送进展回复、识别到系统外回复都不迁移（补充说明 1）；不能被合并（R-TK-04）', () => {
    const ctx = { hasOpenApproval: true };
    expect(findTransition('handoff', 'reply_sent', 'member', ctx)).toBeNull();
    expect(findTransition('handoff', 'reply_detected', 'system', ctx)).toBeNull();
    for (const from of OPEN) expect(findTransition(from, 'merge', 'member', ctx)).toBeNull();
  });

  it('待审批上识别到系统外回复（进展回复）不迁移：只有绑定回复发出才离开待审批', () => {
    expect(findTransition('approval', 'reply_detected', 'system')).toBeNull();
    expect(findTransition('approval', 'reply_sent', 'member')).toBeNull();
  });

  it('等待中、已解决的工单上再识别到我方回复不迁移（只结束 SLA，M-03）', () => {
    for (const from of [...WAITING, 'resolved'] as const) {
      expect(findTransition(from, 'reply_detected', 'system')).toBeNull();
      expect(findTransition(from, 'reply_sent', 'member')).toBeNull();
    }
  });

  it('恢复补跑只对标着 AI 未处理的转人工；上线补跑与回放中的回复只对上线前来信', () => {
    expect(findTransition('handoff', 'recovery_rerun', 'system')).toBeNull();
    expect(
      findTransition('handoff', 'launch_rerun', 'system', { handoffReason: 'pipeline_stub' }),
    ).toBeNull();
    expect(findTransition('handoff', 'replay_reply_detected', 'system')).toBeNull();
  });

  it('撤销只回到被撤销那次操作之前的状态：前一状态不对、没有前一状态都拒绝', () => {
    expect(findTransition('resolved', 'undo_mark_no_reply', 'member')).toBeNull();
    expect(
      findTransition('resolved', 'undo_mark_no_reply', 'member', { previous: 'triage' }),
    ).toBeNull();
    expect(findTransition('resolved', 'undo_mark_resolved', 'member')).toBeNull();
    expect(
      findTransition('resolved', 'undo_mark_resolved', 'member', { previous: 'draft_review' }),
    ).toBeNull();
    expect(findTransition('closed', 'undo_close', 'member')).toBeNull();
    expect(findTransition('closed', 'undo_close', 'member', { previous: 'merged' })).toBeNull();
  });

  it('系统事件不能由成员触发，成员的动作也不能由系统触发', () => {
    expect(findTransition('handoff', 'reply_detected', 'member')).toBeNull();
    expect(findTransition('awaiting_customer', 'idle_7_days', 'member')).toBeNull();
    expect(findTransition('handoff', 'all_marked_no_reply', 'system')).toBeNull();
    expect(
      findTransition('resolved', 'undo_mark_no_reply', 'system', { previous: 'handoff' }),
    ).toBeNull();
    expect(findTransition('handoff', 'mark_resolved', 'system')).toBeNull();
    expect(findTransition('triage', 'close', 'system')).toBeNull();
  });
});
