import {
  adapterModes,
  archivedReasons,
  mailProviders,
  messageDirections,
  messageSources,
  outboundStatuses,
  platforms,
  replyTypes,
  sites,
  ticketChannels,
  type ReplyContent,
} from '@forcome/contracts';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgSchema,
  primaryKey,
  text,
  unique,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { primaryId, timestamptz, version } from '../core';
import { ruleSources, senderRuleKinds } from './recognition';
import type { InlineImageRef } from './reply-compose';

/** channel 模块的数据库 schema（一个模块一个 schema，ADR 0006）；表随各期待办加入 */
export const channelSchema = pgSchema('channel');

/**
 * 店铺（PRD 11.1 Store、P18、K8）：来信按进线邮箱识别店铺，订单在店铺内匹配，成员按店铺授权数据范围。
 * 第一期没有签名与覆盖配置（第二阶段起再加列）。店铺名不分大小写唯一。不做物理删除。
 */
export const store = channelSchema.table(
  'store',
  {
    id: primaryId(),
    name: text('name').notNull(),
    platform: text('platform', { enum: platforms }).notNull(),
    /** 站点（多选，按 US · CA · MX 排序） */
    sites: text('sites', { enum: sites }).array().notNull(),
    /** 默认站点：无订单的来信按它归站点（D-23），是 sites 之一 */
    defaultSite: text('default_site', { enum: sites }).notNull(),
    /** 平台标识：亚马逊卖家 ID / Shopify 店铺域名 */
    platformId: text('platform_id').notNull(),
    /** 数据来源：真实接口 / 模拟数据（Fake，只在非生产环境可设，ADR 0009 修订）；店铺级客户端按它选择 */
    adapterMode: text('adapter_mode', { enum: adapterModes }).notNull(),
    /**
     * 签名（K8，合并期待办 12；R-ST-03、R-ST-04：只有店铺层、只在 P18 抽屉维护）：发信组装时正文之后空一行接上；为空不接签名
     */
    signature: text('signature'),
    createdAt: timestamptz('created_at').notNull(),
    updatedAt: timestamptz('updated_at').notNull(),
    /** 最近一次保存的人（姓名快照，G7「这条记录刚被某人修改」用）；示例数据等系统写入为空 */
    updatedByName: text('updated_by_name'),
    version: version(),
  },
  (t) => [uniqueIndex('store_name_key').on(sql`lower(${t.name})`)],
);

/**
 * 店铺的进线邮箱（可多个，含别名，D-26）：寄到这些地址的来信归到该店铺。地址存小写，全表唯一——
 * 一个地址只能属于一个店铺（P18「校验」）。编辑店铺时按新的列表整体替换。
 * 服务商（D-28，待办 35）：Gmail 或 163 企业邮箱；163 企业邮箱另有 IMAP 与 SMTP 的服务器与端口（Gmail 为空；SMTP 两列随
 * 发信加，规格 3.5、K8 完整版，待办 09），客户端授权码按地址加密存在 integration.mailbox_credential（只写不读，ADR 0015）。
 */
export const storeMailbox = channelSchema.table(
  'store_mailbox',
  {
    id: primaryId(),
    storeId: uuid('store_id')
      .notNull()
      .references(() => store.id),
    address: text('address').notNull(),
    /** 在店铺里的显示顺序，从 0 开始 */
    position: integer('position').notNull(),
    /** 服务商：gmail / qiye163（迁移 0037 加列、0038 给已有的行补 gmail、0039 改为必填） */
    provider: text('provider', { enum: mailProviders }).notNull(),
    /** 163 企业邮箱的 IMAP 服务器（小写）与端口；Gmail 为空 */
    imapHost: text('imap_host'),
    imapPort: integer('imap_port'),
    /**
     * 163 企业邮箱的 SMTP 服务器（小写）与端口（发信，规格 3.5）；Gmail 为空。迁移 0049 加列、0050 按 IMAP 服务器推出回填
     * （imap… → smtp…，端口 465）、0051 并进表约束
     */
    smtpHost: text('smtp_host'),
    smtpPort: integer('smtp_port'),
    createdAt: timestamptz('created_at').notNull(),
  },
  (t) => [
    unique('store_mailbox_address_key').on(t.address),
    index('store_mailbox_store_idx').on(t.storeId),
    // 163 企业邮箱要有 IMAP 与 SMTP 的服务器与 1–65535 的端口，Gmail 都没有（SMTP 两项随待办 09 扩进来，迁移 0051）
    check(
      'store_mailbox_imap_server_check',
      sql`(${t.provider} = 'gmail' AND ${t.imapHost} IS NULL AND ${t.imapPort} IS NULL
          AND ${t.smtpHost} IS NULL AND ${t.smtpPort} IS NULL)
        OR (${t.provider} = 'qiye163' AND ${t.imapHost} IS NOT NULL AND ${t.imapPort} BETWEEN 1 AND 65535
          AND ${t.smtpHost} IS NOT NULL AND ${t.smtpPort} BETWEEN 1 AND 65535)`,
    ),
  ],
);

/**
 * IMAP 的增量游标（163 企业邮箱，ADR 0015）：收件箱与「已发送」各一组 UIDVALIDITY 与已入库的最大 UID（「开始监听」时为 UIDNEXT − 1），
 * 与找到的「已发送」文件夹名。找不到「已发送」时 sent 为空（收件箱照收，之后找到了再从那时起收）
 */
export interface ImapCursor {
  readonly inbox: ImapFolderCursor;
  readonly sent: ImapFolderCursor | null;
  readonly sentFolder: string | null;
}

export interface ImapFolderCursor {
  readonly uidValidity: string;
  readonly uid: number;
}

/**
 * 邮箱的同步状态（规格 channel「Gmail 客户端」、PRD 6.9）：每个进线邮箱一行，watch 建立后有增量游标 historyId，
 * 每次同步把这之后新到的消息入库，全部入库成功后才推进游标（水位只在持久化成功后推进）。
 * 按地址关联进线邮箱、不设外键：编辑店铺时进线邮箱整行替换，游标要留着。
 * 同步记录（待办 09）：最近一次同步成功的时间与连续失败的次数，连接状态按它算（contracts 的 syncConnectionStatus）；
 * 游标过期时记下补拉的区间起点与补拉开始时的新游标，补拉完成前最近同步成功的时间不前移。
 */
export const mailboxSync = channelSchema.table(
  'mailbox_sync',
  {
    id: primaryId(),
    /** 邮箱地址（小写） */
    address: text('address').notNull(),
    /** 增量游标（Gmail historyId，不透明的递增数字串）；watch 之前为空 */
    historyId: text('history_id'),
    /** 推送（watch）的到期时间 */
    watchExpiresAt: timestamptz('watch_expires_at'),
    /**
     * 第一次 watch 成功（游标建立）的时刻：之后到达的信都在 history 里。历史邮件回放的 T0 不能早于它（待办 26：
     * T0 到它之间的信既不回放、也不在增量里）；之前已有游标的邮箱由迁移按 created_at 补
     */
    watchedAt: timestamptz('watched_at'),
    /** 最近一次同步成功（取完游标之后的全部消息并入库）的时间；从没成功过为空 */
    lastSuccessAt: timestamptz('last_success_at'),
    /**
     * 最近一次同步成功取清单（history.list，或区间补拉的 messages.list）的时刻：那之前到达的信都已入库，入库期间新到的不在这次清单里。
     * 按时关闭据此判断邮箱同步到了哪里（待办 33）；P18 的连接状态仍按最近同步成功。迁移 0034 之前没有，下一次同步成功时写上
     */
    syncedThrough: timestamptz('synced_through'),
    /** 收信一侧连续失败的次数（watch 与同步的外部调用失败都算）；收信同步成功一次清零，满 3 次为连接异常 */
    consecutiveFailures: integer('consecutive_failures').notNull().default(0),
    /** 这一串连续失败的第 1 次的时间（K7「10:05 起连续 3 次」、G4「10:05 起未收取」）；没在失败为空 */
    failingSince: timestamptz('failing_since'),
    /** 最近一次失败的原因（排错用） */
    lastError: text('last_error'),
    /**
     * 发信一侧连续失败的次数（发信的登录类失败：SMTP 连不上、登录失败、IP 限制，Gmail 发信 401/403；待办 09 验收返工，迁移 0052）：
     * 收、发各记——只有发信坏了时（网易后台单独关了 SMTP、SMTP 服务器填错）收信照常成功，共用一个数会被收信清零、永远到不了
     * 连接异常。发信成功、「重新检测」或按行测试连接里 SMTP（Gmail 为发信权限）登录成功清零；收信同步成功不清零。任一边满 3 次为连接异常
     */
    sendFailures: integer('send_failures').notNull().default(0),
    /** 发信一侧这一串连续失败的第 1 次的时间；没在失败为空 */
    sendFailingSince: timestamptz('send_failing_since'),
    /** 发信一侧最近一次失败的原因（排错用） */
    sendLastError: text('send_last_error'),
    /** 游标过期（history.list 404）后按 internalDate 区间补拉：区间起点；没在补拉为空 */
    backfillFrom: timestamptz('backfill_from'),
    /** 补拉开始时取的新游标（users.getProfile 的 historyId），补拉完成后换上 */
    backfillHistoryId: text('backfill_history_id'),
    /**
     * 有人在等这个邮箱同步的最早时刻（规格 3.5 requestMailboxSync，第五轮 C-3；待办 11，迁移 0061）：按需同步请求在为空时写，
     * 同步成功且它不晚于这一轮取清单的时刻时清掉、同一事务发 channel.mailbox_synced——定时与推送的同步没人等就不发。
     * 规格写在 store_mailbox 上，落在这里：编辑店铺时进线邮箱整行替换（id 也换），记在按地址的同步记录上才不会丢（待办 11 定）
     */
    syncRequestedAt: timestamptz('sync_requested_at'),
    /**
     * 163 企业邮箱的增量游标（ADR 0015，待办 35）：第一次记下两个文件夹的位置即「开始监听」（同 Gmail 的 watch，写 watched_at）；
     * Gmail 邮箱为空。「已开始监听」= 有 Gmail 游标（history_id）或 IMAP 游标
     */
    imapCursor: jsonb('imap_cursor').$type<ImapCursor>(),
    /** UIDVALIDITY 变了按到达时间区间补拉（起点同 backfill_from）：补拉开始时记下的新游标，补拉完成后换上 */
    imapBackfillCursor: jsonb('imap_backfill_cursor').$type<ImapCursor>(),
    createdAt: timestamptz('created_at').notNull(),
    updatedAt: timestamptz('updated_at').notNull(),
  },
  (t) => [unique('mailbox_sync_address_key').on(t.address)],
);

/**
 * 收取的邮件（PRD 11.1 Message 的接入部分；规格 channel「去重」「店铺与站点识别」）：一封 Gmail 消息一行，
 * 解析后的头字段与正文、店铺与渠道识别的结果。工单里的消息（归属、SLA、无需回复）在 ticket 模块，按 id 引用这里。
 * - 去重（R-TK-07、E-15）：「邮箱 + Gmail 消息 ID」唯一，重复投递只入库一次；
 * - 同一封邮件（Message-ID 相同）发到几个店铺邮箱：最早入库的一封为准（duplicate_of 为空，Message-ID 在这些行里唯一），
 *   其余记 duplicate_of 指向它、不再识别与归并，它们的邮箱记在准的那封的 also_sent_to（「同时发送到」）。
 * 方向：来信 inbound；「已发送」里我方发出的 outbound（待办 09 入库，归到工单与回复识别随 16）。
 * Message-ID 判重按方向分开：店铺邮箱之间互相发信时，发出的一份与收到的一份各自为准。附件随用到它的待办。
 */
export const message = channelSchema.table(
  'message',
  {
    id: primaryId(),
    /** 收到这封信的邮箱（小写）：同步的 Gmail 邮箱 */
    mailbox: text('mailbox').notNull(),
    /**
     * 服务商的消息标识（ADR 0015）：Gmail 消息 ID；163 企业邮箱为「文件夹角色 : UIDVALIDITY : UID」（例 inbox:1700000001:4521）。
     * 「邮箱 + 它」唯一（R-TK-07、E-15）。迁移 0037 加列、0038 从 gmail_message_id 回填、0039 改为必填并删旧列
     */
    providerMessageId: text('provider_message_id').notNull(),
    /** 线程（Gmail 线程 ID，回复识别的第三顺位）；163 企业邮箱没有线程，为空 */
    threadId: text('thread_id'),
    /** 方向：来信 inbound / 我方发出 outbound（Gmail 标签含 SENT） */
    direction: text('direction', { enum: messageDirections }).notNull(),
    /** RFC Message-ID（带尖括号）；邮件没写时为空 */
    rfcMessageId: text('rfc_message_id'),
    inReplyTo: text('in_reply_to'),
    /** References 头里的 Message-ID，按出现顺序 */
    references: text('references')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** 发件地址（From 头，小写）；Shopify 联系表单通知是 mailer@shopify.com，客户身份另见 sender_address */
    fromAddress: text('from_address').notNull(),
    /** 发件人显示名；没写时为空串 */
    fromName: text('from_name').notNull(),
    toAddresses: text('to_addresses')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    subject: text('subject').notNull(),
    textBody: text('text_body'),
    htmlBody: text('html_body'),
    /** Reply-To 等全部头字段（小写名 + 原值，按出现顺序）：来源规则、自动回复标记、Delivered-To 等识别用（10、15、16） */
    headers: jsonb('headers').$type<{ key: string; value: string }[]>().notNull(),
    /** 到达时间（Gmail internalDate） */
    receivedAt: timestamptz('received_at').notNull(),
    /** 识别出的店铺；识别不出（未归属店铺，15）为空 */
    storeId: uuid('store_id').references(() => store.id),
    /** 渠道（R-TK-08）；同一封邮件的其余副本不识别，为空（下面几个识别结果同此） */
    channel: text('channel', { enum: ticketChannels }),
    /** 站点：亚马逊按发件域，其余取店铺默认站点（R-ST-02） */
    site: text('site', { enum: sites }),
    /** 来源（PRD 1.4，按来源规则表判定）：平台通知与营销归档、不建工单 */
    source: text('source', { enum: messageSources }),
    /** 客户渠道身份（小写）：亚马逊中转地址、Shopify 联系表单的回复邮箱，其余同发件地址；ticket 按它建客户与归并 */
    senderAddress: text('sender_address'),
    /** 客户渠道身份的显示名（联系表单取表单里的姓名）；没写时为空串 */
    senderName: text('sender_name'),
    /** 同一封邮件已在别的邮箱入库时，指向准的那封 */
    duplicateOfId: uuid('duplicate_of_id').references((): AnyPgColumn => message.id),
    /** 同一封邮件同时发到的其他店铺邮箱（R-TK-07「同时发送到」） */
    alsoSentTo: text('also_sent_to')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /**
     * 被规则直接归档的来信（PRD 7.3 表下、P04「已归档来信」、I33 ②，合并期待办 15）：归档原因与保留至。平台通知、营销与垃圾、对不上
     * 发信记录的退信在入库时归档，找不到原工单的客户自动回复在归并时归档；「保留至」= 归档时刻 + 30 天，只决定「已归档来信」里能不能
     * 查到与恢复，原文长期保留（规格 1.6 规-16、ADR 0004）。没归档为空。迁移 0059 加列，并把之前入库的平台通知与营销按入库时刻回填。
     * 规格原写在 ticket.ticket_message 上：归档的来信没有工单，放不进那张表（第 10 片落地改到这里，ADR 0014 修订）
     */
    archivedReason: text('archived_reason', { enum: archivedReasons }),
    archivedUntil: timestamptz('archived_until'),
    /** 从「已归档来信」恢复成工单的时刻（不留痕迹一类，提交即生效；谁恢复的记在审计）；没恢复为空。恢复后归档两列保留 */
    restoredAt: timestamptz('restored_at'),
    createdAt: timestamptz('created_at').notNull(),
  },
  (t) => [
    // 归档原因与保留至同时有或同时没有；只有归档过的才能恢复
    check(
      'message_archived_pair',
      sql`(${t.archivedReason} IS NULL) = (${t.archivedUntil} IS NULL) AND (${t.restoredAt} IS NULL OR ${t.archivedReason} IS NOT NULL)`,
    ),
    // P04「已归档来信」：还没恢复的按保留至取
    index('message_archived_idx')
      .on(t.archivedUntil)
      .where(sql`${t.archivedReason} IS NOT NULL AND ${t.restoredAt} IS NULL`),
    unique('message_mailbox_provider_id_key').on(t.mailbox, t.providerMessageId),
    // 163 企业邮箱的 UIDVALIDITY 变了以后同一封信的标识也变了：入库前按「同一邮箱 + 方向 + Message-ID」认出已收过的（ADR 0015）
    index('message_mailbox_rfc_message_id_idx').on(t.mailbox, t.direction, t.rfcMessageId),
    uniqueIndex('message_rfc_message_id_key')
      .on(t.direction, t.rfcMessageId)
      .where(sql`${t.duplicateOfId} IS NULL AND ${t.rfcMessageId} IS NOT NULL`),
    index('message_store_received_idx').on(t.storeId, t.receivedAt),
  ],
);

/**
 * 来源规则表（规格 channel「来源识别」，待办 10）：按客户渠道身份与头字段判定来信的来源，没有命中为客户
 * （匹配与优先级见 recognition.ts）。第一期没有维护页面（随第二期）：平台通知与营销的种子由迁移 0009 写入所有环境；
 * 已登记生产厂邮箱在非生产环境随示例数据灌入（加载步骤 channel.sender_rules），生产环境的真实名单与其他供应商
 * 由业务提供后用迁移补（协调者 10-05 决定，待办 32 跟踪）。
 */
export const senderRule = channelSchema.table(
  'sender_rule',
  {
    id: primaryId(),
    /** 匹配方式：精确地址 · 发件域（精确等于，不含子域）· 头字段 */
    kind: text('kind', { enum: senderRuleKinds }).notNull(),
    /** 地址、发件域或头字段名（小写） */
    pattern: text('pattern').notNull(),
    /** 只用于头字段：头的值（小写）；为空时有这个头就算命中 */
    headerValue: text('header_value'),
    source: text('source', { enum: ruleSources }).notNull(),
    /** 说明（给维护的人看，例如「亚马逊平台通知」「FQD 生产厂」） */
    label: text('label').notNull(),
    createdAt: timestamptz('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('sender_rule_match_key').on(t.kind, t.pattern, sql`coalesce(${t.headerValue}, '')`),
  ],
);

/**
 * 上线切换（规格「历史导入与切换」，待办 26；协调者 2026-10-14 决定 Q1–Q4）：整个环境一行，由历史邮件回放命令写入。
 * - 没有这一行：生产环境为「待切换」——worker 照常给进线邮箱 watch（T0 前启动 watch），但不同步入库、不建工单；
 *   非生产环境视为已切换，照常实时收信；
 * - 有这一行、completed_at 为空：正在回放（T0 已定），实时收信暂停（回放期间 worker 必须停，命令检查）；
 * - completed_at 有值：已切换，实时收信从各邮箱 watch 的游标接着收，交界处按「邮箱 + Gmail 消息 ID」去重。
 * 健康判断与 worker 自检（待办 28）读它：待切换、回放中不算同步故障。
 */
export const mailCutover = channelSchema.table(
  'mail_cutover',
  {
    /** 只有一行：固定为 1 */
    id: integer('id').primaryKey().default(1),
    /** 切换时刻：internalDate 早于它的邮件回放，不早于它的交给实时收信 */
    t0: timestamptz('t0').notNull(),
    /** 回放区间的起点：T0 − 90 × 24 小时 */
    replayFrom: timestamptz('replay_from').notNull(),
    /** 各进线邮箱要回放的邮件都已列进回放清单（mail_replay_item）的时刻；还没列完为空，续跑时重新列 */
    listedAt: timestamptz('listed_at'),
    /** 回放完成、开启实时处理的时刻 */
    completedAt: timestamptz('completed_at'),
    createdAt: timestamptz('created_at').notNull(),
    updatedAt: timestamptz('updated_at').notNull(),
  },
  (t) => [check('mail_cutover_single_row_check', sql`${t.id} = 1`)],
);

/**
 * 回放清单（待办 26）：要回放的每封邮件（进线邮箱 + Gmail 消息 ID + 到达时间），按到达时间升序单线程回放；
 * 回放完一封（入库、归并与回复识别都跑完）记下 replayed_at，中断后从第一封没记的接着回放（断点续跑）。
 * 同一封再列一次不重复（主键），已入库的按 message 的「邮箱 + Gmail 消息 ID」去重（重跑幂等）。
 */
export const mailReplayItem = channelSchema.table(
  'mail_replay_item',
  {
    mailbox: text('mailbox').notNull(),
    /** 服务商的消息标识（同 message.provider_message_id）；迁移 0037–0039 从 gmail_message_id 改过来 */
    providerMessageId: text('provider_message_id').notNull(),
    /** 到达时间（Gmail internalDate）：回放的顺序与注入的「当前时间」 */
    internalDate: timestamptz('internal_date').notNull(),
    /** 回放完的时刻（处理时刻）；还没回放为空 */
    replayedAt: timestamptz('replayed_at'),
  },
  (t) => [
    primaryKey({ columns: [t.mailbox, t.providerMessageId] }),
    index('mail_replay_item_pending_idx')
      .on(t.internalDate, t.mailbox, t.providerMessageId)
      .where(sql`${t.replayedAt} IS NULL`),
  ],
);

/**
 * 发信记录（规格 3.5 `channel.outbound`，待办 09）：一封要发给客户的回复一行，channel.sendReply 建、channel.send_outbound 发。
 * - 发件人是回复的那封来信所在的店铺进线邮箱（R-ST-03：同一店铺身份发出，禁止跨店铺），收件人是来信的客户渠道身份；
 *   Message-ID 我们生成（域名取进线邮箱的域名），In-Reply-To 为那封来信的 Message-ID，References 为整条链；
 * - 状态见 contracts 的 outboundStatuses：排队里「下次尝试时刻」为空的是 E-02 待发队列（邮箱恢复后按建立先后发）；
 *   E-04 的 1、5、15 分钟重试按 attempts 与 next_attempt_at；
 * - 外部调用的幂等与「SMTP 已接受」在意图记录（integration.action_attempt，幂等键 = idempotency_key）；
 * - 「已发送」同步回来的那封按 message_id 关联（sent_message_id），不当系统外回复；退信关联回来（bounced_at、bounce_reason）。
 * 工单、草稿、审批单、自动发送记录只记 id、不设外键（channel 不依赖 ticket、ai、approval，ADR 0005）。
 */
export const outbound = channelSchema.table(
  'outbound',
  {
    id: primaryId(),
    ticketId: uuid('ticket_id').notNull(),
    /** 回复的是哪封来信 */
    inboundMessageId: uuid('inbound_message_id')
      .notNull()
      .references(() => message.id),
    /** 发送人（成员 id）；系统替人发的（自动发送）为空 */
    senderId: uuid('sender_id'),
    /** 回复类型（R-TK-03）；没有为空 */
    replyType: text('reply_type', { enum: replyTypes }),
    storeId: uuid('store_id')
      .notNull()
      .references(() => store.id),
    /** 发件的进线邮箱（小写） */
    mailbox: text('mailbox').notNull(),
    /**
     * 发件显示名（建记录时的店铺名）与 Gmail 线程（回复的来信所在的线程；163 企业邮箱为空）：建记录时定下，E-04 重试与待发队列
     * 期间店铺改名不影响同一封（意图记录按输入摘要认同一次请求）
     */
    fromName: text('from_name'),
    threadId: text('thread_id'),
    toAddresses: text('to_addresses').array().notNull(),
    subject: text('subject').notNull(),
    /** 发出的纯文本与 HTML：发信组装拼好的（正文 → 图片 → 链接 → 签名，reply-compose.ts；没有插入的只有纯文本） */
    textBody: text('text_body').notNull(),
    htmlBody: text('html_body'),
    /**
     * 回复内容（contracts 的 ReplyContent：正文、插入的素材 id、链接；合并期待办 12 起）：发出的就是它加签名，
     * 第 21、22 张的草稿采纳等按它比；之前的记录为空
     */
    content: jsonb('content').$type<ReplyContent>(),
    /** 内联的图片（CID、文件名、类型、内容哈希；发信时按哈希读文件）：建记录时定下，重试原样再发；没有为空 */
    inlineImages: jsonb('inline_images').$type<InlineImageRef[]>(),
    /** 我们生成的 Message-ID（带尖括号） */
    messageId: text('message_id').notNull(),
    inReplyTo: text('in_reply_to'),
    references: text('references')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** 幂等键：同一次发送（客户端 request_id、排队记录或审批单 id + 发送序号）只建一条 */
    idempotencyKey: text('idempotency_key').notNull(),
    status: text('status', { enum: outboundStatuses }).notNull(),
    /** 已尝试几次（E-04：第 4 次仍失败为 failed）；进待发队列时清零 */
    attempts: integer('attempts').notNull().default(0),
    /** 下次尝试时刻；待发队列为空 */
    nextAttemptAt: timestamptz('next_attempt_at'),
    /** 首次因邮箱未同步顺延的时刻（系统替人发的，第 11 张） */
    firstDeferredAt: timestamptz('first_deferred_at'),
    /** 邮箱同步的参照时刻（系统替人发的才有，第 11 张） */
    syncRefAt: timestamptz('sync_ref_at'),
    approvalId: uuid('approval_id'),
    draftId: uuid('draft_id'),
    autoSendId: uuid('auto_send_id'),
    /** 「发出后 · 不需审批」组（6.2）：随这封回复保存，发出后执行 */
    postSendActions: jsonb('post_send_actions').$type<unknown[]>(),
    /** 最近一次失败的原因（E-04、E-31 的说明） */
    lastError: text('last_error'),
    /**
     * 失败的种类（待办 11，迁移 0061）：E-04 自动重试用尽为 exhausted，不可重试的（发信白名单拦下、发件邮箱已不在店铺或缺服务器配置，
     * 统一动作记 failed_permanent）为 permanent——同一个幂等键不再调用，回复框与离开页面的浮层不给「立即重试」，写原因与怎么办。
     * 不是失败的为空；「立即重试」重新排上时清空
     */
    failureCause: text('failure_cause', { enum: ['exhausted', 'permanent'] }),
    sentAt: timestamptz('sent_at'),
    /** 「已发送」同步回来的那封（channel.message）；还没同步为空 */
    sentMessageId: uuid('sent_message_id').references((): AnyPgColumn => message.id),
    /**
     * 每次尝试开始的时刻（待办 11，迁移 0061）：I5 ③「10:22、10:27、10:42 各重试一次」照它写；与 attempts 同步，进待发队列时清空
     */
    attemptTimes: timestamptz('attempt_times')
      .array()
      .notNull()
      .default(sql`'{}'::timestamptz[]`),
    /**
     * 结果不明的那次调用的时刻（超时、连接在提交后断开，M-05；待办 11）：先过一会儿查「已发送」，查到记已发送；查不到置 unknown；
     * 一直查不成满 10 分钟也置 unknown 交人。I5 ④「10:21 发送结果不明」照它写
     */
    resultUnknownAt: timestamptz('result_unknown_at'),
    /** 发出前复核拦下它的那封新来信（held_new_inbound，channel.message；I5 ⑤「查看新来信」定位到它，待办 11） */
    heldMessageId: uuid('held_message_id').references((): AnyPgColumn => message.id),
    /** 结果不明后人点「重新发送」新建的那条发信记录（E-35；原来这条留在 unknown，之后不能再确认或重发，待办 11） */
    resentAsId: uuid('resent_as_id').references((): AnyPgColumn => outbound.id),
    /** 退信（AC-TK-30、E-31）：收到退信的时刻、拒收原因与退信那封 */
    bouncedAt: timestamptz('bounced_at'),
    bounceReason: text('bounce_reason'),
    bounceMessageId: uuid('bounce_message_id').references((): AnyPgColumn => message.id),
    createdAt: timestamptz('created_at').notNull(),
    updatedAt: timestamptz('updated_at').notNull(),
  },
  (t) => [
    unique('outbound_idempotency_key').on(t.idempotencyKey),
    unique('outbound_message_id_key').on(t.messageId),
    index('outbound_ticket_idx').on(t.ticketId),
    // 待发队列：按邮箱、建立先后
    index('outbound_held_idx')
      .on(t.mailbox, t.createdAt)
      .where(sql`${t.status} = 'queued' AND ${t.nextAttemptAt} IS NULL`),
    index('outbound_status_next_idx').on(t.status, t.nextAttemptAt),
  ],
);

/**
 * 来信附件（规格 3.5 `channel.attachment`，待办 09）：按内容哈希（SHA-256）去重，一份内容只存一个文件。
 * 文件在附件目录（ATTACHMENT_DIR，部署时是附件卷，随备份）下「哈希前两位/哈希」；这里记类型（MIME）、大小与相对路径，
 * 来信与附件的对应（文件名、在信里的顺序）在 message_attachment。界面显示与下载随第 14 张。
 */
export const attachment = channelSchema.table(
  'attachment',
  {
    id: primaryId(),
    /** 内容的 SHA-256（小写十六进制） */
    contentHash: text('content_hash').notNull(),
    /** MIME 类型（小写；邮件里没写为 application/octet-stream） */
    contentType: text('content_type').notNull(),
    /** 字节数 */
    size: integer('size').notNull(),
    /** 相对附件目录的路径 */
    storagePath: text('storage_path').notNull(),
    createdAt: timestamptz('created_at').notNull(),
  },
  (t) => [
    unique('attachment_content_hash_key').on(t.contentHash),
    check('attachment_size_check', sql`${t.size} >= 0`),
  ],
);

/** 一封信的附件（按在信里的顺序）：文件名与 MIME 类型取信里写的；同一内容在几封信里各一行 */
export const messageAttachment = channelSchema.table(
  'message_attachment',
  {
    messageId: uuid('message_id')
      .notNull()
      .references(() => message.id),
    /** 在信里的顺序，从 0 开始 */
    position: integer('position').notNull(),
    attachmentId: uuid('attachment_id')
      .notNull()
      .references(() => attachment.id),
    /** 信里写的文件名；没写为空串 */
    filename: text('filename').notNull(),
    /** 信里写的 MIME 类型（小写） */
    contentType: text('content_type').notNull(),
    /** 内联（Content-Disposition: inline，正文里引用的图片）还是附件 */
    inline: boolean('inline').notNull().default(false),
    /** 正文里引用它的 Content-ID（不带尖括号）；没有为空 */
    contentId: text('content_id'),
  },
  (t) => [
    primaryKey({ columns: [t.messageId, t.position] }),
    index('message_attachment_attachment_idx').on(t.attachmentId),
  ],
);
