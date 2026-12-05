import {
  BACKGROUND_REQUEST_HEADER,
  can,
  canViewFinance,
  homeFor,
  navFor,
  PORTAL_GROUPS,
  portalCan,
  portalEligible,
  portalGroupOfOrigin,
  sessionOriginLabels,
  type AuditObjectType,
  type Capability,
  type CurrentMember,
  type Density,
  type PortalGroup,
  type Role,
  type SessionOrigin,
} from '@forcome/contracts';
import type { Context, MiddlewareHandler } from 'hono';
import {
  AccessDeniedError,
  memberStoreScope,
  SYSTEM_STORE_SCOPE,
  recordAudit,
  storeScopeValue,
  storesOutsideScope,
  transaction,
  type Actor,
  type AppEnv,
  type Runtime,
  type StoreScope,
} from '../core';
import { loginDenial } from './login';
import {
  clearSessionCookieOf,
  clientIp,
  closeSession,
  lookupSession,
  presentedSession,
  renewSession,
  setSessionCookieOf,
  type MemberRow,
  type SessionCookieKind,
} from './session';

/** 当前成员（会话所属；角色、店铺范围与偏好都是这次请求时从成员表读出的） */
export interface SessionMember {
  readonly id: string;
  readonly name: string;
  readonly dept: string;
  readonly roles: readonly Role[];
  readonly density: Density;
}

/** 越权访问的目标（E-24 审计记的对象） */
export interface StoreAccessTarget {
  /** 这次要访问的数据所属的店铺 */
  readonly storeIds: readonly string[];
  readonly objectType: AuditObjectType;
  readonly objectId: string;
  /**
   * 对象编号或名称（P27「对象」列，对象编号搜索也按它）。要查库才知道的名字（如店铺名）给一个取名函数，只在越权时才调用，
   * 放行时不多查一次
   */
  readonly objectLabel?: string | null | (() => Promise<string | null>);
}

/** 成员表的一行在访问控制里用到的部分：当前成员与店铺范围 */
export interface MemberAccess {
  readonly member: SessionMember;
  /** 店铺数据范围：仓储查询的必需参数（core 的 StoreScope） */
  readonly stores: StoreScope;
}

/**
 * 请求的访问上下文（ADR 0010）：受保护的接口经 requireSession 拿到它（c.get('access')），
 * 用它判断能力、取店铺范围交给仓储查询、决定是否返回财务字段、记审计的操作人。
 */
export interface Access extends MemberAccess {
  readonly sessionId: string;
  /** 会话的来源（内网、工厂工作台、手机审批）：公网会话的能力只有这一组的（合并期规格 3.3） */
  readonly origin: SessionOrigin;
  /** 能否看到成本、承担比例与结算金额（contracts 的 canViewFinance）；输出时交给 stripFinanceFields / maskFinanceFields */
  readonly financeVisible: boolean;
  /** 审计的操作人（成员、角色快照、来源 IP） */
  readonly actor: Actor;
  /**
   * 是否有这项能力（PRD 10.1，多角色取并集；「○」的归属由业务模块再校验）。
   * finance.view 与 financeVisible 一致（只认完整权限，见 contracts 的 canViewFinance）。
   */
  can(capability: Capability): boolean;
  /**
   * 列表的店铺筛选等：要访问这些店铺的数据，都在店铺范围内则通过；否则记一条审计「越权访问被拒」（E-24），
   * 再抛 AccessDeniedError（接口返回 403）。审计单独提交，不随业务事务回滚。
   */
  requireStores(target: StoreAccessTarget): Promise<void>;
  /**
   * 详情接口：按编号或 ID 取出对象（load 拿到的是不受限的范围，只为判断归属），对象的店铺不在范围内时
   * 同 requireStores 记审计并 403；对象不存在返回 null。处理器不直接用 SYSTEM_STORE_SCOPE。
   * 店铺为空的对象（未归属店铺的来信）给出空的店铺列表就会放行，谁能看由调用方另做判断（PRD I17 只给客服主管）。
   */
  findOwned<T>(
    load: (scope: StoreScope) => Promise<T | null>,
    target: (found: T) => StoreAccessTarget,
  ): Promise<T | null>;
}

/** Hono 上下文变量：requireSession 之后的处理器用 c.get('access') 取访问上下文 */
export interface AccessVariables {
  access: Access;
}

export function memberAccessOf(row: MemberRow): MemberAccess {
  return {
    member: { id: row.id, name: row.name, dept: row.dept, roles: row.roles, density: row.density },
    stores: memberStoreScope(row),
  };
}

/** 成员作为审计的操作人（ADR 0010：角色在写入时快照；来源取会话的来源，合并期规格 3.1） */
export function memberActor(
  member: SessionMember,
  ip: string | null,
  source: SessionOrigin,
): Actor {
  return {
    kind: 'member',
    memberId: member.id,
    name: member.name,
    roles: member.roles,
    ip,
    source,
  };
}

/**
 * 会话里能用的能力：内网会话是角色的全部能力（finance.view 只认完整权限，同 canViewFinance）；公网会话只有这一组放进会话的能力
 * （contracts 的 portalCan：工厂工作台只有 factory.portal，手机审批只有审批与财务字段），同一成员在内网的其他能力不带进来
 */
function sessionCan(
  origin: SessionOrigin,
  roles: readonly Role[],
  capability: Capability,
): boolean {
  if (origin !== 'intranet') return portalCan(origin, roles, capability);
  return capability === 'finance.view' ? canViewFinance(roles) : can(roles, capability);
}

function buildAccess(
  runtime: Runtime,
  c: Context,
  sessionId: string,
  origin: SessionOrigin,
  row: MemberRow,
): Access {
  const { member, stores } = memberAccessOf(row);
  const actor = memberActor(member, clientIp(c), origin);
  const allowed = (capability: Capability) => sessionCan(origin, member.roles, capability);
  return {
    sessionId,
    origin,
    member,
    stores,
    financeVisible: allowed('finance.view'),
    actor,
    can: allowed,
    requireStores,
    async findOwned(load, target) {
      const found = await load(SYSTEM_STORE_SCOPE);
      if (found === null) return null;
      await requireStores(target(found));
      return found;
    },
  };

  async function requireStores(target: StoreAccessTarget): Promise<void> {
    const outside = storesOutsideScope(stores, target.storeIds);
    if (outside.length === 0) return;
    const objectLabel =
      typeof target.objectLabel === 'function'
        ? await target.objectLabel()
        : (target.objectLabel ?? null);
    await transaction(runtime, (tx) =>
      recordAudit(tx, actor, {
        action: 'access.denied',
        objectType: target.objectType,
        objectId: target.objectId,
        objectLabel,
        storeId: outside[0],
        after: {
          reason: 'store_scope',
          storeIds: outside,
          method: c.req.method,
          path: c.req.path,
        },
      }),
    );
    throw new AccessDeniedError('这条数据不在你的店铺范围内');
  }
}

/** 会话过期的说明（G12「7 天未操作，已退出登录」；公网会话 24 小时，前端静默重新免登，不显示） */
function sessionExpiredMessage(origin: SessionOrigin): string {
  return origin === 'intranet' ? '7 天未操作，已退出登录' : '24 小时未操作，已退出登录';
}

/**
 * 会话的来源与接口不符（合并期规格 3.3，E-24）：记一条审计「越权访问被拒」（原因「会话来源与接口不符」，对象是这个会话），
 * 再抛 AccessDeniedError（接口返回 403）。审计单独提交；会话不作废、Cookie 不清——拿错会话来调不等于会话失效
 */
async function denySessionOrigin(
  runtime: Runtime,
  c: Context,
  found: { readonly sessionId: string; readonly origin: SessionOrigin; readonly member: MemberRow },
): Promise<never> {
  const { member } = memberAccessOf(found.member);
  await transaction(runtime, (tx) =>
    recordAudit(tx, memberActor(member, clientIp(c), found.origin), {
      action: 'access.denied',
      objectType: 'login',
      objectId: found.sessionId,
      objectLabel: `${sessionOriginLabels[found.origin]}会话`,
      after: {
        reason: 'session_origin',
        origin: found.origin,
        method: c.req.method,
        path: c.req.path,
      },
    }),
  );
  throw new AccessDeniedError('当前的会话不能调这个接口');
}

/**
 * 认出这次请求的会话（requireSession 与 requirePortalSession 共用）：
 * 1. 按 cookies 的顺序取会话 Cookie（先认本组的，另一种也读——只为认出拿错了会话来调的请求）；没有为 401；
 * 2. 过期（内网 7 天、公网 24 小时）为 401 session_expired，清掉这个 Cookie；找不到为 401；
 * 3. 来源不是 expected 的：记越权审计并 403（denySessionOrigin），在判断成员能不能进入之前——不能因为拿错会话来调就把会话作废；
 * 4. 成员不能再用这种会话（停用、角色改了，admits 为 false）：会话作废，清 Cookie，401；
 * 5. 续期（后台请求不算人的操作，不续期），续期了重发 Cookie。
 * 返回访问上下文，或已经写好的 401 响应
 */
async function authenticate(
  runtime: Runtime,
  appEnv: AppEnv,
  c: Context,
  options: {
    readonly cookies: readonly SessionCookieKind[];
    readonly expected: (origin: SessionOrigin) => boolean;
    readonly admits: (member: MemberRow, origin: SessionOrigin) => boolean;
    readonly background?: boolean;
  },
): Promise<Access | Response> {
  const presented = presentedSession(c, options.cookies);
  if (!presented) return unauthenticated(c);
  const now = runtime.clock.now();
  const found = await lookupSession(runtime.db, presented.token, now, {
    renew: false,
    keepExpired: options.background,
  });
  if (found.status === 'expired') {
    // 过期的会话留着时 Cookie 也留着：随后的请求才能拿到 session_expired
    if (!options.background) clearSessionCookieOf(c, presented.kind, appEnv);
    return c.json({ error: 'session_expired', message: sessionExpiredMessage(found.origin) }, 401);
  }
  if (found.status === 'missing') {
    clearSessionCookieOf(c, presented.kind, appEnv);
    return unauthenticated(c);
  }
  if (!options.expected(found.origin)) await denySessionOrigin(runtime, c, found);
  if (!options.admits(found.member, found.origin)) {
    await closeSession(runtime.db, found.sessionId);
    clearSessionCookieOf(c, presented.kind, appEnv);
    return unauthenticated(c);
  }
  const renew = !options.background && c.req.header(BACKGROUND_REQUEST_HEADER) !== '1';
  if (renew && (await renewSession(runtime.db, found, now))) {
    setSessionCookieOf(c, presented.kind, presented.token, appEnv);
  }
  return buildAccess(runtime, c, found.sessionId, found.origin, found.member);
}

/**
 * 受保护的接口（主应用，内网会话）：没有有效会话返回 401。7 天无操作的会话过期（401 session_expired，G12「会话过期」）；
 * 成员已停用或不再能进入（loginDenial）时会话作废（401 unauthenticated）。公网会话（工厂工作台、手机审批）调内网的接口一律 403
 * 并记越权审计（合并期规格 3.3，E-24）。
 * 每次请求都算一次操作，会话随之续期；带 BACKGROUND_REQUEST_HEADER 的请求（轮询、实时推送触发的重新拉取）
 * 不是人的操作，照常校验但不续期，否则开着页面就永远不会过期。background 的接口（实时推送的连接：EventSource 带不了请求头）
 * 一律不续期，过期的会话也不删（返回 401，留给浏览器随后的请求拿到 session_expired）。
 */
export function requireSession(
  runtime: Runtime,
  appEnv: AppEnv,
  options: { readonly background?: boolean } = {},
): MiddlewareHandler<{ Variables: AccessVariables }> {
  return async (c, next) => {
    const access = await authenticate(runtime, appEnv, c, {
      cookies: ['intranet', 'portal'],
      expected: (origin) => origin === 'intranet',
      admits: (member) => loginDenial(member) === null,
      background: options.background,
    });
    if (access instanceof Response) return access;
    c.set('access', access);
    await next();
  };
}

/**
 * 公网会话的成员还能不能用这一组：在职、仍有这一组的能力（停用、角色改了，下一次请求即作废，同内网会话；
 * 重新免登时按新角色回 G12 或 G2）
 */
function portalAdmits(member: MemberRow, group: PortalGroup): boolean {
  return member.status === 'active' && portalEligible(member.roles, group);
}

/**
 * 公网的一组接口（/api/factory/*、/api/mobile/*，合并期规格 3.3、5.5，待办 36）：app.ts 挂在整组前缀上。
 * 只认这一组来源的会话（工厂工作台 factory_portal、手机审批 mobile_approval）；内网会话或另一组的会话来调一律 403 并记越权审计
 * （E-24），前缀下还没有的接口也先按来源把关。会话 24 小时无操作过期；成员停用或不再有这一组的能力时会话作废（401）。
 * 会话里的能力只有这一组的（contracts 的 portalCan）
 */
export function requirePortalSession(
  runtime: Runtime,
  appEnv: AppEnv,
  group: PortalGroup,
): MiddlewareHandler<{ Variables: AccessVariables }> {
  const origin = PORTAL_GROUPS[group].origin;
  return async (c, next) => {
    const access = await authenticate(runtime, appEnv, c, {
      cookies: ['portal', 'intranet'],
      expected: (found) => found === origin,
      admits: (member) => portalAdmits(member, group),
    });
    if (access instanceof Response) return access;
    c.set('access', access);
    await next();
  };
}

/**
 * 当前的公网会话（GET /api/portal/auth/session，前端打开页面时先问一次）：只认公网 Cookie 里公网来源的会话，
 * 校验与续期同 requirePortalSession；没有或不能用时为 401 的响应
 */
export async function currentPortalSession(
  runtime: Runtime,
  appEnv: AppEnv,
  c: Context,
): Promise<{ access: Access; group: PortalGroup } | Response> {
  const access = await authenticate(runtime, appEnv, c, {
    cookies: ['portal'],
    expected: () => true,
    admits: (member, origin) => {
      const group = portalGroupOfOrigin(origin);
      return group !== null && portalAdmits(member, group);
    },
  });
  if (access instanceof Response) return access;
  const group = portalGroupOfOrigin(access.origin);
  if (!group) return unauthenticated(c);
  return { access, group };
}

function unauthenticated(c: Context) {
  return c.json({ error: 'unauthenticated', message: '未登录或会话已失效，请重新登录' }, 401);
}

/**
 * 需要某项能力的接口（挂在 requireSession 之后）：给了几项时有其中任一项即可，都没有则 403（PRD 10.1；界面不会给没有能力的人入口）
 */
export function requireCapability(
  ...capabilities: [Capability, ...Capability[]]
): MiddlewareHandler<{ Variables: AccessVariables }> {
  return async (c, next) => {
    const access = c.get('access');
    if (!capabilities.some((capability) => access.can(capability))) {
      throw new AccessDeniedError('你的角色没有这项权限');
    }
    await next();
  };
}

/** /api/me 与登录接口返回的当前成员：身份、店铺范围、密度，以及按角色算出的导航与默认首页（PRD 4.1） */
export function currentMember({ member, stores }: MemberAccess): CurrentMember {
  const home = homeFor(member.roles);
  if (!home) throw new Error(`成员 ${member.id} 没有默认首页，不应能登录`);
  return {
    id: member.id,
    name: member.name,
    dept: member.dept,
    roles: [...member.roles],
    stores: storeScopeValue(stores),
    density: member.density,
    nav: navFor(member.roles),
    home,
  };
}
