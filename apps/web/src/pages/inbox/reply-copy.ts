import { REPLY_BODY_MAX } from '@forcome/contracts';

/*
 * 回复框的界面文案（合并期待办 10；P01–P03 与 P05 同一个组件）：逐字取自原型画板 TicketEmail、TicketEscalated（底栏与发信邮箱）、
 * 状态板 StatesInbox I4（模型不可用的勾选、字数）、I6（他人处理中）、StatesInboxAI I31 ③（手写回复的模型项）与 GlobalStates
 * G7（编辑期间新来信、被强制接手）、G8（草稿已保存），reply-copy.test.ts 读同名 .dc.html 核对。
 * 原型没画、协调者 2026-12-05 定的（登记在 docs/agents/prototype.md「当期没有原型的界面」）：发送后的两种浮层、底栏的发信状态行；
 * 坐席的 I6 横幅只有「刷新」（「申请接手」本期不做，登记在「原型画了、行为未定义」），置灰原因随之去掉「申请接手或」。
 */

/** 回复框本身 */
export const COMPOSER = {
  /** 正文框的无障碍名称（读屏用，画面上不显示） */
  ariaLabel: '回复正文',
  /** 字数（I4「96 / 2000」） */
  counter: (length: number) => `${length} / ${REPLY_BODY_MAX}`,
  send: '发送',
  /** 发信邮箱（P03「经亚马逊买家消息以 Forcome Direct 发出」，P02「以 support@forcome.com 发出」） */
  viaAmazon: (store: string) => `经亚马逊买家消息以 ${store} 发出`,
  viaMail: (mailbox: string) => `以 ${mailbox} 发出`,
  /** P01–P03 底栏右侧（P05 发送后不自动打开下一张，不出这句） */
  autoNext: '发送后自动打开下一张',
} as const;

/** I6 他人处理中（编辑锁，R-TK-06） */
export const EDIT_LOCK = {
  heldDescription: (since: string) =>
    `${since} 开始编辑回复。你可以查看会话和上下文，回复框只读；5 分钟无操作后自动释放。`,
  /** 客服主管的横幅按钮（I6 ②） */
  takeOver: '强制接手',
  refresh: '刷新',
  /** 底栏右侧「陈晨 编辑中」 */
  editing: (name: string) => `${name} 编辑中`,
  /** 正文右上角的淡提示 */
  readonlyHint: (name: string) => `只读 · ${name}编辑中，点击正文不会进入编辑`,
  /** 「发送」置灰的原因：坐席（没有「申请接手」）与客服主管（可以强制接手） */
  sendDisabled: (name: string) =>
    `${name}正在处理这张工单（编辑锁），等 5 分钟无操作自动释放后可用`,
  sendDisabledLead: (name: string) =>
    `${name}正在处理这张工单（编辑锁），强制接手或等 5 分钟无操作自动释放后可用`,
} as const;

/** G7 编辑期间新来信、被客服主管强制接手 */
export const CONCURRENCY = {
  newInboundTitle: '编辑期间客户又来了一封信',
  newInbound: (at: string, customer: string, count: number) =>
    `${at} ${customer} 又发来 ${count} 封。你在回复框里写的内容已保留，请阅读新消息后再发送。`,
  viewNew: '查看新消息',
  takenOverTitle: (name: string) => `${name}已强制接手这张工单`,
  takenOver: (at: string, name: string) =>
    `${at} 起由客服主管${name}处理，你的回复框转为只读；你写的内容已保留，可复制。`,
} as const;

/** G8 草稿类自动保存：离开时的浮层 */
export const DRAFT_SAVED = {
  title: '草稿已保存',
  description: '离开后保留 7 天，下次打开这张工单时恢复。',
} as const;

/** I31 ③ 手写回复的回复检查（与 I4 模型不可用时的勾选、I31 ② 未通过的置灰原因） */
export const CHECK = {
  /** 模型项可疑的标题「不越政策 · 可疑」 */
  suspicious: (label: string) => `${label} · 可疑`,
  acknowledgeSuspicious: '我已核对这几句（记入审计）',
  /** 模型 15 秒没返回或不可用（I4） */
  acknowledgeUnavailable: '我确认这封回复没有超出政策（模型不可用，只跑了规则项；记入审计）',
  /** 没勾时「发送」置灰的原因（I31 ③）与模型不可用时底栏的说明（I4） */
  needsAcknowledge: '勾选「我已核对」后可发送',
  unavailableNote: '规则项照常检查；不勾选时「发送」不可点',
  /** 规则项不通过（I31 ② 的置灰原因；手写回复改了正文点「发送」时重新检查） */
  failedReason: '回复检查未通过：改掉标红的句子后会重新检查',
  /** 一项不止一处不通过时明细的开头（I31 ②「2 处未通过：「by Friday」…；「already refunded」…」），各处用「；」隔开 */
  failedCount: (count: number) => `${count} 处未通过：`,
  failedSeparator: '；',
  /** 底栏右侧的计数（I31 ③「规则项 3 / 3 通过 · 模型项 1 项可疑」） */
  summary: (passed: number, total: number, suspicious: number) =>
    `规则项 ${passed} / ${total} 通过 · 模型项 ${suspicious} 项可疑`,
  /** 检查中（原型没画：「发送」转圈，写在按钮上） */
  checking: '检查中…',
  sending: '发送中…',
} as const;

/** 发送后的浮层与底栏的发信状态行（原型没画，协调者 2026-12-05 定；第 11 张接上 I5 后改用 I5 的写法） */
export const SENT = {
  submittedTitle: '回复已提交',
  submitted: (mailbox: string) => `正在从 ${mailbox} 发出`,
  outboxTitle: '回复已进入待发队列',
  outbox: '恢复后按提交顺序自动发出',
  /** 「10:21 发送 · 已发出」：状态名用 09 的写法（规格 1.8「发信记录」三行） */
  status: (at: string, state: string) => `${at} 发送 · ${state}`,
  states: {
    queued: '排队',
    outbox: '待发队列',
    sending: '发送中',
    sent: '已发出',
    bounced: '退信',
    failed: '失败',
    unknown: '结果不明',
    held: '未发出',
  },
  failedAction: '发送',
  checkFailedAction: '回复检查',
  kept: '回复框里的内容已保留',
} as const;
