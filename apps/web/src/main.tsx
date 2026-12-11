import '@fontsource-variable/inter';
import '@fontsource-variable/noto-sans-sc';
import './styles/globals.css';
import { QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createQueryClient } from './lib/session';
import { registerGapDismissSubmits } from './pages/knowledge/gap-dismiss';
import { registerRestoreArchivedSubmits } from './pages/tickets/archived-mail';
import { registerAssignStoreSubmits } from './pages/tickets/unassigned-mail';
import { createAppRouter } from './router';

const root = document.getElementById('root');
if (!root) {
  throw new Error('找不到 #root 挂载点');
}

const queryClient = createQueryClient();
// 不留痕迹的撤销窗口（规格 1.3）：可延后提交的操作登记到应用的待提交队列（lib/deferred-submit.ts），登录后补交上次的残留项前要已登记
registerAssignStoreSubmits(queryClient);
registerRestoreArchivedSubmits(queryClient);
registerGapDismissSubmits(queryClient);
const router = createAppRouter(queryClient);

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
