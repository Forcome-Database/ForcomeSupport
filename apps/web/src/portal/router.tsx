import { portalGroupOfPath } from '@forcome/contracts';
import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  useLocation,
  useRouter,
} from '@tanstack/react-router';
import { useEffect, useSyncExternalStore } from 'react';
import { PortalToaster } from '@/components/ui/sonner';
import { gate } from './portal-app';
import { PORTAL_PLACEHOLDER_TEXT } from './portal-copy';
import {
  PortalDenied,
  PortalForbidden,
  PortalLoginFailed,
  PortalNotInDingtalk,
  PortalSigningIn,
} from './portal-screens';

/*
 * 公网入口的路由（portal.html，口径 #8，待办 36）：路由组 /factory/*（工厂工作台 P21，待办 37）与 /approve/*（手机审批 AM1–AM8，待办 42），
 * 两组的页面在做出来之前是开发占位页。根路径（与开发、预览时的 /portal.html）没有页面：门进了之后按落点跳到那一组。
 * 门（gate）没进之前整页是「正在登录…」或相应的卡；进了之后地址不在会话那一组时——根路径跳落点；
 * 应用内去了另一组的页面按新目标重新免登、换会话。
 */

function PortalRoot() {
  const state = useSyncExternalStore(gate.subscribe, gate.getState);
  const { pathname } = useLocation();
  const router = useRouter();
  const group = portalGroupOfPath(pathname);
  const ready = state.phase === 'ready' ? state : null;

  useEffect(() => {
    if (!ready) return;
    if (group === null) router.history.replace(ready.landing);
    else if (group !== ready.session.group) void gate.switchGroup();
  }, [ready, group, router]);

  return (
    <>
      {/* 直接调用而不是当作组件：页面（Outlet）不能因为门重新渲染就被卸载重建，已填的内容要留着 */}
      {screen()}
      <PortalToaster />
    </>
  );

  function screen() {
    switch (state.phase) {
      case 'opening':
        return <PortalSigningIn />;
      case 'not_in_dingtalk':
        return <PortalNotInDingtalk />;
      case 'failed':
        return <PortalLoginFailed onRetry={() => void gate.open()} />;
      case 'denied':
        return <PortalDenied reason={state.reason} message={state.message} />;
      case 'forbidden':
        return <PortalForbidden message={state.message} />;
      case 'ready':
        return group === state.session.group ? <Outlet /> : <PortalSigningIn />;
    }
  }
}

const rootRoute = createRootRoute({ component: PortalRoot });

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  component: () => null,
});

/** 开发占位页（同待办 01 的写法：只有一行字，不另做样式） */
function placeholderRoutes(group: keyof typeof PORTAL_PLACEHOLDER_TEXT, path: string) {
  const component = () => <p>{PORTAL_PLACEHOLDER_TEXT[group]}</p>;
  return [
    createRoute({ getParentRoute: () => rootRoute, path, component }),
    createRoute({ getParentRoute: () => rootRoute, path: `${path}/$`, component }),
  ];
}

const routeTree = rootRoute.addChildren([
  indexRoute,
  ...placeholderRoutes('factory', '/factory'),
  ...placeholderRoutes('approve', '/approve'),
]);

export function createPortalRouter() {
  return createRouter({
    routeTree,
    // 两组以外的路径（含 /portal.html）没有页面：门进了之后跳落点
    defaultNotFoundComponent: () => null,
  });
}
