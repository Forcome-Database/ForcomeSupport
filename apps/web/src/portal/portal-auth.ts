import {
  portalGroupOfPath,
  portalLanding,
  type DingtalkInAppParams,
  type LoginDenialReason,
  type PortalLoginRequest,
  type PortalLoginResponse,
  type PortalSession,
} from '@forcome/contracts';
import { ApiRequestError, LoginDeniedError, LoginFailedError } from '@/lib/http';

/*
 * 公网入口打开时怎么进（待办 36；合并期规格 3.3，口径 #8、#9；协调者 2026-12-05 问 1、问 2）：
 * 1. 先问有没有公网会话（GET /api/portal/auth/session）：有，且目标不属于另一组（属于这一组，或是根路径）→ 直接进；
 * 2. 否则在钉钉里免登：不在钉钉里打开 → 「请在钉钉里打开」；取免登参数（没配 CorpId 为 null → 失败卡，服务端记错误日志）→
 *    dd.requestAuthCode 取免登码 → 免登码与目标换会话（POST /api/portal/auth/dingtalk，服务端按目标与角色定组，换组时结束旧会话）；
 *    免登码失效（code_invalid）先静默重取一次再换，再失败才出失败卡；
 * 3. 停用、没有角色 → G12；有角色但不对口 → G2；其他失败（取不到免登码、连不上钉钉或服务器）→ 只此一种失败卡。
 * 页面里遇到 401（会话过期）时也走 2（静默重新免登，portal-client.ts）。
 */

/** 打开的结果：进了哪一组、落到哪里；或要出的那张卡 */
export type PortalOutcome =
  | { readonly kind: 'signed_in'; readonly session: PortalSession; readonly landing: string }
  | { readonly kind: 'not_in_dingtalk' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'denied'; readonly reason: LoginDenialReason; readonly message: string }
  | { readonly kind: 'forbidden'; readonly message: string };

/** 免登要用到的：是否在钉钉里、三个免登接口与钉钉 JSAPI（测试里换成替身） */
export interface PortalAuthDeps {
  inDingtalk(): boolean;
  /** 当前的公网会话；没有（401）为 null */
  currentSession(): Promise<PortalSession | null>;
  inAppParams(): Promise<DingtalkInAppParams>;
  requestAuthCode(params: NonNullable<DingtalkInAppParams['inApp']>): Promise<string>;
  login(request: PortalLoginRequest): Promise<PortalLoginResponse>;
}

/** 要打开的页面（交给服务端定组与落点）：地址栏的路径与查询串；portal.html 本身（开发与预览时的入口）当作根路径 */
export function portalTargetOf(pathname: string, search: string): string {
  const path = pathname === '/portal.html' ? '/' : pathname;
  return `${path}${search}`;
}

/** 打开公网入口：已有这一组的会话直接进，否则免登 */
export async function openPortal(deps: PortalAuthDeps, target: string): Promise<PortalOutcome> {
  let session: PortalSession | null;
  try {
    session = await deps.currentSession();
  } catch {
    return { kind: 'failed' };
  }
  const targeted = portalGroupOfPath(target);
  if (session && (targeted === null || targeted === session.group)) {
    return { kind: 'signed_in', session, landing: portalLanding(session.group, target) };
  }
  return signInPortal(deps, target);
}

/** 钉钉内免登换公网会话（打开时没有会话、点开另一组的链接、会话过期后静默重新免登） */
export async function signInPortal(deps: PortalAuthDeps, target: string): Promise<PortalOutcome> {
  if (!deps.inDingtalk()) return { kind: 'not_in_dingtalk' };
  try {
    const { inApp } = await deps.inAppParams();
    if (!inApp) return { kind: 'failed' };
    const exchange = async () => deps.login({ code: await deps.requestAuthCode(inApp), target });
    let signedIn: PortalLoginResponse;
    try {
      signedIn = await exchange();
    } catch (error) {
      // 免登码失效（过期、用过）：静默重新取一次再换
      if (!(error instanceof LoginFailedError && error.reason === 'code_invalid')) throw error;
      signedIn = await exchange();
    }
    const { landing, ...session } = signedIn;
    return { kind: 'signed_in', session, landing };
  } catch (error) {
    if (error instanceof LoginDeniedError) {
      return { kind: 'denied', reason: error.reason, message: error.message };
    }
    if (error instanceof ApiRequestError && error.status === 403 && error.code === 'forbidden') {
      return { kind: 'forbidden', message: error.message };
    }
    return { kind: 'failed' };
  }
}
