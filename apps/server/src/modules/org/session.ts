import { createHash, randomBytes } from 'node:crypto';
import { getConnInfo } from '@hono/node-server/conninfo';
import {
  INTRANET_SESSION_IDLE_TIMEOUT_MS,
  PORTAL_SESSION_COOKIE,
  PORTAL_SESSION_IDLE_TIMEOUT_MS,
  sessionIdleTimeoutMs,
  type SessionOrigin,
} from '@forcome/contracts';
import { and, eq, ne } from 'drizzle-orm';
import type { Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { AppEnv, DbExecutor, Tx } from '../core';
import { member, session } from './schema';

/**
 * 会话 Cookie 名：主应用（内网）用 forcome_session；工厂工作台与手机审批（公网子域名）用 forcome_portal_session
 * （contracts 的 PORTAL_SESSION_COOKIE），各用各的 Cookie（ADR 0010；合并期规格 3.3，待办 36）
 */
export const SESSION_COOKIE = 'forcome_session';

/** 内网会话无操作多久过期（ADR 0010、G12「7 天未操作，已退出登录」）；公网会话 24 小时（口径 #9），见 sessionIdleTimeoutMs */
export const SESSION_IDLE_TIMEOUT_MS = INTRANET_SESSION_IDLE_TIMEOUT_MS;

/** 两种会话 Cookie：内网的与公网的 */
export type SessionCookieKind = 'intranet' | 'portal';

const SESSION_COOKIES: Record<
  SessionCookieKind,
  { readonly name: string; readonly maxAgeMs: number }
> = {
  intranet: { name: SESSION_COOKIE, maxAgeMs: INTRANET_SESSION_IDLE_TIMEOUT_MS },
  portal: { name: PORTAL_SESSION_COOKIE, maxAgeMs: PORTAL_SESSION_IDLE_TIMEOUT_MS },
};

/**
 * 续期的最小间隔：每次请求都算「有操作」，但距上次续期不到 1 分钟时不再写库，
 * 免得每个请求都更新会话行；过期判断因此最多早 1 分钟，可以忽略。
 */
const RENEW_INTERVAL_MS = 60 * 1000;

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/**
 * 开出一个会话，返回给浏览器的令牌（32 字节随机数，base64url）。在登录的业务事务里调用，
 * 与登录审计同时提交或回滚。来源（合并期规格 3.3）：主应用的扫码与钉钉内免登都是内网（intranet），
 * 工厂工作台与手机审批的公网入口随待办 36
 */
export async function openSession(
  tx: Tx,
  memberId: string,
  origin: SessionOrigin,
): Promise<{ id: string; token: string }> {
  const token = randomBytes(32).toString('base64url');
  const [row] = await tx.db
    .insert(session)
    .values({
      tokenHash: hashToken(token),
      memberId,
      origin,
      createdAt: tx.now,
      lastActiveAt: tx.now,
    })
    .returning({ id: session.id });
  if (!row) {
    throw new Error('会话创建失败');
  }
  return { id: row.id, token };
}

export type MemberRow = typeof member.$inferSelect;

export type SessionLookup =
  | { readonly status: 'missing' }
  | { readonly status: 'expired'; readonly origin: SessionOrigin }
  | {
      readonly status: 'active';
      readonly sessionId: string;
      /** 会话的来源：写审计时作来源 */
      readonly origin: SessionOrigin;
      /** 这次请求之前最近一次操作的时刻 */
      readonly lastActiveAt: Date;
      readonly member: MemberRow;
      /** 这次请求是否续期了（续期后要重发 Cookie，让浏览器端的有效期也往后顺延） */
      readonly renewed: boolean;
    };

/**
 * 按令牌找会话：找不到为 missing；无操作超过这种来源的时限（内网 7 天、公网 24 小时，contracts 的 sessionIdleTimeoutMs）
 * 为 expired（同时删掉这行）；否则视这次请求为一次操作并续期（renew 为 false 时不续期：后台请求不算人的操作；
 * 要先看完来源再续期的用 renewSession）。
 * 成员一并读出——角色、店铺范围与状态每次请求都以成员表为准（ADR 0010）。
 */
export async function lookupSession(
  db: DbExecutor,
  token: string,
  now: Date,
  options: {
    readonly renew: boolean;
    /**
     * 过期的会话不删（实时推送的连接用：EventSource 读不到 401 的说明，留给浏览器随后的请求删掉并拿到 session_expired，
     * 好显示 G12「7 天未操作，已退出登录」）
     */
    readonly keepExpired?: boolean;
  },
): Promise<SessionLookup> {
  const [row] = await db
    .select({ session, member })
    .from(session)
    .innerJoin(member, eq(member.id, session.memberId))
    .where(eq(session.tokenHash, hashToken(token)))
    .limit(1);
  if (!row) return { status: 'missing' };
  const idle = now.getTime() - row.session.lastActiveAt.getTime();
  if (idle >= sessionIdleTimeoutMs(row.session.origin)) {
    if (!options.keepExpired) await db.delete(session).where(eq(session.id, row.session.id));
    return { status: 'expired', origin: row.session.origin };
  }
  const renewed = options.renew && idle >= RENEW_INTERVAL_MS;
  if (renewed) {
    await db.update(session).set({ lastActiveAt: now }).where(eq(session.id, row.session.id));
  }
  return {
    status: 'active',
    sessionId: row.session.id,
    origin: row.session.origin,
    lastActiveAt: row.session.lastActiveAt,
    member: row.member,
    renewed,
  };
}

/**
 * 续期（lookupSession 以 renew: false 找到、核对过来源与成员之后）：距上次续期不到 1 分钟不写库。返回是否续期了
 * （续期了要重发 Cookie）
 */
export async function renewSession(
  db: DbExecutor,
  found: { readonly sessionId: string; readonly lastActiveAt: Date },
  now: Date,
): Promise<boolean> {
  if (now.getTime() - found.lastActiveAt.getTime() < RENEW_INTERVAL_MS) return false;
  await db.update(session).set({ lastActiveAt: now }).where(eq(session.id, found.sessionId));
  return true;
}

/** 结束会话（退出登录、成员不能再进入时） */
export async function closeSession(db: DbExecutor, sessionId: string): Promise<void> {
  await db.delete(session).where(eq(session.id, sessionId));
}

/**
 * 结束某位成员的全部会话（钉钉离职停用时立即失效，AC-ST-05）。即使不删，停用的成员下一次请求也会被 requireSession 拒绝；
 * 删掉是为了不留可用的令牌。返回删了几个
 */
export async function closeMemberSessions(db: DbExecutor, memberId: string): Promise<number> {
  const removed = await db
    .delete(session)
    .where(eq(session.memberId, memberId))
    .returning({ id: session.id });
  return removed.length;
}

/**
 * 结束这个浏览器原有的公网会话（重新免登、换组时：一个浏览器只留一个公网会话）。只删公网来源的会话：
 * 公网 Cookie 里放着内网会话的令牌时不动它
 */
export async function closePortalSessionByToken(db: DbExecutor, token: string): Promise<void> {
  await db
    .delete(session)
    .where(and(eq(session.tokenHash, hashToken(token)), ne(session.origin, 'intranet')));
}

export function sessionToken(c: Context): string | undefined {
  return getCookie(c, SESSION_COOKIE);
}

/** 公网会话的令牌（forcome_portal_session） */
export function portalSessionToken(c: Context): string | undefined {
  return getCookie(c, PORTAL_SESSION_COOKIE);
}

/**
 * 请求带来的会话：按给出的顺序取第一个有的 Cookie。接口先认自己那一种；另一种也读，是为了认出拿错了会话来调的请求
 * （公网会话调内网的接口、内网会话调公网的接口）并记越权审计（E-24），不是让它通过
 */
export function presentedSession(
  c: Context,
  order: readonly SessionCookieKind[],
): { readonly kind: SessionCookieKind; readonly token: string } | null {
  for (const kind of order) {
    const token = getCookie(c, SESSION_COOKIES[kind].name);
    if (token) return { kind, token };
  }
  return null;
}

/**
 * Cookie 是否带 Secure：生产与开发测试环境走 HTTPS（待办 03）带；本机开发与自动化测试是 http，不带。
 * 会话 Cookie 与扫码登录的 state Cookie 共用
 */
export function secureCookies(appEnv: AppEnv): boolean {
  return appEnv === 'production' || appEnv === 'staging';
}

/**
 * 会话 Cookie：httpOnly、SameSite=Lax、整站有效，有效期与服务端一致（7 天，续期时随之顺延）——
 * 关掉浏览器不会退出登录，7 天无操作才需要重新登录。生产与开发测试环境走 HTTPS（待办 03），Cookie 带 Secure；
 * 本机开发与自动化测试是 http，不带 Secure。
 */
export function setSessionCookie(c: Context, token: string, appEnv: AppEnv): void {
  setSessionCookieOf(c, 'intranet', token, appEnv);
}

export function clearSessionCookie(c: Context, appEnv: AppEnv): void {
  clearSessionCookieOf(c, 'intranet', appEnv);
}

/**
 * 公网会话 Cookie（合并期规格 3.3、5.5，待办 36）：与内网的同样 httpOnly、SameSite=Lax、整站，生产与开发测试环境带 Secure；
 * 不带 Domain，只发在公网子域名（发它的主机）；有效期 24 小时，续期时随之顺延
 */
export function setPortalSessionCookie(c: Context, token: string, appEnv: AppEnv): void {
  setSessionCookieOf(c, 'portal', token, appEnv);
}

export function clearPortalSessionCookie(c: Context, appEnv: AppEnv): void {
  clearSessionCookieOf(c, 'portal', appEnv);
}

export function setSessionCookieOf(
  c: Context,
  kind: SessionCookieKind,
  token: string,
  appEnv: AppEnv,
): void {
  setCookie(c, SESSION_COOKIES[kind].name, token, {
    httpOnly: true,
    sameSite: 'Lax',
    path: '/',
    secure: secureCookies(appEnv),
    maxAge: SESSION_COOKIES[kind].maxAgeMs / 1000,
  });
}

export function clearSessionCookieOf(c: Context, kind: SessionCookieKind, appEnv: AppEnv): void {
  deleteCookie(c, SESSION_COOKIES[kind].name, {
    path: '/',
    secure: secureCookies(appEnv),
  });
}

/**
 * 请求的来源 IP（审计用）。生产与开发测试环境里 api 只在 caddy 之后可达，caddy 用真实客户端地址
 * 改写 X-Forwarded-For（不信任客户端自带的值），所以取它的第一段；直连（本机开发）时取连接的对端地址。
 */
export function clientIp(c: Context): string | null {
  const forwarded = c.req.header('x-forwarded-for')?.split(',')[0]?.trim();
  if (forwarded) return forwarded;
  try {
    return getConnInfo(c).remote.address ?? null;
  } catch {
    // 测试进程内的请求没有网络连接
    return null;
  }
}
