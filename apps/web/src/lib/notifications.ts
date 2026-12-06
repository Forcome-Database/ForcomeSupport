import type {
  CurrentMember,
  Notification,
  NotificationList,
  NotificationOpenSearch,
  NotificationType,
  NotificationView,
} from '@forcome/contracts';
import { queryOptions, type QueryClient } from '@tanstack/react-query';
import {
  Banknote,
  BookOpen,
  CircleCheck,
  Clock,
  Eye,
  Factory,
  Package,
  Pencil,
  RefreshCw,
  Send,
  Shield,
  Sparkles,
  SquareCheck,
  Store,
  TriangleAlert,
  Users,
  type LucideIcon,
} from 'lucide-react';
import type { IconTileTone } from '@/components/icon-tile';
import { api } from './api';
import { isBackgroundFetch } from './background-fetch';
import { memberLanding, type NotificationLanding } from './notification-landing';

/*
 * 站内通知（G10，待办 31）：铃铛的未读数、面板的两个页签、标为已读（提交与缓存），以及每种通知的图标与跳转目标
 * （面板在 components/notification-bell.tsx）。新通知与别的标签页里的已读经实时推送「通知变了」让 notificationsKey 下的缓存失效
 * （lib/live-updates.ts，待办 18）；铃铛与打开的面板另每 5 分钟兜底重新拉取一次（推送断开又没重连上时），都是后台请求，不续期会话。
 */

/** 兜底轮询的间隔：新通知靠实时推送，这里只防推送断开时一直不更新（待办 18 前为 30 秒） */
export const NOTIFICATION_POLL_MS = 5 * 60_000;

/** 通知相关缓存的前缀（未读数与各页签） */
export const notificationsKey = ['notifications'] as const;

export const unreadCountQuery = queryOptions({
  queryKey: [...notificationsKey, 'unread-count'],
  // 未读数总是后台请求；推送触发时登记的也在这里用掉（lib/background-fetch.ts）
  queryFn: ({ queryKey }) => {
    isBackgroundFetch(queryKey);
    return api.notificationUnread();
  },
  refetchInterval: NOTIFICATION_POLL_MS,
});

/**
 * 下一次取哪个页签是人的操作：打开面板、切换页签、点「重试」时登记，取的时候用掉。没有登记的（面板开着时的定时重新拉取、
 * 标为已读后的刷新）是后台请求，不续期会话（ADR 0010 修订）；面板同一时间只有一个，登记放在模块里。
 * 登记时这个页签不会有在途的请求（面板关着、页签没选中时没有定时拉取；「重试」的 refetch 会取消在途的那次），所以登记总被紧接着的
 * 那一次用掉；万一被合并了，代价只是下一次定时拉取续期一次会话
 */
const userFetches = new Set<NotificationView>();

export function fetchByUser(view: NotificationView): void {
  userFetches.add(view);
}

/** 面板的一个页签，开着时定时重新拉取 */
export function notificationListQuery(view: NotificationView) {
  return queryOptions({
    queryKey: [...notificationsKey, 'list', view],
    queryFn: ({ queryKey }) => {
      // 两种登记都用掉：推送触发的（background-fetch.ts）与人的操作（fetchByUser）
      const pushed = isBackgroundFetch(queryKey);
      const byUser = userFetches.delete(view);
      return api.notifications(view, { background: pushed || !byUser });
    },
    refetchInterval: NOTIFICATION_POLL_MS,
  });
}

/** 铃铛角标的写法：超过 99 写「99+」；没有未读时不显示（null） */
export function unreadBadge(unread: number): string | null {
  if (unread <= 0) return null;
  return unread > 99 ? '99+' : String(unread);
}

/** 一种通知的类型图标与色调 */
export interface NotificationLook {
  readonly icon: LucideIcon;
  readonly tone: IconTileTone;
}

/** 只发钉钉工作通知、不进铃铛面板的类型（销售对接人摘要、生产厂任务） */
type DingtalkOnlyType = 'wholesale_summary' | 'factory_task';

const look = (icon: LucideIcon, tone: IconTileTone): NotificationLook => ({ icon, tone });

/**
 * 站内通知各类型的图标与色调（G10；原型图标按设计规范板「同名替换」换成 lucide，原型的 accent 色调为 primary）。
 * 原型画了的照 data.py 的 NOTIFICATIONS、DINGTALK_NOTIFICATIONS、PLACED_NOTIFICATIONS、TICKET_NOTIFICATIONS、
 * REASSIGN_NOTICES 与 AI_NOTIFICATIONS；没画的（标「未画」）按同一套写法取：图标取对象或事情（发信 send、审批 approve、
 * 人工操作清单 edit、售后 box、生产厂 factory、结算与协商 money、回归 refresh），色调为要人去处理的主色、要留意的警示、
 * 失败或越过底线的危险、恢复与通过的成功
 */
const notificationLooks: Readonly<
  Record<Exclude<NotificationType, DingtalkOnlyType>, NotificationLook>
> = {
  // ① 渠道、钉钉、未归属来信与改派
  channel_recovered: look(CircleCheck, 'success'),
  channel_disconnected: look(TriangleAlert, 'danger'),
  dingtalk_sync_failed: look(TriangleAlert, 'danger'),
  unassigned_mail: look(Store, 'warning'),
  unassigned_mail_placed: look(Store, 'success'),
  reassign_queue: look(Users, 'warning'),
  // ⑧ 工单与发信
  sla_breached: look(Clock, 'danger'),
  repeat_contact_urgent: look(TriangleAlert, 'warning'),
  reply_send_failed: look(Send, 'danger'),
  bound_reply_paused: look(Send, 'warning'), // 未画
  reply_send_unknown: look(Send, 'warning'), // 未画
  reply_held_new_inbound: look(Send, 'warning'), // 未画
  reply_bounced: look(Send, 'danger'), // 未画
  awaiting_external_due: look(Clock, 'warning'),
  safety_incident: look(TriangleAlert, 'danger'),
  injection_suspected: look(Shield, 'danger'), // 未画
  aftersales_reply_needed: look(Package, 'primary'),
  // 审批与人工操作清单
  approval_new: look(SquareCheck, 'primary'),
  approval_due_soon: look(Clock, 'warning'), // 未画
  approval_overdue: look(Clock, 'danger'), // 未画
  approval_reminder: look(Clock, 'warning'), // 未画
  approval_result: look(SquareCheck, 'primary'), // 未画
  manual_task: look(Pencil, 'primary'), // 未画
  manual_task_discrepancy: look(TriangleAlert, 'warning'), // 未画
  manual_task_refill: look(Pencil, 'warning'), // 未画
  // 售后与生产厂
  aftersales_pending_confirmation: look(Package, 'primary'), // 未画
  aftersales_progress: look(Package, 'primary'), // 未画
  aftersales_out_of_stock: look(Package, 'warning'), // 未画
  factory_submission: look(Factory, 'primary'), // 未画
  factory_unable_to_supply: look(Factory, 'danger'), // 未画
  factory_task_stuck: look(Factory, 'warning'), // 未画
  negotiation_escalation: look(Banknote, 'warning'), // 未画
  settlement_disputed: look(Banknote, 'warning'), // 未画
  // ⑪–⑭ AI 与知识库
  auto_send_breaker: look(Shield, 'danger'),
  action_tier_breaker: look(Shield, 'danger'),
  one_step_downgraded: look(SquareCheck, 'warning'), // 未画
  release_ready: look(CircleCheck, 'success'),
  regression_update: look(RefreshCw, 'primary'), // 未画
  regression_failed_twice: look(RefreshCw, 'danger'), // 未画
  sampling_daily: look(Eye, 'primary'),
  sampling_insufficient: look(Eye, 'warning'),
  targeted_sampling_alert: look(TriangleAlert, 'warning'),
  ai_unavailable: look(TriangleAlert, 'warning'),
  ai_recovered: look(CircleCheck, 'success'),
  // 实际型号变了（v2.60，合并期待办 07）：原型没画，同 P25「实际 xxx」的黄色标用警示三角
  model_drift: look(TriangleAlert, 'warning'),
  knowledge_review_digest: look(BookOpen, 'primary'),
  knowledge_gap_weekly: look(Sparkles, 'primary'),
  knowledge_entry_expiring: look(BookOpen, 'warning'),
};

/** 不进面板的类型万一出现在面板里（不该有）时的写法 */
const FALLBACK_LOOK: NotificationLook = look(Send, 'muted');

/** 这种通知的类型图标与色调 */
export function notificationLook(type: NotificationType): NotificationLook {
  return type in notificationLooks
    ? notificationLooks[type as Exclude<NotificationType, DingtalkOnlyType>]
    : FALLBACK_LOOK;
}

/**
 * 点这一条进哪里（G10「点一条即跳到对象」）：按对象类型查落点表（lib/notification-landing.ts）。打不开落点页的、对象的店铺
 * 不在当前范围内的为 null——点了只标为已读、不跳转，对象编号为灰字。now 为服务端的当前时刻（列表接口给出）
 */
export function notificationTarget(
  notification: Notification,
  member: CurrentMember,
  now: Date,
): NotificationLanding | null {
  return memberLanding(notification, member, now);
}

/**
 * 钉钉工作通知卡片「打开」（/open，G10 ⑩）进哪里：只有一条的进该对象，同面板里点这一条（同一张落点表）；
 * 几条合成一条（panel=notifications）、这位成员打不开落点页、主应用里没有落点或参数不全的为 null——进默认首页并展开铃铛面板。
 * 对象的店铺在不在范围由服务端发卡片时定（接收人打不开对象时卡片不带「打开」，PRD 11.4 v2.58），页面本身照常按范围把关
 */
export function notificationOpenTarget(
  open: NotificationOpenSearch,
  member: CurrentMember,
  now: Date = new Date(),
): NotificationLanding | null {
  const { type, objectType, objectId } = open;
  if (!type || !objectType || !objectId) return null;
  return memberLanding({ type, object: { type: objectType, id: objectId } }, member, now);
}

/** 标为已读的对象：点了的一条，或「全部已读」 */
export type ReadTarget = { readonly kind: 'one'; readonly id: string } | { readonly kind: 'all' };

/** 提交标为已读 */
export function submitRead(target: ReadTarget): Promise<void> {
  return target.kind === 'all'
    ? api.markAllNotificationsRead()
    : api.markNotificationRead(target.id);
}

/** 先在缓存里改成已读（列表里的这条或全部、未读数）：面板与角标立即变化，提交失败时由调用方重新拉取 */
export function markReadInCache(queryClient: QueryClient, target: ReadTarget): void {
  const affected = (item: Notification) => target.kind === 'all' || item.id === target.id;
  const lists = queryClient.getQueriesData<NotificationList>({
    queryKey: [...notificationsKey, 'list'],
  });
  const wasUnread = lists.some(([, list]) =>
    list?.items.some((item) => !item.read && affected(item)),
  );
  const remaining = (unread: number) =>
    target.kind === 'all' ? 0 : Math.max(unread - (wasUnread ? 1 : 0), 0);
  for (const [key, list] of lists) {
    if (!list) continue;
    const items = list.items
      .map((item) => (affected(item) ? { ...item, read: true } : item))
      // 「未读」页签只留未读的
      .filter((item) => key.at(-1) !== 'unread' || !item.read);
    queryClient.setQueryData<NotificationList>(key, {
      ...list,
      items,
      unread: remaining(list.unread),
    });
  }
  queryClient.setQueryData<number>(unreadCountQuery.queryKey, (unread) =>
    unread === undefined ? unread : remaining(unread),
  );
}
