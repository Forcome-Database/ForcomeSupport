import { z } from 'zod';
import { contactAdmins, type SessionOrigin } from './auth';
import { can, rolesWith, type Capability } from './capabilities';
import { canViewFinance } from './finance';
import { roleNames, roles, roleSchema, type Role } from './roles';

/*
 * 公网入口（合并期规格 3.3、5.5，口径 #8、#9；ADR 0003、0007、0010 第 26 片落地修订）：生产厂对接人与手机审批人从公网子域名进入，
 * 钉钉内免登建立公网会话（Cookie forcome_portal_session），会话的来源（org.session.origin）决定只能调哪一组接口。
 * - 工厂工作台：前端路由组 /factory/*，接口 /api/factory/*，会话来源 factory_portal；
 * - 手机审批：前端路由组 /approve/*，接口 /api/mobile/*，会话来源 mobile_approval；
 * - 免登接口 /api/portal/auth/* 不要会话，两组共用。
 * 内网会话调这两组接口、公网会话调别组或内网的接口，一律 403 并记越权审计。
 */

/** 公网的两组 */
export const portalGroups = ['factory', 'approve'] as const;
export const portalGroupSchema = z.enum(portalGroups);
export type PortalGroup = z.infer<typeof portalGroupSchema>;

/** 公网会话的来源（org.session.origin 的两种公网取值） */
export const portalOrigins = ['factory_portal', 'mobile_approval'] as const;
export const portalOriginSchema = z.enum(portalOrigins);
export type PortalOrigin = z.infer<typeof portalOriginSchema>;

export interface PortalGroupDefinition {
  /** 这一组的会话来源 */
  readonly origin: PortalOrigin;
  /** 叫法（G2「「手机审批」只对……开放」、审计说明） */
  readonly label: string;
  /** 前端路由组（portal.html 构建入口里），也是这一组的首页 */
  readonly path: string;
  /** 这一组的接口前缀（不带末尾的斜杠） */
  readonly apiPrefix: string;
  /** 能进这一组的能力（有其中任一项即可，PRD 10.1）：G2 写的「能用的角色」也从它算 */
  readonly entry: readonly [Capability, ...Capability[]];
  /**
   * 这一组的会话里能用的能力：同一成员在内网的其他能力不带进来（ADR 0003 修订 2026-12-04）。
   * 手机审批另有 finance.view：单张审批单要写金额与「责任 · 比例」（AM2），只对有完整财务权限的审批人显示
   */
  readonly capabilities: readonly Capability[];
}

export const PORTAL_GROUPS: Record<PortalGroup, PortalGroupDefinition> = {
  factory: {
    origin: 'factory_portal',
    label: '工厂工作台',
    path: '/factory',
    apiPrefix: '/api/factory',
    entry: ['factory.portal'],
    capabilities: ['factory.portal'],
  },
  approve: {
    origin: 'mobile_approval',
    label: '手机审批',
    path: '/approve',
    apiPrefix: '/api/mobile',
    entry: ['approval.approve_filing', 'approval.approve_actions'],
    capabilities: ['approval.approve_filing', 'approval.approve_actions', 'finance.view'],
  },
};

/** 免登接口的前缀（不要会话，caddy 对公网放行） */
export const PORTAL_AUTH_PREFIX = '/api/portal/auth';

/** 公网会话的 Cookie：只发在公网子域名（不带 Domain，只认发它的主机）、HttpOnly、Secure、SameSite=Lax */
export const PORTAL_SESSION_COOKIE = 'forcome_portal_session';

/** 公网会话无操作多久过期：24 小时（口径 #9）；内网会话沿用第一期的 7 天 */
export const PORTAL_SESSION_IDLE_TIMEOUT_MS = 24 * 60 * 60 * 1000;
export const INTRANET_SESSION_IDLE_TIMEOUT_MS = 7 * 24 * 60 * 60 * 1000;

export function sessionIdleTimeoutMs(origin: SessionOrigin): number {
  return origin === 'intranet' ? INTRANET_SESSION_IDLE_TIMEOUT_MS : PORTAL_SESSION_IDLE_TIMEOUT_MS;
}

export function portalGroupOfOrigin(origin: SessionOrigin): PortalGroup | null {
  return portalGroups.find((group) => PORTAL_GROUPS[group].origin === origin) ?? null;
}

/** 路径（可带查询串）是不是在某个前缀下：前缀本身或「前缀/…」，不认「前缀x」 */
function under(path: string, prefix: string): boolean {
  const pathname = path.split(/[?#]/, 1)[0] ?? '';
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/** 前端路径属于哪一组（/factory/*、/approve/*）；根路径与其他为 null（按角色落组） */
export function portalGroupOfPath(path: string): PortalGroup | null {
  return portalGroups.find((group) => under(path, PORTAL_GROUPS[group].path)) ?? null;
}

/** 接口路径属于哪一组（/api/factory/*、/api/mobile/*）；其余为 null（内网的接口，或免登接口） */
export function apiGroupOfPath(path: string): PortalGroup | null {
  return portalGroups.find((group) => under(path, PORTAL_GROUPS[group].apiPrefix)) ?? null;
}

/** 这些角色能不能进这一组 */
export function portalEligible(memberRoles: readonly Role[], group: PortalGroup): boolean {
  return PORTAL_GROUPS[group].entry.some((capability) => can(memberRoles, capability));
}

/** 能进这一组（或给 null 时任一组）的角色，按 PRD 10.1 的角色顺序（G2 写「只对……开放」） */
export function portalRolesFor(group: PortalGroup | null): Role[] {
  const capabilities = (group ? [group] : portalGroups).flatMap((g) => PORTAL_GROUPS[g].entry);
  const allowed = new Set(capabilities.flatMap((capability) => rolesWith(capability)));
  return roles.filter((role) => allowed.has(role));
}

/**
 * 免登后进哪一组（合并期规格 3.3、ADR 0007 第四批修订）：目标在某一组时只看能不能进那一组；目标是根路径（或别的）时，
 * 有工厂工作台的能力进工厂工作台，否则有审批权限进手机审批。都不能时为 null（停用、没有角色另按 G12，其余出 G2）
 */
export function portalGroupFor(memberRoles: readonly Role[], target: string): PortalGroup | null {
  const targeted = portalGroupOfPath(target);
  if (targeted) return portalEligible(memberRoles, targeted) ? targeted : null;
  return portalGroups.find((group) => portalEligible(memberRoles, group)) ?? null;
}

/** 进组后的落点：目标就在这一组时照原样（通知链接的深链），否则这一组的首页 */
export function portalLanding(group: PortalGroup, target: string): string {
  return portalGroupOfPath(target) === group ? target : PORTAL_GROUPS[group].path;
}

/**
 * 有角色但进不了（G2 的公网部分，协调者 2026-12-05）：照 G2 的写法「「手机审批」只对客服主管、售后负责人开放。你当前的角色是坐席，
 * 如需开通请联系管理员刘洋。」；能用的角色从能力矩阵算。目标是根路径时两组都写上
 */
export function portalForbiddenMessage(
  group: PortalGroup | null,
  memberRoles: readonly Role[],
  adminNames: readonly string[],
): string {
  const labels = (group ? [group] : portalGroups)
    .map((g) => `「${PORTAL_GROUPS[g].label}」`)
    .join('');
  return (
    `${labels}只对${roleNames(portalRolesFor(group))}开放。` +
    `你当前的角色是${roleNames(memberRoles)}，如需开通请${contactAdmins(adminNames)}。`
  );
}

/** 公网会话里能不能用这项能力：只看这一组放进会话的能力（财务字段只认完整权限，同 canViewFinance） */
export function portalCan(
  origin: PortalOrigin,
  memberRoles: readonly Role[],
  capability: Capability,
): boolean {
  const group = PORTAL_GROUPS[origin === 'factory_portal' ? 'factory' : 'approve'];
  if (!group.capabilities.includes(capability)) return false;
  return capability === 'finance.view' ? canViewFinance(memberRoles) : can(memberRoles, capability);
}

// ---------------------------------------------------------------- 免登接口（/api/portal/auth/*）

/**
 * 站内路径：以单个「/」开头（不收「//」与「/\」开头的，免得被当成别的站点），最长 2048。
 * 是通知链接要打开的页面（location.pathname + search），免登后照它进组
 */
const portalTargetSchema = z
  .string()
  .max(2048)
  .regex(/^\/(?![/\\])/, '目标必须是站内路径');

/** 免登码换公网会话（POST /api/portal/auth/dingtalk）：免登码与要打开的页面 */
export const portalLoginRequestSchema = z.object({
  code: z.string().min(1),
  target: portalTargetSchema,
});
export type PortalLoginRequest = z.infer<typeof portalLoginRequestSchema>;

/** 当前的公网会话（GET /api/portal/auth/session）：来源、组与成员（姓名、部门、角色） */
export const portalSessionSchema = z.object({
  origin: portalOriginSchema,
  group: portalGroupSchema,
  member: z.object({
    id: z.uuid(),
    name: z.string(),
    dept: z.string(),
    roles: z.array(roleSchema),
  }),
});
export type PortalSession = z.infer<typeof portalSessionSchema>;

/** 免登成功：会话之外另给落点（前端进组后去的地址） */
export const portalLoginResponseSchema = portalSessionSchema.extend({ landing: z.string() });
export type PortalLoginResponse = z.infer<typeof portalLoginResponseSchema>;
