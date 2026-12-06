import { apiErrorSchema } from '@forcome/contracts';
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import { readStoredFile, type AppEnv, type Runtime } from '../core';
import { requireSession, type AccessVariables } from '../org';
import { assetImage } from './assets';

/*
 * 素材库图片（合并期待办 12）：K14 选择器的卡片与回复框插入的图片卡按它显示。登录的内部成员都能看（素材不属于某个店铺的数据，
 * 不按店铺范围过滤）；按内容哈希读附件卷里的文件，内容不变，浏览器可长缓存。
 */

const imageRoute = createRoute({
  method: 'get',
  path: '/api/knowledge/assets/{id}/image',
  summary: '素材库图片（K14 卡片与回复框的图片卡）',
  request: { params: z.object({ id: z.uuid() }) },
  responses: {
    200: { description: '图片', content: { 'image/*': { schema: z.any() } } },
    401: {
      description: '未登录或会话已失效',
      content: { 'application/json': { schema: apiErrorSchema } },
    },
    404: { description: '没有这张图', content: { 'application/json': { schema: apiErrorSchema } } },
  },
});

export function createKnowledgeRoutes(deps: { runtime: Runtime; appEnv: AppEnv }) {
  const { runtime, appEnv } = deps;
  const routes = new OpenAPIHono<{ Variables: AccessVariables }>();
  routes.use('/api/knowledge/assets/*', requireSession(runtime, appEnv));
  routes.openapi(imageRoute, async (c) => {
    const image = await assetImage(runtime.db, c.req.valid('param').id);
    if (!image) return c.json({ error: 'not_found', message: '没有这张图' }, 404);
    const content = await readStoredFile(runtime.attachmentDir, image.contentHash).catch(
      () => null,
    );
    if (!content) return c.json({ error: 'not_found', message: '没有这张图' }, 404);
    return c.body(Buffer.from(content), 200, {
      'Content-Type': image.contentType,
      'Cache-Control': 'private, max-age=86400',
      ETag: `"${image.contentHash}"`,
    });
  });
  return routes;
}
