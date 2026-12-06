import {
  actionMappingSchema,
  actionMappingUpdateSchema,
  apiErrorSchema,
  type ActionMapping,
} from '@forcome/contracts';
import { createRoute, OpenAPIHono } from '@hono/zod-openapi';
import { transaction, type Actor, type Runtime } from '../core';
import { actionMappingView, saveActionMapping } from './action-mapping';

/*
 * P22 动作映射的接口（规格 3.2 HTTP /api/settings/action-mapping；待办 23）：会话与权限（settings.admin_system，只有管理员）由组装根
 * 在挂这组路由之前加上（integration 不依赖 org，app.ts）；审计的操作人取会话访问上下文里的 actor。
 */

/** 组装根放进上下文的访问信息（org 的 AccessVariables 的一部分） */
interface ActorVariables {
  access: { readonly actor: Actor };
}

const getRoute = createRoute({
  method: 'get',
  path: '/api/settings/action-mapping',
  summary: 'P22 动作映射：10 个统一动作 × 两类店铺',
  responses: {
    200: {
      description: '映射表',
      content: { 'application/json': { schema: actionMappingSchema } },
    },
  },
});

const putRoute = createRoute({
  method: 'put',
  path: '/api/settings/action-mapping',
  summary: 'P22 底部统一保存：改过的格一并提交',
  request: { body: { content: { 'application/json': { schema: actionMappingUpdateSchema } } } },
  responses: {
    200: {
      description: '保存后的映射表',
      content: { 'application/json': { schema: actionMappingSchema } },
    },
    400: {
      description: '改了不能改的格',
      content: { 'application/json': { schema: apiErrorSchema } },
    },
    409: {
      description: '有格被别人改过',
      content: { 'application/json': { schema: apiErrorSchema } },
    },
  },
});

export function createActionMappingRoutes(deps: { readonly runtime: Runtime }) {
  const { runtime } = deps;
  const app = new OpenAPIHono<{ Variables: ActorVariables }>();
  app.openapi(getRoute, async (c) => {
    const body: ActionMapping = await actionMappingView(runtime.db, runtime.clock.now());
    return c.json(body, 200);
  });
  app.openapi(putRoute, async (c) => {
    const update = c.req.valid('json');
    const actor = c.get('access').actor;
    await transaction(runtime, (tx) => saveActionMapping(tx, actor, update));
    return c.json(await actionMappingView(runtime.db, runtime.clock.now()), 200);
  });
  return app;
}
