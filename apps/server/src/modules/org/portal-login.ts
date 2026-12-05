import {
  apiErrorSchema,
  dingtalkInAppParamsSchema,
  loginDeniedSchema,
  loginFailedSchema,
  loginMethodLabels,
  PORTAL_AUTH_PREFIX,
  PORTAL_GROUPS,
  portalGroupFor,
  portalGroupOfPath,
  portalForbiddenMessage,
  portalLanding,
  portalLoginRequestSchema,
  portalLoginResponseSchema,
  portalSessionSchema,
  type PortalGroup,
  type PortalSession,
  type Role,
} from '@forcome/contracts';
import { createRoute, OpenAPIHono } from '@hono/zod-openapi';
import { eq } from 'drizzle-orm';
import type { Context } from 'hono';
import { recordAudit, transaction, type AppEnv, type Logger, type Runtime } from '../core';
import { dingtalkClient, type IntegrationClients } from '../integration';
import { currentPortalSession, memberAccessOf, memberActor } from './access';
import { dingtalkMemberResolver } from './dingtalk-identify';
import { listAdmins } from './members';
import { json, unauthenticated } from './openapi';
import { member } from './schema';
import {
  clientIp,
  closePortalSessionByToken,
  openSession,
  portalSessionToken,
  setPortalSessionCookie,
  type MemberRow,
} from './session';
import { loginDeniedBody, loginFailedBody } from './sign-in';

/*
 * 公网入口的钉钉内免登（合并期规格 3.3、5.5，口径 #8、#9；ADR 0003、0007、0010 第 26 片落地修订；待办 36）：
 * 生产厂对接人与手机审批人从钉钉通知卡片或钉钉工作台打开公网子域名的 /factory/*、/approve/*，前端
 * 1. GET /api/portal/auth/session 问有没有公网会话（有且是这一组的直接用）；
 * 2. 没有时 GET /api/portal/auth/dingtalk 取 corpId 与 clientId，dd.requestAuthCode 取免登码；
 * 3. POST /api/portal/auth/dingtalk（免登码与要打开的页面）：钉钉认出是谁（同主应用的免登，dingtalkMemberResolver）→
 *    停用、没有角色回 G12（同主应用）→ 按目标与角色定组（contracts 的 portalGroupFor），有角色但不对口回 G2「没有访问权限」
 *    （协调者 2026-12-05）→ 结束这个浏览器原有的公网会话，开这一组的会话（origin = factory_portal / mobile_approval），
 *    审计「登录（钉钉内免登）」，发公网会话 Cookie（forcome_portal_session，24 小时）。
 * 这组接口不要会话，caddy 对公网放行；业务接口在 /api/factory/*、/api/mobile/*，由 requirePortalSession 按来源把关。
 */

const paramsRoute = createRoute({
  method: 'get',
  path: `${PORTAL_AUTH_PREFIX}/dingtalk`,
  summary:
    '公网入口钉钉内免登的参数：dd.requestAuthCode 要的 corpId 与 clientId（同主应用）；没配 CorpId 为 null（前端出「登录失败」卡）',
  responses: { 200: json(dingtalkInAppParamsSchema, '免登参数') },
});

const loginRoute = createRoute({
  method: 'post',
  path: `${PORTAL_AUTH_PREFIX}/dingtalk`,
  summary:
    '公网入口钉钉内免登换会话：按要打开的页面与角色进工厂工作台或手机审批，审计「登录（钉钉内免登）」',
  request: {
    body: {
      content: { 'application/json': { schema: portalLoginRequestSchema } },
      required: true,
    },
  },
  responses: {
    200: json(portalLoginResponseSchema, '已登录，公网会话 Cookie 在响应头里'),
    400: json(loginFailedSchema, '免登码无效、过期或已使用（请求参数不对也是 400）'),
    403: {
      description:
        '被拒：停用、没有角色回 G12（login_denied）；有角色但不对口回 G2「没有访问权限」（forbidden）',
      content: { 'application/json': { schema: loginDeniedSchema.or(apiErrorSchema) } },
    },
    502: json(loginFailedSchema, '连不上钉钉'),
  },
});

const sessionRoute = createRoute({
  method: 'get',
  path: `${PORTAL_AUTH_PREFIX}/session`,
  summary: '当前的公网会话：来源、组与成员（只认公网会话 Cookie）；算一次操作，会话续期',
  responses: {
    200: json(portalSessionSchema, '有公网会话'),
    401: unauthenticated,
  },
});

function portalSessionOf(
  row: {
    readonly id: string;
    readonly name: string;
    readonly dept: string;
    readonly roles: readonly Role[];
  },
  group: PortalGroup,
): PortalSession {
  return {
    origin: PORTAL_GROUPS[group].origin,
    group,
    member: { id: row.id, name: row.name, dept: row.dept, roles: [...row.roles] },
  };
}

export function createPortalLoginRoutes(deps: {
  runtime: Runtime;
  appEnv: AppEnv;
  clients: IntegrationClients;
  logger: Logger;
}) {
  const { runtime, appEnv, clients, logger } = deps;
  const routes = new OpenAPIHono();
  const resolveMember = dingtalkMemberResolver({ runtime, clients, logger });

  routes.openapi(paramsRoute, (c) => {
    const inApp = clients.global(dingtalkClient).inAppLogin;
    // 没配 CorpId 不是用户的问题：前端出「登录失败」卡，这里记错误日志（协调者 2026-12-05）
    if (!inApp) logger.error('公网入口：没配 DINGTALK_CORP_ID，钉钉内免登用不了');
    return c.json({ inApp }, 200);
  });

  routes.openapi(loginRoute, async (c) => {
    const { code, target } = c.req.valid('json');
    const resolved = await resolveMember(
      (dingtalk) => dingtalk.identifyByInAppCode(code),
      'dingtalk_inapp',
    );
    if (resolved.kind === 'failed') {
      return c.json(
        loginFailedBody(resolved.reason),
        resolved.reason === 'code_invalid' ? 400 : 502,
      );
    }
    const found = resolved.member;
    // G12：钉钉认得、成员表里没有，或没有分配角色；停用（同主应用）
    if (!found) return c.json(await loginDeniedBody(runtime.db, 'no_role'), 403);
    if (found.status === 'disabled') {
      return c.json(await loginDeniedBody(runtime.db, 'disabled', found), 403);
    }
    if (found.roles.length === 0) {
      return c.json(await loginDeniedBody(runtime.db, 'no_role', found), 403);
    }
    const group = portalGroupFor(found.roles, target);
    if (!group) {
      // G2「没有访问权限」：有角色但不对口；不建会话、不记审计（同主应用的 G2）
      const admins = await listAdmins(runtime.db);
      return c.json(
        {
          error: 'forbidden',
          message: portalForbiddenMessage(
            portalGroupOfPath(target),
            found.roles,
            admins.map((a) => a.name),
          ),
        },
        403,
      );
    }
    return c.json(
      { ...(await signInPortal(c, found, group)), landing: portalLanding(group, target) },
      200,
    );
  });

  routes.openapi(sessionRoute, async (c) => {
    const current = await currentPortalSession(runtime, appEnv, c);
    if (current instanceof Response) return current as never;
    return c.json(portalSessionOf(current.access.member, current.group), 200);
  });

  /**
   * 换出公网会话：结束这个浏览器原有的公网会话（重新免登、换组：一个浏览器只留一个），开这一组的会话、记下最近登录（P20）、
   * 记审计「登录（钉钉内免登）」（来源是这一组），发公网会话 Cookie
   */
  async function signInPortal(c: Context, row: MemberRow, group: PortalGroup) {
    const origin = PORTAL_GROUPS[group].origin;
    const previous = portalSessionToken(c);
    const actor = memberActor(memberAccessOf(row).member, clientIp(c), origin);
    const { token } = await transaction(runtime, async (tx) => {
      if (previous) await closePortalSessionByToken(tx.db, previous);
      const opened = await openSession(tx, row.id, origin);
      // 最近登录只是记录，不动版本号（同主应用的登录）
      await tx.db.update(member).set({ lastLoginAt: tx.now }).where(eq(member.id, row.id));
      await recordAudit(tx, actor, {
        action: 'auth.login',
        objectType: 'login',
        objectId: opened.id,
        objectLabel: loginMethodLabels.dingtalk_inapp,
        after: { method: 'dingtalk_inapp', origin },
      });
      return opened;
    });
    setPortalSessionCookie(c, token, appEnv);
    return portalSessionOf(row, group);
  }

  return routes;
}
