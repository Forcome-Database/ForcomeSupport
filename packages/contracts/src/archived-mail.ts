import { z } from 'zod';
import { clientRequestFields } from './api';
import type { MessageSource } from './ticket';

/*
 * 已归档来信（PRD 7.3 表下「非业务消息与规则短路」、P04 快捷视图「已归档来信」、I33 ②、AC-TK-21、AC-TK-32；合并期待办 15）：
 * 规则直接归档、不建工单的来信——平台通知、营销与垃圾（来源规则表），对不上发信记录的退信，以及找不到原工单的客户自动回复
 * （后两种协调者 2026-12-06 定：同样列出，规则会误判，列出来才能恢复）。原文长期保留（ADR 0004、规格 1.6 规-16）；
 * 「保留至」= 归档时刻 + 30 天，只决定 P04「已归档来信」里能不能查到与恢复。恢复成工单是不留痕迹的一类（规格 1.3）：
 * 5 秒撤销窗口结束后才提交，带 request_id 与点下时的成员 id，同一个 request_id 重发返回第一次的结果。
 */

/** 归档原因 */
export const archivedReasons = [
  'platform_notification',
  'marketing',
  'bounce',
  'auto_reply',
] as const;
export const archivedReasonSchema = z.enum(archivedReasons);
export type ArchivedReason = z.infer<typeof archivedReasonSchema>;

/** I33「归档原因」一列的写法（退信、自动回复两种原型没画，协调者 2026-12-06 定，登记在 docs/agents/prototype.md） */
export const archivedReasonLabels: Record<ArchivedReason, string> = {
  platform_notification: '平台通知',
  marketing: '营销与垃圾',
  bounce: '退信',
  auto_reply: '自动回复',
};

/** 按来源规则直接归档的来源对应的归档原因（平台通知、营销）；会建工单的来源为 null */
export function archivedReasonOfSource(source: MessageSource): ArchivedReason | null {
  return source === 'platform_notification' || source === 'marketing' ? source : null;
}

/** 归档后在「已归档来信」里能查到、能恢复的天数（规格 1.6） */
export const ARCHIVED_MAIL_DAYS = 30;

/** 恢复成工单的撤销窗口（秒，G5、AC-TK-32「5 秒内可撤销」） */
export const RESTORE_UNDO_SECONDS = 5;

/** 「已归档来信」里的一封（I33 ② 的一行：发件人 · 主题 · 归档原因 · 到达 · 恢复成工单） */
export const archivedMailSchema = z.object({
  id: z.uuid(),
  /** 发件人：From 头的显示名与地址（显示名为空时界面写地址） */
  from: z.object({ name: z.string(), address: z.string() }),
  subject: z.string(),
  reason: archivedReasonSchema,
  /** 到达时间（ISO） */
  receivedAt: z.iso.datetime({ offset: true }),
  /** 保留至：归档时刻 + 30 天（ISO） */
  archivedUntil: z.iso.datetime({ offset: true }),
});
export type ArchivedMail = z.infer<typeof archivedMailSchema>;

/** GET /api/inbox/archived：还在 30 天内、没恢复过的已归档来信（按到达时间倒序，成员的店铺范围内） */
export const archivedMailListSchema = z.object({ mails: z.array(archivedMailSchema) });
export type ArchivedMailList = z.infer<typeof archivedMailListSchema>;

/** POST /api/inbox/archived/{id}/restore：恢复成工单（5 秒撤销窗口结束后才发，带 request_id 与点下时的成员 id） */
export const restoreArchivedInputSchema = z.object({ ...clientRequestFields });
export type RestoreArchivedInput = z.infer<typeof restoreArchivedInputSchema>;

/**
 * 恢复的结果：来信已交回归并（之后由 ticket 按 R-TK-01、R-TK-02 新建、追加或重开，进分诊中按五步重新处理；没有店铺的进未归属店铺队列）。
 * 归并是异步的，提交返回时还没有工单号（协调者 2026-12-06 定：浮层标题写「已恢复成工单」不带号）
 */
export const restoreArchivedResultSchema = z.object({ id: z.uuid() });
export type RestoreArchivedResult = z.infer<typeof restoreArchivedResultSchema>;

/** 恢复被拒的说法（409 的 message） */
export const restoreArchivedMessages = {
  notArchived: '这封来信已不在已归档来信里（已恢复或已过 30 天）',
} as const;

/** I33 ② 的界面文案（逐字照原型；浮层标题不带工单号，协调者 2026-12-06 定） */
export const archivedMailCopy = {
  /** 快捷视图的名字（「快捷视图：已归档来信 4」） */
  view: '已归档来信',
  note: '规则直接归档的平台通知、营销与垃圾 · 保留 30 天 · 客服主管与坐席可见',
  columns: ['发件人', '主题', '归档原因', '到达'] as const,
  restore: '恢复成工单',
  restored: {
    title: '已恢复成工单',
    body: '进入分诊中，按五步重新处理；归档规则误判已记入审计',
  },
  empty: '没有已归档来信',
} as const;
