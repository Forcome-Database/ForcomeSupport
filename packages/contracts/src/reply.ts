import { z } from 'zod';
import { outboundStatusSchema } from './channel';
import { replyLanguageSchema } from './reply-assist';

/*
 * 回复框（合并期第 9 片 ①，待办 10；PRD R-TK-06、7.5 R-CK 手写回复部分、E-12，原型 I6、I31、G7、G8）：编辑锁、手写回复的检查与
 * 检查凭证、坐席发送。规格 3.6 `ticket` 编辑锁、3.8 `ai` 的 checkReply / sendReply（S-15、N-S4）；ADR 0006、0008（锁按最后一次
 * 用户操作判超时）、ADR 0014（检查凭证）。
 */

// ---------------------------------------------------------------- 编辑锁

/** 编辑锁：最后一次用户操作满 5 分钟释放（R-TK-06） */
export const EDIT_LOCK_IDLE_MS = 5 * 60_000;
/** 前端心跳间隔：只证明在线，带上距最后一次用户操作的时长（ADR 0006「锁的活动时间」），心跳本身不续期 */
export const EDIT_LOCK_HEARTBEAT_MS = 30_000;

const personSchema = z.object({ id: z.uuid(), name: z.string() });

/** 一张工单的编辑锁（没人持锁或已超时为 null） */
export const editLockSchema = z.object({
  holder: personSchema,
  /** 加锁时刻（I6「10:12 开始编辑回复」） */
  since: z.iso.datetime(),
  /** 最后一次用户操作时刻：满 5 分钟释放 */
  lastActivityAt: z.iso.datetime(),
  /** 客服主管强制接手时被接手的人（G7「周敏已强制接手这张工单」只给他看）；不是强制接手来的为 null */
  takenOverFrom: personSchema.nullable(),
});
export type EditLock = z.infer<typeof editLockSchema>;

/** 加锁、心跳、释放、强制接手的返回：当前的锁与服务端此刻（锁的剩余时间以服务端时间为准） */
export const editLockStateSchema = z.object({
  editLock: editLockSchema.nullable(),
  now: z.iso.datetime(),
});
export type EditLockState = z.infer<typeof editLockStateSchema>;

/** 心跳：距最后一次用户操作（编辑、点击、输入）多少毫秒 */
export const editLockHeartbeatSchema = z.object({ idleMs: z.int().min(0) });
export type EditLockHeartbeat = z.infer<typeof editLockHeartbeatSchema>;

/** 编辑锁接口被拒的写法（409） */
export const editLockMessages = {
  /** 加锁时别人正持锁 */
  heldByOther: (name: string) => `${name}正在处理这张工单`,
  /** 强制接手时没有别人在编辑（PRD P01「更多」菜单置灰原因） */
  nobodyEditing: '没有其他人在编辑这张工单',
  /** 已关闭、已合并的工单没有回复框 */
  closed: '工单已关闭，不能回复',
} as const;

// ---------------------------------------------------------------- 回复框的状态

/**
 * 回复框要的工单状态（GET /api/inbox/tickets/{number}/reply；P01–P03 与 P05 同一个组件）。只读取，没有副作用（自动选中也可以取）
 */
export const replyComposerSchema = z.object({
  /** 未关闭（已关闭、已合并不出回复框；已解决照出） */
  open: z.boolean(),
  editLock: editLockSchema.nullable(),
  /** 发信的进线邮箱（回复那封来信所在的邮箱）；没有可回复的来信为 null */
  mailbox: z.string().nullable(),
  /** 亚马逊买家消息（「经亚马逊买家消息以 Forcome Direct 发出」）还是邮件（「以 support@forcome.com 发出」） */
  viaAmazon: z.boolean(),
  storeName: z.string(),
  /** 回复语言的默认值（R-LG-02：等于来信语言；待办 12 的「回复语言」下拉与「用中文写」的目标语言） */
  replyLanguage: replyLanguageSchema,
  /**
   * 最近一封我方回复的发信状态（回复框底栏的状态行，前面带发送时刻；状态名用 09 的写法）：最近一封客户来信之后提交的才算，没有为 null。
   * outbox：在待发队列（邮箱连接异常，恢复后按提交顺序自动发出）；bounced：发出后被退信
   */
  lastOutbound: z
    .object({
      status: outboundStatusSchema,
      submittedAt: z.iso.datetime(),
      outbox: z.boolean(),
      bounced: z.boolean(),
    })
    .nullable(),
  /**
   * 编辑期间又来的客户来信（G7「编辑期间客户又来了一封信」）：只给持锁的人，加锁之后归入本工单的客户来信封数、最近一封的到达时刻与客户；
   * 没有为 null
   */
  newInbound: z
    .object({ count: z.int().min(1), lastAt: z.iso.datetime(), customer: z.string() })
    .nullable(),
  now: z.iso.datetime(),
});
export type ReplyComposer = z.infer<typeof replyComposerSchema>;

// ---------------------------------------------------------------- 回复检查（R-CK 手写回复部分）

/** 手写回复的检查：模型项 15 秒（关思考、流式），超时按模型不可用（PRD 7.5、ADR 0012 修订 2026-12-04） */
export const REPLY_CHECK_TIMEOUT_MS = 15_000;
/** 检查凭证有效期（规格 3.8 S-15、N-S4） */
export const REPLY_CHECK_TOKEN_TTL_MS = 10 * 60_000;
/** 回复正文的长度上限（原型 StatesInbox I4 回复框的字数「96 / 2000」） */
export const REPLY_BODY_MAX = 2000;

/** R-CK 的 5 项，按 PRD 7.5 表的行序 */
export const replyCheckItems = ['facts', 'policy', 'channel', 'language', 'internal'] as const;
export const replyCheckItemSchema = z.enum(replyCheckItems);
export type ReplyCheckItem = z.infer<typeof replyCheckItemSchema>;
export const replyCheckItemLabels: Record<ReplyCheckItem, string> = {
  facts: '事实有来源',
  policy: '不越政策',
  channel: '渠道内容能力',
  language: '语言一致',
  internal: '不泄露内部信息',
};

/** 规则项（代码判，不过禁用发送）与模型项（只提示，勾「已核对」后可发；PRD 7.5 手写回复一段） */
export const replyCheckItemKinds: Record<ReplyCheckItem, 'rule' | 'model'> = {
  facts: 'model',
  policy: 'model',
  channel: 'rule',
  language: 'rule',
  internal: 'rule',
};
export const replyCheckRuleItems = replyCheckItems.filter(
  (item) => replyCheckItemKinds[item] === 'rule',
);
export const replyCheckModelItems = [
  'facts',
  'policy',
] as const satisfies readonly ReplyCheckItem[];
export type ReplyCheckModelItem = (typeof replyCheckModelItems)[number];
export const replyCheckModelItemSchema = z.enum(replyCheckModelItems);

/**
 * 一项的结果：规则项 通过 / 不通过；模型项 通过 / 可疑 / 模型不可用（超时或主备都不可用：只跑规则项，「不越政策」由坐席勾选确认）
 */
export const replyCheckStatuses = ['passed', 'failed', 'suspicious', 'unavailable'] as const;
export const replyCheckStatusSchema = z.enum(replyCheckStatuses);
export type ReplyCheckStatus = z.infer<typeof replyCheckStatusSchema>;

/** 标出的一句：正文里的原文片段与理由（中文） */
export const replyCheckFindingSchema = z.object({ excerpt: z.string(), reason: z.string() });
export type ReplyCheckFinding = z.infer<typeof replyCheckFindingSchema>;

export const replyCheckItemResultSchema = z.object({
  item: replyCheckItemSchema,
  status: replyCheckStatusSchema,
  findings: z.array(replyCheckFindingSchema),
});
export type ReplyCheckItemResult = z.infer<typeof replyCheckItemResultSchema>;

// ---------------------------------------------------------------- 回复内容（待办 12）

/** 一封回复最多插几张图、几个链接 */
export const REPLY_INSERTS_MAX = 10;

/** 插入的一个链接（I13）：网址（已规范成 https://…）与显示文字（没填为空串，发出时写网址） */
export const replyLinkSchema = z.object({
  url: z.url({ protocol: /^https?$/ }).max(2048),
  text: z.string().trim().max(200),
});
export type ReplyLink = z.infer<typeof replyLinkSchema>;

/**
 * 回复内容（协调者 2026-12-06 定）：正文、插入的素材库图片（素材 id，按插入先后）与链接（白名单内）。手写回复的检查与发送、
 * 发信记录都按它存；AI 草稿（第 21、22 张）接着用，以后加插入位置时在这里加字段，不另起一种。签名不在内容里：发信组装时一处接上
 */
export const replyContentSchema = z.object({
  body: z.string().trim().min(1).max(REPLY_BODY_MAX),
  assetIds: z.array(z.uuid()).max(REPLY_INSERTS_MAX).default([]),
  links: z.array(replyLinkSchema).max(REPLY_INSERTS_MAX).default([]),
});
export type ReplyContent = z.infer<typeof replyContentSchema>;
export type ReplyContentInput = z.input<typeof replyContentSchema>;

/** 检查一封手写回复：回复内容（用中文写时是将发送的译文） */
export const replyCheckRequestSchema = replyContentSchema;
export type ReplyCheckRequest = z.input<typeof replyCheckRequestSchema>;

/** 检查结果与检查凭证（服务端签名，不落库；发送时带上，S-15、N-S4） */
export const replyCheckResultSchema = z.object({
  items: z.array(replyCheckItemResultSchema),
  /** 模型项检查有没有返回（false：超时或主备都不可用，按模型不可用处理） */
  modelAvailable: z.boolean(),
  token: z.string(),
  expiresAt: z.iso.datetime(),
});
export type ReplyCheckResult = z.infer<typeof replyCheckResultSchema>;

/**
 * 发送前要坐席勾选的模型项：可疑的项各勾「我已核对这几句」；模型不可用时「不越政策」勾「我确认这封回复没有超出政策」（PRD 7.5、E-03）
 */
export function acknowledgementsNeeded(
  result: Pick<ReplyCheckResult, 'items' | 'modelAvailable'>,
): ReplyCheckModelItem[] {
  if (!result.modelAvailable) return ['policy'];
  return replyCheckModelItems.filter(
    (item) => result.items.find((r) => r.item === item)?.status === 'suspicious',
  );
}

/** 规则项有不通过的：禁用发送 */
export function ruleCheckFailed(result: Pick<ReplyCheckResult, 'items'>): boolean {
  return result.items.some((r) => replyCheckItemKinds[r.item] === 'rule' && r.status === 'failed');
}

// ---------------------------------------------------------------- 发送

/**
 * 坐席发送手写回复（ai.sendReply）：客户端 request_id 幂等（同一个 request_id 再来返回第一次的结果）；点下时的成员与会话不一致 403；
 * 带检查凭证与勾选了「已核对」的模型项
 */
export const replySendRequestSchema = replyContentSchema.extend({
  requestId: z.uuid(),
  memberId: z.uuid(),
  checkToken: z.string().min(1),
  acknowledged: z.array(replyCheckModelItemSchema).default([]),
});
export type ReplySendRequest = z.input<typeof replySendRequestSchema>;

/** 提交成功：发信记录、发信邮箱，是否进了待发队列（邮箱连接异常，恢复后按提交顺序自动发出） */
export const replySendResultSchema = z.object({
  outboundId: z.uuid(),
  mailbox: z.string(),
  outbox: z.boolean(),
});
export type ReplySendResult = z.infer<typeof replySendResultSchema>;

/** 检查与发送被拒的写法（400 / 409） */
export const replyMessages = {
  /** 凭证与正文、工单、渠道、店铺、成员、规则版本对不上或过期（S-15、N-S4） */
  recheck: '请重新检查：正文或检查结果已变',
  /** 规则项不通过还要发 */
  ruleFailed: '回复检查的规则项没有通过，改好后重新检查',
  /** 模型项可疑、模型不可用时没勾选 */
  acknowledge: (labels: string) => `请先勾选：${labels}`,
  /** 没有可回复的来信 */
  noLetter: '这张工单没有可回复的客户来信',
} as const;

/** 发信组装：正文之后空一行接店铺签名（R-ST-03；签名留空不接）。手写、AI 草稿、自动发送都经发信组装这一处（channel） */
export function withSignature(text: string, signature: string | null): string {
  const trimmed = signature?.trim();
  return trimmed ? `${text.trimEnd()}\n\n${trimmed}` : text;
}
