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

/** 发送后的浮层与底栏的发信状态行（原型没画，协调者 2026-12-05 定；失败、待发队列、结果不明、未发出按 I5 写，见 SEND_FAILURE） */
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
    /** I5 ⑤ 的标签：别人看到的发信状态行（卡片只给发送人，协调者 2026-12-06 定） */
    heldNewInbound: '未发出 · 客户又来信',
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

/**
 * I5 发送失败（待办 11；StatesInbox I5 ①–⑤）：底栏行内的状态框、按钮与悬停说明，④ 的下注与「重新发送」二次确认，⑤ 未发出 · 客户又来信
 * 的卡片。原型画在 AI 草稿卡上，手写回复没有版本，「B 版 · 」不写。原型之外的几种（倒计时满 1 分钟与到点、待发队列不知道第几封或中断
 * 时刻、没有重试过的失败、⑤ 工单不在分诊中时的说明）照同一写法补，登记在 docs/agents/prototype.md「当期没有原型的界面」。
 */
export const SEND_FAILURE = {
  retryNow: '立即重试',
  copyDraft: '复制草稿',
  /** ① 置灰的主按钮：倒计时（原型「48 秒后自动重试」）；满 1 分钟按分钟写，到点后写「正在自动重试」 */
  countdown: (seconds: number) =>
    seconds >= 60
      ? `${Math.ceil(seconds / 60)} 分钟后自动重试`
      : seconds > 0
        ? `${seconds} 秒后自动重试`
        : '正在自动重试',
  countdownReason: (seconds: number) =>
    seconds > 0
      ? `正在倒计时，${SEND_FAILURE.countdown(seconds)}；想马上发送请点「立即重试」`
      : '正在自动重试，结果出来后这里会更新',
  /** ①③ 状态框标题「10:21 发送失败：Gmail 返回错误（503）· 草稿已保留」「10:42 发送失败：3 次自动重试均失败 · 草稿已保留」 */
  // 原因以全角括号结尾时「·」前不空格（原型「（503）· 草稿已保留」「均失败 · 草稿已保留」）
  failed: (at: string, reason: string) =>
    `${at} 发送失败：${reason}${reason.endsWith('）') ? '' : ' '}· 草稿已保留`,
  exhausted: (retries: number) => `${retries} 次自动重试均失败`,
  /** ① 第二行「第 1 / 3 次自动重试 · 工单仍为「待审草稿」，SLA 继续计时」 */
  retrying: (attempt: number, status: string) =>
    `第 ${attempt} / 3 次自动重试 · 工单仍为「${status}」，SLA 继续计时`,
  /** ③ 第二行「10:22、10:27、10:42 各重试一次 · 已站内通知发送人 · SLA 继续计时」；没有重试过（拒收等不可重试的失败）写「不会自动重试」 */
  exhaustedDetail: (times: readonly string[], notified: boolean) =>
    [
      times.length > 0 ? `${times.join('、')} 各重试一次` : '不会自动重试',
      ...(notified ? ['已站内通知发送人'] : []),
      'SLA 继续计时',
    ].join(' · '),
  /** ② 置灰的主按钮与悬停说明「support@forcome.com 连接中断（10:24 起），邮箱恢复后按提交顺序自动发出」 */
  outboxButton: '邮箱恢复后自动发出',
  outboxReason: (mailbox: string, since: string | null) =>
    since
      ? `${mailbox} 连接中断（${since} 起），邮箱恢复后按提交顺序自动发出`
      : `${mailbox} 连接中断，邮箱恢复后按提交顺序自动发出`,
  /** ② 状态框「10:31 已进待发队列：support@forcome.com 连接中断 · 草稿已保留」 */
  outbox: (at: string, mailbox: string) => `${at} 已进待发队列：${mailbox} 连接中断 · 草稿已保留`,
  outboxDetail: (position: number | null, status: string) =>
    position === null
      ? `恢复后按提交顺序自动发出 · 工单仍为「${status}」，SLA 继续计时`
      : `恢复后按提交顺序自动发出，本封排第 ${position} · 工单仍为「${status}」，SLA 继续计时`,
  /** ④ 状态框、下注与按钮 */
  unknown: (at: string) => `${at} 发送结果不明：可能已经发出，系统无法确认`,
  unknownDetail: (reason: string, checkedAt: string, notified: boolean) =>
    [
      reason,
      `${checkedAt} 在「已发送」里没有查到这封`,
      '不会自动重发',
      ...(notified ? ['已站内通知发送人'] : []),
    ].join(' · '),
  unknownNote: (mailbox: string, status: string) =>
    `请到 ${mailbox} 的「已发送」按收件人与时间核对。「已发出」：按回复已发出处理，结束 SLA，工单转等客户；「重新发送」用新的邮件编号再发一次。选之前工单保持「${status}」，SLA 继续计时。`,
  confirmSent: '已发出',
  resend: '重新发送',
  /** ④「重新发送」的二次确认（默认焦点在「取消」） */
  resendTitle: '重新发送这封回复？',
  resendMeta: (customer: string, at: string) => `${customer} · ${at} 第一次发送，结果不明`,
  resendBody: (customer: string, mailbox: string) =>
    `这封回复可能已经发出。重新发送后，${customer} 可能收到两封内容相同的邮件；原来那封如果其实已经发出，不会撤回。建议先到 ${mailbox} 的「已发送」里按收件人与时间核对。`,
  cancel: '取消',
  /** ⑤ 未发出 · 客户又来信（只给发送人；工单不在分诊中时去掉「工单已回到「分诊中」，AI 正在按新来信重新起草；」，协调者 2026-12-06 定） */
  heldTitle: (at: string) => `你 ${at} 发送的回复没有发出`,
  heldChip: '未发出 · 客户又来信',
  heldMeta: (sender: string, at: string) => `${sender} ${at} 点发送`,
  heldReason: (customer: string, at: string, triage: boolean) =>
    triage
      ? `${customer} ${at} 又来了一封信。系统在发出前核对到新来信，这封回复没有发出。工单已回到「分诊中」，AI 正在按新来信重新起草；你写的正文保留在这里。`
      : `${customer} ${at} 又来了一封信。系统在发出前核对到新来信，这封回复没有发出。你写的正文保留在这里。`,
  fillBack: '填回回复框',
  viewNew: '查看新来信',
  copy: '复制',
  fillHint: '填回后照常编辑、检查再发送；不需要时不用处理',
  /** 这几个动作失败时的浮层标题「<动作>失败：原因」 */
  retryAction: '重试',
  confirmAction: '确认已发出',
  resendAction: '重新发送',
} as const;

/**
 * 离开页面后的浮层（I5 规格「坐席离开本页后才弹右上浮层」：不自动消失，带「立即重试」与「回到工单」）。原型没画浮层本身，
 * 写法照 G5「发送失败：Gmail 接口超时」与站内通知（G10）的说明，登记在 docs/agents/prototype.md
 */
export const SEND_OUTCOME_TOAST = {
  failed: (reason: string) => `发送失败：${reason}`,
  unknown: '发送结果不明：可能已经发出',
  held: '回复未发出 · 客户又来信',
  retrying: (customer: string, number: string) =>
    `${customer} · ${number} · 草稿已保留，稍后自动重试`,
  kept: (customer: string, number: string) => `${customer} · ${number} · 草稿已保留`,
  /** 不可重试的失败：不带「立即重试」，说明写怎么办（服务端 failureRemedy 给的那句） */
  permanent: (customer: string, number: string, remedy: string) =>
    `${customer} · ${number} · ${remedy}`,
  unknownDetail: (customer: string, number: string) =>
    `${customer} · ${number} · 核对后在工单里选「已发出」或「重新发送」`,
  heldDetail: (customer: string, number: string) =>
    `${customer} · ${number} · 客户在发出前又来信，正文已保留`,
  retryNow: '立即重试',
  back: '回到工单',
} as const;
