import {
  assetKinds,
  gapClusterStatuses,
  gapReasons,
  knowledgeChannels,
  knowledgeEntryStatuses,
  knowledgeLayers,
  knowledgeReviewSources,
  knowledgeReviewStatuses,
  platforms,
  replyLanguages,
  sites,
  type FaqDraft,
  type Intent,
  type KnowledgeDraft,
} from '@forcome/contracts';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgSchema,
  primaryKey,
  text,
  uniqueIndex,
  uuid,
  vector,
} from 'drizzle-orm/pg-core';
import { primaryId, timestamptz, version } from '../core';

/** knowledge 模块的数据库 schema（一个模块一个 schema，ADR 0006）；表随各期待办加入 */
export const knowledgeSchema = pgSchema('knowledge');

/** 素材的一步：一张图（内容的 SHA-256、MIME 类型、字节数、上传时的文件名）加一句文字 */
export interface AssetStep {
  readonly contentHash: string;
  readonly contentType: string;
  readonly size: number;
  readonly fileName: string;
  readonly text: string;
}

/**
 * 素材库（规格 3.7 `knowledge.asset`，PRD R-CC、P16、K14；合并期待办 12 建表与读接口，P16 的素材管理在第 20 张）：
 * - 图片素材：逐步的图文版与纯文字版成对存成一列 steps（有序，每步一张图加一句文字；R-CC「图示步骤改写为文字步骤」，待办 20，
 *   协调者 2026-12-11 定），至少一步、每步都有图（约束 asset_kind_check）；封面就是第一步的图，读的时候取。图按内容哈希存成文件
 *   （附件卷「哈希前两位/哈希」，core/file-store，与来信附件同一种写法），这里只记哈希、类型、大小与原文件名，不存 bytea；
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
    /** 图片素材的逐步内容（图文版与纯文字版成对）；链接素材为空数组 */
    steps: jsonb('steps')
      .$type<AssetStep[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** 链接素材的网址；图片素材为空 */
    url: text('url'),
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
      sql`(${t.kind} = 'image' AND ${t.url} IS NULL AND jsonb_array_length(${t.steps}) >= 1
          AND jsonb_array_length(jsonb_path_query_array(${t.steps}, '$[*] ? (@.contentHash like_regex "^[0-9a-f]{64}$" && @.contentType like_regex "^image/" && @.size > 0 && @.text like_regex "[^ ]")')) = jsonb_array_length(${t.steps}))
        OR (${t.kind} = 'link' AND ${t.url} IS NOT NULL AND ${t.steps} = '[]'::jsonb)`,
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

/**
 * 上传的步骤图（待办 20，K29 ⑥）：先单独上传（按内容哈希存进附件卷、登记在这里），保存素材时只认登记过的哈希，类型与大小从这里取——
 * 请求里写一个附件卷里别的文件的哈希不会被当成素材图。
 */
export const assetImage = knowledgeSchema.table('asset_image', {
  contentHash: text('content_hash').primaryKey(),
  contentType: text('content_type').notNull(),
  size: integer('size').notNull(),
  uploadedAt: timestamptz('uploaded_at').notNull(),
  uploadedByName: text('uploaded_by_name'),
});

/** 嵌入向量的维数（text-embedding-3-small，ADR 0012）；换了维数要迁移 */
export const EMBEDDING_DIMENSIONS = 1536;

const uuidArray = (name: string) =>
  uuid(name)
    .array()
    .notNull()
    .default(sql`'{}'::uuid[]`);

/**
 * 知识条目（PRD 11.1、R-KB-01～03，规格 3.7；待办 20）：
 * - 适用范围：店铺（空为全部店铺）、语言（至少一种）、渠道（空为全部）、意图（空为全部意图）、有效期（到期日，北京时间，当天仍有效；
 *   空为长期有效，政策规则必填）；
 * - 状态：只有 active 参与检索，而且还要没过有效期（按当前时刻在查询里判，不只靠每天的 knowledge.expiry_reminders 把它置成
 *   expired）。待审核、退回的是还没生效过的新条目；已生效的条目改了要审核时，条目不动（旧版继续生效），待审的内容在 review；
 * - 版本：每次改动（改内容、续期、停用、重新启用）加 1，同时存一行 entry_version；嵌入、到期提醒、过期不加；
 * - 嵌入：标题 + 正文 + 适用意图的名称，模型名与这段文字的哈希一起记，哪些要重算由它判（换模型、改内容）；没算出来的为空，
 *   由 knowledge.embed_entries 补（不挡保存）。量级几百条，向量比较精确扫描，不建 HNSW / IVFFlat 索引。
 */
export const entry = knowledgeSchema.table(
  'entry',
  {
    id: primaryId(),
    layer: text('layer', { enum: knowledgeLayers }).notNull(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    storeIds: uuidArray('store_ids'),
    languages: text('languages', { enum: replyLanguages })
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    channels: text('channels', { enum: knowledgeChannels })
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    intents: text('intents')
      .array()
      .$type<Intent[]>()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** 负责人（成员 id）；✦ 起草、还没审的为空 */
    ownerId: uuid('owner_id'),
    validUntil: date('valid_until', { mode: 'string' }),
    status: text('status', { enum: knowledgeEntryStatuses }).notNull(),
    source: text('source', { enum: knowledgeReviewSources }).notNull(),
    embedding: vector('embedding', { dimensions: EMBEDDING_DIMENSIONS }),
    embeddingModel: text('embedding_model'),
    /** 算嵌入的那段文字的 SHA-256 */
    embeddingHash: text('embedding_hash'),
    /** 已为哪个到期日提醒过负责人（续期后到期日变了，会再提醒） */
    expiryRemindedFor: date('expiry_reminded_for', { mode: 'string' }),
    createdAt: timestamptz('created_at').notNull(),
    updatedAt: timestamptz('updated_at').notNull(),
    version: version(),
  },
  (t) => [
    index('entry_status_layer_idx').on(t.status, t.layer),
    check(
      'entry_policy_valid_until_check',
      sql`${t.layer} <> 'policy' OR ${t.validUntil} IS NOT NULL OR ${t.status} IN ('pending_review', 'returned')`,
    ),
    check(
      'entry_active_owner_check',
      sql`${t.status} IN ('pending_review', 'returned') OR ${t.ownerId} IS NOT NULL`,
    ),
    check(
      'entry_embedding_check',
      sql`(${t.embedding} IS NULL) = (${t.embeddingModel} IS NULL) AND (${t.embedding} IS NULL) = (${t.embeddingHash} IS NULL)`,
    ),
  ],
);

/** 条目的每一版（规格 3.7）：内容、状态与改的人；草稿与调用记录里的 K<条目 id>@<版本> 按它查当时的内容 */
export const entryVersion = knowledgeSchema.table(
  'entry_version',
  {
    entryId: uuid('entry_id')
      .notNull()
      .references(() => entry.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    content: jsonb('content').$type<KnowledgeDraft>().notNull(),
    status: text('status', { enum: knowledgeEntryStatuses }).notNull(),
    changedAt: timestamptz('changed_at').notNull(),
    changedByName: text('changed_by_name').notNull(),
  },
  (t) => [primaryKey({ columns: [t.entryId, t.version] })],
);

/** 待审核里 ✦ 起草的原稿（R-AI-01：生成时间与依据；改后通过也留着，K12「保留 AI 原稿」） */
export interface ReviewAiDraft {
  readonly title: string;
  readonly body: string;
  readonly at: string;
  /** 「依据 李婷发出的回复」的依据：来源工单、回信或缺口簇 */
  readonly basis: string;
  /** FAQ 候选：坐席改之前的 ✦ 问答 */
  readonly faq?: FaqDraft;
  /** 缺口起草：每周一系统自动起草的为 true，知识库负责人点的为 false */
  readonly automatic?: boolean;
}

/**
 * 待审核（R-KB-03、K12）：FAQ 候选、✦ 缺口起草、✦ 种子起草、人工修改的政策规则，与相近合并成的「建议修改」。
 * - 新条目：同时建一条 pending_review 的 entry（不参与检索），通过才置 active；
 * - 改已有条目（base_version 有值）：条目不动、旧版继续生效，通过后改原条目、版本加 1；
 * - layer 是分派依据（reviewerRoleOf），与 draft.layer 一致；
 * - source_ref 是系统建的候选的幂等键（系统提议：状态变更记录 id；缺口起草：簇 id 与第几次），同一来源重来不重复建。
 */
export const review = knowledgeSchema.table(
  'review',
  {
    id: primaryId(),
    entryId: uuid('entry_id')
      .notNull()
      .references(() => entry.id, { onDelete: 'cascade' }),
    /** 改已有条目时，提交那一刻条目的版本；新条目为空 */
    baseVersion: integer('base_version'),
    source: text('source', { enum: knowledgeReviewSources }).notNull(),
    systemProposed: boolean('system_proposed').notNull().default(false),
    layer: text('layer', { enum: knowledgeLayers }).notNull(),
    draft: jsonb('draft').$type<KnowledgeDraft>().notNull(),
    ai: jsonb('ai').$type<ReviewAiDraft>(),
    /** 来源工单（FAQ 候选） */
    ticketId: uuid('ticket_id'),
    ticketNumber: text('ticket_number'),
    /** 来源缺口簇（✦ 缺口起草） */
    clusterId: uuid('cluster_id'),
    /** 来源的写法（「回放 · 来信 23 封与回信」）；能从别的列推出的不写 */
    sourceNote: text('source_note'),
    sourceRef: text('source_ref'),
    submitterId: uuid('submitter_id'),
    submitterName: text('submitter_name'),
    submittedAt: timestamptz('submitted_at').notNull(),
    status: text('status', { enum: knowledgeReviewStatuses }).notNull(),
    reviewerId: uuid('reviewer_id'),
    reviewerName: text('reviewer_name'),
    reviewedAt: timestamptz('reviewed_at'),
    /** 退回或撤下的原因 */
    reason: text('reason'),
    version: version(),
  },
  (t) => [
    index('review_status_layer_idx').on(t.status, t.layer, t.submittedAt),
    index('review_ticket_idx').on(t.ticketId),
    index('review_cluster_idx').on(t.clusterId),
    uniqueIndex('review_source_ref_key').on(t.sourceRef),
    check('review_returned_check', sql`${t.status} <> 'returned' OR ${t.reason} IS NOT NULL`),
  ],
);

/**
 * 条目被草稿引用的记录（P16「30 天命中」「引用它的最近工单」；第 21 张起草时经 recordCitations 写）：一封草稿引用一个条目记一行
 */
export const entryCitation = knowledgeSchema.table(
  'entry_citation',
  {
    id: primaryId(),
    entryId: uuid('entry_id')
      .notNull()
      .references(() => entry.id, { onDelete: 'cascade' }),
    entryVersion: integer('entry_version').notNull(),
    ticketNumber: text('ticket_number').notNull(),
    /** 草稿（一封草稿只记一次） */
    draftRef: text('draft_ref').notNull(),
    citedAt: timestamptz('cited_at').notNull(),
  },
  (t) => [
    uniqueIndex('entry_citation_draft_key').on(t.entryId, t.draftRef),
    index('entry_citation_cited_idx').on(t.citedAt),
  ],
);

/**
 * 知识缺口的簇（R-KB-04、K13）：同站点、同语言里问同一件事的缺口。每周一聚类（ai.knowledge_weekly），新出现的簇由系统 ✦ 起草
 * （每周最多 10 条）。关联已有条目（含草稿审核通过）或「无需处理」后关闭，不再显示；之后再有人问，按新簇重新出现。
 */
export const gapCluster = knowledgeSchema.table(
  'gap_cluster',
  {
    id: primaryId(),
    name: text('name').notNull(),
    site: text('site', { enum: sites }).notNull(),
    language: text('language', { enum: replyLanguages }).notNull(),
    /** 第一次聚出来的那一周（周一的日期，ai.knowledge_weekly 的业务日期） */
    week: date('week', { mode: 'string' }).notNull(),
    status: text('status', { enum: gapClusterStatuses }).notNull().default('open'),
    linkedEntryIds: uuidArray('linked_entry_ids'),
    /** 起草走到哪：还没起草、起草中、没生成出来；起草好的看 review（同一簇未审的那条） */
    draftStatus: text('draft_status', { enum: ['none', 'drafting', 'failed'] })
      .notNull()
      .default('none'),
    /** 第几次起草（草稿的幂等键的一段；「重新起草」加 1） */
    draftRound: integer('draft_round').notNull().default(0),
    draftStartedAt: timestamptz('draft_started_at'),
    resolvedAt: timestamptz('resolved_at'),
    resolvedByName: text('resolved_by_name'),
    createdAt: timestamptz('created_at').notNull(),
    updatedAt: timestamptz('updated_at').notNull(),
    version: version(),
  },
  (t) => [
    index('gap_cluster_status_idx').on(t.status, t.site, t.language),
    check(
      'gap_cluster_linked_check',
      sql`${t.status} <> 'linked' OR cardinality(${t.linkedEntryIds}) > 0`,
    ),
  ],
);

/**
 * 知识缺口（R-KB-04、K13；规格 3.7）：来源工单、原因与来信片段（客户写的原文，是不可信内容；K13 的「问题」就是它）。
 * 同一来源（原因 + source_ref，例如一次转人工的状态变更记录、一封草稿）只记一次。
 */
export const gap = knowledgeSchema.table(
  'gap',
  {
    id: primaryId(),
    reason: text('reason', { enum: gapReasons }).notNull(),
    sourceRef: text('source_ref').notNull(),
    ticketId: uuid('ticket_id').notNull(),
    ticketNumber: text('ticket_number').notNull(),
    storeId: uuid('store_id').notNull(),
    site: text('site', { enum: sites }).notNull(),
    language: text('language', { enum: replyLanguages }).notNull(),
    /** 来信片段 */
    excerpt: text('excerpt').notNull(),
    occurredAt: timestamptz('occurred_at').notNull(),
    clusterId: uuid('cluster_id').references(() => gapCluster.id),
    /** 撤回的时刻（来源的操作被撤销） */
    withdrawnAt: timestamptz('withdrawn_at'),
    createdAt: timestamptz('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('gap_source_key').on(t.reason, t.sourceRef),
    index('gap_cluster_idx').on(t.clusterId),
    index('gap_occurred_idx').on(t.occurredAt),
  ],
);

/** 每周聚类的结果（ai.knowledge_weekly 按周一的日期幂等）：新增几个缺口、聚成几类新簇、自动起草了几类 */
export const gapWeek = knowledgeSchema.table('gap_week', {
  week: date('week', { mode: 'string' }).primaryKey(),
  gaps: integer('gaps').notNull(),
  clusters: integer('clusters').notNull(),
  drafted: integer('drafted').notNull(),
  clusteredAt: timestamptz('clustered_at').notNull(),
  /** 周汇总通知发出的时刻（没有新增的不发，也记） */
  notifiedAt: timestamptz('notified_at'),
});
