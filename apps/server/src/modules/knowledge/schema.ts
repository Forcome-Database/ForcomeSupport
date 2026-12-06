import { assetKinds, platforms } from '@forcome/contracts';
import { sql } from 'drizzle-orm';
import { check, index, integer, pgSchema, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { primaryId, timestamptz, version } from '../core';

/** knowledge 模块的数据库 schema（一个模块一个 schema，ADR 0006）；表随各期待办加入 */
export const knowledgeSchema = pgSchema('knowledge');

/**
 * 素材库（规格 3.7 `knowledge.asset`，PRD R-CC、P16、K14；合并期待办 12 建表与读接口，P16 的素材管理在第 20 张）：
 * - 图片素材：图按内容哈希存成文件（附件卷「哈希前两位/哈希」，core/file-store，与来信附件同一种写法），这里只记哈希、类型与大小，
 *   不存 bytea；同一排查内容的纯文字版步骤成对保存（text_steps，亚马逊草稿用，R-CC「图示步骤改写为文字步骤」）；
 * - 链接素材：网址，只收白名单域名（R-CC；第 20 张的上传与编辑校验它）；
 * - 排查主题与匹配词（K14「按本工单推荐」按来信匹配）、适用的意图（意图代码由 ai 定义，第 18 张给来信写上意图后按它推荐）；
 * - 适用范围（R-ST-04，协调者 2026-12-06 定）：渠道（平台，空为全部）与适用店铺（空为全部店铺）；选择器只列盖得住工单店铺的。
 */
export const asset = knowledgeSchema.table(
  'asset',
  {
    id: primaryId(),
    /** 素材编号（IMG-V2-014），全表唯一 */
    code: text('code').notNull(),
    kind: text('kind', { enum: assetKinds }).notNull(),
    title: text('title').notNull(),
    /** 图片：内容的 SHA-256、MIME 类型与字节数；链接素材为空 */
    contentHash: text('content_hash'),
    contentType: text('content_type'),
    size: integer('size'),
    /** 链接素材的网址；图片素材为空 */
    url: text('url'),
    /** 纯文字版步骤（与图文版成对保存） */
    textSteps: text('text_steps')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** 排查主题（「吸力下降」）与匹配词（小写，来信主题与正文里出现即推荐） */
    topic: text('topic'),
    keywords: text('keywords')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** 适用的意图代码 */
    intents: text('intents')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** 适用范围：渠道（平台）与适用店铺 */
    platform: text('platform', { enum: platforms }),
    storeIds: uuid('store_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    createdAt: timestamptz('created_at').notNull(),
    updatedAt: timestamptz('updated_at').notNull(),
    version: version(),
  },
  (t) => [
    uniqueIndex('asset_code_key').on(t.code),
    check(
      'asset_kind_check',
      sql`(${t.kind} = 'image' AND ${t.contentHash} IS NOT NULL AND ${t.contentType} IS NOT NULL AND ${t.size} IS NOT NULL AND ${t.url} IS NULL)
        OR (${t.kind} = 'link' AND ${t.url} IS NOT NULL AND ${t.contentHash} IS NULL)`,
    ),
  ],
);

/**
 * 链接白名单（PRD 7.10 R-CC、K16；合并期待办 12）：一个域名一行（全表唯一，小写），带适用店铺（空为全部店铺；店铺层的覆盖，
 * 协调者 2026-12-06 定——平台层就是渠道内容能力，亚马逊不支持链接，不另存）。邮件工单的草稿与插入只能放盖得住工单店铺的域名
 * （含子域名）。P19「渠道内容能力」底部统一保存时按「加了哪些、删了哪些」改，记审计。
 */
export const linkWhitelist = knowledgeSchema.table(
  'link_whitelist',
  {
    id: primaryId(),
    domain: text('domain').notNull(),
    storeIds: uuid('store_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`),
    createdAt: timestamptz('created_at').notNull(),
    /** 加进来的人（姓名快照）；示例数据为空 */
    createdByName: text('created_by_name'),
  },
  (t) => [
    uniqueIndex('link_whitelist_domain_key').on(t.domain),
    index('link_whitelist_created_idx').on(t.createdAt),
    check('link_whitelist_domain_check', sql`${t.domain} = lower(${t.domain})`),
  ],
);
