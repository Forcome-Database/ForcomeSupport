import {
  dingtalkInAppParamsSchema,
  PORTAL_AUTH_PREFIX,
  portalLoginResponseSchema,
  portalSessionSchema,
} from '@forcome/contracts';
import { isInDingtalk, requestInAppAuthCode } from '@/lib/dingtalk-inapp';
import { ApiRequestError, jsonBody, send } from '@/lib/http';
import { showError } from '@/lib/notify';
import { portalTargetOf, type PortalAuthDeps } from './portal-auth';
import { createPortalClient } from './portal-client';
import { SESSION_RENEWED } from './portal-copy';
import { PortalGateStore } from './portal-gate-store';

/*
 * 公网入口的两个单例（待办 36）：门（gate）与请求客户端（portalClient）。待办 37（工厂工作台 P21）、42（手机审批 AM1–AM8）
 * 的页面经 portalClient.request 调 /api/factory/*、/api/mobile/*，401 的处理在客户端里；不要从主应用的 lib/api.ts 取接口
 * （portal-isolation.test.ts 核对公网入口不引用主应用的接口与页面）。
 */

/** 三个免登接口（/api/portal/auth/*）与钉钉 JSAPI */
export const portalAuthDeps: PortalAuthDeps = {
  inDingtalk: () => isInDingtalk(),
  currentSession: async () => {
    try {
      const response = await send(`${PORTAL_AUTH_PREFIX}/session`);
      return portalSessionSchema.parse(await response.json());
    } catch (error) {
      if (error instanceof ApiRequestError && error.status === 401) return null;
      throw error;
    }
  },
  inAppParams: async () =>
    dingtalkInAppParamsSchema.parse(await (await send(`${PORTAL_AUTH_PREFIX}/dingtalk`)).json()),
  requestAuthCode: requestInAppAuthCode,
  login: async (request) =>
    portalLoginResponseSchema.parse(
      await (await send(`${PORTAL_AUTH_PREFIX}/dingtalk`, jsonBody('POST', request))).json(),
    ),
};

/** 门：目标取当前地址 */
export const gate = new PortalGateStore(portalAuthDeps, () =>
  portalTargetOf(window.location.pathname, window.location.search),
);

/** 「登录已续期」的失败浮层，同一时间只留一条 */
const SESSION_RENEWED_TOAST = 'portal-session-renewed';

export const portalClient = createPortalClient({
  send,
  relogin: () => gate.relogin(),
  showRenewed: (action, error) =>
    showError({
      id: SESSION_RENEWED_TOAST,
      action,
      error,
      description: SESSION_RENEWED.description,
    }),
});
