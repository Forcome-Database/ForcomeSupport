import path from 'node:path';
import { defineConfig, mergeConfig } from 'vite';
import base from './vite.config';

// 公网构建入口 portal.html（口径 #8，ADR 0007 第四批修订，待办 36）：与主应用分开构建，产物放进同一个 dist，
// 页面是 dist/portal.html、资源在 dist/portal-assets/（公网站点只放行这两样，主应用的 /assets/ 不对公网开放）。
// 先构建主应用（清空 dist），再构建它（不清空）：package.json 的 build。
export default mergeConfig(
  base,
  defineConfig({
    publicDir: false,
    build: {
      outDir: 'dist',
      emptyOutDir: false,
      assetsDir: 'portal-assets',
      rolldownOptions: { input: path.resolve(import.meta.dirname, 'portal.html') },
    },
  }),
);
