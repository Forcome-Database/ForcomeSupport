import {
  linkMessages,
  REPLY_BODY_MAX,
  REPLY_CHINESE_MAX,
  REPLY_INSERTS_MAX,
  REPLY_TRANSLATE_FAILED,
} from '@forcome/contracts';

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

/**
 * 回复辅助（合并期待办 12）：工具行（原型 TicketEscalated 与 StatesInbox I4、I13 的回复框）、用中文写的两栏（TicketEscalated、
 * StatesInboxAI I32）、正文下方的图片卡与链接卡（TicketEmail）。原型没画的几句（回译展开后的标题与收起、生成中、插满上限的原因）
 * 照相邻的写法补，登记在 docs/agents/prototype.md「当期没有原型的界面」
 */
export const ASSIST = {
  languageLabel: '回复语言',
  /** 「用中文写」开关：关着只写「用中文写」（I4），开着写目标语言（P03「用中文写，自动译成西班牙语」） */
  chinese: '用中文写',
  chineseOn: (language: string) => `用中文写，自动译成${language}`,
  /** 模型不可用时开关置灰的悬停（I4 ②；关着的不能打开，开着的保持开着） */
  chineseUnavailable: '模型服务暂不可用，不能自动翻译；请直接用客户语言写，恢复后可切回中文写',
  insertImage: '插入图片',
  insertLink: '插入链接',
  /** 亚马逊：两个插入按钮置灰的悬停（I13）与工具行末尾的短注（P03） */
  amazonReason: linkMessages.amazonUnsupported,
  amazonNote: '站内信不支持',
  /** 插满上限（原型没画） */
  imagesFull: `最多插入 ${REPLY_INSERTS_MAX} 张图片`,
  linksFull: `最多插入 ${REPLY_INSERTS_MAX} 个链接`,
  /** 两栏：左「中文（可编辑）」与字数「46 / 1000」，右「✦ 西班牙语译文 · 将发送」「10:20 生成 · 依据中文稿」「查看回译」 */
  chineseLabel: '中文（可编辑）',
  chineseAria: '中文回复正文',
  chineseCounter: (length: number) => `${length} / ${REPLY_CHINESE_MAX}`,
  translationLabel: (language: string) => `${language}译文 · 将发送`,
  generatedAt: (clock: string) => `${clock} 生成 · 依据中文稿`,
  viewBack: '查看回译',
  hideBack: '收起回译',
  backLabel: '中文回译',
  generating: '生成中',
  /** 没生成出来（E-03 界面一档）：就地写，带「重试」 */
  failed: REPLY_TRANSLATE_FAILED,
  failedHint: '可以重试，或关掉「用中文写」直接用客户语言写',
  retry: '重试',
} as const;

/** 正文下方的插入卡（TicketEmail：图片卡「IMG-V2-014 · 图文版」「✓ 素材库」，链接卡「✓ 白名单」）；× 移除（原型没画，协调者定可移除） */
export const INSERT_CARD = {
  imageMeta: (code: string) => `${code} · 图文版`,
  library: '素材库',
  whitelist: '白名单',
  remove: (title: string) => `移除「${title}」`,
} as const;

/** K14 素材库选择器（StatesAdmin K14） */
export const PICKER = {
  title: '插入图片',
  search: '搜索素材',
  recommended: '按本工单推荐',
  note: '只能插入素材库图片；需要新图请联系知识库负责人上传。',
  cancel: '取消',
  insert: (code: string) => `插入 ${code}`,
  /** 还没选（原型没画）：按钮只写「插入」并置灰 */
  insertNone: '插入',
  pickFirst: '先选一张素材',
  /** 搜不到或素材库里没有对本店铺可用的图片（I10 的写法） */
  empty: '没有找到素材',
  emptyHint: '换个关键词试试。',
} as const;
