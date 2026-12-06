import {
  actionExecutors,
  actionPlatforms,
  actionRiskLevels,
  callOutcomes,
  connectionPlatforms,
  fallbackHardRuleResults,
  modelBreakerStates,
  modelCallOutcomes,
  modelCallTiers,
  modelThinkings,
  modelUses,
  unifiedActions,
} from '@forcome/contracts';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  customType,
  index,
  integer,
  jsonb,
  numeric,
  pgSchema,
  primaryKey,
  text,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { primaryId, timestamptz } from '../core';

/** integration 模块的数据库 schema（一个模块一个 schema，ADR 0006）；表随各期待办加入 */
export const integrationSchema = pgSchema('integration');

/**
 * 外部调用记录（规格 integration「每次外部调用写一条调用记录」、ADR 0009，待办 09）：真实现经出站 HTTP 客户端工厂的每次调用
 * 一行——系统、动作、店铺、耗时、状态码、请求与响应摘要，供排错（第一期没有查看页面，查库；P26 随第二期）。
 * Fake 不是外部调用，不记。摘要只截前一段，访问凭证与密钥不写进来（请求摘要写方法与地址，查询参数里像凭证的值换成 ***）。
 */
export const callRecord = integrationSchema.table(
  'call_record',
  {
    id: primaryId(),
    /** 外部系统名（gmail、gmail_push、dingtalk、exchange_rate…） */
    system: text('system').notNull(),
    /** 动作（接口），如 users.history.list */
    operation: text('operation').notNull(),
    /** 店铺级客户端的店铺；全局客户端为空 */
    storeId: uuid('store_id'),
    startedAt: timestamptz('started_at').notNull(),
    durationMs: integer('duration_ms').notNull(),
    /** 结果：成功 / 接口返回错误 / 超时 / 网络错误 / 写操作守卫拦下、没有发出（第 7 片，规格 1.7） */
    outcome: text('outcome', { enum: callOutcomes }).notNull(),
    /** HTTP 状态码；没有响应（超时、网络错误）为空 */
    status: integer('status'),
    /** 请求摘要：方法与地址（查询参数里像凭证的值换成 ***） */
    request: text('request').notNull(),
    /** 响应摘要：响应体的前一段，或错误说明 */
    response: text('response'),
    /** 店铺邮箱的调用（Gmail、IMAP、SMTP）：哪个邮箱（小写），K26 按它筛（规格 K26「店铺邮箱另带该邮箱」，第 09 张）；别的为空 */
    mailbox: text('mailbox'),
    /** 统一动作里发的调用：意图记录的幂等键（规格 3.2，第 7 片）；别处的调用为空 */
    idempotencyKey: text('idempotency_key'),
    /** 统一动作里发的调用：关联的工单 */
    ticketId: uuid('ticket_id'),
    /** 统一动作里发的调用：关联的审批项 */
    approvalItemId: uuid('approval_item_id'),
  },
  (t) => [
    index('call_record_system_started_idx').on(t.system, t.startedAt),
    // K26 按时间倒序翻页、90 天清理按时间删（第 7 片）
    index('call_record_started_idx').on(t.startedAt),
    // K26 按店铺邮箱筛（第 09 张）
    index('call_record_mailbox_started_idx').on(t.mailbox, t.startedAt),
  ],
);

/** bytea 列（在 JS 中是 Buffer） */
const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'bytea' });

/**
 * 动态凭据（ADR 0013「动态凭据用主密钥 AES-GCM 加密存库，只有 integration 能解密」，待办 11）：按「外部系统 × 店铺」一行，
 * 如各 Shopify 店铺的访问令牌（24 小时过期、每 20 小时提前换新）；SP-API 刷新令牌随 12。密文用主密钥 CREDENTIAL_MASTER_KEY
 * 以 AES-256-GCM 加密（随机 12 字节 IV、16 字节认证标签，附加数据为「系统:店铺」，换了行就解不开），库里没有明文。
 */
export const credential = integrationSchema.table(
  'credential',
  {
    id: primaryId(),
    /** 外部系统名（shopify…） */
    system: text('system').notNull(),
    storeId: uuid('store_id').notNull(),
    ciphertext: bytea('ciphertext').notNull(),
    iv: bytea('iv').notNull(),
    authTag: bytea('auth_tag').notNull(),
    /** 换到这个凭据的时刻（按它决定何时提前换新） */
    issuedAt: timestamptz('issued_at').notNull(),
    /** 平台说的过期时刻 */
    expiresAt: timestamptz('expires_at').notNull(),
    updatedAt: timestamptz('updated_at').notNull(),
  },
  (t) => [unique('credential_system_store_key').on(t.system, t.storeId)],
);

/**
 * 163 企业邮箱的客户端授权码（ADR 0015，待办 35）：按进线邮箱地址一行，管理员在 P18 店铺抽屉里填写，只写不读——接口只说有没有保存，
 * 明文只有 IMAP 的真实现读得到。用主密钥 CREDENTIAL_MASTER_KEY 以 AES-256-GCM 加密（同 credential，附加数据为「qiye163:邮箱地址」，
 * 密文搬到别的行就解不开）。与进线邮箱行分开存、按地址关联（编辑店铺时进线邮箱整行替换，授权码要留着）；删掉邮箱或改成 Gmail 时随保存删除。
 * 主密钥换了或密文被改：解密失败当作没有授权码，该邮箱为「未连接」，要管理员重新填写
 */
export const mailboxCredential = integrationSchema.table(
  'mailbox_credential',
  {
    id: primaryId(),
    /** 进线邮箱地址（小写） */
    address: text('address').notNull(),
    ciphertext: bytea('ciphertext').notNull(),
    iv: bytea('iv').notNull(),
    authTag: bytea('auth_tag').notNull(),
    /** 最近一次填写的时刻：常驻连接据此知道授权码换了、要重连 */
    updatedAt: timestamptz('updated_at').notNull(),
  },
  (t) => [unique('mailbox_credential_address_key').on(t.address)],
);

/**
 * 意图记录的状态（规格 1.2、3.2）：提交中（已记意图、调用还没回写）、已接受（只用于 163 SMTP：服务器返回 250、APPEND 还没补写，第 09 张）、
 * 成功、等异步回执（Feeds、积加补单）、可重试的失败、不可重试的失败、结果不明
 */
export const actionAttemptStatuses = [
  'submitting',
  'accepted',
  'succeeded',
  'pending',
  'failed_retryable',
  'failed_permanent',
  'unknown',
] as const;
export type ActionAttemptStatus = (typeof actionAttemptStatuses)[number];

/** 意图记录的对象：审批项（执行审批单的动作）、发信记录（发信，第 09 张）、「发出后 · 不需审批」组的一行（订单备注，按发信记录） */
export const actionSubjectTypes = ['approval_item', 'outbound', 'post_send'] as const;
export type ActionSubjectType = (typeof actionSubjectTypes)[number];

/**
 * 外部写动作与发信的意图记录（规格 1.2「外部写动作先记意图再调用」、3.2，M-05、N-S11；ADR 0009 修订第 7 片落地）：
 * 一个幂等键一行。调用前在独立事务里插入 submitting 并提交，调用返回后在另一个事务里条件回写结果与外部回执；
 * 进程在两者之间崩溃，留下的就是 submitting 而没有结果的行，下一次运行判死后先对账（runAction，actions.ts）。
 * 外部回执（feedId、补单号、Shopify 退款 id、Message-ID）记在这里，Feeds 的「幂等键 → feedId」不另建映射表。
 * 请求摘要只存动作的输入（适配器不收凭证与令牌；actions.test 断言），另存规范化输入的摘要（同键不同输入是编程错误）
 */
export const actionAttempt = integrationSchema.table(
  'action_attempt',
  {
    id: primaryId(),
    /** 幂等键：审批项 id + 人工重试序号（approval_item:<id>:<序号>），发出后组为发信记录 id + 行号（post_send:<id>:<行号>） */
    idempotencyKey: text('idempotency_key').notNull(),
    /** 动作名（11.3 的 10 个动作；调用记录的 operation 是接口名，不是它） */
    action: text('action').notNull(),
    subjectType: text('subject_type', { enum: actionSubjectTypes }).notNull(),
    subjectId: uuid('subject_id').notNull(),
    storeId: uuid('store_id'),
    ticketId: uuid('ticket_id'),
    /** 发起的成员；系统发起为空 */
    actorId: uuid('actor_id'),
    /** 请求摘要：动作的输入（不含凭证） */
    request: jsonb('request').notNull(),
    /** 规范化输入（键排序的 JSON）的 SHA-256 */
    inputDigest: text('input_digest').notNull(),
    status: text('status', { enum: actionAttemptStatuses }).notNull(),
    /** 这个键下发起过几次调用（自动重试复用同一个键，每次加 1）；回写带它做条件 */
    tries: integer('tries').notNull(),
    /** 最近一次调用开始的时刻（对账的「提交后多久」从它算） */
    submittedAt: timestamptz('submitted_at').notNull(),
    /** 到了终态（成功、不可重试的失败）的时刻 */
    completedAt: timestamptz('completed_at'),
    /** 外部回执 */
    receipt: jsonb('receipt').$type<Record<string, unknown>>(),
    /** 最近一次失败或结果不明的说明 */
    lastError: text('last_error'),
    /** 最近一次对账：查到 / 查不到 */
    reconcileResult: text('reconcile_result', { enum: ['found', 'not_found'] }),
    reconciledAt: timestamptz('reconciled_at'),
    createdAt: timestamptz('created_at').notNull(),
    /** 最近一次活动（插入、抢占、回写）：submitting 判死看它（调用超时 + 宽限），抢占带读到的值 */
    updatedAt: timestamptz('updated_at').notNull(),
  },
  (t) => [
    unique('action_attempt_idempotency_key_key').on(t.idempotencyKey),
    check(
      'action_attempt_status_check',
      sql`${t.status} IN ('submitting', 'accepted', 'succeeded', 'pending', 'failed_retryable', 'failed_permanent', 'unknown')`,
    ),
    check(
      'action_attempt_subject_type_check',
      sql`${t.subjectType} IN ('approval_item', 'outbound', 'post_send')`,
    ),
    check('action_attempt_tries_check', sql`${t.tries} >= 1`),
    // 审批的兜底扫描与执行按对象取最近的意图记录
    index('action_attempt_subject_idx').on(t.subjectType, t.subjectId),
    // 没到终态的（提交中、已接受、等回执、结果不明）给兜底扫描
    index('action_attempt_open_idx')
      .on(t.status, t.updatedAt)
      .where(sql`${t.status} IN ('submitting', 'accepted', 'pending', 'unknown')`),
  ],
);

/** 额度：本月总额、已用与读到的时刻（ISO） */
export interface ConnectionQuota {
  readonly total: number;
  readonly used: number;
  readonly checkedAt: string;
}

/**
 * 积加与 17TRACK 的连接状态（规格 3.2、6.2「连接状态」第五轮，PRD 6.9、E-01；ADR 0009 修订第 7 片落地）：按「平台 × 店铺」一行，
 * 17TRACK 不分店铺（店铺为空）。只看该数据源自己已有的周期调用（积加 integration.jijia_poll、17TRACK integration.tracking_poll，
 * 第 23、17 张接上），不设探测任务：连续 3 次失败为连接异常，超过延迟阈值（积加 10 分钟、17TRACK 5 小时）为延迟，一次成功清零。
 * 写动作自身的失败不计入
 */
export const connectionHealth = integrationSchema.table(
  'connection_health',
  {
    id: primaryId(),
    platform: text('platform', { enum: connectionPlatforms }).notNull(),
    /** 积加按店铺；17TRACK 不分店铺为空 */
    storeId: uuid('store_id'),
    lastSuccessAt: timestamptz('last_success_at'),
    consecutiveFailures: integer('consecutive_failures').notNull().default(0),
    /** 这一串连续失败的第 1 次（卡片「10:05 起连续 3 次」、横幅的时刻） */
    failingSince: timestamptz('failing_since'),
    /** 最近一次失败的原因（排错用） */
    lastError: text('last_error'),
    /**
     * 最近一轮周期调用顺带读到的额度（只有 17TRACK，第 17 张：tracking_poll 每轮查一次；P18 卡「本月额度 3,100 / 10,000」，
     * P26 配额随第 60 张）。查额度失败时保留上一次的
     */
    quota: jsonb('quota').$type<ConnectionQuota>(),
    createdAt: timestamptz('created_at').notNull(),
    updatedAt: timestamptz('updated_at').notNull(),
  },
  (t) => [
    unique('connection_health_platform_store_key').on(t.platform, t.storeId).nullsNotDistinct(),
    check('connection_health_platform_check', sql`${t.platform} IN ('jijia', 'track17')`),
  ],
);

/**
 * 动作映射（P22，规格 3.2「`integration.action_mapping`」；待办 23）：「统一动作 × 平台 → 执行方式」，带风险等级与版本。
 * 只存管理员保存过的格：没保存过的取契约里的默认映射（ACTION_MAPPING_DEFAULTS，原型 SettingsActions），所以没有种子数据；
 * 风险等级只能全局配置（P22 校验），存的是保存时的全局值，读时以契约 ACTION_RISK_LEVELS 为准。
 * 底部统一保存：一批改动在一个事务里按版本条件写入，任何一格版本对不上整批 409，记一条审计
 */
export const actionMapping = integrationSchema.table(
  'action_mapping',
  {
    id: primaryId(),
    action: text('action', { enum: unifiedActions }).notNull(),
    platform: text('platform', { enum: actionPlatforms }).notNull(),
    /** 执行方式：接口（sp_api、shopify_admin、jijia…）或人工操作清单（manual_task） */
    executor: text('executor', { enum: actionExecutors }).notNull(),
    riskLevel: text('risk_level', { enum: actionRiskLevels }).notNull(),
    /** 保存过几次（乐观并发，从 1 开始，同各表的 version 列） */
    version: integer('version').notNull().default(1),
    updatedBy: uuid('updated_by'),
    updatedAt: timestamptz('updated_at').notNull(),
  },
  (t) => [
    unique('action_mapping_action_platform_key').on(t.action, t.platform),
    check('action_mapping_platform_check', sql`${t.platform} IN ('amazon', 'shopify')`),
    check(
      'action_mapping_executor_check',
      sql`${t.executor} IN ('sp_api', 'shopify_admin', 'jijia', 'track17', 'mailbox', 'system', 'manual_task', 'unsupported')`,
    ),
    check('action_mapping_version_check', sql`${t.version} >= 1`),
  ],
);

// ---------------------------------------------------------------- 模型网关（合并期第 6 片，规格 3.2、4.6，待办 07）

/** 一个模型的单价（美元 / 百万 token）：输入（没命中缓存）、缓存命中的输入、输出（含推理） */
export interface ModelPrice {
  readonly input: number;
  readonly cachedInput: number;
  readonly output: number;
}

/**
 * 用途配置（规格 3.2，P25）：每个用途一行——主模型、备用模型（留空为 null）、思考开关、输出上限、后台一档的单次时限、提示词版本、
 * 模式版本（embed、rerank 没有的为 null）；单价按模型名记（换模型不丢价，算成本用）；triage、draft、check 另有备用的硬规则层结果
 * （由 ai 跑完写回，第 48 张；记跑的是哪个备用，改了备用就不算数）。改动经 P25 保存栏，带行版本做乐观并发
 */
export const modelUse = integrationSchema.table(
  'model_use',
  {
    id: primaryId(),
    use: text('use', { enum: modelUses }).notNull(),
    primaryModel: text('primary_model').notNull(),
    fallbackModel: text('fallback_model'),
    thinking: text('thinking', { enum: modelThinkings }),
    maxOutputTokens: integer('max_output_tokens'),
    timeoutSeconds: integer('timeout_seconds').notNull(),
    promptVersion: text('prompt_version'),
    schemaVersion: text('schema_version'),
    /** 提示词版本最近一次切换的时刻与成员（K28「v9 · 09-08 刘洋」）；种子写入时为空 */
    promptVersionSetAt: timestamptz('prompt_version_set_at'),
    promptVersionSetBy: uuid('prompt_version_set_by'),
    /** 切换人的姓名快照（integration 不读成员表） */
    promptVersionSetByName: text('prompt_version_set_by_name'),
    /** 单价：{ 模型名: { input, cachedInput, output } }（美元 / 百万 token）；没有单价的模型不算成本 */
    prices: jsonb('prices').$type<Record<string, ModelPrice>>().notNull(),
    enabled: boolean('enabled').notNull().default(true),
    fallbackHardRule: text('fallback_hard_rule', { enum: fallbackHardRuleResults }),
    fallbackHardRuleAt: timestamptz('fallback_hard_rule_at'),
    fallbackHardRuleModel: text('fallback_hard_rule_model'),
    version: integer('version').notNull().default(1),
    updatedAt: timestamptz('updated_at').notNull(),
    updatedBy: uuid('updated_by'),
  },
  (t) => [
    unique('model_use_use_key').on(t.use),
    check('model_use_timeout_check', sql`${t.timeoutSeconds} > 0`),
    check(
      'model_use_hard_rule_check',
      sql`${t.fallbackHardRule} IS NULL OR ${t.fallbackHardRule} IN ('passed', 'failed')`,
    ),
  ],
);

/**
 * 熔断（规格 4.6）：「用途 × 模型」一行，api 与 worker 共用。closed →（最近 5 分钟熔断样本失败 ≥ 5 且失败率 ≥ 50%）→ open（记打开时刻、
 * 打开原因与试探时刻 = 打开 + 30 分钟）→ 到点后第一个调用条件更新抢到 half_open 去试探（probe_started_at）→ 成功 closed、失败重新 open。
 * 试探调用超过时限没回写的，过了时限 + 1 分钟可以再抢。行在第一次需要时插入
 */
export const modelBreaker = integrationSchema.table(
  'model_breaker',
  {
    id: primaryId(),
    use: text('use', { enum: modelUses }).notNull(),
    model: text('model').notNull(),
    state: text('state', { enum: modelBreakerStates }).notNull(),
    openedAt: timestamptz('opened_at'),
    probeAt: timestamptz('probe_at'),
    probeStartedAt: timestamptz('probe_started_at'),
    /** 打开时最近 5 分钟的样本：失败次数、总数、各种失败的次数（P25 横幅「5 分钟内超时 6 次」） */
    openReason: jsonb('open_reason').$type<{
      failures: number;
      total: number;
      byOutcome: Record<string, number>;
    }>(),
    updatedAt: timestamptz('updated_at').notNull(),
  },
  (t) => [
    unique('model_breaker_use_model_key').on(t.use, t.model),
    check('model_breaker_state_check', sql`${t.state} IN ('closed', 'open', 'half_open')`),
  ],
);

/** 熔断状态的变化（P26「近 24h 切换」按打开的次数算；排错用） */
export const modelBreakerChange = integrationSchema.table(
  'model_breaker_change',
  {
    id: primaryId(),
    use: text('use', { enum: modelUses }).notNull(),
    model: text('model').notNull(),
    fromState: text('from_state', { enum: modelBreakerStates }).notNull(),
    toState: text('to_state', { enum: modelBreakerStates }).notNull(),
    at: timestamptz('at').notNull(),
  },
  (t) => [index('model_breaker_change_at_idx').on(t.at)],
);

/**
 * 模型调用的元数据（规格 3.2，ADR 0012 修订 2026-12-04 第二批；长期保留）：每次 HTTP 调用一行。熔断样本只取「这次尝试在这个模型上的
 * 最终结果」（breaker_sample；校验不合格带错误重试的第一次、关思考重试前那次不算），请求错误与调用方停止不算
 */
export const modelCall = integrationSchema.table(
  'model_call',
  {
    id: primaryId(),
    use: text('use', { enum: modelUses }).notNull(),
    tier: text('tier', { enum: modelCallTiers }).notNull(),
    /** 请求的模型（配置名）与响应返回的实际型号（没有响应为空） */
    requestedModel: text('requested_model').notNull(),
    actualModel: text('actual_model'),
    /** 是否打的备用模型 */
    fallback: boolean('fallback').notNull(),
    /** 本封第几次尝试（E-03 时间线，调用方传）；界面一档与批量为空 */
    attempt: integer('attempt'),
    /** 一次尝试里的重试：校验不合格带错误重试、输出被截断关思考重试；第一次调用为空 */
    retryKind: text('retry_kind', { enum: ['validation', 'length'] }),
    promptVersion: text('prompt_version'),
    schemaVersion: text('schema_version'),
    /** 这次请求的思考开关（界面一档固定关） */
    thinking: text('thinking', { enum: modelThinkings }),
    startedAt: timestamptz('started_at').notNull(),
    /** 首字耗时（流式调用）与总耗时 */
    firstTokenMs: integer('first_token_ms'),
    durationMs: integer('duration_ms').notNull(),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    reasoningTokens: integer('reasoning_tokens'),
    cachedInputTokens: integer('cached_input_tokens'),
    /** 成本（美元）；没有单价为空 */
    costUsd: numeric('cost_usd', { precision: 14, scale: 8 }),
    /** 停止原因（finish_reason，如 stop、tool-calls、length） */
    finishReason: text('finish_reason'),
    outcome: text('outcome', { enum: modelCallOutcomes }).notNull(),
    httpStatus: integer('http_status'),
    /** 失败的说明（不含令牌） */
    error: text('error'),
    /** 结构化校验：通过 / 不合格；不是结构化输出为空 */
    validation: text('validation', { enum: ['passed', 'failed'] }),
    breakerSample: boolean('breaker_sample').notNull(),
    /** 上下文清单：知识条目与版本、订单快照哈希（ai 给） */
    manifest: jsonb('manifest').$type<Record<string, unknown>>(),
    /** 事后补的标记：代码改判、补查、改写（ai 经 markModelCalls 写） */
    flags: text('flags')
      .array()
      .notNull()
      .default(sql`ARRAY[]::text[]`),
    /** 试运行分在哪一侧 */
    trialSide: text('trial_side'),
    ticketId: uuid('ticket_id'),
    messageId: uuid('message_id'),
    draftId: uuid('draft_id'),
    aftersalesId: uuid('aftersales_id'),
    pipelineRunId: uuid('pipeline_run_id'),
  },
  (t) => [
    // K26 按时间倒序翻页
    index('model_call_started_idx').on(t.startedAt),
    // P25 近 24 小时按用途统计、熔断按「用途 × 模型」取最近 5 分钟的样本
    index('model_call_use_model_started_idx').on(t.use, t.requestedModel, t.startedAt),
    index('model_call_message_idx').on(t.messageId),
  ],
);

/** 模型调用的正文（提示词与响应全文；30 天，每天 integration.purge_call_records 清理，规格 1.6） */
export const modelCallBody = integrationSchema.table(
  'model_call_body',
  {
    callId: uuid('call_id')
      .primaryKey()
      .references(() => modelCall.id, { onDelete: 'cascade' }),
    /** 冗余调用开始时刻：按它清理 */
    startedAt: timestamptz('started_at').notNull(),
    request: jsonb('request').notNull(),
    response: jsonb('response'),
  },
  (t) => [index('model_call_body_started_idx').on(t.startedAt)],
);

/** 「用途 × 请求模型」最近一次看到的实际型号与首次看到的时刻（规格 3.2、4.6；变了发 integration.model_drift_detected） */
export const modelObserved = integrationSchema.table(
  'model_observed',
  {
    use: text('use', { enum: modelUses }).notNull(),
    requestedModel: text('requested_model').notNull(),
    actualModel: text('actual_model').notNull(),
    firstSeenAt: timestamptz('first_seen_at').notNull(),
    lastSeenAt: timestamptz('last_seen_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.use, t.requestedModel] })],
);

/**
 * AI 起草的可用（规格 4.6、PRD E-03）：一行。triage 或 draft 任一用途主备都不可用时记起始时刻；满 10 分钟发
 * integration.model_availability_changed{ available: false } 并记发出时刻，恢复时发 { available: true }，同一次故障只发一次
 */
export const modelAvailability = integrationSchema.table('model_availability', {
  id: text('id').primaryKey(),
  unavailableSince: timestamptz('unavailable_since'),
  announcedAt: timestamptz('announced_at'),
  /** 不可用的用途（triage、draft） */
  uses: text('uses')
    .array()
    .notNull()
    .default(sql`ARRAY[]::text[]`),
  updatedAt: timestamptz('updated_at').notNull(),
});
