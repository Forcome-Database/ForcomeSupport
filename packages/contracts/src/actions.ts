import { z } from 'zod';

/*
 * 统一动作（PRD 11.3、规格 3.2 / 6.2，待办 23）：AI 与坐席只调用这 10 个动作，按工单所属店铺的平台落到对应接口（P22 动作映射）。
 * 映射表与各接口的写法见 docs/统一动作映射.md 与 ADR 0009「修订（第 17 片落地）」。
 */

export const unifiedActions = [
  'order_lookup',
  'tracking_lookup',
  'inventory_lookup',
  'reply_customer',
  'create_outbound',
  'order_note',
  'refund',
  'change_address',
  'cancel',
  'trace_request',
] as const;
export const unifiedActionSchema = z.enum(unifiedActions);
export type UnifiedAction = z.infer<typeof unifiedActionSchema>;

/** 统一动作的叫法（P22 第一列、审批项、执行日志） */
export const unifiedActionLabels: Record<UnifiedAction, string> = {
  order_lookup: '查订单',
  tracking_lookup: '查物流',
  inventory_lookup: '查库存',
  reply_customer: '回复客户',
  create_outbound: '创建售后出库单',
  order_note: '订单备注',
  refund: '退款',
  change_address: '改地址',
  cancel: '取消',
  trace_request: '查件',
};

/** 风险等级（P22「风险等级」，ADR 0009 第三批修订）：只读、低风险、按发送方式、高风险；只能全局配置 */
export const actionRiskLevels = ['read_only', 'low', 'by_send_mode', 'high'] as const;
export const actionRiskLevelSchema = z.enum(actionRiskLevels);
export type ActionRiskLevel = z.infer<typeof actionRiskLevelSchema>;
export const actionRiskLevelLabels: Record<ActionRiskLevel, string> = {
  read_only: '只读',
  low: '低风险',
  by_send_mode: '按发送方式',
  high: '高风险',
};

/** 各统一动作的风险等级（P22 第二列；全局，不按店铺改） */
export const ACTION_RISK_LEVELS: Record<UnifiedAction, ActionRiskLevel> = {
  order_lookup: 'read_only',
  tracking_lookup: 'read_only',
  inventory_lookup: 'read_only',
  reply_customer: 'by_send_mode',
  create_outbound: 'high',
  order_note: 'low',
  refund: 'high',
  change_address: 'high',
  cancel: 'high',
  trace_request: 'low',
};

/** 映射按店铺平台分两类（P22「两类店铺」） */
export const actionPlatforms = ['amazon', 'shopify'] as const;
export const actionPlatformSchema = z.enum(actionPlatforms);
export type ActionPlatform = z.infer<typeof actionPlatformSchema>;
export const actionPlatformLabels: Record<ActionPlatform, string> = {
  amazon: '亚马逊店铺',
  shopify: 'Shopify 店铺',
};

/**
 * 一格的执行方式（P22 的适配器）：接口（SP-API、Shopify Admin API、积加、17TRACK、店铺邮箱、系统内备注）、人工操作清单、平台不支持。
 * 审批项的执行方式（11.1 五种）取接口与人工操作清单的部分；店铺邮箱、系统内备注只用于不经审批的动作
 */
export const actionExecutors = [
  'sp_api',
  'shopify_admin',
  'jijia',
  'track17',
  'mailbox',
  'system',
  'manual_task',
  'unsupported',
] as const;
export const actionExecutorSchema = z.enum(actionExecutors);
export type ActionExecutor = z.infer<typeof actionExecutorSchema>;

/** 可以改成人工操作清单、或从人工操作清单改回来的格：只有经审批执行的写动作在接口上的格 */
export const MAPPABLE_EXECUTORS: readonly ActionExecutor[] = ['sp_api', 'shopify_admin', 'jijia'];

interface ActionRowDefault {
  readonly amazon: ActionExecutor;
  readonly shopify: ActionExecutor;
  /** 「执行方式」列 */
  readonly execution: string;
}

const APPROVED = '主管审批或一步确认（按 P19「动作分级」），通过后执行';
const QUERY = '直接查询，不需审批';

/** P22 的默认映射与「执行方式」列（原型 SettingsActions；上线前没改过的格取它） */
export const ACTION_MAPPING_DEFAULTS: Record<UnifiedAction, ActionRowDefault> = {
  order_lookup: { amazon: 'sp_api', shopify: 'shopify_admin', execution: QUERY },
  tracking_lookup: { amazon: 'track17', shopify: 'track17', execution: QUERY },
  inventory_lookup: { amazon: 'jijia', shopify: 'jijia', execution: QUERY },
  reply_customer: {
    amazon: 'mailbox',
    shopify: 'mailbox',
    execution: '自动发送或待审草稿（见处理规则）',
  },
  create_outbound: { amazon: 'jijia', shopify: 'jijia', execution: APPROVED },
  order_note: { amazon: 'system', shopify: 'shopify_admin', execution: '直接执行，记入工单日志' },
  refund: { amazon: 'sp_api', shopify: 'shopify_admin', execution: APPROVED },
  change_address: { amazon: 'unsupported', shopify: 'shopify_admin', execution: APPROVED },
  cancel: { amazon: 'sp_api', shopify: 'shopify_admin', execution: APPROVED },
  trace_request: {
    amazon: 'manual_task',
    shopify: 'manual_task',
    execution: '回复发出时生成人工操作清单，指派给发送人',
  },
};

/** 「平台不支持」悬停的原因（P22） */
export const ACTION_UNSUPPORTED_REASON = '亚马逊不允许卖家改地址：草稿引导买家取消后重新下单';

/** 一格的显示名（原型 SettingsActions 逐字） */
export function actionExecutorLabel(
  action: UnifiedAction,
  platform: ActionPlatform,
  executor: ActionExecutor,
): string {
  switch (executor) {
    case 'sp_api':
      return action === 'order_lookup' ? 'SP-API（订单镜像）' : 'SP-API';
    case 'shopify_admin':
      return action === 'order_lookup' ? 'Admin API（订单镜像）' : 'Admin API';
    case 'jijia':
      return '积加（易仓）';
    case 'track17':
      return '17TRACK';
    case 'mailbox':
      return platform === 'amazon' ? '店铺邮箱 · 中转' : '店铺邮箱';
    case 'system':
      return '系统内备注';
    case 'manual_task':
      return ACTION_MAPPING_DEFAULTS[action][platform] === 'manual_task'
        ? '人工操作清单（暂无接口）'
        : '人工操作清单';
    case 'unsupported':
      return '平台不支持';
  }
}

/** 这一格能不能改（改成人工操作清单或改回接口）：默认是经审批执行的写动作接口的格 */
export function actionCellEditable(action: UnifiedAction, platform: ActionPlatform): boolean {
  return (
    ACTION_RISK_LEVELS[action] !== 'read_only' &&
    MAPPABLE_EXECUTORS.includes(ACTION_MAPPING_DEFAULTS[action][platform])
  );
}

/** 接口所属渠道的连接状态（P22 适配器旁「连接异常」，K7 小样）；不记连接状态的为 null */
export const actionConnectionSchema = z.enum(['ok', 'delayed', 'abnormal']).nullable();

export const actionMappingCellSchema = z.object({
  executor: actionExecutorSchema,
  label: z.string(),
  editable: z.boolean(),
  /** 下拉可选的执行方式：只列已连接的渠道，另有人工操作清单 */
  options: z.array(z.object({ executor: actionExecutorSchema, label: z.string() })),
  connection: actionConnectionSchema,
  /** 平台不支持的原因（悬停） */
  unsupportedReason: z.string().nullable(),
  /** 乐观并发：这一格保存过几次（没存过为 0） */
  version: z.number().int().nonnegative(),
});
export type ActionMappingCell = z.infer<typeof actionMappingCellSchema>;

export const actionMappingRowSchema = z.object({
  action: unifiedActionSchema,
  label: z.string(),
  riskLevel: actionRiskLevelSchema,
  amazon: actionMappingCellSchema,
  shopify: actionMappingCellSchema,
  execution: z.string(),
});
export type ActionMappingRow = z.infer<typeof actionMappingRowSchema>;

/** GET /api/settings/action-mapping */
export const actionMappingSchema = z.object({ rows: z.array(actionMappingRowSchema) });
export type ActionMapping = z.infer<typeof actionMappingSchema>;

/** PUT /api/settings/action-mapping：底部统一保存，改过的格一并提交；任何一格的版本对不上整批 409 */
export const actionMappingUpdateSchema = z.object({
  changes: z
    .array(
      z.object({
        action: unifiedActionSchema,
        platform: actionPlatformSchema,
        executor: actionExecutorSchema,
        version: z.number().int().nonnegative(),
      }),
    )
    .min(1),
});
export type ActionMappingUpdate = z.infer<typeof actionMappingUpdateSchema>;

// ---------------------------------------------------------------- 人工操作清单（PRD 6.4，规格 3.9、2 节枚举）

/** 状态：待操作、已回填、不需要了、差异待确认 */
export const manualTaskStatuses = ['open', 'filled', 'not_needed', 'discrepancy'] as const;
export const manualTaskStatusSchema = z.enum(manualTaskStatuses);
export type ManualTaskStatus = z.infer<typeof manualTaskStatusSchema>;
export const manualTaskStatusLabels: Record<ManualTaskStatus, string> = {
  open: '待操作',
  filled: '已回填',
  not_needed: '不需要了',
  discrepancy: '差异待确认',
};

/** 类型：接口重试用尽转交、暂无接口、查件、结果不明待核对（「核对后确认」） */
export const manualTaskKinds = ['fallback', 'unmapped', 'tracking', 'reconcile'] as const;
export const manualTaskKindSchema = z.enum(manualTaskKinds);
export type ManualTaskKind = z.infer<typeof manualTaskKindSchema>;

/** 时限（6.4、R-CL-02）：查件 1 个工作日，其余 4 个工作小时 */
export const MANUAL_TASK_DEADLINES: Record<
  ManualTaskKind,
  { readonly workingHours: number } | { readonly workingDays: number }
> = {
  fallback: { workingHours: 4 },
  unmapped: { workingHours: 4 },
  tracking: { workingDays: 1 },
  reconcile: { workingHours: 4 },
};

/** 时限的写法（A6「4 个工作小时」） */
export function manualTaskDeadlineWords(kind: ManualTaskKind): string {
  const deadline = MANUAL_TASK_DEADLINES[kind];
  return 'workingHours' in deadline
    ? `${deadline.workingHours} 个工作小时`
    : `${deadline.workingDays} 个工作日`;
}

/** P15「人工操作清单」页签的一张清单 */
export const manualTaskItemSchema = z.object({
  id: z.uuid(),
  kind: manualTaskKindSchema,
  status: manualTaskStatusSchema,
  action: unifiedActionSchema,
  /** 卡头：动作与金额（「亚马逊退款 MX$889.00」） */
  title: z.string(),
  /** 来源审批单号（AP-…）；查件为发信所在的工单号 */
  sourceNo: z.string().nullable(),
  customer: z.string().nullable(),
  storeId: z.uuid(),
  storeName: z.string(),
  platform: actionPlatformSchema,
  site: z.string().nullable(),
  orderId: z.string().nullable(),
  /** 操作步骤（左侧勾选） */
  steps: z.array(z.string()),
  createdAt: z.iso.datetime(),
  dueAt: z.iso.datetime(),
  /**
   * 时限的显示（R-CL-02，@forcome/calendar 的 formatWorkingDeadline 在取列表时按当前时刻算好）：芯片「剩 4 个工作小时」或
   * 「已超时 1 个工作小时」，说明行「4 个工作小时 · 10:45 生成 · 14:45 截止」
   */
  timing: z.object({
    remaining: z.string(),
    overdue: z.boolean(),
    /** 芯片的着色（同审批单卡）：剩余超过 1 个工作小时 normal 灰，不超过 warning 黄，已超时 danger 红；页面不自己判 */
    tone: z.enum(['normal', 'warning', 'danger']),
    /** 「4 个工作小时」「1 个工作日」 */
    limit: z.string(),
    /** 「10:45」；不是今天的写「09-11 周五 16:00」 */
    created: z.string(),
    /** 「14:45 截止」「09-14 周一 11:00 截止」 */
    deadline: z.string(),
  }),
  assigneeId: z.uuid(),
  assigneeName: z.string(),
  /** 「核对后确认」（只有退款、创建售后出库单会生成，E-35）：动作与金额、提交时刻、对账时刻、对账线索 */
  reconcile: z
    .object({
      /** 四格里的「动作」（「Shopify 部分退款」） */
      actionLabel: z.string(),
      /** 四格里的「金额」（「$64.00」）；不涉及金额的为 null */
      amount: z.string().nullable(),
      submittedAt: z.iso.datetime(),
      checkedAt: z.iso.datetime().nullable(),
      clues: z.array(z.string()),
      /** 横幅正文：经哪个接口提交、为什么系统确认不了 */
      detail: z.string(),
    })
    .nullable(),
});
export type ManualTaskItem = z.infer<typeof manualTaskItemSchema>;

/** GET /api/approvals/manual-tasks：指派给我的、还没结束的（待操作、差异待确认）按截止时刻先后 */
export const manualTaskListSchema = z.object({ items: z.array(manualTaskItemSchema) });
export type ManualTaskList = z.infer<typeof manualTaskListSchema>;

/**
 * P15 页签上的数（GET /api/approvals/tabs）：待我审批（第 24 张接上，之前为 0）、人工操作清单（指派给我、待操作的）。
 * 「我发起的」「已处理」不带数
 */
export const approvalTabCountsSchema = z.object({
  awaitingMe: z.number().int().nonnegative(),
  manualTasks: z.number().int().nonnegative(),
});
export type ApprovalTabCounts = z.infer<typeof approvalTabCountsSchema>;
