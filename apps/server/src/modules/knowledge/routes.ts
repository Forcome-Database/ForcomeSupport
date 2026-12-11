import {
  apiErrorSchema,
  ASSET_IMAGE_MAX_BYTES,
  assetImageUploadSchema,
  assetInputSchema,
  assetMessages,
  assetUpdateSchema,
  gapDismissResultSchema,
  gapDismissSchema,
  gapLinkSchema,
  knowledgeAccessOf,
  knowledgeApproveSchema,
  knowledgeEntriesQuerySchema,
  knowledgeEntriesSchema,
  knowledgeEntryInputSchema,
  knowledgeEntrySchema,
  knowledgeEntryUpdateSchema,
  knowledgeGapsSchema,
  knowledgeOverviewSchema,
  knowledgeRenewSchema,
  knowledgeReturnSchema,
  knowledgeReviewsSchema,
  knowledgeSaveResultSchema,
  knowledgeToggleSchema,
  libraryAssetsSchema,
  type KnowledgeAccess,
  type KnowledgeCitation,
  type KnowledgeStoreOption,
  type Role,
} from '@forcome/contracts';
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi';
import { bodyLimit } from 'hono/body-limit';
import {
  AccessDeniedError,
  FieldValidationError,
  readStoredFile,
  runClientRequest,
  transaction,
  type Actor,
  type AppEnv,
  type DbExecutor,
  type Runtime,
  type StoreScope,
} from '../core';
import {
  listMembersWithRoles,
  requireCapability,
  requireSession,
  type Access,
  type AccessVariables,
} from '../org';
import { assetImage, uploadedAssetImage } from './assets';
import { CITATION_WINDOW_DAYS } from './citations';
import { createEntry, renewEntry, toggleEntry, updateEntry, type DraftReferences } from './entries';
import { dismissCluster, knowledgeGaps, linkCluster } from './gaps';
import { createAsset, listLibrary, updateAsset, uploadAssetImage } from './library';
import { knowledgeEntryDetail, knowledgeOverview, listEntries } from './queries';
import { approveReview, listReviews, returnReview } from './reviews';

/*
 * P16 知识库的接口（规格 3.7 /api/knowledge/*，待办 20）。要「维护知识条目、素材库」一行的能力（10.1，坐席只读）；能做什么按角色
 * 细分（contracts knowledgeAccessOf）：没有对应页签、不能新建或编辑那一层、不分给自己审核的一律 403。起草（FAQ 候选、重新起草）的
 * 接口在 ai（要调模型）。知识条目与素材不属于某个店铺的数据，不按店铺范围过滤；引用它的工单、来源工单按查看者的范围。
 * 素材的图（K14 选择器、回复框的图片卡、P16 素材库）登录成员都能看。
 */

/** 负责人可选的角色：能审核或维护知识的 */
export const KNOWLEDGE_OWNER_ROLES: readonly Role[] = [
  'supervisor',
  'aftersales_owner',
  'knowledge_owner',
];

export interface KnowledgeRouteDeps {
  readonly runtime: Runtime;
  readonly appEnv: AppEnv;
  /** 全部店铺（适用店铺的选项与校验；channel） */
  readonly stores: (db: DbExecutor) => Promise<KnowledgeStoreOption[]>;
  /** 一批工单的客户名与状态，按店铺范围（ticket） */
  readonly ticketBriefs: (
    db: DbExecutor,
    scope: StoreScope,
    numbers: readonly string[],
  ) => Promise<KnowledgeCitation[]>;
  /** 素材从某一刻起发出的回复里各插过几封（channel） */
  readonly assetUseCounts: (
    db: DbExecutor,
    ids: readonly string[],
    since: Date,
  ) => Promise<ReadonlyMap<string, number>>;
}

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { 'application/json': { schema } },
});
const body = <T extends z.ZodType>(schema: T) => ({
  body: { content: { 'application/json': { schema } } },
});
const idParam = z.object({ id: z.uuid() });
const errors = {
  401: json(apiErrorSchema, '未登录或会话已失效'),
  403: json(apiErrorSchema, '没有这项能力（10.1），或不分给自己'),
};
const notFound = { 404: json(apiErrorSchema, '没有这一条') };
const invalid = {
  400: json(
    apiErrorSchema.extend({ fields: z.record(z.string(), z.string()).optional() }),
    '填错（fields 按字段写中文）',
  ),
};
const conflict = { 409: json(apiErrorSchema, '已被他人修改（G7）') };

const overviewRoute = createRoute({
  method: 'get',
  path: '/api/knowledge/overview',
  summary: 'P16 总览：分类与有效期的计数、即将过期、分给我的待审核与缺口的数、筛选与抽屉的选项',
  responses: { 200: json(knowledgeOverviewSchema, '总览'), ...errors },
});
const entriesRoute = createRoute({
  method: 'get',
  path: '/api/knowledge/entries',
  summary: 'P16 条目表：分类、搜索、店铺、语言、渠道、意图、状态筛选，分页',
  request: { query: knowledgeEntriesQuerySchema },
  responses: { 200: json(knowledgeEntriesSchema, '一页条目'), ...errors },
});
const entryRoute = createRoute({
  method: 'get',
  path: '/api/knowledge/entries/{id}',
  summary: 'P16 一条条目：预览、全文与编辑',
  request: { params: idParam },
  responses: { 200: json(knowledgeEntrySchema, '条目'), ...errors, ...notFound },
});
const createEntryRoute = createRoute({
  method: 'post',
  path: '/api/knowledge/entries',
  summary: '新建条目（K29 ②）：政策规则进待审核，其余直接生效；记审计',
  request: body(knowledgeEntryInputSchema),
  responses: { 200: json(knowledgeSaveResultSchema, '结果'), ...errors, ...invalid },
});
const changed = {
  200: json(knowledgeSaveResultSchema, '结果'),
  ...errors,
  ...invalid,
  ...notFound,
  ...conflict,
};
const updateEntryRoute = createRoute({
  method: 'put',
  path: '/api/knowledge/entries/{id}',
  summary: '编辑条目：政策规则进待审核（旧版继续生效），其余直接生效；版本对不上 409；记审计',
  request: { params: idParam, ...body(knowledgeEntryUpdateSchema) },
  responses: changed,
});
const renewRoute = createRoute({
  method: 'post',
  path: '/api/knowledge/entries/{id}/renew',
  summary: '续期；记审计',
  request: { params: idParam, ...body(knowledgeRenewSchema) },
  responses: changed,
});
const archiveRoute = createRoute({
  method: 'post',
  path: '/api/knowledge/entries/{id}/archive',
  summary: '停用条目（停用后不参与检索）；记审计',
  request: { params: idParam, ...body(knowledgeToggleSchema) },
  responses: changed,
});
const restoreRoute = createRoute({
  method: 'post',
  path: '/api/knowledge/entries/{id}/restore',
  summary: '重新启用条目；记审计',
  request: { params: idParam, ...body(knowledgeToggleSchema) },
  responses: changed,
});

const reviewsRoute = createRoute({
  method: 'get',
  path: '/api/knowledge/reviews',
  summary: 'K12 待审核：分给自己的',
  responses: { 200: json(knowledgeReviewsSchema, '待审核'), ...errors },
});
const approveRoute = createRoute({
  method: 'post',
  path: '/api/knowledge/reviews/{id}/approve',
  summary: '通过或改后通过（正文与待审的不同即改后通过）；记审计',
  request: { params: idParam, ...body(knowledgeApproveSchema) },
  responses: changed,
});
const returnRoute = createRoute({
  method: 'post',
  path: '/api/knowledge/reviews/{id}/return',
  summary: '退回（原因必填）；记审计',
  request: { params: idParam, ...body(knowledgeReturnSchema) },
  responses: changed,
});

const gapsRoute = createRoute({
  method: 'get',
  path: '/api/knowledge/gaps',
  summary: 'K13 知识缺口：开着的簇与草稿',
  responses: { 200: json(knowledgeGapsSchema, '知识缺口'), ...errors },
});
const linkGapRoute = createRoute({
  method: 'post',
  path: '/api/knowledge/gaps/{id}/link',
  summary: '缺口簇关联已有条目（K29 ④），关联后这一簇关闭',
  request: { params: idParam, ...body(gapLinkSchema) },
  responses: {
    200: json(z.object({ linked: z.literal(true) }), '已关联'),
    ...errors,
    ...invalid,
    ...notFound,
    ...conflict,
  },
});
const dismissGapRoute = createRoute({
  method: 'post',
  path: '/api/knowledge/gaps/{id}/dismiss',
  summary: '缺口簇「无需处理」（撤销窗口过后才提交；request_id 幂等）',
  request: { params: idParam, ...body(gapDismissSchema) },
  responses: { 200: json(gapDismissResultSchema, '结果'), ...errors },
});

const libraryRoute = createRoute({
  method: 'get',
  path: '/api/knowledge/assets',
  summary: 'K11 素材库',
  responses: { 200: json(libraryAssetsSchema, '素材'), ...errors },
});
const assetSaved = z.object({ id: z.uuid() });
const createAssetRoute = createRoute({
  method: 'post',
  path: '/api/knowledge/assets',
  summary: 'K29 ⑥ 上传素材：每一步一张图（先上传）加一句文字；记审计',
  request: body(assetInputSchema),
  responses: { 200: json(assetSaved, '素材'), ...errors, ...invalid },
});
const updateAssetRoute = createRoute({
  method: 'put',
  path: '/api/knowledge/assets/{id}',
  summary: '编辑素材；版本对不上 409；记审计',
  request: { params: idParam, ...body(assetUpdateSchema) },
  responses: {
    200: json(assetSaved, '素材'),
    ...errors,
    ...invalid,
    ...notFound,
    ...conflict,
  },
});
const uploadRoute = createRoute({
  method: 'post',
  path: '/api/knowledge/asset-images',
  summary: '上传一张步骤图（PNG、JPG、GIF、WebP，5 MB 以内）：请求体是图片内容，文件名在 name',
  request: {
    query: z.object({ name: z.string().max(200).default('') }),
    body: { content: { 'application/octet-stream': { schema: z.any() } } },
  },
  responses: { 200: json(assetImageUploadSchema, '图片的哈希'), ...errors, ...invalid },
});
const imageResponses = {
  200: { description: '图片', content: { 'image/*': { schema: z.any() } } },
  401: errors[401],
  404: json(apiErrorSchema, '没有这张图'),
};
const imageRoute = createRoute({
  method: 'get',
  path: '/api/knowledge/assets/{id}/image',
  summary: '素材的封面（K14 卡片与回复框的图片卡）',
  request: { params: idParam },
  responses: imageResponses,
});
const stepImageRoute = createRoute({
  method: 'get',
  path: '/api/knowledge/asset-images/{hash}',
  summary: '素材的一张步骤图（P16 素材库）',
  request: { params: z.object({ hash: z.string().regex(/^[0-9a-f]{64}$/) }) },
  responses: imageResponses,
});

type MemberActor = Extract<Actor, { kind: 'member' }>;

export function createKnowledgeRoutes(deps: KnowledgeRouteDeps) {
  const { runtime, appEnv } = deps;
  const { db } = runtime;
  const routes = new OpenAPIHono<{ Variables: AccessVariables }>();
  routes.use('/api/knowledge/*', requireSession(runtime, appEnv));
  const maintain = requireCapability('knowledge.maintain');
  for (const path of [
    '/api/knowledge/overview',
    '/api/knowledge/entries',
    '/api/knowledge/entries/*',
    '/api/knowledge/reviews',
    '/api/knowledge/reviews/*',
    '/api/knowledge/gaps',
    '/api/knowledge/gaps/*',
    '/api/knowledge/assets',
  ]) {
    routes.use(path, maintain);
  }

  const knowledgeAccess = (access: Access): KnowledgeAccess =>
    knowledgeAccessOf(access.member.roles);
  function memberActor(access: Access): MemberActor {
    if (access.actor.kind !== 'member') throw new AccessDeniedError();
    return access.actor;
  }
  function assertAllowed(allowed: boolean, message: string): void {
    if (!allowed) throw new AccessDeniedError(message);
  }
  const options = async () => {
    const [stores, owners] = await Promise.all([
      deps.stores(db),
      listMembersWithRoles(db, KNOWLEDGE_OWNER_ROLES),
    ]);
    return { stores, owners };
  };
  async function draftReferences(): Promise<DraftReferences> {
    const { stores, owners } = await options();
    return {
      storeIds: new Set(stores.map((store) => store.id)),
      ownerIds: new Set(owners.map((owner) => owner.id)),
    };
  }
  const missing = { error: 'not_found', message: '没有这一条' };

  routes.openapi(overviewRoute, async (c) =>
    c.json(
      await knowledgeOverview(
        db,
        knowledgeAccess(c.get('access')),
        runtime.clock.now(),
        await options(),
      ),
      200,
    ),
  );
  routes.openapi(entriesRoute, async (c) =>
    c.json(await listEntries(db, c.req.valid('query'), runtime.clock.now()), 200),
  );
  routes.openapi(entryRoute, async (c) => {
    const { stores } = c.get('access');
    const found = await knowledgeEntryDetail(
      db,
      c.req.valid('param').id,
      runtime.clock.now(),
      (numbers) => deps.ticketBriefs(db, stores, numbers),
    );
    return found ? c.json(found, 200) : c.json(missing, 404);
  });
  routes.openapi(createEntryRoute, async (c) => {
    const access = c.get('access');
    const refs = await draftReferences();
    const result = await transaction(runtime, (tx) =>
      createEntry(tx, memberActor(access), knowledgeAccess(access), c.req.valid('json'), refs),
    );
    return c.json(result, 200);
  });
  routes.openapi(updateEntryRoute, async (c) => {
    const access = c.get('access');
    const refs = await draftReferences();
    const result = await transaction(runtime, (tx) =>
      updateEntry(
        tx,
        memberActor(access),
        knowledgeAccess(access),
        c.req.valid('param').id,
        c.req.valid('json'),
        refs,
      ),
    );
    return result ? c.json(result, 200) : c.json(missing, 404);
  });
  routes.openapi(renewRoute, async (c) => {
    const access = c.get('access');
    const result = await transaction(runtime, (tx) =>
      renewEntry(
        tx,
        memberActor(access),
        knowledgeAccess(access),
        c.req.valid('param').id,
        c.req.valid('json'),
      ),
    );
    return result ? c.json(result, 200) : c.json(missing, 404);
  });
  const toggle = (access: Access, id: string, version: number, to: 'archived' | 'active') =>
    transaction(runtime, (tx) =>
      toggleEntry(tx, memberActor(access), knowledgeAccess(access), id, { version, to }),
    );
  routes.openapi(archiveRoute, async (c) => {
    const { version } = c.req.valid('json');
    const result = await toggle(c.get('access'), c.req.valid('param').id, version, 'archived');
    return result ? c.json(result, 200) : c.json(missing, 404);
  });
  routes.openapi(restoreRoute, async (c) => {
    const { version } = c.req.valid('json');
    const result = await toggle(c.get('access'), c.req.valid('param').id, version, 'active');
    return result ? c.json(result, 200) : c.json(missing, 404);
  });

  routes.openapi(reviewsRoute, async (c) => {
    const access = c.get('access');
    assertAllowed(knowledgeAccess(access).tabs.includes('review'), '没有「待审核」的权限');
    const reviews = await listReviews(db, knowledgeAccess(access), async (numbers) => {
      const briefs = await deps.ticketBriefs(db, access.stores, numbers);
      return new Map(briefs.map((brief) => [brief.ticketNumber, brief.status]));
    });
    return c.json({ reviews }, 200);
  });
  routes.openapi(approveRoute, async (c) => {
    const access = c.get('access');
    const refs = await draftReferences();
    const result = await transaction(runtime, (tx) =>
      approveReview(
        tx,
        memberActor(access),
        knowledgeAccess(access),
        c.req.valid('param').id,
        c.req.valid('json'),
        refs,
      ),
    );
    return result ? c.json(result, 200) : c.json(missing, 404);
  });
  routes.openapi(returnRoute, async (c) => {
    const access = c.get('access');
    const result = await transaction(runtime, (tx) =>
      returnReview(
        tx,
        memberActor(access),
        knowledgeAccess(access),
        c.req.valid('param').id,
        c.req.valid('json'),
      ),
    );
    return result ? c.json(result, 200) : c.json(missing, 404);
  });

  routes.openapi(gapsRoute, async (c) => {
    assertAllowed(knowledgeAccess(c.get('access')).tabs.includes('gaps'), '没有「知识缺口」的权限');
    return c.json(await knowledgeGaps(db), 200);
  });
  routes.openapi(linkGapRoute, async (c) => {
    const access = c.get('access');
    assertAllowed(knowledgeAccess(access).gaps, '没有处理知识缺口的权限');
    const result = await transaction(runtime, (tx) =>
      linkCluster(tx, memberActor(access), c.req.valid('param').id, c.req.valid('json')),
    );
    return result ? c.json(result, 200) : c.json(missing, 404);
  });
  routes.openapi(dismissGapRoute, async (c) => {
    const access = c.get('access');
    assertAllowed(knowledgeAccess(access).gaps, '没有处理知识缺口的权限');
    const { requestId, memberId } = c.req.valid('json');
    const { result } = await runClientRequest(
      runtime,
      {
        operation: 'knowledge.dismiss_gap_cluster',
        requestId,
        memberId,
        sessionMemberId: access.member.id,
      },
      gapDismissResultSchema,
      (tx) => dismissCluster(tx, memberActor(access), c.req.valid('param').id),
    );
    return c.json(result, 200);
  });

  routes.openapi(libraryRoute, async (c) => {
    const since = new Date(runtime.clock.now().getTime() - CITATION_WINDOW_DAYS * 86_400_000);
    const assets = await listLibrary(db, (ids) => deps.assetUseCounts(db, ids, since));
    return c.json({ assets }, 200);
  });
  const storeIds = async () => new Set((await deps.stores(db)).map((store) => store.id));
  routes.openapi(createAssetRoute, async (c) => {
    const access = c.get('access');
    assertAllowed(knowledgeAccess(access).assets, '没有维护素材库的权限');
    const stores = await storeIds();
    const id = await transaction(runtime, (tx) =>
      createAsset(tx, memberActor(access), c.req.valid('json'), stores),
    );
    return c.json({ id }, 200);
  });
  routes.openapi(updateAssetRoute, async (c) => {
    const access = c.get('access');
    assertAllowed(knowledgeAccess(access).assets, '没有维护素材库的权限');
    const stores = await storeIds();
    const id = await transaction(runtime, (tx) =>
      updateAsset(tx, memberActor(access), c.req.valid('param').id, c.req.valid('json'), stores),
    );
    return id ? c.json({ id }, 200) : c.json(missing, 404);
  });
  routes.use(
    uploadRoute.path,
    bodyLimit({
      maxSize: ASSET_IMAGE_MAX_BYTES,
      onError: () => {
        throw new FieldValidationError({ image: assetMessages.imageTooLarge });
      },
    }),
  );
  routes.openapi(uploadRoute, async (c) => {
    const access = c.get('access');
    assertAllowed(knowledgeAccess(access).assets, '没有维护素材库的权限');
    const content = new Uint8Array(await c.req.arrayBuffer());
    const imageHash = await uploadAssetImage(runtime, memberActor(access), content);
    return c.json({ imageHash, fileName: c.req.valid('query').name }, 200);
  });

  /** 一张素材图：内容不变，浏览器可长缓存；类型以登记的为准，不让浏览器另猜 */
  async function imageFile(image: { contentHash: string; contentType: string } | null) {
    if (!image) return null;
    const content = await readStoredFile(runtime.attachmentDir, image.contentHash).catch(
      () => null,
    );
    if (!content) return null;
    const headers = {
      'Content-Type': image.contentType,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, max-age=86400',
      ETag: `"${image.contentHash}"`,
    };
    return { content: Buffer.from(content), headers };
  }
  const noImage = { error: 'not_found', message: '没有这张图' };
  routes.openapi(imageRoute, async (c) => {
    const found = await imageFile(await assetImage(db, c.req.valid('param').id));
    return found ? c.body(found.content, 200, found.headers) : c.json(noImage, 404);
  });
  routes.openapi(stepImageRoute, async (c) => {
    const found = await imageFile(await uploadedAssetImage(db, c.req.valid('param').hash));
    return found ? c.body(found.content, 200, found.headers) : c.json(noImage, 404);
  });
  return routes;
}
