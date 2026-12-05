import {
  NOTIFICATION_LIST_LIMIT,
  notificationTypeDefinitions,
  type Notification,
  type NotificationContent,
  type NotificationReason,
  type NotificationType,
  type NotificationView,
} from '@forcome/contracts';
import { and, count, desc, eq, inArray, isNull, or, type SQL } from 'drizzle-orm';
import { announceChange } from './changes';
import type { DbExecutor } from './db';
import type { Tx } from './runtime';
import { notification } from './schema';
import { isStoreInScope, storeScopeCondition, type StoreScope } from './store-scope';
import { queueWorkNotifications } from './work-notifications';

/*
 * 通知投递（PRD 11.1 Notification、11.4、G10；合并期规格 2.6）。core 只投递、不选人：org 的 notifyByRule 按 11.4 选好接收人
 * 与接收原因、定好渠道，调这里的 sendNotification——站内通知落库，钉钉工作通知排入待发（同一人 5 分钟内合成一条卡片，
 * work-notifications.ts）。钉钉工作通知只经这里排入，别的模块不直接写（core 不导出排入函数）。
 * 业务模块在自己的业务事务里调用，通知与业务数据同时提交；历史回放（Runtime.replay，待办 26）里什么也不发（规格「历史导入与切换」）。
 */

/** 一位接收人：成员、接收原因、他的钉钉用户 ID（没有钉钉账号的为空，只收站内）与他打不打得开关联对象 */
export interface NotificationRecipientRef {
  readonly memberId: string;
  readonly reason: NotificationReason;
  readonly dingtalkUserId: string | null;
  /**
   * 发送时他打不打得开关联对象（org 按他的角色与店铺范围判断：没有系统角色、或店铺范围不含对象的店铺时打不开）。
   * 打不开的，钉钉卡片不带「打开」，只有内容（协调者 2026-12-05：收得到不等于打得开）
   */
  readonly opensObject: boolean;
}

/** 一次投递（合并期规格 2.6 sendNotification({ type, recipients, channels, payload })） */
export interface NotificationDelivery {
  readonly type: NotificationType;
  /** 接收人；同一成员出现几次只发一条，接收原因取先出现的 */
  readonly recipients: readonly NotificationRecipientRef[];
  /** 发哪些渠道（11.4「渠道」）：可以只发钉钉（销售对接人摘要、生产厂对接人） */
  readonly channels: { readonly inApp: boolean; readonly dingtalk: boolean };
  readonly payload: Omit<NotificationContent, 'type'> & {
    /**
     * 钉钉卡片「打开」的落点（只有这一条时用）：主应用页面写站内地址（以 / 开头，由 org 生成），公网入口写完整的 https 地址
     * （工厂工作台、手机审批，待办 37、42）；钉钉客户端发送时包成钉钉的打开链接。不给时卡片的「打开」进主应用并展开铃铛面板
     */
    readonly openUrl?: string | null;
  };
}

/** 发给了谁（去重后，按给出的先后）与接收原因 */
export interface NotificationDelivered {
  readonly memberId: string;
  readonly reason: NotificationReason;
}

/**
 * 投递一条通知：站内渠道给每个接收人写一条（时间取事务的当前时间 tx.now），钉钉渠道给其中有钉钉账号的排入待发。
 * 按店铺发的类型必须给出关联对象的店铺。返回发给了谁；回放模式下什么也不发，返回空列表。
 */
export async function sendNotification(
  tx: Tx,
  delivery: NotificationDelivery,
): Promise<NotificationDelivered[]> {
  const { type, payload, channels } = delivery;
  if (notificationTypeDefinitions[type].storeScoped && !payload.storeId) {
    throw new Error(`通知 ${type} 按店铺发，必须给出关联对象所属的店铺`);
  }
  if (tx.replay) return [];
  const unique = new Map<string, NotificationRecipientRef>();
  for (const recipient of delivery.recipients) {
    if (!unique.has(recipient.memberId)) unique.set(recipient.memberId, recipient);
  }
  const recipients = [...unique.values()];
  if (recipients.length === 0 || (!channels.inApp && !channels.dingtalk)) return [];
  if (channels.inApp) {
    await tx.db.insert(notification).values(
      recipients.map((recipient) => ({
        recipientId: recipient.memberId,
        type,
        title: payload.title,
        body: payload.body,
        objectType: payload.object.type,
        objectId: payload.object.id,
        objectLabel: payload.object.label,
        storeId: payload.storeId ?? null,
        reason: recipient.reason,
        createdAt: tx.now,
      })),
    );
    // 铃铛与面板经 SSE 自动刷新（待办 18）：只推给接收人
    await announceChange(tx, {
      topic: 'notifications',
      memberIds: recipients.map((r) => r.memberId),
    });
  }
  const byDingtalk = channels.dingtalk
    ? recipients.flatMap((r) =>
        r.dingtalkUserId
          ? [
              {
                memberId: r.memberId,
                dingtalkUserId: r.dingtalkUserId,
                openUrl: r.opensObject ? (payload.openUrl ?? null) : null,
              },
            ]
          : [],
      )
    : [];
  await queueWorkNotifications(tx, {
    type,
    title: payload.title,
    body: payload.body,
    object: payload.object,
    recipients: byDingtalk,
  });
  // 只发钉钉时，没有钉钉账号的人什么也没收到
  const delivered = channels.inApp
    ? recipients
    : recipients.filter((r) => byDingtalk.some((d) => d.memberId === r.memberId));
  return delivered.map(({ memberId, reason }) => ({ memberId, reason }));
}

/** 看通知的人：接收人本人与他当前的店铺范围（接口里由 org 按访问上下文给出） */
export interface NotificationViewer {
  readonly memberId: string;
  readonly stores: StoreScope;
}

/**
 * 不按查看人店铺范围过滤的接收原因（合并期规格 2.6）：备用审批人收到的审批通知不受店铺范围限制（D-29 ②）；
 * P20 指定的人（销售对接人、安全事故另加的人）是按人指定的，同样不按范围过滤
 */
export const SCOPE_EXEMPT_REASONS: readonly NotificationReason[] = [
  'backup_approver',
  'designated',
];

/**
 * 看得到的通知：自己的，且对象没有店铺属性、店铺在他当前的范围内，或接收原因不受店铺范围限制（范围收窄后，范围外的
 * 旧通知不再显示；不受限的两种原因照常显示，只是不能点进去，见 listNotifications 的 inScope）
 */
function visibleTo(viewer: NotificationViewer): SQL | undefined {
  const inScope = storeScopeCondition(viewer.stores, notification.storeId);
  return and(
    eq(notification.recipientId, viewer.memberId),
    inScope === undefined
      ? undefined
      : or(
          isNull(notification.storeId),
          inScope,
          inArray(notification.reason, [...SCOPE_EXEMPT_REASONS]),
        ),
  );
}

/** 未读数（铃铛）：店铺范围内的全部未读 */
export async function countUnreadNotifications(
  db: DbExecutor,
  viewer: NotificationViewer,
): Promise<number> {
  const [row] = await db
    .select({ unread: count() })
    .from(notification)
    .where(and(visibleTo(viewer), isNull(notification.readAt)));
  return row?.unread ?? 0;
}

/** 面板的一个页签：新的在前，最多 NOTIFICATION_LIST_LIMIT 条，另带未读总数 */
export async function listNotifications(
  db: DbExecutor,
  viewer: NotificationViewer,
  view: NotificationView = 'all',
): Promise<{ items: Notification[]; unread: number }> {
  const rows = await db
    .select()
    .from(notification)
    .where(and(visibleTo(viewer), view === 'unread' ? isNull(notification.readAt) : undefined))
    // 同一时刻写的几条（同一事务）按写入先后：UUIDv7 随写入递增
    .orderBy(desc(notification.createdAt), desc(notification.id))
    .limit(NOTIFICATION_LIST_LIMIT);
  return {
    items: rows.map((row) => ({
      id: row.id,
      type: row.type,
      title: row.title,
      body: row.body,
      object: { type: row.objectType, id: row.objectId, label: row.objectLabel },
      createdAt: row.createdAt.toISOString(),
      read: row.readAt !== null,
      // 按读取时的店铺范围判断能不能点进去（备用审批人、P20 指定的人收到范围外店铺的通知时为 false）
      inScope: row.storeId === null || isStoreInScope(viewer.stores, row.storeId),
    })),
    unread: await countUnreadNotifications(db, viewer),
  };
}

/**
 * 标为已读（点了一条）：已读的保持原来的已读时间。接收人看不到的（不是他的、不存在、在他当前的店铺范围外）返回 false
 */
export async function markNotificationRead(
  tx: Tx,
  viewer: NotificationViewer,
  id: string,
): Promise<boolean> {
  const [row] = await tx.db
    .select({ readAt: notification.readAt })
    .from(notification)
    .where(and(eq(notification.id, id), visibleTo(viewer)))
    .limit(1);
  if (!row) return false;
  if (row.readAt === null) {
    await tx.db
      .update(notification)
      .set({ readAt: tx.now })
      .where(and(eq(notification.id, id), isNull(notification.readAt)));
    // 同一成员开着的其他标签页跟着刷新
    await announceChange(tx, { topic: 'notifications', memberIds: [viewer.memberId] });
  }
  return true;
}

/**
 * 全部已读：接收人看得到的未读全部标为已读（与角标的未读数同一个范围；店铺范围外的不动，范围放宽后它们照常是未读），
 * 返回标了几条
 */
export async function markAllNotificationsRead(
  tx: Tx,
  viewer: NotificationViewer,
): Promise<number> {
  const rows = await tx.db
    .update(notification)
    .set({ readAt: tx.now })
    .where(and(visibleTo(viewer), isNull(notification.readAt)))
    .returning({ id: notification.id });
  if (rows.length > 0) {
    await announceChange(tx, { topic: 'notifications', memberIds: [viewer.memberId] });
  }
  return rows.length;
}
