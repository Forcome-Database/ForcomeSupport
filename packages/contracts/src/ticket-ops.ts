import { businessDate } from '@forcome/calendar';
import { z } from 'zod';
import {
  ticketStatusLabels,
  ticketWaitingOnLabels,
  type TicketStatus,
  type TicketWaitingOn,
} from './ticket';

/*
 * 工单操作（PRD P01 操作表与「工单「更多」菜单」、I22、I23 ①；合并期规格 3.6「认领与改派、标记解决」；合并期待办 14）：
 * 认领、改派、转客服主管、撤销改派，标记解决与撤销。收件箱 P01–P03 与 P05 共用这一处定义（D-31 ④）。
 * - 认领（负责人为空时标题区「未分配 · 认领」）：负责人为自己，没有撤销；
 * - 改派（客服主管，「更多 → 改派」子菜单）与转客服主管（坐席也能用，协调者定）：点了即生效、不弹确认，浮层写变更前后并带 5 秒撤销，
 *   记入审计（D-32 ⑦）。服务端立即生效，撤销是补偿（留痕迹一类，规格 1.3）；改派没有对外的事件与通知，不需要 settle；
 * - 标记解决（转人工、等客户、等内部、等外部）：工单转已解决，浮层「已标记解决」「7 天无来信将于 {时刻} 自动关闭」带 5 秒撤销
 *   （留痕迹，ticket.time_limits settle）。
 */

/** 改派、转客服主管与标记解决的撤销浮层秒数（G5：5 秒；服务端另留 5 秒网络时间） */
export const TICKET_OPS_UNDO_SECONDS = 5;

/** 候选人的角色（子菜单每行「姓名（角色）」）：坐席、客服主管；两个角色都有的写客服主管 */
export const ownerCandidateRoles = ['agent', 'supervisor'] as const;
export const ownerCandidateRoleSchema = z.enum(ownerCandidateRoles);
export type OwnerCandidateRole = z.infer<typeof ownerCandidateRoleSchema>;

/** 改派子菜单的一行（I22 ③）：姓名（角色），右侧当前未结工单数 */
export const ownerCandidateSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  role: ownerCandidateRoleSchema,
  /** 他名下未结（不在终态：已关闭、已合并之外）的工单数，不按查看者的店铺范围收窄 */
  openTickets: z.int().nonnegative(),
});
export type OwnerCandidate = z.infer<typeof ownerCandidateSchema>;

/**
 * GET /api/tickets/{number}/owner-candidates：店铺范围包含工单店铺的在职坐席与客服主管（不含现负责人），按姓名排；
 * 店铺名给子菜单底部的范围说明
 */
export const ownerCandidatesSchema = z.object({
  store: z.object({ name: z.string() }),
  candidates: z.array(ownerCandidateSchema),
});
export type OwnerCandidates = z.infer<typeof ownerCandidatesSchema>;

/** 改派与转客服主管的请求：接手人 */
export const reassignRequestSchema = z.object({ ownerId: z.uuid() });
export type ReassignRequest = z.infer<typeof reassignRequestSchema>;

/** 负责人变更的种类：认领 · 改派 · 转客服主管 · 撤销（撤销的是上一次改派或转客服主管） */
export const ownerChangeKinds = ['claim', 'reassign', 'to_supervisor', 'undo'] as const;
export const ownerChangeKindSchema = z.enum(ownerChangeKinds);
export type OwnerChangeKind = z.infer<typeof ownerChangeKindSchema>;

const ownerRef = z.object({ id: z.uuid(), name: z.string() });

/** 认领、改派、转客服主管、撤销的结果：这次变更（撤销按它）与变更前后的负责人（未分配为空） */
export const ownerChangeResultSchema = z.object({
  changeId: z.uuid(),
  kind: ownerChangeKindSchema,
  from: ownerRef.nullable(),
  to: ownerRef.nullable(),
});
export type OwnerChangeResult = z.infer<typeof ownerChangeResultSchema>;

/** 标记解决的结果：7 天无来信自动关闭的时刻（浮层「7 天无来信将于 09-16 17:20 自动关闭」） */
export const markResolvedResultSchema = z.object({
  autoCloseAt: z.iso.datetime({ offset: true }),
});
export type MarkResolvedResult = z.infer<typeof markResolvedResultSchema>;

/** 认领、改派与撤销被拒的写法（400 / 409；原型没有这几句，登记在 docs/agents/prototype.md「当期没有原型的界面」） */
export const ownerChangeMessages = {
  /** 认领时已有负责人（别人刚认领了） */
  alreadyOwned: (name: string) => `这张工单已由${name}负责`,
  /** 接手人不在候选里（不在职、店铺范围不含该店铺、角色不对） */
  notCandidate: '只能改派给店铺范围包含该店铺的在职坐席与客服主管',
  /** 转客服主管时接手人不是客服主管 */
  notSupervisor: '只能转给店铺范围包含该店铺的在职客服主管',
  /** 接手人就是现负责人 */
  sameOwner: (name: string) => `${name}已经是这张工单的负责人`,
  /** 已关闭、已合并的工单不改负责人 */
  closed: '工单已关闭，不能改派',
  /** 撤销：只有操作的人能撤销 */
  notYours: '只有改派的人可以撤销',
  /** 撤销：过了撤销时限 */
  undoExpired: (name: string | null) => `已超过撤销时限，负责人保持${name ?? '未分配'}`,
  /** 撤销：之后负责人又变过 */
  changed: '工单已有新的变化',
} as const;

/** 标记解决与撤销被拒的写法 */
export const markResolvedMessages = {
  /** 当前状态不能标记解决（6.1：转人工、等客户、等内部、等外部才可以） */
  notAllowed: (status: TicketStatus) => `工单是${ticketStatusLabels[status]}，不能标记解决`,
  /** 撤销：最近一次迁移不是这次标记解决 */
  nothingToUndo: '没有可撤销的标记解决',
  /** 撤销：只有标记的人能撤销 */
  notYours: '只有标记的人可以撤销',
} as const;

/** 等外部跟进提醒的间隔（R-SL-09：每满 3 个工作日；默认值，先作代码常量，不开配置项） */
export const AWAITING_EXTERNAL_REMIND_WORKING_DAYS = 3;

const DAY_MS = 24 * 3600_000;

/** 等外部已等几天（R-SL-09「已等 N 天」，N 按自然日：北京时间的日期之差，进入当天为 0） */
export function waitingDays(since: Date, now: Date): number {
  const from = Date.parse(`${businessDate(since)}T00:00:00Z`);
  const to = Date.parse(`${businessDate(now)}T00:00:00Z`);
  return Math.max(0, Math.round((to - from) / DAY_MS));
}

/** 「在等：平台申诉 · 已等 3 天」（P04 SLA 列与提醒说明共用，I24 ①、AC-TK-33） */
export function waitingText(on: TicketWaitingOn, since: Date, now: Date): string {
  return `在等：${ticketWaitingOnLabels[on]} · 已等 ${waitingDays(since, now)} 天`;
}

/** 等外部跟进提醒（11.4 awaiting_external_due，AC-TK-33）：标题与说明「Daniel Brooks · 在等：平台申诉 · 已等 3 天」 */
export const awaitingExternalNotice = {
  title: `等外部已满 ${AWAITING_EXTERNAL_REMIND_WORKING_DAYS} 个工作日`,
  body: (customer: string, on: TicketWaitingOn, since: Date, now: Date) =>
    `${customer} · ${waitingText(on, since, now)}`,
} as const;
