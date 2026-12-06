import { z } from 'zod';
import { modelUses, modelUseSchema, type ModelUse } from './models';

/**
 * 外部客户端的实现选择（ADR 0009 修订）：真实接口或 Fake（界面上写「模拟数据」，P18 K20）。
 * 店铺级客户端（Gmail、订单）按店铺配置选择，全局客户端（钉钉、汇率）按环境变量选择；生产环境不允许 Fake。
 */
export const adapterModes = ['real', 'fake'] as const;
export const adapterModeSchema = z.enum(adapterModes);
export type AdapterMode = z.infer<typeof adapterModeSchema>;
/** 数据来源的叫法（P18 店铺抽屉「数据来源」、P27 店铺记录的前后值） */
export const adapterModeLabels: Record<AdapterMode, string> = {
  real: '真实接口',
  fake: '模拟数据',
};

/**
 * 记连接状态（integration.connection_health）的平台（规格 3.2，合并期第 7 片）：只有积加与 17TRACK；亚马逊、Shopify 沿用第一期
 * 订单同步的健康，邮箱用同步记录
 */
export const connectionPlatforms = ['jijia', 'track17'] as const;
export type ConnectionPlatform = (typeof connectionPlatforms)[number];

// ---------------------------------------------------------------- 外部调用记录（P26 · K26 的数据，合并期第 7 片）

/** 一次外部调用的结果：成功、接口返回错误、超时、网络错误、写操作守卫拦下（没有发出） */
export const callOutcomes = ['ok', 'failed', 'timeout', 'network', 'blocked'] as const;
export const callOutcomeSchema = z.enum(callOutcomes);
export type CallOutcome = z.infer<typeof callOutcomeSchema>;

/** K26 的时间筛选默认近 24 小时 */
export const CALL_RECORD_DEFAULT_WINDOW_MS = 24 * 60 * 60_000;
/** 一页最多几条 */
export const CALL_RECORD_PAGE_MAX = 200;

/**
 * K26 的筛选（GET /api/system/call-records 的查询参数）：渠道按外部系统多选（逗号分隔，如 sp_api,amazon_sqs）、店铺、
 * 时间（默认近 24 小时）、只看失败；按时间倒序翻页（cursor 为上一页给的 nextCursor）。店铺邮箱（规格 K26「店铺邮箱另带该邮箱」，第 09 张）：
 * Gmail、IMAP、SMTP 的调用记录带邮箱地址，mailbox 按它筛（不分大小写）
 */
export const callRecordQuerySchema = z.object({
  systems: z
    .string()
    .regex(/^[a-z][a-z0-9_]*(,[a-z][a-z0-9_]*)*$/, '外部系统名用小写、逗号分隔')
    .optional(),
  storeId: z.uuid().optional(),
  mailbox: z.string().trim().min(1).optional(),
  since: z.iso.datetime({ offset: true }).optional(),
  until: z.iso.datetime({ offset: true }).optional(),
  failedOnly: z.enum(['true', 'false']).optional(),
  /**
   * 模型调用按用途筛（逗号分隔，如 summarize,translate；合并期第 6 片，PRD P25「查看调用记录」）：给了就只列这些用途的模型调用，
   * 不列外部调用
   */
  uses: z
    .string()
    .refine(
      (text) => text.split(',').every((use) => (modelUses as readonly string[]).includes(use)),
      '用途写英文代码、逗号分隔',
    )
    .optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(CALL_RECORD_PAGE_MAX).optional(),
});
export type CallRecordQuery = z.infer<typeof callRecordQuerySchema>;

/** K26 外部调用记录抽屉所在的页面（P26 设置 · 系统状态，PRD P26「查看调用记录」） */
export const CALL_RECORDS_PAGE_PATH = '/settings/health';

/**
 * 进 K26 时预置的筛选（同 callRecordQuerySchema 的查询参数；没给时间为默认的近 24 小时）。P25「查看失败记录」带用途与只看失败，
 * P18 异常卡带渠道（第 60 张），P26 外部调用卡的「查看调用记录」不带
 */
export interface CallRecordFilters {
  readonly systems?: readonly string[];
  readonly storeId?: string;
  /** 店铺邮箱（P18 邮箱的异常卡带上，第 09 张）：调用记录里存小写，按它筛不分大小写 */
  readonly mailbox?: string;
  readonly uses?: readonly ModelUse[];
  readonly since?: string;
  readonly until?: string;
  readonly failedOnly?: boolean;
}

/**
 * P26 地址栏里打开 K26 的参数（TanStack Router 的 search 写法）：calls 为 1 表示打开抽屉，其余与 callRecordQuerySchema 的查询参数同名
 * （多选用逗号接起来）。数字与布尔按原样给，路由序列化后与 callRecordsHref 的查询串一致
 */
export interface CallRecordsSearch {
  readonly calls: 1;
  readonly systems?: string;
  readonly storeId?: string;
  readonly mailbox?: string;
  readonly uses?: string;
  readonly since?: string;
  readonly until?: string;
  readonly failedOnly?: true;
}

const SYSTEMS_PATTERN = /^[a-z][a-z0-9_]*$/;

/** 打开 K26 的地址参数（页面内链接用：<Link to={CALL_RECORDS_PAGE_PATH} search={callRecordsSearch(…)}>） */
export function callRecordsSearch(filters: CallRecordFilters = {}): CallRecordsSearch {
  return {
    calls: 1,
    ...(filters.systems?.length ? { systems: filters.systems.join(',') } : {}),
    ...(filters.storeId ? { storeId: filters.storeId } : {}),
    ...(filters.mailbox ? { mailbox: filters.mailbox } : {}),
    ...(filters.uses?.length ? { uses: filters.uses.join(',') } : {}),
    ...(filters.since ? { since: filters.since } : {}),
    ...(filters.until ? { until: filters.until } : {}),
    ...(filters.failedOnly ? { failedOnly: true as const } : {}),
  };
}

/**
 * K26 的地址：只由它生成（P18 异常卡、P26 外部调用卡、P25「查看调用记录」「查看失败记录」都进这里，协调者 2026-12-05 定），
 * 如 /settings/health?calls=1&uses=summarize&failedOnly=true
 */
export function callRecordsHref(filters: CallRecordFilters = {}): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(callRecordsSearch(filters))) {
    params.set(key, String(value));
  }
  return `${CALL_RECORDS_PAGE_PATH}?${params.toString()}`;
}

function text(value: unknown): string | undefined {
  if (typeof value === 'string') return value || undefined;
  return undefined;
}

/**
 * 从 P26 的地址参数解析回 K26 的筛选（callRecordsHref 的反方向）：没有 calls=1 为 null（不打开抽屉）。接受 URLSearchParams，
 * 或路由解析过的对象（数字、布尔）；写错的参数丢掉，不影响其余的
 */
export function callRecordFiltersOf(
  search: URLSearchParams | Readonly<Partial<Record<keyof CallRecordsSearch, unknown>>>,
): CallRecordFilters | null {
  const get = (key: keyof CallRecordsSearch): unknown =>
    search instanceof URLSearchParams ? (search.get(key) ?? undefined) : search[key];
  const calls = get('calls');
  if (calls !== 1 && calls !== '1') return null;
  const systems = text(get('systems'))
    ?.split(',')
    .filter((s) => SYSTEMS_PATTERN.test(s));
  const uses = text(get('uses'))
    ?.split(',')
    .filter((u): u is ModelUse => (modelUses as readonly string[]).includes(u));
  const storeId = z.uuid().safeParse(get('storeId'));
  const mailbox = text(get('mailbox'))?.trim();
  const datetime = z.iso.datetime({ offset: true });
  const since = datetime.safeParse(get('since'));
  const until = datetime.safeParse(get('until'));
  const failedOnly = get('failedOnly');
  return {
    ...(systems?.length ? { systems } : {}),
    ...(storeId.success ? { storeId: storeId.data } : {}),
    ...(mailbox ? { mailbox } : {}),
    ...(uses?.length ? { uses } : {}),
    ...(since.success ? { since: since.data } : {}),
    ...(until.success ? { until: until.data } : {}),
    ...(failedOnly === true || failedOnly === 'true' ? { failedOnly: true } : {}),
  };
}

/** K26 的筛选换成 GET /api/system/call-records 的查询参数（翻页另加 cursor） */
export function callRecordQueryOf(filters: CallRecordFilters): CallRecordQuery {
  return {
    ...(filters.systems?.length ? { systems: filters.systems.join(',') } : {}),
    ...(filters.storeId ? { storeId: filters.storeId } : {}),
    ...(filters.mailbox ? { mailbox: filters.mailbox } : {}),
    ...(filters.uses?.length ? { uses: filters.uses.join(',') } : {}),
    ...(filters.since ? { since: filters.since } : {}),
    ...(filters.until ? { until: filters.until } : {}),
    ...(filters.failedOnly ? { failedOnly: 'true' as const } : {}),
  };
}

/** 调用记录的种类：外部调用（integration.call_record）、模型调用（integration.model_call，系统写 newapi） */
export const callRecordKinds = ['external', 'model'] as const;
export type CallRecordKind = (typeof callRecordKinds)[number];

/** 模型调用记录在 K26 里的系统名（NewAPI 网关） */
export const MODEL_CALL_SYSTEM = 'newapi';

/**
 * 一条调用记录：请求与响应只是摘要（凭证换成 ***，换令牌的响应体不记）。模型调用（kind = model）并在同一列表里
 * （合并期第 6 片，协调者 2026-12-05 定）：另带用途、请求的模型与响应返回的实际型号；提示词与响应全文在 30 天的正文表里
 */
export const callRecordSchema = z.object({
  id: z.uuid(),
  kind: z.enum(callRecordKinds),
  system: z.string(),
  operation: z.string(),
  storeId: z.uuid().nullable(),
  startedAt: z.iso.datetime(),
  durationMs: z.number().int().nonnegative(),
  outcome: callOutcomeSchema,
  status: z.number().int().nullable(),
  request: z.string(),
  response: z.string().nullable(),
  /** 店铺邮箱的调用（Gmail、IMAP、SMTP）：哪个邮箱（小写）；别的为空（第 09 张） */
  mailbox: z.string().nullable(),
  /** 统一动作里发的调用：意图记录的幂等键、工单、审批项 */
  idempotencyKey: z.string().nullable(),
  ticketId: z.uuid().nullable(),
  approvalItemId: z.uuid().nullable(),
  /** 模型调用：用途、请求的模型、响应返回的实际型号（没有响应时为空）；外部调用都为空 */
  use: modelUseSchema.nullable(),
  requestedModel: z.string().nullable(),
  actualModel: z.string().nullable(),
});
export type CallRecord = z.infer<typeof callRecordSchema>;

/** K26 的一页：按时间倒序；total、failed 是整个筛选范围的条数（「近 24 小时 · 失败 6 条」） */
export const callRecordListSchema = z.object({
  items: z.array(callRecordSchema),
  total: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  nextCursor: z.string().nullable(),
});
export type CallRecordList = z.infer<typeof callRecordListSchema>;
