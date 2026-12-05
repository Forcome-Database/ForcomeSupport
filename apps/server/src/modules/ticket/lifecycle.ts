import {
  isOpenStatus,
  ticketStatusLabels,
  ticketStatuses,
  type HandoffReason,
  type TicketCloseReason,
  type TicketEvent,
  type TicketStatus,
  type TicketTrigger,
  type TicketWaitingOn,
} from '@forcome/contracts';

/*
 * 工单迁移表（PRD 6.1 完整表，含补充说明 1–6、v2.50 的「抽检需更正」「已转销售」、回放与上线补跑的显式行；合并期规格 2.5、3.6；
 * ADR 0008：纯函数迁移表，状态只能经它改变）。
 * 一行 = 当前状态（null 为还没有工单）+ 事件 + 触发方 + 守卫 → 目标状态；到已关闭的行带关闭原因，进转人工的行带定死的原因或要求
 * 调用方给原因。守卫只看工单自己的反规范化标记与调用方给的上下文（TransitionContext）：
 * - 「等客户 或 等内部」按补充说明 5 取（followUp）：坐席发送时选了等外部 → 等外部；有进行中的关联售后单且不在「回复客户」环节 → 等内部；
 *   否则等客户；
 * - 挂着未结束的审批单（open_approval_id）时转人工上的发送只结束 SLA、不迁移（补充说明 1），也不能被合并（R-TK-04）；
 * - 撤销类事件回到被撤销那次操作之前的状态（previous，由写入口从状态变更记录取）；工单已不在那次操作的目标状态时没有这一行（规格 1.3 C-1）。
 * 表外的组合抛 IllegalTransitionError，整个事务回滚。「回复已发出」不当普通迁移（规格 3.6 M-03）：调用方先用 findTransition 判断
 * 当前状态在表里有没有这一行，没有就只结束 SLA、状态不变。
 * 写库只经 ticket-status.ts 的 createTicket / applyTransition（同一事务写状态变更记录；数据库约束保证状态与最近一条记录一致）。
 */

/** 守卫与目标状态要用的上下文：工单上的反规范化标记（写入口从工单行取）与调用方给的这次操作的选择 */
export interface TransitionContext {
  /** 挂着未结束的、来源为工单的审批单（open_approval_id 不为空；补充说明 1、R-TK-04） */
  readonly hasOpenApproval?: boolean;
  /** 有进行中的关联售后单（has_open_aftersales；补充说明 5） */
  readonly hasOpenAftersales?: boolean;
  /** 关联售后单在「回复客户」环节（aftersales_reply_stage；补充说明 5：这时发出的回复不转等内部） */
  readonly aftersalesReplyStage?: boolean;
  /** 坐席发送时选了「等外部」并写明在等谁（补充说明 5） */
  readonly waitingOn?: TicketWaitingOn | null;
  /** 工单标着「AI 未处理」（恢复补跑的前提，E-03） */
  readonly aiUnprocessed?: boolean;
  /** 工单当前的转人工原因（上线补跑与回放中的回复只对「上线前来信」） */
  readonly handoffReason?: HandoffReason | null;
  /** 撤销类事件：被撤销的那次操作之前的状态（6.1「回到标记前的状态」「回到关闭前的状态」） */
  readonly previous?: TicketStatus | null;
}

type Target = TicketStatus | ((from: TicketStatus | null, ctx: TransitionContext) => TicketStatus);

interface TransitionRule {
  readonly from: readonly (TicketStatus | null)[];
  readonly event: TicketEvent;
  readonly triggers: readonly TicketTrigger[];
  readonly to: Target;
  readonly guard?: (ctx: TransitionContext, from: TicketStatus | null) => boolean;
  /** 目标为已关闭时的关闭原因 */
  readonly closeReason?: TicketCloseReason;
  /** 迁移表定死的转人工原因 */
  readonly handoffReason?: HandoffReason;
  /** 进转人工时由调用方给原因（生产厂与其他供应商来源、R-SD 判转人工、坐席手动转人工） */
  readonly needsHandoffReason?: true;
  /** 改「AI 未处理」标记：true 标上，false 去掉；不写的行按写入口的默认（离开转人工即去掉） */
  readonly aiUnprocessed?: boolean;
}

const OPEN: readonly TicketStatus[] = ticketStatuses.filter(isOpenStatus);
const WAITING: readonly TicketStatus[] = [
  'awaiting_customer',
  'awaiting_internal',
  'awaiting_external',
];
const SYSTEM = ['system'] as const;
const MEMBER = ['member'] as const;
const BOTH = ['system', 'member'] as const;

/** 补充说明 5：「等客户 或 等内部」按发送时的后续事项取 */
function followUp(_from: TicketStatus | null, ctx: TransitionContext): TicketStatus {
  if (ctx.waitingOn) return 'awaiting_external';
  if (ctx.hasOpenAftersales && !ctx.aftersalesReplyStage) return 'awaiting_internal';
  return 'awaiting_customer';
}

/** 撤销：回到被撤销那次操作之前的状态 */
const back = (_from: TicketStatus | null, ctx: TransitionContext): TicketStatus => ctx.previous!;

/** 撤销的守卫：之前的状态是那次操作能从它出发的状态之一，且确实变过（没变过的不记迁移、也没有可撤销的） */
const undoFrom =
  (sources: readonly TicketStatus[]) =>
  (ctx: TransitionContext, from: TicketStatus | null): boolean =>
    !!ctx.previous && sources.includes(ctx.previous) && ctx.previous !== from;

const noOpenApproval = (ctx: TransitionContext) => !ctx.hasOpenApproval;

const TRANSITIONS: readonly TransitionRule[] = [
  // ── 新建与来信 ──
  // 新建 · 进入处理 → 分诊中 · 系统
  { from: [null], event: 'inbound', triggers: SYSTEM, to: 'triage' },
  // 任一未关闭状态 · 客户来信 → 分诊中 · 系统（重复联系计数、取消排队与一步确认待执行由各自模块处理）。
  // 分诊中又来信为追加：状态不变、不记迁移，写出来是为了让「追加」也经迁移表判断（终态的工单不能追加）
  { from: OPEN, event: 'inbound', triggers: SYSTEM, to: 'triage' },
  // 已关闭（30 天内同订单来信）· 进入处理 → 分诊中 · 系统（R-TK-01；「30 天内」由归并判断）
  { from: ['closed'], event: 'inbound_reopen', triggers: SYSTEM, to: 'triage' },
  // （无）· 坐席在 P04「新建工单」并发出首封消息 → 等客户（没有待回复的来信，不计 SLA）· 坐席
  { from: [null], event: 'manual_create', triggers: MEMBER, to: 'awaiting_customer' },

  // ── 分诊（五步处理，E-03、7.3、R-SD）──
  // 分诊中 · 后台起草重试用尽，或 SLA 剩余不足 2 小时仍未生成 → 转人工，标「AI 未处理」· 系统
  {
    from: ['triage'],
    event: 'ai_unprocessed',
    triggers: SYSTEM,
    to: 'handoff',
    handoffReason: 'ai_unprocessed',
    aiUnprocessed: true,
  },
  // 分诊中 · 识别为致谢与确认 → 已解决 · 系统；转人工、等客户、等内部、等外部 · 识别为致谢 → 已解决 · 系统
  {
    from: ['triage', 'handoff', ...WAITING],
    event: 'thanks_detected',
    triggers: SYSTEM,
    to: 'resolved',
  },
  // 分诊中 · 来源为已登记生产厂或其他供应商 → 转人工（原因写来源）· 系统
  {
    from: ['triage'],
    event: 'supplier_source',
    triggers: SYSTEM,
    to: 'handoff',
    needsHandoffReason: true,
  },
  // 转人工 · AI 未处理 · 恢复补跑（三个条件由 ai 判断）→ 分诊中（补完去掉「AI 未处理」）· 系统
  {
    from: ['handoff'],
    event: 'recovery_rerun',
    triggers: SYSTEM,
    to: 'triage',
    guard: (ctx) => ctx.aiUnprocessed === true,
    aiUnprocessed: false,
  },
  // 分诊中 · R-SD 判定 → 待审草稿 / 转人工 / 保持分诊中（判为自动发送，进入排队）· 系统
  { from: ['triage'], event: 'triage_draft_ready', triggers: SYSTEM, to: 'draft_review' },
  {
    from: ['triage'],
    event: 'triage_handoff',
    triggers: SYSTEM,
    to: 'handoff',
    needsHandoffReason: true,
  },
  { from: ['triage'], event: 'auto_send_queued', triggers: SYSTEM, to: 'triage' },
  // 分诊中（自动发送排队中）· 截下、熔断或降回、到点 15 分钟仍未同步 → 待审草稿 · 坐席 / 客服主管 / 系统
  { from: ['triage'], event: 'auto_send_intercepted', triggers: BOTH, to: 'draft_review' },

  // ── 回放与上线补跑（D-36、14 节；回放期间不跑 AI、不发任何通知）──
  // （回放）新建、开着的工单遇到回放来信 → 转人工 · 上线前来信 · 系统（已是转人工 · 上线前来信的为追加）
  {
    from: [null, ...OPEN],
    event: 'replay_inbound',
    triggers: SYSTEM,
    to: 'handoff',
    handoffReason: 'pre_launch',
  },
  // （回放）已关闭（30 天内同订单来信）→ 转人工 · 上线前来信 · 系统
  {
    from: ['closed'],
    event: 'replay_reopen',
    triggers: SYSTEM,
    to: 'handoff',
    handoffReason: 'pre_launch',
  },
  // （回放）转人工 · 上线前来信 · 识别到我方回复（之后没有未回复来信）→ 等客户（有进行中的售后单时等内部）· 系统；
  // 之后照常 7 天自动关闭（回放时钟）
  {
    from: ['handoff'],
    event: 'replay_reply_detected',
    triggers: SYSTEM,
    to: followUp,
    guard: (ctx) => ctx.handoffReason === 'pre_launch',
  },
  // 转人工 · 上线前来信 · 上线补跑（最后一封客户来信在 T0 前 7 天内）→ 分诊中 · 系统
  {
    from: ['handoff'],
    event: 'launch_rerun',
    triggers: SYSTEM,
    to: 'triage',
    guard: (ctx) => ctx.handoffReason === 'pre_launch',
  },

  // ── 回复发出（补充说明 1、5、6；规格 3.6 M-03）──
  // 分诊中 · 回复发出（系统外回复、此前提交的回复这时才发出、排队到时发出）→ 等客户 或 等内部 · 系统
  { from: ['triage'], event: 'reply_sent', triggers: SYSTEM, to: followUp },
  // 待审草稿 · 发送（无审批项）→ 等客户 或 等内部 · 坐席；转人工 · 坐席发送回复（没有挂着未结束的审批单）→ 同上
  { from: ['draft_review'], event: 'reply_sent', triggers: BOTH, to: followUp },
  { from: ['handoff'], event: 'reply_sent', triggers: BOTH, to: followUp, guard: noOpenApproval },
  // 识别到系统外发出的回复：工单按「坐席发送回复」迁移（补充说明 6），分诊中照「回复发出」一行（v2.53）
  { from: ['triage', 'draft_review'], event: 'reply_detected', triggers: SYSTEM, to: followUp },
  {
    from: ['handoff'],
    event: 'reply_detected',
    triggers: SYSTEM,
    to: followUp,
    guard: noOpenApproval,
  },
  // 待审草稿、转人工、分诊中（自动发送排队中）· 发出带「转销售」的回复 → 已解决（已转销售）· 坐席 / 系统
  {
    from: ['draft_review', 'handoff', 'triage'],
    event: 'sales_handoff_sent',
    triggers: BOTH,
    to: 'resolved',
  },

  // ── 审批（6.3、R-AP-09）──
  // 待审草稿 · 提交审批 → 待审批 · 坐席
  { from: ['draft_review'], event: 'submit_approval', triggers: MEMBER, to: 'approval' },
  // 转人工 · 坐席提交审批 → 保持转人工（审批单挂在工单上）；等客户、等内部、等外部、已解决 · 坐席提交审批（I20）→ 转人工。
  // 后一种不是系统转出，转人工原因留空（坐席自己接手，P17 不计；协调者 2026-12-05 定）
  {
    from: ['handoff', ...WAITING, 'resolved'],
    event: 'submit_approval',
    triggers: MEMBER,
    to: 'handoff',
  },
  // 待审草稿 · 一步确认档点「确认执行并发送」→ 待审批（审批单待执行 · 可撤销）· 坐席
  { from: ['draft_review'], event: 'one_step_confirm', triggers: MEMBER, to: 'approval' },
  // 待审批、转人工（挂审批单）· 审批通过且执行成功，绑定回复发出 → 等客户 或 等内部 · 系统
  { from: ['approval', 'handoff'], event: 'approval_reply_sent', triggers: SYSTEM, to: followUp },
  // 待审批、转人工（挂审批单）· 审批通过但动作执行失败 → 保持，工单标「执行失败」· 系统
  {
    from: ['approval', 'handoff'],
    event: 'approval_execution_failed',
    triggers: SYSTEM,
    to: (from) => from!,
  },
  // 待审批 · 驳回 / 撤回 / 一步确认待执行期间确认人撤销 → 待审草稿；转人工（挂审批单）· 驳回 / 撤回 → 保持转人工
  { from: ['approval'], event: 'approval_returned', triggers: MEMBER, to: 'draft_review' },
  { from: ['handoff'], event: 'approval_returned', triggers: MEMBER, to: 'handoff' },
  // （撤回之后 5 秒内）撤销撤回 → 待审批；转人工工单挂着的单撤回与撤销都保持转人工 · 发起人
  { from: ['draft_review'], event: 'approval_withdraw_undone', triggers: MEMBER, to: 'approval' },
  { from: ['handoff'], event: 'approval_withdraw_undone', triggers: MEMBER, to: 'handoff' },
  // 待审批（一步确认待执行）· 该格降回或熔断 → 保持待审批（审批单转主管审批）· 客服主管 / 系统
  { from: ['approval'], event: 'one_step_downgraded', triggers: BOTH, to: 'approval' },

  // ── 转人工与抽检 ──
  // 任一未关闭状态 · 坐席转人工（原因必选，R-DF-02）→ 转人工 · 坐席
  { from: OPEN, event: 'handoff', triggers: MEMBER, to: 'handoff', needsHandoffReason: true },
  // 等客户、等内部、等外部、已解决 · 事后抽检标「需更正」→ 转人工（原因「抽检需更正」）· 客服主管
  {
    from: [...WAITING, 'resolved'],
    event: 'sample_correction',
    triggers: MEMBER,
    to: 'handoff',
    handoffReason: 'sample_correction',
  },

  // ── 售后（D-25、D-27）──
  // 等内部 · 关联售后单被「退回继续排查」→ 分诊中 · 售后负责人
  { from: ['awaiting_internal'], event: 'aftersales_returned', triggers: MEMBER, to: 'triage' },
  // 任一未关闭状态 · 转售后确认，或以该工单为来源在 P07 手工新建售后单 → 等内部 · 坐席 / 客服主管 / 售后负责人
  { from: OPEN, event: 'escalate_aftersales', triggers: MEMBER, to: 'awaiting_internal' },
  // 任一未关闭状态（一般为等内部）· 关联售后单需要回复客户 → 分诊中 · 系统
  { from: OPEN, event: 'aftersales_reply_needed', triggers: SYSTEM, to: 'triage' },

  // ── 标记无需回复、标记解决（留痕迹的撤销，规格 1.3）──
  // 转人工、等内部 · 全部未回复来信都被「标记无需回复」→ 已解决；有进行中的关联售后单时为等内部；挂着未结束的审批单时保持转人工
  {
    from: ['handoff', 'awaiting_internal'],
    event: 'all_marked_no_reply',
    triggers: MEMBER,
    to: (from, ctx) => {
      if (from === 'handoff' && ctx.hasOpenApproval) return 'handoff';
      return ctx.hasOpenAftersales ? 'awaiting_internal' : 'resolved';
    },
  },
  // （上一行之后 5 秒内）撤销「标记无需回复」→ 回到标记前的状态
  {
    from: ['resolved', 'awaiting_internal'],
    event: 'undo_mark_no_reply',
    triggers: MEMBER,
    to: back,
    guard: undoFrom(['handoff', 'awaiting_internal']),
  },
  // 转人工、等客户、等内部、等外部 · 标记解决 → 已解决 · 坐席
  { from: ['handoff', ...WAITING], event: 'mark_resolved', triggers: MEMBER, to: 'resolved' },
  // （「标记解决」之后 5 秒内）撤销 → 回到标记前的状态，7 天自动关闭计时取消
  {
    from: ['resolved'],
    event: 'undo_mark_resolved',
    triggers: MEMBER,
    to: back,
    guard: undoFrom(['handoff', ...WAITING]),
  },

  // ── 关闭、合并、重开 ──
  // 等客户 · 进入该状态起 7 天无来信 → 已关闭（客户未回复）· 系统（R-TK-05）
  {
    from: ['awaiting_customer'],
    event: 'idle_7_days',
    triggers: SYSTEM,
    to: 'closed',
    closeReason: 'customer_no_reply',
  },
  // 已解决 · 进入该状态起 7 天无来信 → 已关闭（已解决后无来信）· 系统
  {
    from: ['resolved'],
    event: 'idle_7_days',
    triggers: SYSTEM,
    to: 'closed',
    closeReason: 'resolved_no_inbound',
  },
  // 任一未关闭状态 · 关闭工单（选原因，原因写在关闭说明里）→ 已关闭（手动关闭）· 坐席。6.1 迁移表原来漏了这两行，照状态表「坐席手动关闭」
  // 与 P01 操作表「关闭工单」补上（协调者 2026-12-05 定，PRD v2.57 字面澄清）；挂着的审批单、排队中的自动发送遇到关闭归第 24、49、51、55 张
  {
    from: OPEN,
    event: 'close',
    triggers: MEMBER,
    to: 'closed',
    closeReason: 'manual',
  },
  // （上一行之后 5 秒内）撤销关闭 → 回到关闭前的状态 · 坐席
  { from: ['closed'], event: 'undo_close', triggers: MEMBER, to: back, guard: undoFrom(OPEN) },
  // 任一未关闭状态（没有未结束的审批单，R-TK-04）· 合并到其他工单 → 已合并 · 坐席
  { from: OPEN, event: 'merge', triggers: MEMBER, to: 'merged', guard: noOpenApproval },
  // 已解决、已关闭（≤ 30 天，由调用方判断）· 重新打开 → 分诊中 · 坐席
  { from: ['resolved', 'closed'], event: 'reopen', triggers: MEMBER, to: 'triage' },
];

/** 迁移的结果：changed 为 false 时状态不变（追加、保持），不记状态变更 */
export interface Transition {
  readonly from: TicketStatus | null;
  readonly to: TicketStatus;
  readonly changed: boolean;
  /** 目标为已关闭时的关闭原因；其余为空 */
  readonly closeReason: TicketCloseReason | null;
  /** 迁移表定死的转人工原因（回放、AI 未处理、抽检需更正）；其余为空 */
  readonly handoffReason: HandoffReason | null;
  /** 进转人工时要由调用方给原因 */
  readonly needsHandoffReason: boolean;
  /** 「AI 未处理」标记：true 标上，false 去掉，null 按写入口的默认 */
  readonly aiUnprocessed: boolean | null;
}

/** 迁移表里没有这一行：调用方的判断出了错，抛出后整个事务回滚 */
export class IllegalTransitionError extends Error {
  override name = 'IllegalTransitionError';
}

/** 按迁移表求目标状态；没有对应的行（含守卫不满足）为 null */
export function findTransition(
  from: TicketStatus | null,
  event: TicketEvent,
  trigger: TicketTrigger,
  ctx: TransitionContext = {},
): Transition | null {
  const rule = TRANSITIONS.find(
    (r) =>
      r.from.includes(from) &&
      r.event === event &&
      r.triggers.includes(trigger) &&
      (!r.guard || r.guard(ctx, from)),
  );
  if (!rule) return null;
  const to = typeof rule.to === 'function' ? rule.to(from, ctx) : rule.to;
  return {
    from,
    to,
    changed: from !== to,
    closeReason: rule.closeReason ?? null,
    handoffReason: rule.handoffReason ?? null,
    needsHandoffReason: rule.needsHandoffReason === true,
    aiUnprocessed: rule.aiUnprocessed ?? null,
  };
}

/** 按迁移表求目标状态；没有对应的行抛 IllegalTransitionError */
export function transition(
  from: TicketStatus | null,
  event: TicketEvent,
  trigger: TicketTrigger,
  ctx: TransitionContext = {},
): Transition {
  const found = findTransition(from, event, trigger, ctx);
  if (!found) {
    const state = from === null ? '新建' : ticketStatusLabels[from];
    throw new IllegalTransitionError(
      `工单状态不能这样改变：${state} 遇到「${event}」（触发方 ${trigger}）`,
    );
  }
  return found;
}
