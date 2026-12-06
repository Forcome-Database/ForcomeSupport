import '@fontsource-variable/inter';
import '@fontsource-variable/noto-sans-sc';
import '../styles/globals.css';
import { RouterProvider } from '@tanstack/react-router';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { gate } from './portal-app';
import { createPortalRouter } from './router';

/*
 * 公网构建入口 portal.html（口径 #8，ADR 0007 第四批修订，待办 36）：工厂工作台与手机审批共用的手机端入口，与主应用分开构建
 * （vite.portal.config.ts，资源在 /portal-assets/），公网站点只放行它的静态资源。打开时先过门（免登），门在渲染之前开始，只开一次。
 */

const root = document.getElementById('root');
if (!root) {
  throw new Error('找不到 #root 挂载点');
}

void gate.open();
const router = createPortalRouter();

createRoot(root).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
