import type { DingtalkInAppParams } from '@forcome/contracts';

/*
 * 钉钉内免登（G11「在钉钉内打开时免登」，合并期规格 3.3，待办 05）：在钉钉的内置浏览器里打开主应用（工作台、工作通知卡片的
 * 「打开」）时不出二维码，用钉钉 JSAPI 取免登码，交服务端换内网会话（POST /api/auth/dingtalk-inapp）。
 * - 认出钉钉：浏览器标识里有 DingTalk（手机端「AliApp(DingTalk/…)」、桌面端「DingTalk(…)」，官方 JSAPI 的 env.platform 同样按它判断）；
 * - 取免登码：钉钉开放平台「获取微应用免登授权码」（https://open.dingtalk.com/document/orgapp/jsapi-request-auth-code）——
 *   新版 dd.requestAuthCode({ corpId, clientId })，老版本客户端只有 dd.runtime.permission.requestAuthCode({ corpId })，两者给的 code
 *   都由服务端经 topapi/v2/user/getuserinfo 换出用户 ID；
 * - JSAPI 脚本只能从钉钉的 CDN 加载（同扫码登录框，员工设备要能访问 g.alicdn.com）；页面里已有 window.dd 时不再加载
 *   （e2e 在浏览器里替身 window.dd，Fake 钉钉发免登码）。
 */

/** 钉钉 JSAPI 的脚本（官方「JSAPI 概述」给的地址与版本） */
export const DINGTALK_JSAPI_SCRIPT =
  'https://g.alicdn.com/dingding/dingtalk-jsapi/3.1.0/dingtalk.open.js';

/** 本应用用到的 JSAPI：只有取免登码 */
export interface DingtalkJsapi {
  readonly ready?: (callback: () => void) => void;
  readonly requestAuthCode?: (options: {
    readonly corpId: string;
    readonly clientId: string;
    readonly success: (result: { readonly code?: string }) => void;
    readonly fail: (error: unknown) => void;
  }) => void;
  readonly runtime?: {
    readonly permission?: {
      readonly requestAuthCode?: (options: {
        readonly corpId: string;
        readonly onSuccess: (result: { readonly code?: string }) => void;
        readonly onFail: (error: unknown) => void;
      }) => void;
    };
  };
}

declare global {
  interface Window {
    dd?: DingtalkJsapi;
  }
}

/** 是不是在钉钉的内置浏览器里打开的 */
export function isInDingtalk(userAgent: string = navigator.userAgent): boolean {
  return /DingTalk/i.test(userAgent);
}

/** 钉钉没给免登码（报错、客户端不支持） */
export class DingtalkAuthCodeError extends Error {
  override name = 'DingtalkAuthCodeError';
}

/** 用给定的 JSAPI 取免登码：先等 dd.ready（有的话），优先新版接口，老客户端退到 runtime.permission */
export function requestAuthCodeWith(
  dd: DingtalkJsapi,
  params: NonNullable<DingtalkInAppParams['inApp']>,
): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const done = (result: { readonly code?: string }) => {
      if (result.code) resolve(result.code);
      else reject(new DingtalkAuthCodeError('钉钉没有给出免登码'));
    };
    const failed = (error: unknown) =>
      reject(new DingtalkAuthCodeError(`钉钉取免登码失败：${JSON.stringify(error)}`));
    const request = () => {
      try {
        if (dd.requestAuthCode) {
          dd.requestAuthCode({
            corpId: params.corpId,
            clientId: params.clientId,
            success: done,
            fail: failed,
          });
        } else if (dd.runtime?.permission?.requestAuthCode) {
          dd.runtime.permission.requestAuthCode({
            corpId: params.corpId,
            onSuccess: done,
            onFail: failed,
          });
        } else {
          reject(new DingtalkAuthCodeError('这个钉钉客户端不支持免登'));
        }
      } catch (error) {
        failed(error instanceof Error ? error.message : error);
      }
    };
    if (dd.ready) dd.ready(request);
    else request();
  });
}

let loading: Promise<DingtalkJsapi> | null = null;

/** 加载钉钉 JSAPI（页面里已有 window.dd 时直接用；一个页面只加载一次，失败后下次再试） */
export function loadDingtalkJsapi(): Promise<DingtalkJsapi> {
  if (window.dd) return Promise.resolve(window.dd);
  loading ??= new Promise<DingtalkJsapi>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = DINGTALK_JSAPI_SCRIPT;
    script.async = true;
    script.onload = () => {
      if (window.dd) resolve(window.dd);
      else reject(new DingtalkAuthCodeError('钉钉 JSAPI 没有加载成功'));
    };
    script.onerror = () => reject(new DingtalkAuthCodeError('连不上钉钉，JSAPI 没有加载成功'));
    document.head.append(script);
  }).catch((error: unknown) => {
    loading = null;
    throw error;
  });
  return loading;
}

/** 在钉钉里取免登码：加载 JSAPI 后按 corpId、clientId 取 */
export async function requestInAppAuthCode(
  params: NonNullable<DingtalkInAppParams['inApp']>,
): Promise<string> {
  return requestAuthCodeWith(await loadDingtalkJsapi(), params);
}
