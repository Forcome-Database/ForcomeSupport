import { z } from 'zod';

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
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(CALL_RECORD_PAGE_MAX).optional(),
});
export type CallRecordQuery = z.infer<typeof callRecordQuerySchema>;

/** 一条外部调用记录：请求与响应只是摘要（凭证换成 ***，换令牌的响应体不记） */
export const callRecordSchema = z.object({
  id: z.uuid(),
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
