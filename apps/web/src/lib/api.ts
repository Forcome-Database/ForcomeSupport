import {
  actionMappingSchema,
  adminContactsSchema,
  approvalTabCountsSchema,
  aftersalesDetailSchema,
  archivedMailListSchema,
  assignStoreResultSchema,
  auditLogOptionsSchema,
  auditLogSchema,
  BACKGROUND_REQUEST_HEADER,
  channelAlertsSchema,
  channelSettingsSchema,
  connectionTestResultSchema,
  currentMemberSchema,
  devMembersResponseSchema,
  dingtalkInAppParamsSchema,
  dingtalkLoginStartSchema,
  exchangeRatesOnSchema,
  editLockStateSchema,
  inboxQueueSchema,
  inboxTicketSchema,
  markResolvedResultSchema,
  ownerCandidatesSchema,
  ownerChangeResultSchema,
  myOutboundsSchema,
  outboundActionResultSchema,
  replyCheckResultSchema,
  replyComposerSchema,
  replySendResultSchema,
  ticketDraftsSchema,
  assetPickerSchema,
  channelContentSettingsSchema,
  replyLinkRulesSchema,
  replyTranslationSchema,
  riskSignalSettingsSchema,
  instructionDetailSchema,
  instructionIntentListSchema,
  instructionPublishCheckSchema,
  instructionSuggestionsResponseSchema,
  instructionVersionsSchema,
  templateListSchema,
  templateSchema,
  EXPORT_ROWS_HEADER,
  ledgerItemSchema,
  ledgerOptionsSchema,
  ledgerSchema,
  modelBreakerCardSchema,
  modelPausePreviewSchema,
  modelSettingsSchema,
  mailboxTestResultSchema,
  manualTaskListSchema,
  navBadgeCountsSchema,
  notificationListSchema,
  notificationUnreadSchema,
  preferencesSchema,
  registrationOptionsSchema,
  searchResultSchema,
  sourceTicketSchema,
  storeOptionsSchema,
  restoreArchivedResultSchema,
  storeSchema,
  teamCandidatesSchema,
  teamHandoverSchema,
  teamMemberSchema,
  teamSchema,
  ticketDetailSchema,
  ticketListSchema,
  ticketReportSchema,
  costReportSchema,
  trackingRefreshResultSchema,
  unassignedMailListSchema,
  type ActionMapping,
  type ActionMappingUpdate,
  type AdminContacts,
  type ApprovalTabCounts,
  type AftersalesDetail,
  type ArchivedMailList,
  type AssignStoreInput,
  type AssignStoreResult,
  type AuditLog,
  type AuditLogFilter,
  type CostReport,
  type AuditLogOptions,
  type AuditLogQuery,
  type CancelInput,
  type ChannelAlert,
  type ChannelSettings,
  type ConnectionTestKind,
  type ConnectionTestResult,
  type CurrentMember,
  type DevMember,
  type DingtalkInAppLoginRequest,
  type DingtalkInAppParams,
  type DingtalkLoginRequest,
  type DingtalkLoginStart,
  type ExchangeRatesOn,
  type InboxQueue,
  type InboxQueueQuery,
  type InboxTicket,
  type Intent,
  type MarkResolvedResult,
  type OwnerCandidates,
  type OwnerChangeResult,
  type Ledger,
  type ManualTaskList,
  type LedgerItem,
  type LedgerOptions,
  type LedgerQuery,
  type MailboxTestInput,
  type MailboxTestResult,
  type ModelBreakerCard,
  type ModelPausePreview,
  type ModelSettings,
  type RiskSignalSettings,
  type RiskSignalSettingsUpdate,
  type InstructionDetail,
  type InstructionDraftSave,
  type InstructionIntentList,
  type InstructionPublish,
  type InstructionPublishCheck,
  type InstructionRollback,
  type InstructionSuggestionsResponse,
  type InstructionVersions,
  type ModelUseEdit,
  type NavBadgeCounts,
  type NotificationList,
  type NotificationView,
  type Preferences,
  type RegistrationOptions,
  type RegistrationUpdate,
  type RestoreArchivedInput,
  type RestoreArchivedResult,
  type SearchResult,
  type SourceTicket,
  type Store,
  type StoreInput,
  type StoreOption,
  type StoreUpdate,
  type Team,
  type TeamCandidate,
  type TeamChange,
  type TeamDisable,
  type TeamHandover,
  type TeamMember,
  type ReassignInput,
  type TeamMemberAdd,
  type TicketDetail,
  type TicketList,
  type EditLockState,
  type MyOutbounds,
  type OutboundActionRequest,
  type OutboundActionResult,
  type OutboundResendRequest,
  type ReplyCheckResult,
  type ReplyComposer,
  type ReplySendRequest,
  type TicketDrafts,
  type ReplySendResult,
  type AssetPicker,
  type ChannelContentSave,
  type ChannelContentSettings,
  type ReplyCheckRequest,
  type ReplyTranslateRequest,
  type ReplyTranslation,
  type Template,
  type TemplateInput,
  type TemplateUpdate,
  type TicketListQuery,
  type ReportQuery,
  type TicketReport,
  type TrackingRefreshResult,
  type UnassignedMailList,
  assetImageUploadSchema,
  faqCandidateResultSchema,
  faqDraftSchema,
  gapDismissResultSchema,
  knowledgeEntriesSchema,
  knowledgeEntrySchema,
  knowledgeGapsSchema,
  knowledgeOverviewSchema,
  knowledgeReviewsSchema,
  knowledgeSaveResultSchema,
  libraryAssetsSchema,
  type AssetImageUpload,
  type AssetInput,
  type AssetUpdate,
  type FaqCandidateInput,
  type FaqCandidateResult,
  type FaqDraft,
  type KnowledgeEntries,
  type KnowledgeEntry,
  type KnowledgeEntryInput,
  type KnowledgeEntryUpdate,
  type KnowledgeGaps,
  type KnowledgeOverview,
  type KnowledgeReview,
  type KnowledgeSaveResult,
  type LibraryAsset,
} from '@forcome/contracts';
import { z } from 'zod';
import type { KnowledgeEntriesFilter } from '@/pages/knowledge/knowledge-search';
import { jsonBody, MailboxTestFailedError, send } from './http';

const undoResolvedSchema = z.object({ ok: z.literal(true) });

/**
 * 来信附件的地址（I24 ③ 附件条）：下载为 Content-Disposition: attachment；preview 只对白名单内的图片、视频内联返回（服务端判定）
 */
export function attachmentUrl(
  number: string,
  messageId: string,
  position: number,
  preview = false,
): string {
  return `/api/tickets/${encodeURIComponent(number)}/messages/${encodeURIComponent(messageId)}/attachments/${position}${preview ? '?preview=1' : ''}`;
}

// 接口错误与发请求在 http.ts（公网入口共用，待办 36）；这里照旧导出，页面仍从 api.ts 取
export {
  ApiRequestError,
  failureReason,
  LoginDeniedError,
  LoginFailedError,
  MailboxTestFailedError,
  NetworkError,
  OutOfScopeError,
} from './http';

/*
 * 调后端接口（ADR 0007 修订）：fetch + contracts 的 zod 模式解析响应，前端不引用后端代码。
 * 会话在 httpOnly Cookie 里，同源请求自动带上。
 */

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** 导出得到的文件：内容、文件名与行数 */
export interface ExportedFile {
  readonly blob: Blob;
  readonly fileName: string;
  readonly rows: number;
}

/**
 * 下载服务端同步生成的文件（S11、K5）：返回文件、文件名（Content-Disposition 的 filename*）与行数。
 * 失败时抛 ApiRequestError（同其他接口）
 */
async function download(path: string, fallbackName: string): Promise<ExportedFile> {
  const response = await send(path, { headers: { accept: XLSX_TYPE } });
  const disposition = response.headers.get('content-disposition') ?? '';
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1];
  return {
    blob: await response.blob(),
    fileName: encoded ? decodeURIComponent(encoded) : fallbackName,
    rows: Number(response.headers.get(EXPORT_ROWS_HEADER) ?? 0),
  };
}

async function call<T>(path: string, schema: z.ZodType<T>, init?: RequestInit): Promise<T> {
  const response = await send(path, init);
  return schema.parse(await response.json());
}

/**
 * 后台请求（铃铛的兜底轮询、实时推送触发的重新拉取，待办 18 的 lib/live-updates.ts）：不是人的操作，服务端照常校验会话但不续期，
 * 否则开着页面会话就永远不会过期（ADR 0010 修订「7 天无操作过期」）
 */
const backgroundRequest: RequestInit = { headers: { [BACKGROUND_REQUEST_HEADER]: '1' } };

/**
 * 是不是后台请求（推送触发的重新拉取由查询的 queryFn 判断后传进来）；signal 是查询的中止信号（传了的，查询取消或重新取时
 * 中止还没返回的请求，例如 P17 加载超过 10 秒后点「重试」，待办 24）
 */
export interface FetchMode {
  readonly background: boolean;
  readonly signal?: AbortSignal;
}

function modeInit(mode: FetchMode | undefined): RequestInit | undefined {
  const init = mode?.background ? backgroundRequest : undefined;
  return mode?.signal ? { ...init, signal: mode.signal } : init;
}

/** 浏览器支持 fetch 的 keepalive（规格 1.3：离开页面时用它发出；不支持的才退用 sendBeacon） */
function keepaliveSupported(): boolean {
  return typeof Request !== 'undefined' && 'keepalive' in Request.prototype;
}

/**
 * 离开页面时也要送达的 POST（不留痕迹的撤销窗口，规格 1.3；lib/deferred-submit.ts 在 pagehide 时用）：fetch 带 keepalive，页面卸载后
 * 请求照常发出；不支持 keepalive 的浏览器退用 sendBeacon——带不了自定义头、也拿不到响应，返回一个不结束的 Promise（这一项留在
 * localStorage 里，下次打开用同一个 request_id 补交）
 */
async function callKeepalive<T>(path: string, schema: z.ZodType<T>, body: unknown): Promise<T> {
  if (!keepaliveSupported() && typeof navigator !== 'undefined' && navigator.sendBeacon) {
    const queued = navigator.sendBeacon(
      path,
      new Blob([JSON.stringify(body)], { type: 'application/json' }),
    );
    if (queued) return new Promise<T>(() => undefined);
  }
  return call(path, schema, { ...jsonBody('POST', body), keepalive: true });
}

/** 查询条件写成地址的查询串（没给的条件不写；一个都没有为空串） */
function queryString(query: Readonly<Record<string, string | undefined>>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value !== undefined) params.set(key, value);
  const text = params.toString();
  return text ? `?${text}` : '';
}

export const api = {
  /**
   * 当前登录的成员（含导航、默认首页与密度）；未登录或会话过期时抛 401。实时推送连不上时核对会话用后台请求（不续期）
   */
  me: (mode?: FetchMode): Promise<CurrentMember> =>
    call('/api/me', currentMemberSchema, modeInit(mode)),

  /** 开发登录可选的成员；没开启开发登录（含生产环境）时抛 404 */
  devMembers: async (): Promise<DevMember[]> =>
    (await call('/api/dev/members', devMembersResponseSchema)).members,

  /** 开发登录；被拒时抛 LoginDeniedError（G12） */
  devLogin: (memberId: string): Promise<CurrentMember> =>
    call('/api/dev/login', currentMemberSchema, jsonBody('POST', { memberId })),

  /** 开始一次钉钉扫码登录（G11）：服务端记下 state，返回画二维码的参数；「刷新」二维码即再开始一次 */
  dingtalkLoginStart: (): Promise<DingtalkLoginStart> =>
    call('/api/auth/dingtalk/start', dingtalkLoginStartSchema, { method: 'POST' }),

  /** 扫码确认后用授权码换会话；被拒抛 LoginDeniedError（G12），失败抛 LoginFailedError */
  dingtalkLogin: (request: DingtalkLoginRequest): Promise<CurrentMember> =>
    call('/api/auth/dingtalk/login', currentMemberSchema, jsonBody('POST', request)),

  /** 钉钉内免登要的参数（G11）：没配 CorpId 时 inApp 为 null，照常扫码登录 */
  dingtalkInAppParams: (): Promise<DingtalkInAppParams> =>
    call('/api/auth/dingtalk-inapp', dingtalkInAppParamsSchema),

  /** 钉钉内免登码换会话；被拒抛 LoginDeniedError（G12），失败抛 LoginFailedError（同扫码登录） */
  dingtalkInAppLogin: (request: DingtalkInAppLoginRequest): Promise<CurrentMember> =>
    call('/api/auth/dingtalk-inapp', currentMemberSchema, jsonBody('POST', request)),

  logout: async (): Promise<void> => {
    await send('/api/logout', { method: 'POST' });
  },

  savePreferences: (preferences: Preferences): Promise<Preferences> =>
    call('/api/me/preferences', preferencesSchema, jsonBody('PUT', preferences)),

  /** 在职的管理员（G2「如需开通请联系管理员刘洋」） */
  adminContacts: (): Promise<AdminContacts> => call('/api/org/admin-contacts', adminContactsSchema),

  /** 导航角标（PRD 4.1，按顶栏店铺范围；后台请求，不续期会话，待办 05） */
  navBadges: async (store: string | undefined): Promise<NavBadgeCounts['badges']> =>
    (
      await call(
        `/api/nav/badges${queryString({ store })}`,
        navBadgeCountsSchema,
        backgroundRequest,
      )
    ).badges,

  /** 顶栏全局搜索（G10 ⑦，按顶栏店铺范围，待办 05） */
  search: (q: string, store: string | undefined): Promise<SearchResult> =>
    call(`/api/search${queryString({ q, store })}`, searchResultSchema),

  /** 铃铛的未读数（G10；后台请求，不续期会话） */
  notificationUnread: async (): Promise<number> =>
    (await call('/api/notifications/unread-count', notificationUnreadSchema, backgroundRequest))
      .unread,

  /**
   * 站内通知面板的一个页签（全部 · 未读）：新的在前，另带未读数。打开面板、切换页签、点「重试」取的是人的操作；
   * 面板开着时的定时重新拉取是后台请求（background），不续期会话
   */
  notifications: (
    view: NotificationView,
    { background }: { readonly background: boolean },
  ): Promise<NotificationList> =>
    call(
      `/api/notifications?view=${view}`,
      notificationListSchema,
      background ? backgroundRequest : undefined,
    ),

  /** 点一条：标为已读 */
  markNotificationRead: async (id: string): Promise<void> => {
    await send(`/api/notifications/${encodeURIComponent(id)}/read`, { method: 'POST' });
  },

  /** 全部已读 */
  markAllNotificationsRead: async (): Promise<void> => {
    await send('/api/notifications/read-all', { method: 'POST' });
  },

  /** P15 页签上的数：待我审批（第 24 张接上之前为 0）、人工操作清单（指派给我、待操作的） */
  approvalTabs: (mode?: FetchMode): Promise<ApprovalTabCounts> =>
    call('/api/approvals/tabs', approvalTabCountsSchema, modeInit(mode)),

  /** P15「人工操作清单」页签：指派给我、还没结束的，按截止先后；时限的写法与着色由服务端按 R-CL-02 算好 */
  manualTasks: (mode?: FetchMode): Promise<ManualTaskList> =>
    call('/api/approvals/manual-tasks', manualTaskListSchema, modeInit(mode)),

  /** P22 动作映射：10 个统一动作 × 两类店铺 */
  actionMapping: (): Promise<ActionMapping> =>
    call('/api/settings/action-mapping', actionMappingSchema),

  /** P22 底部保存：改过的格一并提交；版本对不上抛 409 edit_conflict，填错抛 400 */
  saveActionMapping: (update: ActionMappingUpdate): Promise<ActionMapping> =>
    call('/api/settings/action-mapping', actionMappingSchema, jsonBody('PUT', update)),

  /** P18 渠道与店铺：渠道卡、店铺表，以及是否显示「数据来源」 */
  channelSettings: (): Promise<ChannelSettings> =>
    call('/api/channel/settings', channelSettingsSchema),

  /** 全站横幅（G4）：连接异常的渠道（钉钉除外）；所有登录成员都能取 */
  channelAlerts: async (): Promise<ChannelAlert[]> =>
    (await call('/api/channel/alerts', channelAlertsSchema)).alerts,

  /**
   * 「测试连接」（K20）：全部可访问时返回测过的对象；有访问不了的抛 502 connection_test_failed，
   * message 写哪些访问不了（失败浮层「测试连接失败：<message>」）
   */
  testConnection: (kind: ConnectionTestKind): Promise<ConnectionTestResult> =>
    call(`/api/channel/connection-tests/${kind}`, connectionTestResultSchema, jsonBody('POST', {})),

  /**
   * 店铺抽屉里按行「测试连接」（K8 完整版，163 企业邮箱的行）：同时登录 IMAP 与 SMTP，通过与没通过（502 connection_test_failed）都返回
   * 两行结果（看 imap.ok、smtp.ok）；填错抛 400（fields 的键为 address、imapHost、imapPort、smtpHost、smtpPort、authCode），
   * 其余失败照常抛
   */
  testMailbox: (input: MailboxTestInput): Promise<MailboxTestResult> =>
    call('/api/channel/mailbox-tests', mailboxTestResultSchema, jsonBody('POST', input)).catch(
      (error: unknown) => {
        if (error instanceof MailboxTestFailedError) return error.result;
        throw error;
      },
    ),

  /** 新增店铺；字段填错时抛 ApiRequestError（fields 为各字段的错误） */
  createStore: (input: StoreInput): Promise<Store> =>
    call('/api/channel/stores', storeSchema, jsonBody('POST', input)),

  /** 编辑店铺（带打开时的版本号）；别人先保存了抛 409 optimistic_lock（G7） */
  updateStore: (id: string, input: StoreUpdate): Promise<Store> =>
    call(`/api/channel/stores/${id}`, storeSchema, jsonBody('PUT', input)),

  /** P20 成员表：已分配角色的成员、授权可选的全部店铺、钉钉通讯录最近一次对账成功的时刻 */
  team: (): Promise<Team> => call('/api/org/team', teamSchema),

  /** 「从钉钉添加」可选的人：钉钉通讯录里在职、还没分配角色的成员 */
  teamCandidates: async (): Promise<TeamCandidate[]> =>
    (await call('/api/org/team/candidates', teamCandidatesSchema)).candidates,

  /** 从钉钉添加成员；字段填错时抛 ApiRequestError（fields 的键为 memberId、roles、stores） */
  addTeamMember: (input: TeamMemberAdd): Promise<TeamMember> =>
    call('/api/org/team/members', teamMemberSchema, jsonBody('POST', input)),

  /**
   * 吸底保存栏的保存：改过的成员一起保存，返回最新的成员表；字段填错抛 400（fields 的键为「成员 ID.roles / .stores」），
   * 有人已被别人改过抛 409 optimistic_lock（G7），整批都没有保存
   */
  saveTeam: (changes: TeamChange[]): Promise<Team> =>
    call('/api/org/team', teamSchema, jsonBody('PUT', { changes })),

  /** P25 模型：11 个用途的配置、状态与近 24 小时，下拉的可选模型与版本（合并期待办 07） */
  modelSettings: (): Promise<ModelSettings> => call('/api/settings/models', modelSettingsSchema),

  /**
   * P25 吸底保存栏的保存：改过的用途一起保存，返回最新的配置；字段不对抛 400（message 写哪个用途哪一项），有用途刚被别人改过抛
   * 409（G7），整批都没有保存
   */
  saveModelSettings: (changes: readonly ModelUseEdit[]): Promise<ModelSettings> =>
    call('/api/settings/models', modelSettingsSchema, jsonBody('PUT', { changes })),

  /** 保存前问：这些改动会暂停哪些已放开的意图与已升档的格（K28；第 47、51 张接上前为空，为空时不弹确认） */
  modelPausePreview: (changes: readonly ModelUseEdit[]): Promise<ModelPausePreview> =>
    call(
      '/api/settings/models/pause-preview',
      modelPausePreviewSchema,
      jsonBody('POST', { changes }),
    ),

  /** P19「风险信号」页签（K15，合并期待办 16）：7 个信号、高价值阈值、关闭影响与改阈值影响要用的金额 */
  riskSignalSettings: (): Promise<RiskSignalSettings> =>
    call('/api/settings/rules/risk-signals', riskSignalSettingsSchema),

  /**
   * 保存 K15（吸底保存栏）：整份提交、带 version，返回保存后的 K15；阈值不对抛 400，别人先保存过抛 409 optimistic_lock（G7）
   */
  saveRiskSignalSettings: (update: RiskSignalSettingsUpdate): Promise<RiskSignalSettings> =>
    call('/api/settings/rules/risk-signals', riskSignalSettingsSchema, jsonBody('PUT', update)),

  /** P19「处理说明」页签（K21，合并期待办 43）：左栏 12 个意图与各自全局的发布版本号、草稿号 */
  instructionIntents: (): Promise<InstructionIntentList> =>
    call('/api/settings/rules/instructions', instructionIntentListSchema),

  /** 一个意图在所选范围（不给店铺为全部店铺）的处理说明与结构化部分 */
  instructionDetail: (intent: Intent, storeId: string | null): Promise<InstructionDetail> =>
    call(
      `/api/settings/rules/instructions/${intent}${queryString({ storeId: storeId ?? undefined })}`,
      instructionDetailSchema,
    ),

  /** 历史版本与对比：本范围的全部版本（新的在前） */
  instructionVersions: (intent: Intent, storeId: string | null): Promise<InstructionVersions> =>
    call(
      `/api/settings/rules/instructions/${intent}/versions${queryString({ storeId: storeId ?? undefined })}`,
      instructionVersionsSchema,
    ),

  /** 发布前的核对：本范围草稿（或回滚取内容的那一版）的发布门判定与发布的影响 */
  instructionPublishCheck: (
    intent: Intent,
    storeId: string | null,
    versionId?: string,
  ): Promise<InstructionPublishCheck> =>
    call(
      `/api/settings/rules/instructions/${intent}/publish-check${queryString({ storeId: storeId ?? undefined, versionId })}`,
      instructionPublishCheckSchema,
    ),

  /** 存草稿（带草稿的 version，别人先存过 409）；返回存后的处理说明 */
  saveInstructionDraft: (intent: Intent, input: InstructionDraftSave): Promise<InstructionDetail> =>
    call(
      `/api/settings/rules/instructions/${intent}/draft`,
      instructionDetailSchema,
      jsonBody('PUT', input),
    ),

  /** 发布草稿（发布门没过、别人先改过 409） */
  publishInstructions: (intent: Intent, input: InstructionPublish): Promise<InstructionDetail> =>
    call(
      `/api/settings/rules/instructions/${intent}/publish`,
      instructionDetailSchema,
      jsonBody('POST', input),
    ),

  /** 回滚：用选中那一版的内容发布新版本 */
  rollbackInstructions: (intent: Intent, input: InstructionRollback): Promise<InstructionDetail> =>
    call(
      `/api/settings/rules/instructions/${intent}/rollback`,
      instructionDetailSchema,
      jsonBody('POST', input),
    ),

  /** ✦ 本周修改建议（R-KB-05）：没有为 null */
  instructionSuggestions: (intent: Intent): Promise<InstructionSuggestionsResponse> =>
    call(
      `/api/settings/rules/instructions/${intent}/suggestions`,
      instructionSuggestionsResponseSchema,
    ),

  /** 采纳或忽略一条修改建议；返回处置后的建议 */
  decideInstructionSuggestion: (
    id: string,
    decision: 'adopt' | 'ignore',
  ): Promise<InstructionSuggestionsResponse> =>
    call(
      `/api/settings/rules/instruction-suggestions/${encodeURIComponent(id)}/${decision}`,
      instructionSuggestionsResponseSchema,
      jsonBody('POST', {}),
    ),

  /** P26 模型熔断卡 */
  modelBreakers: (): Promise<ModelBreakerCard> =>
    call('/api/system/model-breakers', modelBreakerCardSchema),

  /** 停用弹窗（K10 第一阶段）：他负责的进行中售后单、其他在职售后负责人与店铺范围 */
  teamHandover: (memberId: string): Promise<TeamHandover> =>
    call(`/api/org/team/members/${memberId}/handover`, teamHandoverSchema),

  /**
   * 改派并停用（AC-ST-02），返回最新的成员表；不能停用或接手人不对抛 400（fields 的键为 member、handover），
   * 成员或他的售后单刚被别人改过抛 409 optimistic_lock（G7）
   */
  disableTeamMember: (memberId: string, input: TeamDisable): Promise<Team> =>
    call(`/api/org/team/members/${memberId}/disable`, teamSchema, jsonBody('POST', input)),

  /** 当前成员店铺范围内的店铺（各页面的店铺筛选与选择） */
  storeOptions: async (): Promise<StoreOption[]> =>
    (await call('/api/channel/store-options', storeOptionsSchema)).stores,

  /**
   * P04 工单列表（店铺范围内，按筛选、下钻、排序取一页，待办 18）；店铺筛选选了范围外的店铺抛 403
   */
  tickets: (query: TicketListQuery, mode?: FetchMode): Promise<TicketList> =>
    call(
      `/api/tickets${queryString({ ...query, page: query.page === undefined ? undefined : String(query.page) })}`,
      ticketListSchema,
      modeInit(mode),
    ),

  /**
   * P17 报表的工单部分（店铺范围内，按期间、店铺、站点，待办 24）；店铺筛选选了范围外的店铺抛 403
   */
  ticketReport: (query: ReportQuery, mode?: FetchMode): Promise<TicketReport> =>
    call(`/api/reports/tickets${queryString(query)}`, ticketReportSchema, modeInit(mode)),

  /**
   * P17「售后成本按责任类型」（本月、店铺范围与店铺筛选内，待办 25）：没有财务权限的角色不返回 cost；店铺筛选选了范围外的店铺抛 403
   */
  costReport: (query: Pick<ReportQuery, 'store'>, mode?: FetchMode): Promise<CostReport> =>
    call(`/api/reports/cost${queryString(query)}`, costReportSchema, modeInit(mode)),

  /** 导出 P17（K5）：按当前筛选与字段权限在服务端生成 Excel（有财务权限时含售后成本），导出记审计 */
  exportReport: (query: ReportQuery): Promise<ExportedFile> =>
    download(`/api/reports/export${queryString(query)}`, 'report.xlsx'),

  /**
   * P01–P03 收件箱左栏队列（待办 06）：分段、只看我的（mine=1）、顶栏店铺范围；顶栏选了范围外的店铺抛 403
   */
  inboxQueue: (query: InboxQueueQuery, mode?: FetchMode): Promise<InboxQueue> =>
    call(`/api/inbox/queue${queryString(query)}`, inboxQueueSchema, modeInit(mode)),

  /** P01–P03 中栏与右栏的工单（P05 详情 + 负责人与优先级；店铺范围外 403 带店铺名、没有 404） */
  inboxTicket: (number: string, mode?: FetchMode): Promise<InboxTicket> =>
    call(`/api/inbox/tickets/${encodeURIComponent(number)}`, inboxTicketSchema, modeInit(mode)),

  /**
   * 改意图（I26 ③，合并期待办 18）：改最近一封客户来信（messageId）的意图，记审计；返回最新的工单。客户又来信了、这封还没分析为 409
   */
  changeIntent: (number: string, messageId: string, intent: Intent): Promise<InboxTicket> =>
    call(
      `/api/inbox/tickets/${encodeURIComponent(number)}/intent`,
      inboxTicketSchema,
      jsonBody('POST', { messageId, intent }),
    ),

  /**
   * 客服主管去掉系统标签「安全事故」（AC-AI-36，合并期待办 16）：原因必填（没填 400「请填写去掉的原因」），记审计；返回最新的工单。
   * 坐席没有这个能力（403）；工单上没有这个标签 404
   */
  removeSafetyTag: (number: string, reason: string): Promise<InboxTicket> =>
    call(
      `/api/inbox/tickets/${encodeURIComponent(number)}/safety-tag/remove`,
      inboxTicketSchema,
      jsonBody('POST', { reason }),
    ),

  /**
   * 收件箱右栏订单卡打开时即时查一次物流轨迹（待办 17，协调者 Q1 ②）：没注册的单号注册 17TRACK、15 分钟内没查过的查一次；
   * 打开工单时自动发出、不是人的操作，按后台请求发（不续期会话）。refreshed 为查到了（界面重新取工单）
   */
  refreshTracking: (number: string): Promise<TrackingRefreshResult> =>
    call(
      `/api/inbox/tickets/${encodeURIComponent(number)}/tracking-refresh`,
      trackingRefreshResultSchema,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', [BACKGROUND_REQUEST_HEADER]: '1' },
        body: '{}',
      },
    ),

  /**
   * 回复框的状态（P01–P03 与 P05 同一个组件，待办 10）：编辑锁、发信邮箱、最近一封我方回复的发信状态、编辑期间又来的信。只读取，没有副作用
   */
  replyComposer: (number: string, mode?: FetchMode): Promise<ReplyComposer> =>
    call(
      `/api/inbox/tickets/${encodeURIComponent(number)}/reply`,
      replyComposerSchema,
      modeInit(mode),
    ),

  /**
   * 工单最近一封客户来信的草稿（合并期待办 21）：流水线草稿与风险工单参考草稿各一组，没有为 null。只读取，没有副作用
   */
  ticketDrafts: (number: string, mode?: FetchMode): Promise<TicketDrafts> =>
    call(
      `/api/ai/tickets/${encodeURIComponent(number)}/drafts`,
      ticketDraftsSchema,
      modeInit(mode),
    ),

  /** 加锁或续期（开始编辑回复等用户操作，R-TK-06）：别人持着 409（message 写是谁），工单已关闭 400 */
  acquireEditLock: (number: string): Promise<EditLockState> =>
    call(
      `/api/inbox/tickets/${encodeURIComponent(number)}/edit-lock`,
      editLockStateSchema,
      jsonBody('POST', {}),
    ),

  /** 编辑锁心跳（30 秒，只证明在线）：带距最后一次用户操作的毫秒数；返回此刻的锁（已超时、被接手的不再是自己的） */
  heartbeatEditLock: (number: string, idleMs: number): Promise<EditLockState> =>
    call(
      `/api/inbox/tickets/${encodeURIComponent(number)}/edit-lock/heartbeat`,
      editLockStateSchema,
      jsonBody('POST', { idleMs }),
    ),

  /** 释放自己的编辑锁（离开工单、发出后）；keepalive 为关页面时发出 */
  releaseEditLock: (number: string, options: { readonly keepalive?: boolean } = {}) =>
    call(`/api/inbox/tickets/${encodeURIComponent(number)}/edit-lock`, editLockStateSchema, {
      method: 'DELETE',
      keepalive: options.keepalive === true,
    }),

  /** 客服主管强制接手（I6 ②）：没有别人在编辑 409 */
  takeOverEditLock: (number: string): Promise<EditLockState> =>
    call(
      `/api/inbox/tickets/${encodeURIComponent(number)}/edit-lock/take-over`,
      editLockStateSchema,
      jsonBody('POST', {}),
    ),

  /**
   * 检查手写回复（R-CK，I31 ③）：先加锁或续期（别人持着 409）；规则项与模型项的逐项结果与检查凭证。模型项最多等 15 秒，超时按模型不可用
   */
  checkReply: (
    number: string,
    content: ReplyCheckRequest,
    signal?: AbortSignal,
  ): Promise<ReplyCheckResult> =>
    call(`/api/ai/tickets/${encodeURIComponent(number)}/reply-check`, replyCheckResultSchema, {
      ...jsonBody('POST', content),
      signal,
    }),

  /**
   * 发送手写回复：request_id 幂等（同一次发送重试带同一个）；凭证对不上、规则项不通过、没勾全 400，别人持锁 409，成员已更换 403
   */
  sendReply: (number: string, input: ReplySendRequest): Promise<ReplySendResult> =>
    call(
      `/api/ai/tickets/${encodeURIComponent(number)}/replies`,
      replySendResultSchema,
      jsonBody('POST', input),
    ),

  /**
   * 用中文写（R-LG-03、I32）：中文稿的回复语言译文与中文回译（各一次模型调用，各 30 秒）；先加锁或续期（别人持着 409），
   * 没生成出来 503。signal 用于坐席又改了中文稿时中止
   */
  translateReply: (
    number: string,
    input: ReplyTranslateRequest,
    signal?: AbortSignal,
  ): Promise<ReplyTranslation> =>
    call(
      `/api/ai/tickets/${encodeURIComponent(number)}/reply-translation`,
      replyTranslationSchema,
      { ...jsonBody('POST', input), signal },
    ),

  /** K14「插入图片」：盖得住工单店铺的素材库图片，按本工单推荐的排前，带推荐依据 */
  ticketAssets: (number: string): Promise<AssetPicker> =>
    call(`/api/inbox/tickets/${encodeURIComponent(number)}/assets`, assetPickerSchema),

  /** 插入链接（I13）：对工单店铺生效的白名单域名（亚马逊为空） */
  linkDomains: async (number: string): Promise<string[]> =>
    (
      await call(
        `/api/inbox/tickets/${encodeURIComponent(number)}/link-rules`,
        replyLinkRulesSchema,
      )
    ).domains,

  /** P19「渠道内容能力」页签（K16）：链接白名单 */
  channelContent: (): Promise<ChannelContentSettings> =>
    call('/api/settings/channel-content', channelContentSettingsSchema),

  /** K16 底部统一保存：加了哪些域名、删了哪些；填错 400（fields 按 add.<序号>） */
  saveChannelContent: (changes: ChannelContentSave): Promise<ChannelContentSettings> =>
    call('/api/settings/channel-content', channelContentSettingsSchema, jsonBody('PUT', changes)),

  /** K24 模板列表（按建立先后） */
  templates: async (): Promise<Template[]> =>
    (await call('/api/settings/templates', templateListSchema)).templates,

  /** K24 新建模板：填错 400（fields 按 name、body） */
  createTemplate: (input: TemplateInput): Promise<Template> =>
    call('/api/settings/templates', templateSchema, jsonBody('POST', input)),

  /** K24 编辑模板：带打开时的版本号，冲突 409（G7）；填错 400 */
  updateTemplate: (id: string, input: TemplateUpdate): Promise<Template> =>
    call(
      `/api/settings/templates/${encodeURIComponent(id)}`,
      templateSchema,
      jsonBody('PUT', input),
    ),

  /**
   * 结果不明的回复选「已发出」（I5 ④，待办 11）：按回复已发出处理（结束 SLA、按「回复已发出」迁移）。request_id 幂等；
   * 别人持锁 409 edit_locked，这封已不是结果不明 409 outbound_changed
   */
  confirmSent: (
    number: string,
    outboundId: string,
    input: OutboundActionRequest,
  ): Promise<OutboundActionResult> =>
    call(
      `/api/inbox/tickets/${encodeURIComponent(number)}/outbounds/${encodeURIComponent(outboundId)}/confirm-sent`,
      outboundActionResultSchema,
      jsonBody('POST', input),
    ),

  /**
   * 「立即重试」（I5 ①③，待办 11）：等自动重试的提前到此刻，失败的同一封重新排队（同一个幂等键与 Message-ID，照样过发出前复核）。
   * request_id 幂等；别人持锁 409 edit_locked，这封已发出或不在可重试的状态 409 outbound_changed
   */
  retrySend: (
    number: string,
    outboundId: string,
    input: OutboundActionRequest,
  ): Promise<OutboundActionResult> =>
    call(
      `/api/inbox/tickets/${encodeURIComponent(number)}/outbounds/${encodeURIComponent(outboundId)}/retry`,
      outboundActionResultSchema,
      jsonBody('POST', input),
    ),

  /**
   * 结果不明的回复「重新发送」（I5 ④，E-35）：二次确认后带 confirmedResend；照原样换新的 Message-ID 再发一次。request_id 幂等；
   * 别人持锁 409 edit_locked，这封已不是结果不明 409 outbound_changed
   */
  resendReply: (
    number: string,
    outboundId: string,
    input: OutboundResendRequest,
  ): Promise<ReplySendResult> =>
    call(
      `/api/ai/tickets/${encodeURIComponent(number)}/outbounds/${encodeURIComponent(outboundId)}/resend`,
      replySendResultSchema,
      jsonBody('POST', input),
    ),

  /** 自己这次提交、还没有结果的几封回复此刻的发信状态（离开页面后的发送失败浮层，待办 11；最多 20 封，别人发的不返回） */
  myOutbounds: (ids: readonly string[]): Promise<MyOutbounds> =>
    call(
      `/api/inbox/outbounds?ids=${ids.map(encodeURIComponent).join(',')}`,
      myOutboundsSchema,
      backgroundRequest,
    ),

  /** P05 工单详情（店铺范围外 403、没有 404） */
  ticketDetail: (number: string, mode?: FetchMode): Promise<TicketDetail> =>
    call(`/api/tickets/${encodeURIComponent(number)}`, ticketDetailSchema, modeInit(mode)),

  /**
   * 标记无需回复（P05「第一阶段」）：返回标记后的详情。工单已关闭、来信已被回复 400，已被别人标记 409（message 写是谁），
   * 没有这封来信 404
   */
  markNoReply: (number: string, messageId: string): Promise<TicketDetail> =>
    call(
      `/api/tickets/${encodeURIComponent(number)}/messages/${encodeURIComponent(messageId)}/no-reply`,
      ticketDetailSchema,
      jsonBody('POST', {}),
    ),

  /** 认领（I22 ②）：负责人为空时负责人为自己；已有负责人（别人刚认领）409 */
  claimTicket: (number: string): Promise<OwnerChangeResult> =>
    call(
      `/api/tickets/${encodeURIComponent(number)}/claim`,
      ownerChangeResultSchema,
      jsonBody('POST', {}),
    ),

  /** 改派子菜单的候选（I22 ③）：店铺范围包含工单店铺的在职坐席与客服主管，不含现负责人，带未结工单数 */
  ownerCandidates: (number: string): Promise<OwnerCandidates> =>
    call(`/api/tickets/${encodeURIComponent(number)}/owner-candidates`, ownerCandidatesSchema),

  /**
   * 改派（客服主管）或转客服主管（toSupervisor，坐席也能用，只能转给客服主管）：点了即生效；接手人不在候选里 400
   */
  reassignTicket: (
    number: string,
    ownerId: string,
    toSupervisor = false,
  ): Promise<OwnerChangeResult> =>
    call(
      `/api/tickets/${encodeURIComponent(number)}/${toSupervisor ? 'transfer-to-supervisor' : 'reassign'}`,
      ownerChangeResultSchema,
      jsonBody('POST', { ownerId }),
    ),

  /** 撤销改派或转客服主管（10 秒内、操作的人）：过了时限或之后负责人又变过 409 */
  undoOwnerChange: (number: string, changeId: string): Promise<OwnerChangeResult> =>
    call(
      `/api/tickets/${encodeURIComponent(number)}/owner-changes/${encodeURIComponent(changeId)}/undo`,
      ownerChangeResultSchema,
      jsonBody('POST', {}),
    ),

  /** 标记解决（I23 ①）：返回 7 天无来信自动关闭的时刻；当前状态不能标记解决 409 */
  markResolved: (number: string): Promise<MarkResolvedResult> =>
    call(
      `/api/tickets/${encodeURIComponent(number)}/resolve`,
      markResolvedResultSchema,
      jsonBody('POST', {}),
    ),

  /** 撤销标记解决（10 秒内、标记的人）：工单已有新的变化或已超过撤销时限 409 */
  undoMarkResolved: (number: string): Promise<{ ok: true }> =>
    call(
      `/api/tickets/${encodeURIComponent(number)}/undo-resolve`,
      undoResolvedSchema,
      jsonBody('POST', {}),
    ),

  /** 撤销标记无需回复（5 秒内、标记的人）：已超过撤销时限 400 */
  undoNoReply: (number: string, messageId: string): Promise<TicketDetail> =>
    call(
      `/api/tickets/${encodeURIComponent(number)}/messages/${encodeURIComponent(messageId)}/undo-no-reply`,
      ticketDetailSchema,
      jsonBody('POST', {}),
    ),

  /** P04 未归属店铺来信队列（I17，只给客服主管；不受店铺范围限制）与服务端当前时刻 */
  unassignedMail: (mode?: FetchMode): Promise<UnassignedMailList> =>
    call('/api/channel/unassigned-mail', unassignedMailListSchema, modeInit(mode)),

  /**
   * 指定店铺（I17，5 秒撤销窗口结束后才调用；不留痕迹的撤销窗口，规格 1.3）：请求体带 request_id 与点下时的成员 id，同一个
   * request_id 再来返回第一次的结果；来信已不在队列里（别人先指定或已自动归位）抛 409 not_in_queue，message 写已归入的店铺；
   * 店铺不在范围内抛 403，点下时的成员与会话不一致抛 403 member_mismatch。keepalive 为离开页面时发出
   */
  assignStore: (
    mailId: string,
    input: AssignStoreInput,
    options: { readonly keepalive?: boolean } = {},
  ): Promise<AssignStoreResult> => {
    const path = `/api/channel/unassigned-mail/${encodeURIComponent(mailId)}/store`;
    return options.keepalive
      ? callKeepalive(path, assignStoreResultSchema, input)
      : call(path, assignStoreResultSchema, jsonBody('POST', input));
  },

  /** P04「已归档来信」（I33 ②）：还在 30 天内、没恢复过的，按到达时间倒序，成员的店铺范围内 */
  archivedMail: (mode?: FetchMode): Promise<ArchivedMailList> =>
    call('/api/inbox/archived', archivedMailListSchema, modeInit(mode)),

  /**
   * 恢复成工单（I33 ②，5 秒撤销窗口结束后才调用；不留痕迹的撤销窗口，规格 1.3）：请求体带 request_id 与点下时的成员 id，同一个
   * request_id 再来返回第一次的结果；已不在「已归档来信」里（已恢复、过了 30 天）抛 409 not_archived，点下时的成员与会话不一致抛
   * 403 member_mismatch。keepalive 为离开页面时发出
   */
  restoreArchived: (
    mailId: string,
    input: RestoreArchivedInput,
    options: { readonly keepalive?: boolean } = {},
  ): Promise<RestoreArchivedResult> => {
    const path = `/api/inbox/archived/${encodeURIComponent(mailId)}/restore`;
    return options.keepalive
      ? callKeepalive(path, restoreArchivedResultSchema, input)
      : call(path, restoreArchivedResultSchema, jsonBody('POST', input));
  },

  /** P13 登记台账（店铺范围内；坐席拿到的没有财务字段） */
  ledger: (query: LedgerQuery = {}): Promise<Ledger> =>
    call(`/api/aftersales/ledger${queryString(query)}`, ledgerSchema),

  /** P13 筛选行的选项：负责人（店铺范围内在职的售后负责人） */
  ledgerOptions: (): Promise<LedgerOptions> =>
    call('/api/aftersales/ledger/options', ledgerOptionsSchema),

  /**
   * 导出 P13 台账（S11、K5）：按当前筛选与字段权限在服务端生成 Excel；返回文件、文件名（Content-Disposition 的 filename*）
   * 与行数。失败时抛 ApiRequestError（同其他接口）
   */
  exportLedger: (query: LedgerQuery): Promise<ExportedFile> =>
    download(`/api/aftersales/ledger/export${queryString(query)}`, 'ledger.xlsx'),

  /** P27 审计日志的一页（查看范围与财务字段由后端按角色过滤，PRD 10.2） */
  auditLog: (query: AuditLogQuery): Promise<AuditLog> =>
    call(
      `/api/audit${queryString({ ...query, page: query.page === undefined ? undefined : String(query.page) })}`,
      auditLogSchema,
    ),

  /** P27 操作人筛选的选项（看全部时为「系统」与全部成员，只看自己时只有本人） */
  auditLogOptions: (): Promise<AuditLogOptions> =>
    call('/api/audit/options', auditLogOptionsSchema),

  /** 导出 P27（K5）：按当前筛选（不分页）在服务端生成 Excel，导出本身记审计 */
  exportAuditLog: (filter: AuditLogFilter): Promise<ExportedFile> =>
    download(`/api/audit/export${queryString(filter)}`, 'audit-log.xlsx'),

  /** 编辑登记抽屉与改派弹窗的选项：可选负责人、责任类型的默认比例、生产厂、配件与所属生产厂 */
  registrationOptions: (): Promise<RegistrationOptions> =>
    call('/api/aftersales/registration-options', registrationOptionsSchema),

  /** 按工单号取来源工单；没有这张工单 404，在别的店铺 403 */
  sourceTicket: (number: string): Promise<SourceTicket> =>
    call(`/api/aftersales/source-tickets/${encodeURIComponent(number)}`, sourceTicketSchema),

  /** 某个费用发生日可用的汇率（每个币种取当天，缺失时取此前最近一个有汇率的日期；一个都没有为 null） */
  exchangeRates: (date: string): Promise<ExchangeRatesOn> =>
    call(`/api/aftersales/exchange-rates?date=${encodeURIComponent(date)}`, exchangeRatesOnSchema),

  /** 一张售后单的完整登记（编辑登记抽屉 S14） */
  aftersales: (number: string): Promise<AftersalesDetail> =>
    call(`/api/aftersales/${encodeURIComponent(number)}`, aftersalesDetailSchema),

  /** 编辑登记、补登（含随「保存修改」一起提交的修改汇率），带版本号（G7） */
  updateAftersales: (number: string, update: RegistrationUpdate): Promise<AftersalesDetail> =>
    call(
      `/api/aftersales/${encodeURIComponent(number)}`,
      aftersalesDetailSchema,
      jsonBody('PATCH', update),
    ),

  /** 设为已完成（S15 ①） */
  completeAftersales: (number: string, version: number): Promise<LedgerItem> =>
    call(
      `/api/aftersales/${encodeURIComponent(number)}/complete`,
      ledgerItemSchema,
      jsonBody('POST', { version }),
    ),

  /** 撤销设为已完成（S15 ①「撤销」） */
  undoComplete: (number: string, version: number): Promise<LedgerItem> =>
    call(
      `/api/aftersales/${encodeURIComponent(number)}/undo-complete`,
      ledgerItemSchema,
      jsonBody('POST', { version }),
    ),

  /** 改派负责人（S15 补充小样）：接手人没选或不能接抛 400（fields.ownerId），已取消的单 fields.status，刚被别人改过 409 */
  reassignAftersales: (number: string, input: ReassignInput): Promise<LedgerItem> =>
    call(
      `/api/aftersales/${encodeURIComponent(number)}/reassign`,
      ledgerItemSchema,
      jsonBody('POST', input),
    ),

  /** 取消售后单（S15 ②） */
  cancelAftersales: (number: string, input: CancelInput): Promise<LedgerItem> =>
    call(
      `/api/aftersales/${encodeURIComponent(number)}/cancel`,
      ledgerItemSchema,
      jsonBody('POST', input),
    ),

  // ---------------------------------------------------------------- P16 知识库（合并期待办 20）

  /** P16 总览：分类与有效期的计数、即将过期、分给我的待审核与缺口的数、店铺与负责人的选项 */
  knowledgeOverview: (mode?: FetchMode): Promise<KnowledgeOverview> =>
    call('/api/knowledge/overview', knowledgeOverviewSchema, modeInit(mode)),

  /** P16 条目表的一页（多选用逗号相连） */
  knowledgeEntries: (
    filter: KnowledgeEntriesFilter,
    mode?: FetchMode,
  ): Promise<KnowledgeEntries> => {
    const list = (values: readonly string[] | undefined) =>
      values && values.length > 0 ? values.join(',') : undefined;
    return call(
      `/api/knowledge/entries${queryString({
        layer: filter.layer,
        q: filter.q,
        stores: list(filter.stores),
        languages: list(filter.languages),
        channels: list(filter.channels),
        intents: list(filter.intents),
        states: list(filter.states),
        page: filter.page === undefined ? undefined : String(filter.page),
      })}`,
      knowledgeEntriesSchema,
      modeInit(mode),
    );
  },

  /** 一条条目（预览、全文与编辑） */
  knowledgeEntry: (id: string, mode?: FetchMode): Promise<KnowledgeEntry> =>
    call(`/api/knowledge/entries/${encodeURIComponent(id)}`, knowledgeEntrySchema, modeInit(mode)),

  /** 新建条目（K29 ②）：政策规则进待审核；填错 400（fields） */
  createKnowledgeEntry: (input: KnowledgeEntryInput): Promise<KnowledgeSaveResult> =>
    call('/api/knowledge/entries', knowledgeSaveResultSchema, jsonBody('POST', input)),

  /** 编辑条目：带打开时的版本，冲突 409（G7）；填错 400 */
  updateKnowledgeEntry: (id: string, input: KnowledgeEntryUpdate): Promise<KnowledgeSaveResult> =>
    call(
      `/api/knowledge/entries/${encodeURIComponent(id)}`,
      knowledgeSaveResultSchema,
      jsonBody('PUT', input),
    ),

  /** 续期：新的到期日 */
  renewKnowledgeEntry: (
    id: string,
    input: { readonly version: number; readonly validUntil: string },
  ): Promise<KnowledgeSaveResult> =>
    call(
      `/api/knowledge/entries/${encodeURIComponent(id)}/renew`,
      knowledgeSaveResultSchema,
      jsonBody('POST', input),
    ),

  /** 停用（不参与检索）或重新启用 */
  toggleKnowledgeEntry: (
    id: string,
    action: 'archive' | 'restore',
    version: number,
  ): Promise<KnowledgeSaveResult> =>
    call(
      `/api/knowledge/entries/${encodeURIComponent(id)}/${action}`,
      knowledgeSaveResultSchema,
      jsonBody('POST', { version }),
    ),

  /** K12 分给我的待审核 */
  knowledgeReviews: async (mode?: FetchMode): Promise<KnowledgeReview[]> =>
    (await call('/api/knowledge/reviews', knowledgeReviewsSchema, modeInit(mode))).reviews,

  /** 通过或改后通过（带抽屉里此刻的内容）；填错 400，期间有人改过 409 */
  approveKnowledgeReview: (
    id: string,
    input: KnowledgeEntryInput & {
      readonly version: number;
      readonly existingVersion: number | null;
    },
  ): Promise<KnowledgeSaveResult> =>
    call(
      `/api/knowledge/reviews/${encodeURIComponent(id)}/approve`,
      knowledgeSaveResultSchema,
      jsonBody('POST', input),
    ),

  /** 退回（原因必填） */
  returnKnowledgeReview: (
    id: string,
    input: { readonly version: number; readonly reason: string },
  ): Promise<KnowledgeSaveResult> =>
    call(
      `/api/knowledge/reviews/${encodeURIComponent(id)}/return`,
      knowledgeSaveResultSchema,
      jsonBody('POST', input),
    ),

  /** K13 知识缺口 */
  knowledgeGaps: (mode?: FetchMode): Promise<KnowledgeGaps> =>
    call('/api/knowledge/gaps', knowledgeGapsSchema, modeInit(mode)),

  /** 缺口簇关联已有条目（K29 ④）：关联后这一簇关闭 */
  linkGapCluster: (
    id: string,
    input: { readonly version: number; readonly entryIds: readonly string[] },
  ): Promise<void> =>
    call(
      `/api/knowledge/gaps/${encodeURIComponent(id)}/link`,
      z.object({ linked: z.literal(true) }),
      jsonBody('POST', input),
    ).then(() => undefined),

  /** 缺口簇「无需处理」（撤销窗口过后才提交，request_id 幂等）；keepalive 为离开页面时发出 */
  dismissGapCluster: (
    id: string,
    input: { readonly requestId: string; readonly memberId: string },
    options: { readonly keepalive?: boolean } = {},
  ): Promise<{ dismissed: boolean }> => {
    const path = `/api/knowledge/gaps/${encodeURIComponent(id)}/dismiss`;
    return options.keepalive
      ? callKeepalive(path, gapDismissResultSchema, input)
      : call(path, gapDismissResultSchema, jsonBody('POST', input));
  },

  /** K13「✦ AI 起草条目」「重新起草」：开始起草（正在起草 409） */
  draftGapCluster: (id: string): Promise<void> =>
    call(
      `/api/ai/knowledge/gaps/${encodeURIComponent(id)}/draft`,
      z.object({ drafting: z.literal(true) }),
      jsonBody('POST', {}),
    ).then(() => undefined),

  /** K11 素材库 */
  libraryAssets: async (mode?: FetchMode): Promise<LibraryAsset[]> =>
    (await call('/api/knowledge/assets', libraryAssetsSchema, modeInit(mode))).assets,

  /** K29 ⑥ 上传素材：填错 400（fields 按 title、steps） */
  createAsset: (input: AssetInput): Promise<{ id: string }> =>
    call('/api/knowledge/assets', z.object({ id: z.uuid() }), jsonBody('POST', input)),

  /** 编辑素材：版本对不上 409 */
  updateAsset: (id: string, input: AssetUpdate): Promise<{ id: string }> =>
    call(
      `/api/knowledge/assets/${encodeURIComponent(id)}`,
      z.object({ id: z.uuid() }),
      jsonBody('PUT', input),
    ),

  /** 上传一张步骤图（请求体是图片内容）：类型不对、超过 5 MB 抛 400 */
  uploadAssetImage: (file: File): Promise<AssetImageUpload> =>
    call(`/api/knowledge/asset-images${queryString({ name: file.name })}`, assetImageUploadSchema, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: file,
    }),

  /** P05「标记为 FAQ 候选」的 ✦ 问答起草：没生成出来 503 */
  faqDraft: (number: string, signal?: AbortSignal): Promise<FaqDraft> =>
    call(`/api/ai/tickets/${encodeURIComponent(number)}/faq-draft`, faqDraftSchema, {
      ...jsonBody('POST', {}),
      signal,
    }),

  /** 提交 FAQ 候选（request_id 幂等）：填错 400（fields 按 question、answer） */
  submitFaqCandidate: (number: string, input: FaqCandidateInput): Promise<FaqCandidateResult> =>
    call(
      `/api/ai/tickets/${encodeURIComponent(number)}/faq-candidates`,
      faqCandidateResultSchema,
      jsonBody('POST', input),
    ),
};

/** 素材步骤图的地址（P16 素材库） */
export function assetStepImageUrl(hash: string): string {
  return `/api/knowledge/asset-images/${encodeURIComponent(hash)}`;
}
