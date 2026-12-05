import {
  apiErrorSchema,
  notificationListSchema,
  notificationOpenPath,
  notificationQuerySchema,
  notificationTypeDefinitions,
  notificationUnreadSchema,
  type NotificationContent,
  type NotificationReason,
  type NotificationRecipient,
  type NotificationRecipientKind,
  type NotificationType,
  type Role,
} from '@forcome/contracts';
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import { and, arrayOverlaps, asc, eq, inArray } from 'drizzle-orm';
import {
  countUnreadNotifications,
  isStoreInScope,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  memberStoreScope,
  SCOPE_EXEMPT_REASONS,
  sendNotification,
  transaction,
  type AppEnv,
  type NotificationDelivered,
  type NotificationRecipientRef,
  type NotificationViewer,
  type Runtime,
  type Tx,
} from '../core';
import { requireSession, type Access, type AccessVariables } from './access';
import { json, unauthenticated } from './openapi';
import { member } from './schema';
import { teamSettings, type TeamSettings } from './team-settings';

/*
 * 站内通知与钉钉工作通知在 org 的两部分（PRD 11.4、G10；合并期规格 2.6，待办 05）：
 * - 选人：notifyByRule 按 11.4 的接收人规则（contracts 的 notificationTypeDefinitions）选人、写接收原因、定渠道，调 core 的
 *   sendNotification 投递（站内落库、钉钉排入 5 分钟合并）。第一期的 notifyMembers 并进它。业务模块在自己的事务里调用；
 * - 铃铛面板的接口：查看、未读数、标为已读与全部已读，都只针对当前成员自己的通知（任何角色都有铃铛，不要求能力）。
 * 标记已读是个人的界面状态，不记审计（同密度偏好）。
 */

/** 按关联对象取人的种类（由触发通知的模块按对象给出成员 ID）；备用审批人与 P20 指定的人由这里读团队设置 */
export type NotifyObjectRecipientKind = Exclude<
  NotificationRecipientKind,
  'role' | 'backup_approver' | 'sales_contact' | 'safety_designee'
>;

/** 一次通知的范围：关联对象所属的店铺与按对象取的人 */
export interface NotifyScope {
  /** 关联对象所属的店铺：按店铺发的类型必填（R-ST-06），用来过滤接收人、判断接收人打不打得开 */
  readonly storeId?: string | null;
  /**
   * 按关联对象取的人（11.4「工单负责人」「发送人」「有权审批的人」等），种类 → 成员 ID；取不到人时给空数组或不给，
   * 按 11.4 括号里的写法改发（如「没有负责人时为客服主管」）
   */
  readonly people?: Partial<Record<NotifyObjectRecipientKind, readonly string[]>>;
}

/** 通知的内容：标题、说明、关联对象，与卡片「打开」的落点 */
export interface NotifyPayload extends Omit<NotificationContent, 'type' | 'storeId'> {
  /**
   * 卡片「打开」的落点：不给时，有站内渠道的类型进主应用的 /open（按类型与对象跳转，contracts 的 notificationOpenPath），
   * 只发钉钉的类型不带「打开」（收件人多半不用主应用，如销售对接人）；公网入口（工厂工作台、手机审批）的完整地址由待办 37、42 给出
   */
  readonly openUrl?: string | null;
}

interface Candidate {
  readonly id: string;
  readonly roles: readonly Role[];
  readonly allStores: boolean;
  readonly storeIds: readonly string[];
  readonly dingtalkUserId: string | null;
}

const candidateColumns = {
  id: member.id,
  roles: member.roles,
  allStores: member.allStores,
  storeIds: member.storeIds,
  dingtalkUserId: member.dingtalkUserId,
};

/** 接收原因（contracts 的 notificationReasons 注释）：按角色、按对象（负责人等）、备用审批人、P20 指定 */
function reasonOf(recipient: NotificationRecipient): NotificationReason {
  switch (recipient.kind) {
    case 'role':
      return 'role';
    case 'backup_approver':
      return 'backup_approver';
    case 'sales_contact':
    case 'safety_designee':
      return 'designated';
    default:
      return 'assignee';
  }
}

/**
 * 按 11.4 发通知：
 * - 接收人按 11.4 表里写的顺序逐种取——按角色的取有该角色的在职成员（安全事故的角色取 P20「安全事故通知」，默认客服主管、
 *   售后负责人）；按对象的取调用方给出的成员；备用审批人、销售对接人、安全事故另加的人读团队设置（teamSettings）。某一种取不到
 *   在职的人时按它的 fallback 改发；
 * - 按店铺发的类型只发给店铺范围包含该店铺的；备用审批人与 P20 按人指定的（接收原因 backup_approver、designated）不按店铺范围
 *   过滤（D-29 ②；协调者 2026-12-05：销售对接人不必有系统角色，指定了就是要他收到）；
 * - 同一人按几种都该收到时只收一条，接收原因取先出现的那种；
 * - 渠道照 11.4（contracts 的 inApp、dingtalk）；只发钉钉的，没有钉钉账号的人什么也收不到；
 * - 收得到不等于打得开：接收人没有系统角色、或店铺范围不含对象的店铺时，他的钉钉卡片不带「打开」（铃铛里那条照常显示、不是链接，
 *   按读取时的范围判断，core 的 listNotifications）。打开对象照常按权限，不因为收到通知而放宽。
 * 返回发给了谁（成员 ID 与接收原因，按取人的先后）；历史回放里都不发，返回空列表。
 */
export async function notifyByRule(
  tx: Tx,
  type: NotificationType,
  scope: NotifyScope,
  payload: NotifyPayload,
): Promise<NotificationDelivered[]> {
  const definition = notificationTypeDefinitions[type];
  const storeId = scope.storeId ?? null;
  if (definition.storeScoped && !storeId) {
    throw new Error(`通知 ${type} 按店铺发，必须给出关联对象所属的店铺`);
  }
  if (tx.replay) return [];
  let settings: TeamSettings | null = null;
  const team = async () => (settings ??= await teamSettings(tx.db));

  const inStore = (row: Candidate) => !storeId || isStoreInScope(memberStoreScope(row), storeId);

  /** 一种接收人取到的在职成员（已按店铺范围过滤）；取不到时按 fallback 改发 */
  async function pick(recipient: NotificationRecipient): Promise<NotificationRecipientRef[]> {
    const reason = reasonOf(recipient);
    let rows: Candidate[];
    if (recipient.kind === 'role') {
      rows = await activeWithRole(tx, recipient.role);
    } else {
      const ids = await idsOf(recipient.kind);
      rows = ids.length === 0 ? [] : await activeByIds(tx, ids);
    }
    const exempt = SCOPE_EXEMPT_REASONS.includes(reason);
    const picked = rows.filter((row) => exempt || !definition.storeScoped || inStore(row));
    if (picked.length === 0 && recipient.kind !== 'role' && recipient.fallback) {
      return pick(recipient.fallback);
    }
    return picked.map((row) => ({
      memberId: row.id,
      reason,
      dingtalkUserId: row.dingtalkUserId,
      opensObject: row.roles.length > 0 && inStore(row),
    }));
  }

  async function idsOf(kind: Exclude<NotificationRecipientKind, 'role'>): Promise<string[]> {
    switch (kind) {
      case 'backup_approver': {
        const id = (await team()).backupApproverId;
        return id ? [id] : [];
      }
      case 'sales_contact': {
        const id = (await team()).salesContactId;
        return id ? [id] : [];
      }
      case 'safety_designee':
        return [...(await team()).safetyMemberIds];
      default:
        return [...(scope.people?.[kind] ?? [])];
    }
  }

  // 安全事故的角色在 P20「安全事故通知」可改（默认客服主管、售后负责人，同 11.4），按 P20 的取
  const rule: readonly NotificationRecipient[] =
    type === 'safety_incident'
      ? [
          ...(await team()).safetyRoles.map((role): NotificationRecipient => ({
            kind: 'role',
            role,
          })),
          ...definition.recipients.filter((recipient) => recipient.kind !== 'role'),
        ]
      : definition.recipients;
  const recipients: NotificationRecipientRef[] = [];
  for (const recipient of rule) recipients.push(...(await pick(recipient)));

  const openUrl =
    payload.openUrl !== undefined
      ? payload.openUrl
      : definition.inApp
        ? notificationOpenPath(type, payload.object)
        : null;
  return sendNotification(tx, {
    type,
    recipients,
    channels: { inApp: definition.inApp, dingtalk: definition.dingtalk },
    payload: {
      title: payload.title,
      body: payload.body,
      object: payload.object,
      storeId,
      openUrl,
    },
  });
}

/** 有这个角色的在职成员（按成员 ID 排，结果稳定） */
function activeWithRole(tx: Tx, role: Role): Promise<Candidate[]> {
  return tx.db
    .select(candidateColumns)
    .from(member)
    .where(and(eq(member.status, 'active'), arrayOverlaps(member.roles, [role])))
    .orderBy(asc(member.id));
}

/** 这些成员里在职的（按给出的先后） */
async function activeByIds(tx: Tx, ids: readonly string[]): Promise<Candidate[]> {
  const rows = await tx.db
    .select(candidateColumns)
    .from(member)
    .where(and(eq(member.status, 'active'), inArray(member.id, [...ids])));
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids.flatMap((id) => byId.get(id) ?? []);
}

const listRoute = createRoute({
  method: 'get',
  path: '/api/notifications',
  summary:
    '铃铛面板（G10）：当前成员的通知，新的在前（最多 50 条；view=unread 只列未读），另带未读总数；店铺范围外的不列（R-ST-06）',
  request: { query: notificationQuerySchema },
  responses: {
    200: json(notificationListSchema, '通知与未读数'),
    400: json(apiErrorSchema, '页签不对'),
    401: unauthenticated,
  },
});

const unreadRoute = createRoute({
  method: 'get',
  path: '/api/notifications/unread-count',
  summary: '铃铛的未读数（前端轮询，带后台请求头，不续期会话）',
  responses: {
    200: json(notificationUnreadSchema, '未读数'),
    401: unauthenticated,
  },
});

const readRoute = createRoute({
  method: 'post',
  path: '/api/notifications/{id}/read',
  summary: '点一条：标为已读（已读的保持不变）',
  request: { params: z.object({ id: z.uuid() }) },
  responses: {
    204: { description: '已标为已读' },
    400: json(apiErrorSchema, 'ID 格式不对'),
    401: unauthenticated,
    404: json(apiErrorSchema, '没有这条通知（或不是你的）'),
  },
});

const readAllRoute = createRoute({
  method: 'post',
  path: '/api/notifications/read-all',
  summary: '全部已读：当前成员的未读全部标为已读',
  responses: {
    204: { description: '已全部标为已读' },
    401: unauthenticated,
  },
});

/** 看通知的人：当前成员与他当前的店铺范围 */
function viewerOf(access: Access): NotificationViewer {
  return { memberId: access.member.id, stores: access.stores };
}

/** 铃铛面板的接口（G10）：只针对当前成员自己的通知 */
export function createNotificationRoutes(deps: { runtime: Runtime; appEnv: AppEnv }) {
  const { runtime, appEnv } = deps;
  const routes = new OpenAPIHono<{ Variables: AccessVariables }>();
  routes.use('/api/notifications', requireSession(runtime, appEnv));
  routes.use('/api/notifications/*', requireSession(runtime, appEnv));

  routes.openapi(listRoute, async (c) => {
    const { view } = c.req.valid('query');
    const list = await listNotifications(runtime.db, viewerOf(c.get('access')), view);
    return c.json({ ...list, now: runtime.clock.now().toISOString() }, 200);
  });

  routes.openapi(unreadRoute, async (c) => {
    const unread = await countUnreadNotifications(runtime.db, viewerOf(c.get('access')));
    return c.json({ unread }, 200);
  });

  routes.openapi(readRoute, async (c) => {
    const { id } = c.req.valid('param');
    const viewer = viewerOf(c.get('access'));
    const found = await transaction(runtime, (tx) => markNotificationRead(tx, viewer, id));
    if (!found) return c.json({ error: 'not_found', message: '没有这条通知' }, 404);
    return c.body(null, 204);
  });

  routes.openapi(readAllRoute, async (c) => {
    const viewer = viewerOf(c.get('access'));
    await transaction(runtime, (tx) => markAllNotificationsRead(tx, viewer));
    return c.body(null, 204);
  });

  return routes;
}
