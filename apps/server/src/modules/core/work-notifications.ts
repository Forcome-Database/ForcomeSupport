import { businessDateTime } from '@forcome/calendar';
import { NOTIFICATION_PANEL_OPEN_PATH, type NotificationContent } from '@forcome/contracts';
import { and, asc, eq, inArray, isNull, lte, min, sql } from 'drizzle-orm';
import { z } from 'zod';
import { defineJob, type JobContext } from './jobs';
import type { Runtime, Tx } from './runtime';
import { workNotification } from './schema';
import { WORK_NOTIFICATION_COPY } from './work-notification-copy';

/*
 * 钉钉工作通知（规格 core「钉钉工作通知发送」、ADR 0010「钉钉通知」；PRD 11.4、D-29 ③）：
 * - 排入：只经 notifications.ts 的 sendNotification（org 的 notifyByRule 选好人后调它），在业务事务里给每个接收人写一行待发，
 *   带「打开」的落点；历史回放（tx.replay）里不排。queueWorkNotifications 不从 core 的 index.ts 导出；
 * - 合并发送：同一人的待发按 5 分钟窗口分批——一批从最早的一条起，此后不满 5 分钟（第 4 分 59 秒以内）的并进来，
 *   正好满 5 分钟的另起一批；每分钟的任务把「已等满 5 分钟」的批各合成一条卡片消息发出（第一条最多晚 5 分钟到）。
 *   任务停过一阵、积压了几批时按批分条发，不并成一条。所有类型都参与合并（PRD 11.4 没有要求立即发的类型，第 59 张核对）；
 *   卡片标题行下逐条列出，底部「打开」（只有一条时进该对象，几条时进主应用并展开铃铛面板）；
 * - 内容带对象编号与时间：钉钉对「同一员工一天内容相同的通知」只送达一条，带上编号与时刻就不会被吞掉。
 * 真正发送的是钉钉客户端（integration），由入口交给任务处理器（core 不依赖 integration，同汇率来源）；「打开」的落点由它包成
 * 钉钉的打开链接（官方「消息链接说明」的 dingtalk://dingtalkclient/action/openapp，在钉钉里打开并免登）。
 */

/** 同一人在这么长的时间里收到的工作通知合成一条 */
export const WORK_NOTIFICATION_MERGE_MS = 5 * 60_000;
/** 一个人的一批发送失败这么多次后不再重试（记下放弃时间、写错误日志） */
export const WORK_NOTIFICATION_MAX_ATTEMPTS = 5;
/**
 * 钉钉的长度上限（官方「发送工作通知」与「消息通知类型」）：整条消息不超过 2048 字节，卡片正文建议 1000 字以内，
 * 按钮链接最长 500 字符。正文按「2048 − 标题 − 链接上限 − 消息外壳」的字节数与 1000 字截断
 */
const MAX_MESSAGE_BYTES = 2048;
const MAX_MARKDOWN_CHARS = 1000;
const MAX_LINK_CHARS = 500;
const ENVELOPE_BYTES = 160;
/** 钉钉 markdown 的换行（官方写法：\n 前后各加两个空格） */
const LINE_BREAK = '  \n  ';
const { brand: BRAND, merged, more } = WORK_NOTIFICATION_COPY;

/** 一条卡片消息（官方 action_card 的整体跳转样式：标题、markdown 正文、一个按钮） */
export interface WorkNotificationCard {
  /** 会话列表与通知里透出的文案，同卡片第一行 */
  readonly title: string;
  /** 卡片正文（钉钉 markdown） */
  readonly markdown: string;
  /**
   * 「打开」的落点：主应用站内地址（以 / 开头）或公网入口的完整 https 地址，由钉钉客户端包成钉钉的打开链接；
   * 为空时不带「打开」（收件人不用主应用，如只发钉钉的销售对接人摘要）
   */
  readonly open: string | null;
}

/** 发工作通知的一方（integration 的钉钉客户端实现它） */
export interface WorkNotificationSender {
  sendWorkNotification(input: {
    readonly userIds: readonly string[];
    readonly card: WorkNotificationCard;
  }): Promise<{ taskId: string }>;
}

/** 一位接收人：成员 ID、他的钉钉用户 ID 与他这条的「打开」落点（见 WorkNotificationCard.open；他打不开对象时为空） */
export interface WorkNotificationRecipient {
  readonly memberId: string;
  readonly dingtalkUserId: string;
  readonly openUrl: string | null;
}

export interface WorkNotificationDraft extends Omit<NotificationContent, 'storeId'> {
  readonly recipients: readonly WorkNotificationRecipient[];
}

/** 在业务事务里排入工作通知（每个接收人一条待发，时间取 tx.now）；回放模式下不排。只由 sendNotification 调用 */
export async function queueWorkNotifications(tx: Tx, draft: WorkNotificationDraft): Promise<void> {
  if (tx.replay || draft.recipients.length === 0) return;
  const unique = new Map(draft.recipients.map((r) => [r.memberId, r]));
  await tx.db.insert(workNotification).values(
    [...unique.values()].map((recipient) => ({
      recipientId: recipient.memberId,
      dingtalkUserId: recipient.dingtalkUserId,
      type: draft.type,
      title: draft.title,
      body: draft.body,
      objectType: draft.object.type,
      objectId: draft.object.id,
      objectLabel: draft.object.label,
      openUrl: recipient.openUrl,
      createdAt: tx.now,
    })),
  );
}

// ---------------------------------------------------------------- 内容

/** 一条待发的内容 */
export interface WorkNotificationItem {
  readonly title: string;
  readonly body: string;
  readonly objectLabel: string;
  readonly createdAt: Date;
  readonly openUrl: string | null;
}

/** 「09-11 10:05」：北京时间的月-日 时:分 */
function shortTime(at: Date): string {
  return businessDateTime(at).slice(5, 16);
}

function bytes(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}

/**
 * 一个人的一批待发写成一张卡片（按时间先后，PRD 11.4「钉钉工作通知」）：
 * - 一条：「【Forcome Support】标题」/ 说明 /「对象 · 月-日 时:分」三行，「打开」进该对象；
 * - 几条：「【Forcome Support】N 条新通知」，之后每条一行「· 标题：说明（对象 · 月-日 时:分）」，「打开」进主应用并展开铃铛面板；
 *   超出钉钉的长度上限时截掉后面的，末行写「· 另有 M 条，请在系统里查看」。
 * 没有落点的条目（收件人不用主应用）不带「打开」。
 */
export function workNotificationCard(items: readonly WorkNotificationItem[]): WorkNotificationCard {
  const [first] = items;
  if (!first) throw new Error('没有要发的工作通知');
  if (items.length === 1) {
    const title = `${BRAND}${first.title}`;
    const lines = [
      title,
      ...(first.body ? [first.body] : []),
      `${first.objectLabel} · ${shortTime(first.createdAt)}`,
    ];
    return { title, markdown: lines.join(LINE_BREAK), open: first.openUrl };
  }
  const title = `${BRAND}${merged(items.length)}`;
  const budget = MAX_MESSAGE_BYTES - bytes(title) - MAX_LINK_CHARS - ENVELOPE_BYTES;
  const fits = (lines: readonly string[]) => {
    const markdown = lines.join(LINE_BREAK);
    return markdown.length <= MAX_MARKDOWN_CHARS && bytes(markdown) <= budget;
  };
  const lines = [title];
  for (const [index, item] of items.entries()) {
    const line = `· ${item.title}${item.body ? `：${item.body}` : ''}（${item.objectLabel} · ${shortTime(item.createdAt)}）`;
    const remaining = items.length - index - 1;
    if (!fits([...lines, line, ...(remaining > 0 ? [more(remaining)] : [])])) {
      lines.push(more(items.length - index));
      break;
    }
    lines.push(line);
  }
  const open = items.some((item) => item.openUrl !== null) ? NOTIFICATION_PANEL_OPEN_PATH : null;
  return { title, markdown: lines.join(LINE_BREAK), open };
}

// ---------------------------------------------------------------- 发送

/**
 * 每分钟发一次到期的工作通知：已等满 5 分钟的批各合成一条发出。同时最多一个在排队、一个在跑；
 * 失败的留着下一分钟再试（发送失败的不重试任务本身，免得与下一分钟的叠在一起）。
 */
export const sendWorkNotificationsJob = defineJob(
  'core.send_work_notifications',
  z.object({}),
  { policy: 'stately', retryLimit: 0 },
  { cron: '* * * * *', tz: 'Asia/Shanghai' },
);

/**
 * 同一人的待发（按时间先后）分成 5 分钟的批：一批从最早的一条起，此后不满 5 分钟的并进来，正好满 5 分钟的另起一批
 */
export function workNotificationBatches<T extends { readonly createdAt: Date }>(
  rows: readonly T[],
): T[][] {
  const batches: T[][] = [];
  let current: T[] = [];
  for (const row of rows) {
    const [first] = current;
    if (
      first &&
      row.createdAt.getTime() - first.createdAt.getTime() >= WORK_NOTIFICATION_MERGE_MS
    ) {
      batches.push(current);
      current = [];
    }
    current.push(row);
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

export interface WorkNotificationSendReport {
  /** 这次发出的消息数（每批一条）与合并前的条数；失败的批数 */
  readonly sent: number;
  readonly items: number;
  readonly failed: number;
}

/**
 * 发出到期的工作通知：最早一条待发已等满 5 分钟的人，按批（workNotificationBatches）依次发出已等满 5 分钟的批。
 * 一个人发送失败不影响其他人；他这一批记一次失败、下一分钟再试，后面的批也留到下一分钟（保持先后）
 */
export async function sendDueWorkNotifications(
  runtime: Runtime,
  sender: WorkNotificationSender,
  context: Pick<JobContext, 'logger'>,
): Promise<WorkNotificationSendReport> {
  const now = runtime.clock.now();
  const dueBefore = now.getTime() - WORK_NOTIFICATION_MERGE_MS;
  const pending = and(isNull(workNotification.sentAt), isNull(workNotification.failedAt));
  const due = await runtime.db
    .select({ dingtalkUserId: workNotification.dingtalkUserId })
    .from(workNotification)
    .where(pending)
    .groupBy(workNotification.dingtalkUserId)
    .having(lte(min(workNotification.createdAt), new Date(dueBefore)));

  let sent = 0;
  let items = 0;
  let failed = 0;
  for (const { dingtalkUserId } of due) {
    const rows = await runtime.db
      .select()
      .from(workNotification)
      .where(and(pending, eq(workNotification.dingtalkUserId, dingtalkUserId)))
      .orderBy(asc(workNotification.createdAt), asc(workNotification.id));
    for (const batch of workNotificationBatches(rows)) {
      if (batch[0]!.createdAt.getTime() > dueBefore) break;
      const ids = batch.map((row) => row.id);
      let taskId: string;
      try {
        ({ taskId } = await sender.sendWorkNotification({
          userIds: [dingtalkUserId],
          card: workNotificationCard(batch),
        }));
      } catch (error) {
        failed += 1;
        const attempts = Math.max(...batch.map((row) => row.attempts)) + 1;
        const gaveUp = attempts >= WORK_NOTIFICATION_MAX_ATTEMPTS;
        await runtime.db
          .update(workNotification)
          .set({
            attempts: sql`${workNotification.attempts} + 1`,
            ...(gaveUp ? { failedAt: now } : {}),
          })
          .where(inArray(workNotification.id, ids));
        context.logger[gaveUp ? 'error' : 'warn'](
          { err: error, dingtalkUserId, items: batch.length, attempts },
          gaveUp ? '钉钉工作通知多次发送失败，不再重试' : '钉钉工作通知发送失败，下一分钟再试',
        );
        break;
      }
      // 发出去了才记已发；这一步写库失败时任务报错，下一分钟会重发一次（宁可重复，不漏）
      await runtime.db
        .update(workNotification)
        .set({ sentAt: now, taskId })
        .where(inArray(workNotification.id, ids));
      sent += 1;
      items += batch.length;
    }
  }
  return { sent, items, failed };
}
