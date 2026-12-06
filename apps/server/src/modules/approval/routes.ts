import {
  apiErrorSchema,
  approvalTabCountsSchema,
  manualTaskListSchema,
  type ApprovalTabCounts,
  type ManualTaskList,
} from '@forcome/contracts';
import type { z } from '@hono/zod-openapi';
import { createRoute, OpenAPIHono } from '@hono/zod-openapi';
import type { AppEnv, Runtime } from '../core';
import { requireSession, type AccessVariables } from '../org';
import { countOpenManualTasks, listManualTasks } from './manual-tasks';

/*
 * P15 审批的接口（规格 3.9 HTTP /api/approvals/*）。待办 23 只有页签上的数与「人工操作清单」页签；「待我审批」「我发起的」
 * 「已处理」随第 24 张起接上。清单是指派给本人的（执行人工操作清单「○」：只能是自己的），所以不按能力细分，有会话即可；
 * 没有审批入口的角色（知识库负责人、管理员）列出来也是空的
 */

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { 'application/json': { schema } },
});
const unauthenticated = json(apiErrorSchema, '未登录或会话已失效');

const tabsRoute = createRoute({
  method: 'get',
  path: '/api/approvals/tabs',
  summary: 'P15 页签上的数：待我审批、人工操作清单',
  responses: { 200: json(approvalTabCountsSchema, '各页签的数'), 401: unauthenticated },
});

const manualTasksRoute = createRoute({
  method: 'get',
  path: '/api/approvals/manual-tasks',
  summary: 'P15「人工操作清单」页签：指派给我、还没结束的清单（按截止时刻先后）',
  responses: { 200: json(manualTaskListSchema, '清单'), 401: unauthenticated },
});

export function createApprovalRoutes(deps: { runtime: Runtime; appEnv: AppEnv }) {
  const { runtime, appEnv } = deps;
  const routes = new OpenAPIHono<{ Variables: AccessVariables }>();
  routes.use('/api/approvals/*', requireSession(runtime, appEnv));

  routes.openapi(tabsRoute, async (c) => {
    const access = c.get('access');
    const body: ApprovalTabCounts = {
      awaitingMe: 0,
      manualTasks: await countOpenManualTasks(runtime.db, access.member.id),
    };
    return c.json(body, 200);
  });

  routes.openapi(manualTasksRoute, async (c) => {
    const access = c.get('access');
    const body: ManualTaskList = {
      items: await listManualTasks(runtime.db, access.member.id, runtime.clock.now()),
    };
    return c.json(body, 200);
  });
  return routes;
}
