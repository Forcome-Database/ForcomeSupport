import {
  modelThinkingLabels,
  modelUseLabels,
  NO_FALLBACK_LABEL,
  type ModelThinking,
  type ModelUse,
} from '@forcome/contracts';

/*
 * P25 设置 · 模型与 K28 模型编辑抽屉的界面文案（PRD P25、K28；原型画板 SettingsModels、状态板 StatesAdminAI 的 K28，合并期待办 07）。
 * 文案逐字照原型，p25-copy.test.ts 直接读原型生成物核对。原型没画、实现时补的（主备都不可用时的横幅、抽屉的数值范围报错、
 * K28 二次确认的文字与 G7、G8 的套用）写在各自的注释里，待办 07 Comments 汇总给协调者过目。
 */

/** 页头（原型 p25()） */
export const PAGE_TITLE = '模型';
export const PAGE_DESCRIPTION =
  '按用途配置主备模型，业务代码不写模型名；经 NewAPI 网关调用，渠道切换由网关负责，模型切换在这里。';
/** 右上「查看调用记录」进 K26（不带预置筛选，PRD P25 v2.52 D-42 ⑧） */
export const CALL_RECORDS = '查看调用记录';

/** 用途的写法「摘要 summarize」 */
export const modelUseName = (use: ModelUse) => `${modelUseLabels[use]} ${use}`;

/**
 * 熔断横幅（原型 p25() 的 banner）：主模型熔断、已切到备用；说明里的「新的摘要」按用途的中文名写。
 * 备用不能用（没配、硬规则层没过或备用也熔断）时原型没画，按 P25 状态列「已熔断」与 P26「排队重试」的写法补
 */
export const BANNER = {
  fallbackTitle: (use: ModelUse, at: string, fallback: string) =>
    `${modelUseName(use)} 的主模型 ${at} 起熔断，已切到备用 ${fallback}`,
  fallbackDescription: (use: ModelUse, reason: string, probe: string) =>
    `${reason}；新的${modelUseLabels[use]}改由备用模型生成，${probe} 自动试探恢复主模型，其他用途不受影响。${BANNER_TAIL}`,
  openTitle: (use: ModelUse, at: string) =>
    `${modelUseName(use)} 的主模型 ${at} 起熔断，没有可用的备用，排队重试`,
  openDescription: (use: ModelUse, reason: string, probe: string) =>
    `${reason}；新的${modelUseLabels[use]}排队重试，${probe} 自动试探恢复主模型，其他用途不受影响。${BANNER_TAIL}`,
  failedRecords: '查看失败记录',
} as const;
const BANNER_TAIL = '熔断按「用途 × 模型」统计；渠道切换由 NewAPI 网关负责，模型切换在这里。';

/** 用途表（原型 p25_table()）：表头上方的小标题与右侧注、列名、单元格里的写法 */
export const TABLE = {
  label: '用途',
  count: (n: number) => `${n} 个`,
  note: '「编辑」打开右侧抽屉：主备模型、思考、输出上限、时限、提示词版本、模式版本（K28）',
  columns: {
    use: '用途',
    primary: '主模型',
    fallback: '备用模型',
    thinking: '思考',
    timeout: '时限',
    prompt: '提示词',
    status: '状态',
    calls: '近 24h 调用',
    failureRate: '失败率',
    cost: '成本',
  },
  edit: '编辑',
  breaker: '熔断',
  none: '—',
  noFallback: NO_FALLBACK_LABEL,
  /** draft、check 的思考下注 */
  uiFixedOff: '界面固定关',
  seconds: (n: number) => `${n}s`,
  percent: (rate: number) => `${(rate * 100).toFixed(1)}%`,
  cost: (usd: string) => `$${usd}`,
  /** 实际型号与配置名不一致（原型 drift_line()）：模型名下的黄色标与悬停说明 */
  actual: (model: string) => `实际 ${model}`,
  driftTip: (seen: string, actual: string, effect: string) =>
    `${seen} 起响应返回 ${actual}，与配置名不一致；${effect}`,
  driftEffect: {
    primaryIntent: '已暂停相关意图的自动发送并重跑回归',
    fallbackIntent: '已重跑备用的硬规则层',
    other: '不涉及意图，只记录并通知管理员',
  },
  /** triage、draft、check 的备用模型下（原型 backup_check_line()） */
  hardRulePassed: (date: string) => `硬规则层已过 · ${date}`,
  hardRuleFailed: '未过 · 已停用',
  hardRuleTip:
    '备用只需过硬规则层（每条样例连续 5 次通过）；改备用或备用的实际型号变了立即重跑，未过时备用停用，主模型熔断按主备都不可用处理（E-03）',
  /** 状态列（PRD P25「正常 / 已切到备用 · 时刻（备用留空时为「已熔断 · 时刻」）」） */
  status: {
    normal: '正常',
    fallback: (at: string) => `已切到备用 · ${at}`,
    open: (at: string) => `已熔断 · ${at}`,
  },
} as const;

/** 思考列与 K28 分段的写法（模型默认 · 关 · 开，v2.60） */
export const thinkingWords = (thinking: ModelThinking | null) =>
  thinking === null ? TABLE.none : modelThinkingLabels[thinking];

/** 表下三条说明（原型 p25() 的 notes） */
export const NOTES = {
  timeouts:
    '时限分两档：后台按单次调用（triage 30 秒、draft 与补查后重新起草 120 秒、模型检查 45 秒、改写 60 秒，整条链路软上限 5 分钟）；界面上坐席在等的（换一版 30 秒、让 AI 起草 45 秒、手写回复的模型项检查 15 秒）一律关思考、流式输出，超时提示坐席，不进重试。',
  failures:
    '后台调用失败：1 分钟后重试主模型，仍失败这一封改用备用；主模型熔断打开时直接用备用（对话类用途为 gemini-3.5-flash，备用出的草稿一律待审，调用记录记响应返回的实际型号）；主备都不可用时 5、15 分钟再试，仍不行或 SLA 剩余不足 2 小时标「AI 未处理」（E-03）。',
  intents:
    'triage、draft、check 与意图相关：改动后须重新通过回归样例，才能用于自动发送（R-SD-06），抽屉内写明。',
} as const;

/** 吸底保存栏（原型 save_bar(0, …)；有修改时写修改摘要，K6，同 P20） */
export const SAVE_BAR = {
  clean: '没有未保存的修改',
  note: '修改模型配置后在这里统一保存，并记入审计日志',
  dirty: (count: number) => `有 ${count} 项未保存修改`,
  discard: '放弃',
  save: '保存',
  noDiscard: '没有需要放弃的修改',
  noSave: '没有需要保存的修改',
  separator: '；',
} as const;

/** 保存的结果（K6，同 P20 的写法） */
export const SAVE_RESULT = {
  savedTitle: '设置已保存',
  savedDescription: (summary: string, who: string, at: string) =>
    `${summary}，已记入审计日志（${who} ${at}）。`,
  offlineTitle: '网络已断开，暂未保存',
  offlineDescription: '修改已保留在页面上。恢复连接后自动重试保存，无需手动操作。',
  waiting: '等待网络恢复…',
  retriedTitle: '已自动重试并保存',
  retriedDescription: (at: string, summary: string) =>
    `${at} 网络恢复后重试成功：${summary}，已记入审计日志。`,
  failedAction: '保存',
  failedDescription: '修改已保留在页面上。',
} as const;

/** 摘要里一项修改（同 P20 与 P27「字段：前 → 后」）：「草稿 draft 思考（后台）：关 → 开」；字段名同审计 */
export const CHANGE_LINE = (use: ModelUse, field: string, before: string, after: string) =>
  `${modelUseName(use)} ${field}：${before} → ${after}`;

/** 修改摘要里的字段名（同 P27 模型配置记录的字段名，contracts 的 audit-describe） */
export const FIELD_NAMES = {
  primaryModel: '主模型',
  fallbackModel: '备用模型',
  thinking: '思考（后台）',
  maxOutputTokens: '输出上限',
  timeoutSeconds: '时限（秒）',
  promptVersion: '提示词版本',
  schemaVersion: '模式版本',
} as const;

/** 有用途刚被别人改过（G7，照 P20 的写法；不知道是谁改的） */
export const CONFLICT = {
  title: (names: readonly string[]) =>
    `${names[0]}${names.length > 1 ? `等 ${names.length} 个用途` : ''}刚被他人修改`,
  description: '你的修改还没保存，已保留在表格中；可先查看最新内容再改，或用你的内容覆盖。',
  who: '他人',
} as const;

/** 有未保存的修改时离开（G8，照 P20 的写法） */
export const LEAVE = {
  page: (count: number) => `「模型」有 ${count} 项未保存的修改。放弃后恢复为上次保存的值。`,
  drawer: (use: ModelUse) => `「编辑用途 · ${modelUseName(use)}」改的内容还没确定，放弃后不保留。`,
} as const;

/** K28 模型编辑抽屉（StatesAdminAI 的 K28） */
export const DRAWER = {
  title: (use: ModelUse) => `编辑用途 · ${modelUseName(use)}`,
  description: '确定后进入页面底部的保存栏，统一保存并记入审计日志。',
  labels: {
    primary: '主模型',
    fallback: '备用模型',
    thinking: '思考（后台）',
    maxOutputTokens: '输出上限',
    timeout: '时限（后台单次调用）',
    prompt: '提示词版本',
    schema: '模式版本',
  },
  fallbackHint:
    '主模型这一封再试仍失败、或熔断打开时改用备用，备用出的草稿一律待审；可留空（写「未配置」）',
  /** judge 不设备用（ADR 0012 第三批修订）：原型没画，下拉置灰、写服务端校验的同一句 */
  noFallbackHint: '评测不设备用',
  thinkingHint:
    '模型默认：不传思考参数，按模型自身的默认。默认值待回归比较后定；坐席在界面上触发的（换一版、让 AI 起草）固定关思考，不受此处影响',
  tokens: 'tokens',
  maxOutputTokensHint: (floor: number) => `开思考时不低于 ${floor.toLocaleString('en-US')}`,
  seconds: '秒',
  timeoutHint: '整条链路软上限 5 分钟；界面一档（换一版 30 秒、让 AI 起草 45 秒）只读',
  promptHint: '历史版本可回退，每次切换记审计',
  /** 下拉里「未配置」的选项与没有登记版本时的占位 */
  noFallback: NO_FALLBACK_LABEL,
  noVersion: '未登记',
  /** triage、draft、check 的 R-SD-06 提示 */
  intentNote: (use: ModelUse) =>
    `${use} 与意图相关：改主模型、提示词或模式版本后，已放开的意图自动发送暂停，各意图回归样例重新连续 5 次全部通过才恢复（R-SD-06，K27 ⑥）。`,
  cancel: '取消',
  confirm: '确定',
} as const;

/** 抽屉里填错（原型没画数值范围；同 P25 校验与服务端的报错） */
export const DRAWER_ERRORS = {
  sameAsPrimary: '备用模型不能与主模型相同',
  floor: (floor: number) => `开思考时输出上限不低于 ${floor.toLocaleString('en-US')}`,
  tokens: (min: number, max: number) =>
    `输出上限为 ${min.toLocaleString('en-US')}–${max.toLocaleString('en-US')} 的整数`,
  timeout: (min: number, max: number) => `时限为 ${min}–${max} 的整数秒`,
} as const;

/**
 * 保存时会暂停已放开的意图与已升档的格（K28 二次确认；协调者 2026-12-05 定：只在「暂停对象」接口返回非空时弹，写法照 K21 ③ 发布的二次确认）。
 * 第 47、51 张接上「暂停对象」之前接口为空，不弹；K21 ③ 的「发布……？」换成「保存模型配置？」，两条警示横幅照 K21 ③ 的两种情形
 */
export const PAUSE_CONFIRM = {
  title: '保存模型配置？',
  description: '保存记入审计日志，可在审计日志里查看前后值。',
  intentsTitle: '保存后自动发送暂停，回归连过 5 次后恢复',
  intentsDescription: (labels: readonly string[]) =>
    `涉及的意图：${labels.join('、')}；暂停期间合格来信只出待审草稿；恢复后回到「全量」。`,
  cellsTitle: '已升为一步确认的格同样暂按主管审批，回归连过 5 次后恢复',
  cellsDescription: (labels: readonly string[]) =>
    `已升档的格：${labels.join('、')}；暂停期间待执行中的单转主管审批。`,
  cancel: '取消',
  confirm: '保存',
} as const;

/** 只给读屏器的说明 */
export const A11Y = {
  saveBar: '保存修改',
  edit: (use: ModelUse) => `编辑${modelUseName(use)}`,
  usesRegion: '用途',
} as const;
