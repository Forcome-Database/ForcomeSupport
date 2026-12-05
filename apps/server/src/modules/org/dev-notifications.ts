import { devNotificationRequestSchema, devNotificationResponseSchema } from '@forcome/contracts';
import { createRoute, OpenAPIHono } from '@hono/zod-openapi';
import { transaction, type AppEnv, type Runtime } from '../core';
import { notifyByRule } from './notifications';
import { json } from './openapi';

/*
 * 示例通知（待办 31，ADR 0010 修订）：产生站内通知的业务（渠道连接 09/11/12、钉钉同步 05、未归属来信 15、改派队列 23）
 * 上线前，本机演示与 Playwright（含开发测试环境的冒烟）用它按 11.4 发一条通知，走与业务调用方相同的 notifyByRule（只按角色与店铺取人；按对象取的人由各业务给出，这里不给）；
 * 可给时刻（造前一天的通知，看 G10 的跨天写法），不给为服务端当前时间。
 * 与开发登录同一个开关：只在开启开发登录的非生产环境挂上（app.ts），生产环境不挂。
 */

const notificationRoute = createRoute({
  method: 'post',
  path: '/api/dev/notifications',
  summary:
    '示例通知：按 11.4 发给该类型的接收人，与业务调用方同一个写入（只在非生产环境开启开发登录时存在）',
  request: {
    body: {
      content: { 'application/json': { schema: devNotificationRequestSchema } },
      required: true,
    },
  },
  responses: {
    200: json(devNotificationResponseSchema, '已发出，返回发给了谁（成员 ID）'),
  },
});

export function createDevNotificationRoutes(deps: { runtime: Runtime; appEnv: AppEnv }) {
  const { runtime, appEnv } = deps;
  if (appEnv === 'production') {
    throw new Error('生产环境不能开启示例通知');
  }
  const routes = new OpenAPIHono();
  routes.openapi(notificationRoute, async (c) => {
    const { at, type, storeId, ...content } = c.req.valid('json');
    // 给了时刻就按它写（通知的时间取事务的当前时间）：用停在该时刻的时钟开这次事务
    const writer: Runtime = at ? { ...runtime, clock: { now: () => new Date(at) } } : runtime;
    const delivered = await transaction(writer, (tx) =>
      notifyByRule(tx, type, { storeId }, content),
    );
    return c.json({ recipients: delivered.map((d) => d.memberId) }, 200);
  });
  return routes;
}
