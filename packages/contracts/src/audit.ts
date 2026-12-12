import { z } from 'zod';
import {
  instructionAuditSnapshotSchema,
  instructionSuggestionAuditSnapshotSchema,
} from './instructions';
import {
  aftersalesOriginSchema,
  aftersalesStatusSchema,
  claimStatusSchema,
  claimTargetSchema,
  feeItems,
  feesSchema,
  handlingMethodSchema,
  ratiosSchema,
  responsibilitySchema,
  shipperSchema,
} from './aftersales';
import { actionExecutorSchema, actionPlatformSchema, unifiedActionSchema } from './actions';
import { archivedReasonSchema } from './archived-mail';
import { memberStatusSchema, sessionOriginSchema, storeScopeSchema } from './auth';
import { connectionStatusSchema, mailProviderSchema, platformSchema, siteSchema } from './channel';
import { financeField } from './finance';
import { adapterModeSchema } from './integration';
import { intentSchema } from './intents';
import { knowledgeChannelSchema, knowledgeEntryStatuses, knowledgeLayerSchema } from './knowledge';
import { modelThinkingSchema } from './models';
import { replyLanguageSchema, templatePurposeSchema } from './reply-assist';
import { reportPeriodSchema } from './report';
import { riskHitSourceSchema, riskSignalCodeSchema } from './risk-signals';
import { roleSchema } from './roles';
import { messageSourceSchema, ticketChannelSchema, ticketStatusSchema } from './ticket';
import { recipientHeaderSchema } from './unassigned-mail';

/**
 * 审计对象类型与中文名（PRD 11.1 AuditLog、P27 筛选「对象类型」）。
 * 第一期只出现前九种；审批单随第二期（P27「第一阶段」）。
 */
export const auditObjectTypeLabels = {
  ticket: '工单',
  message: '来信',
  aftersales: '售后单',
  store: '店铺',
  channel: '渠道',
  member: '成员',
  setting: '设置',
  export: '导出',
  login: '登录',
  approval: '审批单',
} as const;

export type AuditObjectType = keyof typeof auditObjectTypeLabels;
export const auditObjectTypeSchema = z.enum(
  Object.keys(auditObjectTypeLabels) as [AuditObjectType, ...AuditObjectType[]],
);

/** 第一期 P27「对象类型」筛选的选项（PRD P27「第一阶段」：审批单随第二阶段） */
export const phase1AuditObjectTypes = [
  'ticket',
  'message',
  'aftersales',
  'store',
  'channel',
  'member',
  'setting',
  'export',
  'login',
] as const satisfies readonly AuditObjectType[];

/**
 * 审计的来源（合并期规格 3.1，ADR 0003）：主应用内网会话、手机审批与工厂工作台的公网会话取自会话的来源
 * （org.session.origin），后台任务记 system，部署子命令记 command。P27「来源」一列的写法随待办 60
 */
export const auditSources = [
  'intranet',
  'mobile_approval',
  'factory_portal',
  'system',
  'command',
] as const;
export const auditSourceSchema = z.enum(auditSources);
export type AuditSource = z.infer<typeof auditSourceSchema>;

/** 系统操作在审计里的操作人（PRD 10.2：系统操作写「系统」） */
export const SYSTEM_ACTOR_NAME = '系统';

// ---------------------------------------------------------------- 前后值的结构（快照）

/*
 * 每种动作的前后值（完整快照）在这里声明结构：写审计时按它做类型检查（core 的 recordAudit），P27 显示时按它过滤财务字段
 * （maskFinanceFields：财务字段换成「已隐藏」，结构里没声明的键不放行，K18），再按 audit-log.ts 的字段表写成中文。
 * 新增一种审计动作：在 auditActions 登记（叫法、对象类型、快照），快照结构放这里，字段表放 audit-describe.ts。
 */

/**
 * 店铺（P18 抽屉的全部字段，K8）。进线邮箱的地址仍在 mailboxes；服务商、163 企业邮箱的 IMAP 服务器与端口在 mailboxServers
 * （D-28，待办 35 起才有；SMTP 服务器与端口待办 09 起才有）。客户端授权码不记内容：这次保存重新填写了授权码的进线邮箱只把地址记在后值的 authCodeRenewed，
 * P27 写「进线邮箱 <地址>：客户端授权码已重新填写」（PRD P27、AC-P1-23）
 */
export const storeAuditSnapshotSchema = z.object({
  name: z.string(),
  platform: platformSchema.nullable(),
  sites: z.array(siteSchema),
  defaultSite: siteSchema.nullable(),
  mailboxes: z.array(z.string()),
  mailboxServers: z
    .array(
      z.object({
        address: z.string(),
        provider: mailProviderSchema,
        imapHost: z.string().nullable(),
        imapPort: z.int().nullable(),
        /** SMTP 服务器与端口（K8 完整版，待办 09 起才有；之前的记录没有） */
        smtpHost: z.string().nullable().optional(),
        smtpPort: z.int().nullable().optional(),
      }),
    )
    .optional(),
  authCodeRenewed: z.array(z.string()).optional(),
  platformId: z.string(),
  /** 签名（K8，待办 12 起才有；之前的记录没有） */
  signature: z.string().nullable().optional(),
  adapterMode: adapterModeSchema,
});

/**
 * 售后单（台账一张单的完整登记：抽屉能填的全部字段与系统定下的编号、状态、创建路径、登记人、完成与取消）。
 * 费用、承担比例与取消时保留的费用项是财务字段（PRD 10.1「查看成本、承担比例与结算金额（含……审计前后值）」）
 */
export const aftersalesAuditSnapshotSchema = z.object({
  number: z.string(),
  status: aftersalesStatusSchema,
  origin: aftersalesOriginSchema,
  storeId: z.string(),
  site: siteSchema.nullable(),
  sourceTicket: z.string().nullable(),
  orderNumber: z.string().nullable(),
  customerName: z.string().nullable(),
  registeredBy: z.string().nullable(),
  ownerId: z.string().nullable(),
  ownerName: z.string().nullable(),
  feeDate: z.string().nullable(),
  method: handlingMethodSchema.nullable(),
  responsibility: responsibilitySchema.nullable(),
  responsibilityReason: z.string().nullable(),
  factory: z.string().nullable(),
  part: z.object({ sku: z.string(), quantity: z.int().nullable() }).nullable(),
  shipper: shipperSchema.nullable(),
  carrier: z.string().nullable(),
  shipDate: z.string().nullable(),
  trackingNumber: z.string().nullable(),
  claimTarget: claimTargetSchema.nullable(),
  claimStatus: claimStatusSchema.nullable(),
  fees: financeField(feesSchema),
  ratios: financeField(ratiosSchema.nullable()),
  completedAt: z.string().nullable(),
  cancellation: z
    .object({
      reason: z.string().nullable(),
      at: z.string().nullable(),
      keptFees: financeField(z.array(z.enum(feeItems))),
    })
    .nullable(),
});

/** 台账导出（S11、K5）：文件名、这次的筛选条件（含按的费用发生日起止）、行数、是否含财务字段 */
export const ledgerExportAuditSnapshotSchema = z.object({
  fileName: z.string(),
  filters: z.object({
    store: z.string().optional(),
    from: z.string().optional(),
    to: z.string().optional(),
    method: handlingMethodSchema.optional(),
    responsibility: responsibilitySchema.optional(),
    status: aftersalesStatusSchema.optional(),
    owner: z.string().optional(),
    missing: z.literal('1').optional(),
  }),
  rows: z.int(),
  financeFields: z.boolean(),
});

/**
 * 报表导出（P17、K5，待办 25）：文件名、筛选条件（期间与起止、店铺、站点）、各表的数据行数之和、是否含财务字段
 * （有财务权限时文件里有「售后成本按责任类型」，PRD P17「第一阶段」v2.35）
 */
export const reportExportAuditSnapshotSchema = z.object({
  fileName: z.string(),
  filters: z.object({
    period: reportPeriodSchema,
    from: z.string(),
    to: z.string(),
    store: z.string().optional(),
    site: siteSchema.optional(),
  }),
  rows: z.int(),
  financeFields: z.boolean(),
});

/** 审计日志导出（P27「导出」，按当前筛选）：文件名、筛选条件、行数 */
export const auditExportAuditSnapshotSchema = z.object({
  fileName: z.string(),
  filters: z.object({
    period: z.string(),
    from: z.string(),
    to: z.string(),
    actor: z.string().optional(),
    type: auditObjectTypeSchema.optional(),
    /** 「动作」筛选的键（auditActionFilterKeys） */
    action: z.string().optional(),
    q: z.string().optional(),
  }),
  rows: z.int(),
});

/** 登录方式：钉钉扫码（G11，随待办 05）、开发登录（只在非生产环境） */
export const loginMethods = ['dingtalk', 'dingtalk_inapp', 'dev'] as const;
export const loginMethodLabels: Record<(typeof loginMethods)[number], string> = {
  dingtalk: '钉钉扫码',
  // 主应用在钉钉里打开时免登（G11，合并期规格 3.3）
  dingtalk_inapp: '钉钉内免登',
  dev: '开发登录',
};
/**
 * 登录：登录方式；公网入口的登录（待办 36）另记会话的来源（工厂工作台、手机审批会话 24 小时无操作过期，摘要按它写）。
 * 内网登录不记来源（之前的记录也没有），按内网算
 */
export const loginAuditSnapshotSchema = z.object({
  method: z.enum(loginMethods),
  origin: sessionOriginSchema.optional(),
});

/**
 * 成员（钉钉同步改变的在职状态，待办 05；P20 的角色与店铺范围，待办 06）：姓名、钉钉部门、状态、角色、店铺范围。
 * 店铺范围是待办 06 加的，之前的钉钉同步记录没有它（可选）
 */
export const memberAuditSnapshotSchema = z.object({
  name: z.string(),
  dept: z.string(),
  status: memberStatusSchema,
  roles: z.array(roleSchema),
  stores: storeScopeSchema.optional(),
});

/**
 * 模型配置（P25「模型」的保存栏，合并期第 6 片，ADR 0012 修订 2026-12-04）：一个用途一条，前后值为 K28 抽屉里可改的字段——
 * 主模型、备用模型（留空为 null）、思考开关、输出上限、时限（秒）、提示词版本、模式版本；embed、rerank 没有的字段为 null
 */
export const modelUseAuditSnapshotSchema = z.object({
  primaryModel: z.string(),
  fallbackModel: z.string().nullable(),
  thinking: modelThinkingSchema.nullable(),
  maxOutputTokens: z.number().int().nullable(),
  timeoutSeconds: z.number().int(),
  promptVersion: z.string().nullable(),
  schemaVersion: z.string().nullable(),
});

/**
 * 越权访问的原因：数据不在店铺范围内（R-ST-06）；会话来源与接口不符（公网白名单：工厂工作台与手机审批的会话只能调各自的前缀，
 * 内网会话调这两组前缀也算，合并期规格 3.3，待办 36）
 */
export const accessDeniedReasons = ['store_scope', 'session_origin'] as const;

/** 越权访问（E-24）：原因、越权的店铺（店铺范围外时）、会话的来源（来源不符时）、请求 */
export const accessDeniedAuditSnapshotSchema = z.object({
  reason: z.enum(accessDeniedReasons),
  storeIds: z.array(z.string()).optional(),
  origin: sessionOriginSchema.optional(),
  method: z.string(),
  path: z.string(),
});

/**
 * 渠道连接（待办 09；PRD P27「第一阶段」的「渠道」对象、原型 AUDIT_LOG 与 AUDIT_P27_EXPAND）：某个 Gmail 邮箱、163 企业邮箱的邮箱
 * （待办 35，写法同 Gmail）、Shopify 店铺（待办 11）或亚马逊店铺（待办 12）进入连接异常与恢复连接，操作人「系统」。状态、最近同步成功的时间、恢复时补拉了多少（Gmail 为来信与到达时间的起止，
 * Shopify 与亚马逊为订单与平台更新时间的起止）与触发（前值「连续 N 次失败」、恢复的后值「第 N 次重试成功」）。
 * channel 写是哪个渠道（决定「补拉」的单位）；待办 09 写下的记录没有它，是 Gmail
 */
/** 渠道连接记录的渠道（快照的 channel） */
export const auditChannels = ['gmail', 'qiye163', 'shopify', 'amazon', 'jijia', 'track17'] as const;
export type AuditChannel = (typeof auditChannels)[number];

export const channelAuditSnapshotSchema = z.object({
  channel: z.enum(auditChannels).optional(),
  status: connectionStatusSchema,
  lastSuccessAt: z.string().nullable(),
  backfilled: z.object({ count: z.int().positive(), from: z.string(), to: z.string() }).nullable(),
  trigger: z
    .discriminatedUnion('kind', [
      z.object({ kind: z.literal('failures'), count: z.int().positive() }),
      z.object({ kind: z.literal('retry_succeeded'), attempt: z.int().positive() }),
    ])
    .nullable(),
});

/**
 * 来信的店铺（待办 15；协调者 2026-10-07 决定）：未归属店铺的来信被客服主管「指定店铺」或登记新店铺后「自动归位」时记，
 * 前后值为店铺（前值为空）、按所归店铺重新识别的站点与渠道（前值为未归属时的样子：站点为空，渠道按发件域暂定）、
 * 识别依据（收件地址与它取自的头字段）与主题
 */
export const messageStoreAuditSnapshotSchema = z.object({
  storeId: z.string().nullable(),
  site: siteSchema.nullable(),
  channel: ticketChannelSchema.nullable(),
  recipient: z.string(),
  recipientHeader: recipientHeaderSchema,
  subject: z.string(),
});

/**
 * 恢复已归档来信（合并期待办 15，I33 ②）：坐席、客服主管在 P04「已归档来信」把被规则归档的来信恢复成工单时记，对象是来信。
 * 前后值为发件人、主题、归档原因（前后相同）、来源（恢复后按客户来信处理）与是否在已归档来信里
 */
export const messageArchiveAuditSnapshotSchema = z.object({
  sender: z.string(),
  subject: z.string(),
  reason: archivedReasonSchema,
  source: messageSourceSchema,
  archived: z.boolean(),
});

/**
 * 来信的「标记无需回复」（待办 17，协调者 2026-10-07 决定 Q4，同待办 15 来信对象的写法）：坐席、客服主管在 P05 标记与 5 秒内撤销时记，
 * 对象是工单。前后值为来信（客户与到达时刻，前后相同）、无需回复（操作人与时刻；没有标记为空）与工单状态
 */
const whoAtSchema = z.object({ name: z.string(), at: z.string() });
export const ticketNoReplyAuditSnapshotSchema = z.object({
  message: whoAtSchema,
  noReply: whoAtSchema.nullable(),
  status: ticketStatusSchema,
});

/**
 * 动作映射（P22，待办 23）：底部统一保存一次记一条，前后值为这次改动的格（统一动作 × 店铺平台 → 执行方式）；
 * P27 写「退款 · 亚马逊店铺：SP-API → 人工操作清单」
 */
export const actionMappingAuditSnapshotSchema = z.object({
  cells: z.array(
    z.object({
      action: unifiedActionSchema,
      platform: actionPlatformSchema,
      executor: actionExecutorSchema,
    }),
  ),
});

/**
 * 来信疑似提示注入（S-12、AC-AI-37；第 16 张写入，第 59 张登记动作与快照，协调者 2026-12-05 决定）：关键词或 `triage` 识别出
 * 疑似提示注入时记，对象是来信，操作人「系统」。后值为发件地址、主题与命中的原文片段，前值为空。管理员的「同一发件人 24 小时内
 * 第 3 次命中」通知点进 P27，按「对象类型：来信 + 动作：疑似提示注入 + 时间」筛出这些记录
 */
export const messageInjectionAuditSnapshotSchema = z.object({
  sender: z.string(),
  subject: z.string(),
  excerpt: z.string(),
});

/**
 * 编辑锁的强制接手（R-TK-06、I6 ②，合并期待办 10）：客服主管在别人编辑中时接手，对象是工单。前后值为持锁人（姓名）
 */
export const ticketEditLockAuditSnapshotSchema = z.object({ holder: z.string().nullable() });

/**
 * 手写回复检查的「已核对」（PRD 7.5「勾选记审计」，AC-AI-21，合并期待办 10）：坐席发送时勾选的模型项，对象是工单，前值为空。
 * 后值为勾选的项、标出的可疑句（模型不可用时为空）与模型是否可用（不可用时「不越政策」由坐席勾选确认）
 */
export const replyAcknowledgementAuditSnapshotSchema = z.object({
  items: z.array(z.string()),
  excerpts: z.array(z.string()),
  modelAvailable: z.boolean(),
});

/**
 * 链接白名单（P19「渠道内容能力」K16，合并期待办 12）：底部统一保存一次一条，对象为「设置」，对象名「处理规则 · 链接白名单」。
 * 前后值为整份白名单，每个域名一项，限定店铺的写成「域名（店铺名、店铺名）」（店铺名取保存时的）
 */
export const linkWhitelistAuditSnapshotSchema = z.object({ domains: z.array(z.string()) });

/** 模板（K24，合并期待办 12）：抽屉的全部字段，对象为「设置」，对象名「模板 · 名称」 */
export const templateAuditSnapshotSchema = z.object({
  name: z.string(),
  purpose: templatePurposeSchema,
  language: replyLanguageSchema,
  platform: platformSchema.nullable(),
  storeIds: z.array(z.string()),
  body: z.string(),
});

/**
 * 工单负责人（认领、改派、转客服主管与撤销，I22 ②③，合并期待办 14）：对象是工单，前后值为负责人姓名（未分配为空）
 */
export const ticketOwnerAuditSnapshotSchema = z.object({ owner: z.string().nullable() });

/** 工单状态（标记解决与撤销，I23 ①，合并期待办 14）：对象是工单，前后值为工单状态 */
export const ticketStatusAuditSnapshotSchema = z.object({ status: ticketStatusSchema });

/**
 * 安全事故留档（PRD 7.4「安全事故留档」18-7、AC-AI-35；合并期待办 16）：来信命中安全事故、工单打上系统标签「安全事故」时记，
 * 对象是工单，操作人「系统」。后值为命中的信号、原文片段与命中来源，前值为空
 */
export const ticketRiskHitAuditSnapshotSchema = z.object({
  signal: riskSignalCodeSchema,
  excerpt: z.string(),
  source: riskHitSourceSchema,
});

/**
 * 去掉系统标签「安全事故」（18-7、AC-AI-36；合并期待办 16）：误报时客服主管去掉，原因必填，对象是工单。
 * 前值为标签在（原因为空），后值为标签不在与去掉的原因
 */
export const ticketSafetyTagAuditSnapshotSchema = z.object({
  tagged: z.boolean(),
  reason: z.string().nullable(),
});

/** 改意图（P01「改」、I26 ③，合并期待办 18）：对象是工单，前后值为意图（12 个都不适用为空） */
export const ticketIntentAuditSnapshotSchema = z.object({ intent: intentSchema.nullable() });

/**
 * P19「风险信号」页签（K15，合并期待办 16）：吸底保存一次记一条，对象为「设置」，对象名「处理规则 · 风险信号」。
 * 前后值为可改的几项：重复联系、高价值的开关，高价值阈值（美元），四类「命中后预先起草」
 */
export const riskSignalSettingsAuditSnapshotSchema = z.object({
  repeatContactEnabled: z.boolean(),
  highValueEnabled: z.boolean(),
  highValueThresholdUsd: z.int(),
  predraft: z.object({
    platform_risk: z.boolean(),
    repeat_contact: z.boolean(),
    high_value: z.boolean(),
    human_requested: z.boolean(),
  }),
});

/**
 * 知识条目（合并期待办 20，P16、R-KB-01～03）：抽屉的全部字段与条目状态，对象为「设置」（P27 的对象类型清单里没有知识，写法同模板与
 * 链接白名单），对象名「知识库 · 标题」。「改后通过」的前值是 ✦ 起草的原稿（K12「保留 AI 原稿」）；退回的后值带原因
 */
export const knowledgeEntryAuditSnapshotSchema = z.object({
  layer: knowledgeLayerSchema,
  title: z.string(),
  body: z.string(),
  storeIds: z.array(z.string()),
  languages: z.array(replyLanguageSchema),
  channels: z.array(knowledgeChannelSchema),
  intents: z.array(intentSchema),
  /** 负责人姓名 */
  owner: z.string().nullable(),
  validUntil: z.iso.date().nullable(),
  status: z.enum(knowledgeEntryStatuses),
  /** 退回的原因 */
  reason: z.string().nullable().default(null),
});

/** 素材（合并期待办 20，K11、K29 ⑥）：名称、每一步的文字与适用范围，对象为「设置」，对象名「素材 · 编号」 */
export const knowledgeAssetAuditSnapshotSchema = z.object({
  title: z.string(),
  steps: z.array(z.string()),
  platform: platformSchema.nullable(),
  storeIds: z.array(z.string()),
});

/** 没有前后值的动作（如退出登录） */
export const emptyAuditSnapshotSchema = z.object({});

export const auditSnapshotSchemas = {
  store: storeAuditSnapshotSchema,
  aftersales: aftersalesAuditSnapshotSchema,
  ledgerExport: ledgerExportAuditSnapshotSchema,
  auditExport: auditExportAuditSnapshotSchema,
  reportExport: reportExportAuditSnapshotSchema,
  login: loginAuditSnapshotSchema,
  member: memberAuditSnapshotSchema,
  modelUse: modelUseAuditSnapshotSchema,
  accessDenied: accessDeniedAuditSnapshotSchema,
  channel: channelAuditSnapshotSchema,
  messageStore: messageStoreAuditSnapshotSchema,
  messageArchive: messageArchiveAuditSnapshotSchema,
  ticketNoReply: ticketNoReplyAuditSnapshotSchema,
  actionMapping: actionMappingAuditSnapshotSchema,
  messageInjection: messageInjectionAuditSnapshotSchema,
  ticketEditLock: ticketEditLockAuditSnapshotSchema,
  replyAcknowledgement: replyAcknowledgementAuditSnapshotSchema,
  linkWhitelist: linkWhitelistAuditSnapshotSchema,
  template: templateAuditSnapshotSchema,
  ticketOwner: ticketOwnerAuditSnapshotSchema,
  ticketStatus: ticketStatusAuditSnapshotSchema,
  ticketRiskHit: ticketRiskHitAuditSnapshotSchema,
  ticketSafetyTag: ticketSafetyTagAuditSnapshotSchema,
  ticketIntent: ticketIntentAuditSnapshotSchema,
  riskSignalSettings: riskSignalSettingsAuditSnapshotSchema,
  knowledgeEntry: knowledgeEntryAuditSnapshotSchema,
  knowledgeAsset: knowledgeAssetAuditSnapshotSchema,
  instruction: instructionAuditSnapshotSchema,
  instructionSuggestion: instructionSuggestionAuditSnapshotSchema,
  empty: emptyAuditSnapshotSchema,
} as const;
export type AuditSnapshotKind = keyof typeof auditSnapshotSchemas;

// ---------------------------------------------------------------- 动作

interface AuditActionDefinition {
  /** P27「动作」列与筛选的叫法 */
  readonly label: string;
  /** 动作作用的对象类型；越权访问可以是任何对象（null） */
  readonly objectType: AuditObjectType | null;
  readonly snapshot: AuditSnapshotKind;
  /** 「动作」筛选里的项：叫法相同的几种动作合为一项时写同一个键（如两种「导出 Excel」都是 export）；不写即动作本身 */
  readonly filter?: string;
}

/**
 * 审计动作（`对象.动词`，ADR 0010）与叫法。写审计只能用这里登记的动作（core 的 recordAudit 按它检查动作、对象类型与前后值的
 * 类型），P27 的「动作」筛选也从这里来。新增一种动作：在这里登记，快照结构放上面，字段表与摘要写法放 audit-describe.ts。
 */
export const auditActions = {
  'store.create': { label: '新增店铺', objectType: 'store', snapshot: 'store' },
  'store.update': { label: '编辑店铺', objectType: 'store', snapshot: 'store' },
  'aftersales.create': { label: '新建登记', objectType: 'aftersales', snapshot: 'aftersales' },
  // 售后登记表导入命令（PRD 第 14 节，待办 27）：每张导入的单一条，操作人「系统」，后值为完整登记（协调者 2026-10-06 决定）
  'aftersales.import': { label: '历史导入', objectType: 'aftersales', snapshot: 'aftersales' },
  'aftersales.update': { label: '编辑登记', objectType: 'aftersales', snapshot: 'aftersales' },
  'aftersales.backfill': { label: '补登', objectType: 'aftersales', snapshot: 'aftersales' },
  'aftersales.change_rate': {
    label: '修改汇率',
    objectType: 'aftersales',
    snapshot: 'aftersales',
  },
  'aftersales.complete': { label: '设为已完成', objectType: 'aftersales', snapshot: 'aftersales' },
  'aftersales.undo_complete': {
    label: '撤销设为已完成',
    objectType: 'aftersales',
    snapshot: 'aftersales',
  },
  'aftersales.cancel': { label: '取消', objectType: 'aftersales', snapshot: 'aftersales' },
  // 改派负责人（待办 23，协调者 2026-10-14 决定 Q9）：P13 改派与管理员停用成员时在弹窗里改派（每张单一条）；
  // 钉钉离职自动停用后进入改派队列（操作人「系统」，负责人写「待分配」）
  'aftersales.reassign': { label: '改派负责人', objectType: 'aftersales', snapshot: 'aftersales' },
  'aftersales.reassign_queue': {
    label: '进入改派队列',
    objectType: 'aftersales',
    snapshot: 'aftersales',
  },
  'ledger.export': {
    label: '导出 Excel',
    objectType: 'export',
    snapshot: 'ledgerExport',
    filter: 'export',
  },
  'audit.export': {
    label: '导出 Excel',
    objectType: 'export',
    snapshot: 'auditExport',
    filter: 'export',
  },
  // P17 报表导出（待办 25）：同台账导出，按导出时选的店铺归属（10.2）
  'report.export': {
    label: '导出 Excel',
    objectType: 'export',
    snapshot: 'reportExport',
    filter: 'export',
  },
  'access.denied': { label: '越权访问被拒', objectType: null, snapshot: 'accessDenied' },
  'auth.login': { label: '登录', objectType: 'login', snapshot: 'login' },
  // 钉钉通讯录同步（待办 05）：只记影响能否进入的两种，操作人「系统」。新增成员、改名与换部门只是通讯录镜像，不记
  'member.dingtalk_left': { label: '钉钉离职停用', objectType: 'member', snapshot: 'member' },
  'member.dingtalk_rejoined': { label: '钉钉恢复在职', objectType: 'member', snapshot: 'member' },
  // P20（待办 06）：从钉钉添加（给通讯录同步进来、还没有角色的人分配角色与店铺范围）；吸底保存栏的保存按改了什么记一条
  'member.add': { label: '添加成员', objectType: 'member', snapshot: 'member' },
  'member.change_roles': { label: '修改角色', objectType: 'member', snapshot: 'member' },
  'member.change_stores': { label: '修改店铺范围', objectType: 'member', snapshot: 'member' },
  'member.change_access': {
    label: '修改角色与店铺范围',
    objectType: 'member',
    snapshot: 'member',
  },
  // P20 停用成员（待办 23）：改派与停用同一次提交，改派的单各记一条「改派负责人」
  'member.disable': { label: '停用成员', objectType: 'member', snapshot: 'member' },
  'auth.logout': { label: '退出登录', objectType: 'login', snapshot: 'empty' },
  // 渠道连接（待办 09）：某个 Gmail 邮箱连续 3 次失败进入连接异常、之后同步成功恢复连接，操作人「系统」（2026-10-06 用户确认）
  'channel.disconnected': { label: '连接异常', objectType: 'channel', snapshot: 'channel' },
  'channel.recovered': { label: '恢复连接', objectType: 'channel', snapshot: 'channel' },
  // 未归属店铺的来信（待办 15，协调者 2026-10-07 决定）：客服主管指定店铺；登记新店铺或进线邮箱后收件地址匹配的自动归位（操作人「系统」）
  'message.assign_store': { label: '指定店铺', objectType: 'message', snapshot: 'messageStore' },
  'message.auto_place': { label: '自动归位', objectType: 'message', snapshot: 'messageStore' },
  // 已归档来信（合并期待办 15，I33 ②）：坐席、客服主管把被规则归档的来信恢复成工单（「归档规则误判已记入审计」）
  'message.restore_archived': {
    label: '恢复成工单',
    objectType: 'message',
    snapshot: 'messageArchive',
  },
  // 疑似提示注入（S-12、AC-AI-37）：由第 16 张在识别命中时写入（操作人「系统」）；第 59 张先登记，管理员通知的落点按它筛
  'message.injection_suspected': {
    label: '疑似提示注入',
    objectType: 'message',
    snapshot: 'messageInjection',
  },
  // P05 的唯一写操作（待办 17，协调者 2026-10-07 决定 Q4）：坐席、客服主管标记来信无需回复，与 5 秒内撤销
  'ticket.mark_no_reply': {
    label: '标记无需回复',
    objectType: 'ticket',
    snapshot: 'ticketNoReply',
  },
  // P25 模型（合并期第 6 片，待办 07）：保存栏一次保存几个用途，每个用途一条，对象为「设置」，对象名「模型 · 草稿 draft」
  'setting.update_model': { label: '修改模型配置', objectType: 'setting', snapshot: 'modelUse' },
  'ticket.undo_no_reply': {
    label: '撤销标记无需回复',
    objectType: 'ticket',
    snapshot: 'ticketNoReply',
  },
  // P22 动作映射（待办 23）：管理员在底部统一保存改过的格
  'setting.action_mapping': {
    label: '修改动作映射',
    objectType: 'setting',
    snapshot: 'actionMapping',
  },
  // 编辑锁（合并期待办 10，R-TK-06）：客服主管强制接手；手写回复检查勾选「已核对」（PRD 7.5「勾选记审计」）
  'ticket.force_take_over': {
    label: '强制接手',
    objectType: 'ticket',
    snapshot: 'ticketEditLock',
  },
  'ticket.acknowledge_reply_check': {
    label: '回复检查已核对',
    objectType: 'ticket',
    snapshot: 'replyAcknowledgement',
  },
  // 回复辅助（合并期待办 12）：P19「渠道内容能力」的链接白名单（底部统一保存）、K24 模板的新建与编辑（抽屉内保存）
  'setting.link_whitelist': {
    label: '修改链接白名单',
    objectType: 'setting',
    snapshot: 'linkWhitelist',
  },
  'setting.template_create': { label: '新建模板', objectType: 'setting', snapshot: 'template' },
  'setting.template_update': { label: '编辑模板', objectType: 'setting', snapshot: 'template' },
  // 工单操作（合并期待办 14，I22、I23 ①）：认领、改派（客服主管）、转客服主管（坐席也能用）与 5 秒内撤销；标记解决与 5 秒内撤销
  'ticket.claim': { label: '认领工单', objectType: 'ticket', snapshot: 'ticketOwner' },
  'ticket.reassign': { label: '改派工单', objectType: 'ticket', snapshot: 'ticketOwner' },
  'ticket.transfer_to_supervisor': {
    label: '转客服主管',
    objectType: 'ticket',
    snapshot: 'ticketOwner',
  },
  'ticket.undo_reassign': { label: '撤销改派', objectType: 'ticket', snapshot: 'ticketOwner' },
  'ticket.mark_resolved': { label: '标记解决', objectType: 'ticket', snapshot: 'ticketStatus' },
  'ticket.undo_mark_resolved': {
    label: '撤销标记解决',
    objectType: 'ticket',
    snapshot: 'ticketStatus',
  },
  // 风险信号（合并期待办 16，PRD 7.4）：命中安全事故时留档（操作人「系统」）；误报时客服主管去掉系统标签（原因必填）；
  // P19「风险信号」页签保存（重复联系、高价值的开关与阈值、命中后预先起草）
  'ticket.safety_incident': {
    label: '安全事故',
    objectType: 'ticket',
    snapshot: 'ticketRiskHit',
  },
  'ticket.remove_safety_tag': {
    label: '去掉安全事故标签',
    objectType: 'ticket',
    snapshot: 'ticketSafetyTag',
  },
  // 改意图（合并期待办 18，I26 ③）：坐席改 AI 判的意图
  'ticket.change_intent': { label: '改意图', objectType: 'ticket', snapshot: 'ticketIntent' },
  'setting.risk_signals': {
    label: '修改风险信号',
    objectType: 'setting',
    snapshot: 'riskSignalSettings',
  },
  // 处理说明（合并期待办 43，P19 K21、R-KB-05）：发布（前值是被取代的发布版本，后值是新发布的）、回滚（取某一版的内容再发布一个新版本）；
  // 本周修改建议的采纳（写进该意图的全局草稿）与忽略
  'setting.instruction_publish': {
    label: '发布处理说明',
    objectType: 'setting',
    snapshot: 'instruction',
  },
  'setting.instruction_rollback': {
    label: '回滚处理说明',
    objectType: 'setting',
    snapshot: 'instruction',
  },
  'setting.instruction_suggestion_adopt': {
    label: '采纳处理说明修改建议',
    objectType: 'setting',
    snapshot: 'instructionSuggestion',
  },
  'setting.instruction_suggestion_ignore': {
    label: '忽略处理说明修改建议',
    objectType: 'setting',
    snapshot: 'instructionSuggestion',
  },
  // 知识库（合并期待办 20，P16、K12、K29）：条目的新建、编辑、提交审核（政策规则、FAQ 候选）、审核、续期、停用与重新启用；
  // 部署子命令 import-knowledge 每条记「批量导入」（PRD 14 节）；素材的上传与编辑
  'setting.knowledge_create': {
    label: '新建知识条目',
    objectType: 'setting',
    snapshot: 'knowledgeEntry',
  },
  'setting.knowledge_update': {
    label: '编辑知识条目',
    objectType: 'setting',
    snapshot: 'knowledgeEntry',
  },
  'setting.knowledge_submit': {
    label: '提交知识审核',
    objectType: 'setting',
    snapshot: 'knowledgeEntry',
  },
  'setting.knowledge_approve': {
    label: '通过知识条目',
    objectType: 'setting',
    snapshot: 'knowledgeEntry',
  },
  'setting.knowledge_approve_edited': {
    label: '改后通过知识条目',
    objectType: 'setting',
    snapshot: 'knowledgeEntry',
  },
  'setting.knowledge_return': {
    label: '退回知识条目',
    objectType: 'setting',
    snapshot: 'knowledgeEntry',
  },
  'setting.knowledge_renew': {
    label: '续期知识条目',
    objectType: 'setting',
    snapshot: 'knowledgeEntry',
  },
  'setting.knowledge_archive': {
    label: '停用知识条目',
    objectType: 'setting',
    snapshot: 'knowledgeEntry',
  },
  'setting.knowledge_restore': {
    label: '重新启用知识条目',
    objectType: 'setting',
    snapshot: 'knowledgeEntry',
  },
  'setting.knowledge_import': {
    label: '批量导入',
    objectType: 'setting',
    snapshot: 'knowledgeEntry',
  },
  'setting.asset_create': {
    label: '上传素材',
    objectType: 'setting',
    snapshot: 'knowledgeAsset',
  },
  'setting.asset_update': {
    label: '编辑素材',
    objectType: 'setting',
    snapshot: 'knowledgeAsset',
  },
} as const satisfies Record<string, AuditActionDefinition>;

export type AuditAction = keyof typeof auditActions;

/** 某个动作的前后值（写审计时的输入形状） */
export type AuditSnapshot<A extends AuditAction> = z.input<
  (typeof auditSnapshotSchemas)[(typeof auditActions)[A]['snapshot']]
>;

/** 某个动作写审计时的对象类型：登记了对象类型的只能是它，越权访问可以是任何对象 */
export type AuditActionObjectType<A extends AuditAction> =
  (typeof auditActions)[A]['objectType'] extends AuditObjectType
    ? (typeof auditActions)[A]['objectType']
    : AuditObjectType;

export function isAuditAction(value: string): value is AuditAction {
  return Object.hasOwn(auditActions, value);
}

/** 越权访问被拒（E-24）：P27 红色标出、可按动作筛选 */
export const ACCESS_DENIED_ACTION = 'access.denied' satisfies AuditAction;

const actionEntries = Object.entries(auditActions) as [AuditAction, AuditActionDefinition][];
/** 筛选键（filter 只在 auditActions 里写，类型上就是 AuditActionFilterKey 之一） */
const filterKeyOf = (action: AuditAction, definition: AuditActionDefinition) =>
  (definition.filter ?? action) as AuditActionFilterKey;

/** 「动作」筛选的一项的键：登记了 filter 的写它（如 export），否则就是动作本身 */
export type AuditActionFilterKey = {
  [A in AuditAction]: (typeof auditActions)[A] extends { readonly filter: infer F } ? F : A;
}[AuditAction];

/** 「动作」筛选的键（地址栏与接口里写它，不写叫法：改叫法不影响旧链接与导出记录） */
export const auditActionFilterKeys = [
  ...new Set(actionEntries.map(([action, definition]) => filterKeyOf(action, definition))),
] as [AuditActionFilterKey, ...AuditActionFilterKey[]];
export const auditActionFilterSchema = z.enum(auditActionFilterKeys);

/** 「动作」筛选的选项（按登记顺序）：选了对象类型时只列该类型的动作，越权访问被拒对任何对象都列 */
export function auditActionFilterOptions(
  type?: AuditObjectType,
): { readonly value: AuditActionFilterKey; readonly label: string }[] {
  const options = new Map<AuditActionFilterKey, string>();
  for (const [action, definition] of actionEntries) {
    if (type && definition.objectType !== null && definition.objectType !== type) continue;
    options.set(filterKeyOf(action, definition), definition.label);
  }
  return [...options].map(([value, label]) => ({ value, label }));
}

/** 「动作」筛选的一项对应的动作；认不出的键为空列表 */
export function auditActionsOfFilter(key: string): AuditAction[] {
  return actionEntries
    .filter(([action, definition]) => filterKeyOf(action, definition) === key)
    .map(([action]) => action);
}

/** 「动作」筛选的一项的叫法（认不出的键原样返回，例如导出记录里的旧值） */
export function auditActionFilterLabel(key: string): string {
  return (
    actionEntries.find(([action, definition]) => filterKeyOf(action, definition) === key)?.[1]
      .label ?? key
  );
}
