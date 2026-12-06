import type { OwnerCandidateRole } from '@forcome/contracts';

/*
 * 工单操作的界面文案（合并期待办 14；原型 StatesInbox 的 I22「更多」菜单与负责人、I23 ① 标记解决、I24 状态标记与我方回复卡，
 * 收件箱 Main、TicketEmail、TicketEscalated 的回复框「回复类型」一行）。收件箱 P01–P03 与 P05 共用（D-31 ④）。
 * 原型没画、本张自拟的几句（转客服主管的子菜单说明、没有候选时的置灰原因、撤销改派失败的说法）登记在
 * docs/agents/prototype.md「当期没有原型的界面」，待用户过目。
 */

/** 标题区负责人位置（I22 ②）：负责人为空时灰字「未分配」+「认领」按钮 */
export const OWNER = {
  claim: '认领',
  claimFailedAction: '认领',
} as const;

/** 工单「更多」菜单（I22 ①③；本张只做菜单本身与 转客服主管 · 标记解决 · 改派 · 强制接手，其余项随各自的待办加） */
export const MORE = {
  /** 「更多」按钮只给读屏器的名字（原型是 ⋯ 图标） */
  trigger: '更多',
  toSupervisor: '转客服主管',
  markResolved: '标记解决',
  reassign: '改派',
  takeOver: '强制接手',
  /** 没有人在编辑时「强制接手」置灰的悬停原因（I22 ①） */
  takeOverNone: '没有其他人在编辑这张工单',
  /** 子菜单每行「姓名（角色）」，右侧「3 张未结」（I22 ③） */
  candidate: (name: string, role: OwnerCandidateRole) => `${name}（${ROLE_LABELS[role]}）`,
  openTickets: (count: number) => `${count} 张未结`,
  /** 改派子菜单底部的范围说明（I22 ③） */
  scope: (store: string) => `只列店铺范围包含 ${store} 的在职坐席与客服主管`,
  /** 转客服主管的子菜单（店铺范围里不止一位客服主管时；协调者定）底部的范围说明：本张自拟 */
  supervisorScope: (store: string) => `只列店铺范围包含 ${store} 的在职客服主管`,
  /** 没有可改派的人、没有可转的客服主管时置灰的悬停原因：本张自拟 */
  noCandidate: (store: string) => `没有店铺范围包含 ${store} 的其他在职坐席与客服主管`,
  noSupervisor: (store: string) => `没有店铺范围包含 ${store} 的其他在职客服主管`,
  /** 候选还在取或取失败时子菜单里的一行：本张自拟 */
  loading: '正在加载…',
  loadFailed: '加载失败，请稍后再试',
} as const;

const ROLE_LABELS: Record<OwnerCandidateRole, string> = {
  agent: '坐席',
  supervisor: '客服主管',
};

/** 改派、转客服主管的浮层（I22 ③：变更前后与 5 秒撤销；转客服主管同改派，协调者定） */
export const OWNER_RESULT = {
  done: (number: string) => `已改派 ${number}`,
  change: (from: string, to: string) => `负责人：${from} → ${to}，已记入审计日志。`,
  failedAction: '改派',
  undoFailedAction: '撤销改派',
  /** 被拒（409、400）时的下一步：本张自拟，同标记无需回复的写法 */
  refreshed: '已刷新为最新内容。',
  /** 断网、服务器出错时的说明 */
  unchanged: '负责人没有变化。',
} as const;

/** 标记解决的浮层（I23 ①：「已标记解决」「7 天无来信将于 09-16 17:20 自动关闭」带 5 秒撤销） */
export const RESOLVE_RESULT = {
  done: '已标记解决',
  autoClose: (at: string) => `7 天无来信将于 ${at} 自动关闭`,
  failedAction: '标记解决',
  undoFailedAction: '撤销标记解决',
  unchanged: '工单状态没有变化。',
} as const;

/** 我方回复卡（I24 ③）：「李婷 经 amz-direct@forcome.com · 10:40 · 排查步骤」；系统外发出的带灰色小标「系统外回复」 */
export const REPLY_CARD = {
  via: (mailbox: string) => `经 ${mailbox}`,
  outside: '系统外回复',
} as const;

/** 回复框「回复类型」一行（Main、TicketEscalated 的 reply_type_row；R-TK-03）与发送后转「等外部」（I24 ②） */
export const REPLY_TYPE = {
  label: '回复类型',
  /** 每种回复类型对重复联系计数的影响（原型 REPLY_TYPE_NOTE） */
  notes: {
    troubleshooting: '客户按步骤反馈结果，不计重复联系',
    request_info: '客户按要求补充信息，不计重复联系',
    progress: '不含方案与承诺，客户再来信不计重复联系',
    conclusive: '给出方案、承诺或拒绝；客户再来信计重复联系',
  },
  toExternal: '发送后转「等外部」',
  waitingOn: '在等谁',
} as const;

/** 来信附件条（I24 ③）：第二行「照片 · 1.2 MB」（协调者定：种类 · 大小，悬停看原文件名） */
export const ATTACHMENT = {
  meta: (kind: string, size: string) => `${kind} · ${size}`,
  /** 只给读屏器：预览与下载 */
  preview: (name: string) => `预览 ${name}`,
  download: (name: string) => `下载 ${name}`,
} as const;

/** 收件箱右栏「工单信息」（P03 原型：标题行「重复联系 1 次 · 陈晨」） */
export const REPEAT = {
  label: '重复联系',
  count: (n: number) => `${n} 次`,
  summary: (n: number, owner: string) => `重复联系 ${n} 次 · ${owner}`,
} as const;
