import {
  ALL_STORES_LABEL,
  instructionExampleKindLabels,
  instructionSectionLabels,
  intentLabels,
  type InstructionExampleKind,
  type InstructionSection,
  type InstructionVersionSource,
  type Intent,
} from '@forcome/contracts';

/*
 * P19「处理说明」页签的界面文案（原型 StatesAdmin K21 与补充小样 ③，PRD P19「页签「处理说明」」；合并期待办 43）。
 * 原型画了的逐字照原型；原型没画、代理补的（段落的编辑框、正反例的「从工单添加」弹窗与删除、历史版本与对比弹窗、回滚的二次确认、
 * 建议处置后的一行、没有发布版本与没有草稿时的写法、各浮层）照设计规范与已做好页面的写法拼，登记在待办 43 的 Comments。
 * 回归样例卡（K21 右栏「回归样例」与 ④ 待标注）由第 44 张接上；发布确认弹窗的警示框（发布后自动发送暂停、已升档的格转审批）
 * 由第 45、47、51 张经发布的影响接口给，接上之前不出。
 */

/** 「月-日」：发布版本的日期（「发布版本 v4 · 09-08 周敏」） */
type MonthDay = string;

export const INTENT_LIST = {
  title: '意图',
  count: (n: number) => `${n} 个`,
  published: (no: number) => `发布 v${no}`,
  /** 代理补：全局还没发布过（用代码里的初稿） */
  unpublished: '未发布 · 初稿',
  draft: (no: number) => `草稿 v${no} 未发布`,
  /** 读屏 */
  label: '意图',
} as const;

export const HEADER = {
  published: (no: number, day: MonthDay, who: string | null) =>
    `发布版本 v${no} · ${day}${who ? ` ${who}` : ''}`,
  /** 代理补：全局还没发布过 */
  initial: '未发布 · 代码初稿',
  /** 代理补：店铺还没有发布过覆盖 */
  noStoreVersion: '本店铺未覆盖',
  draft: (no: number) => `草稿 v${no}（未发布）`,
  editing: (no: number) => `正在编辑草稿 v${no} · 每段可按店铺覆盖，覆盖的段落标「店铺覆盖」`,
  /** 代理补：没有草稿时（改任一段就建草稿） */
  idle: (next: number) =>
    `改动先存为草稿 v${next}，发布后生效 · 每段可按店铺覆盖，覆盖的段落标「店铺覆盖」`,
  store: '店铺',
  allStores: ALL_STORES_LABEL,
  history: '历史版本与对比',
  publish: (no: number) => `发布 v${no}`,
  /** 代理补：发布按钮置灰的原因（发布门没过的原因由服务端给） */
  noDraft: '没有未发布的草稿，改任一段后才能发布',
  checking: '正在核对回归结果…',
} as const;

export const SECTION = {
  label: (section: InstructionSection) => instructionSectionLabels[section],
  edit: (section: InstructionSection) => `编辑「${instructionSectionLabels[section]}」`,
  overrideChip: (store: string) => `${store} 覆盖`,
  /** 代理补 */
  empty: '未填写',
  globalOnly: '只能全局配置：在「全部店铺」下修改，各店铺一样',
  save: '存入草稿',
  cancel: '取消',
  /** 店铺覆盖的编辑框（协调者 2026-12-11 ③：新建时为空，上方灰字是全局那段作参照） */
  globalReference: '全局正文（参照）',
  overridePlaceholder:
    '写本店铺的口径，与上文冲突时以此为准；整段不同可写「本店铺不适用上文的…，改为…」',
  overrideHint: '留空保存即取消本店铺对这一段的覆盖',
  counter: (n: number, max: number) => `${n} / ${max}`,
  required: '「适用与不适用」不能为空',
  tooLong: (max: number) => `不能超过 ${max} 字`,
} as const;

export const EXAMPLES = {
  title: '正反例',
  add: '从工单添加',
  kind: (kind: InstructionExampleKind) => instructionExampleKindLabels[kind],
  quote: (text: string) => `「${text}」`,
  verdict: (verdict: string) => `→ ${verdict}`,
  note: '正反例随处理说明一起发布，并作为该意图回归样例的一部分。',
  /** 代理补 */
  remove: (kind: InstructionExampleKind) => `删除这条${instructionExampleKindLabels[kind]}`,
  empty: '还没有正反例',
  full: '正例与反例各最多 2 条：先删掉一条再添加',
} as const;

/** 「从工单添加」弹窗（代理补，原型只画了入口） */
export const ADD_EXAMPLE = {
  title: '从工单添加正反例',
  ticket: '工单号',
  ticketPlaceholder: 'T-20260911-0001',
  load: '读取来信',
  loadFailed: '没有找到这张工单，或工单不在你的店铺范围内',
  noLetter: '这张工单还没有客户来信',
  text: '来信原文',
  textHint: '取最近一封客户来信；可删到只剩判断意图的那几句',
  kind: '类型',
  intent: '判到的意图',
  intentHint: (intent: string) => `正例判到本意图「${intent}」；反例判到别的意图`,
  note: '说明（选填）',
  notePlaceholder: '例：轨迹停滞',
  cancel: '取消',
  confirm: '加入草稿',
} as const;

export const SUGGESTIONS = {
  badge: '本周修改建议',
  adoptInto: (no: number) => `采纳写进草稿 v${no}，发布后生效`,
  meta: (generated: string, basis: string) => `${generated} 生成 · 依据 ${basis}`,
  item: (section: InstructionSection) => `改「${instructionSectionLabels[section]}」`,
  tickets: (text: string) => `依据 ${text}`,
  ignore: '忽略',
  adopt: '采纳',
  /** 代理补：处置后的一行 */
  adopted: (who: string | null) => `已采纳，写进草稿${who ? ` · ${who}` : ''}`,
  ignored: (who: string | null) => `已忽略${who ? ` · ${who}` : ''}`,
  empty: '这一周没有要改的地方',
  /**
   * 代理补（协调者 2026-12-12 定）：建议只改全局处理说明，店铺范围下这张卡只读、不出采纳与忽略，卡头这一句代替「采纳写进草稿 vN」，
   * 「全部店铺」是切换范围的文字链接
   */
  globalOnly: { before: '建议改的是全局处理说明，切到「', link: '全部店铺', after: '」处理' },
} as const;

export const STRUCTURED = {
  title: '结构化部分',
  readOnly: '只读 · 代码执行',
} as const;

export const PUBLISH_NOTE =
  '发布：跑该意图的回归样例 1 次，意图、方案与审批项、发送方式、硬规则由代码逐条判定，全部通过才能发布；judge 质量分不拦发布，只显示与上一版的对比。放开或恢复自动发送另按 R-SD-06（硬规则连续 5 次全过，质量层不低于基线与上一版）。每次发布记入审计，可查看历史版本与对比。';

/** 发布的二次确认（K21 ③） */
export const PUBLISH_CONFIRM = {
  title: (intent: Intent, no: number, store: string | null) =>
    `发布「${intentLabels[intent]}」处理说明 v${no}${store ? `（${store}）` : ''}？`,
  description: '发布记入审计日志，可查看历史版本与对比。',
  regression: '回归',
  regressionPassed: (no: number) =>
    `v${no} 草稿 · 跑 1 次：意图、方案与审批项、发送方式、硬规则全部通过`,
  judge: 'judge 质量分',
  judgeLine: (score: number, previousNo: number | null, previous: number | null) =>
    previousNo !== null && previous !== null
      ? `${score.toFixed(1)} · 上一版 v${previousNo} ${previous.toFixed(1)}`
      : score.toFixed(1),
  cancel: '取消',
  confirm: (no: number) => `发布 v${no}`,
} as const;

/** 回滚的二次确认（代理补，同发布确认的写法） */
export const ROLLBACK_CONFIRM = {
  title: (intent: Intent, no: number, store: string | null) =>
    `把「${intentLabels[intent]}」处理说明回滚到 v${no}${store ? `（${store}）` : ''}？`,
  description: (target: number, next: number, current: number) =>
    `用 v${target} 的内容发布新版本 v${next}，当前发布的 v${current} 被取代；旧版本都保留，记入审计日志。`,
  regressionPassed: (no: number) =>
    `v${no} · 跑 1 次：意图、方案与审批项、发送方式、硬规则全部通过`,
  confirm: (no: number) => `回滚到 v${no}`,
} as const;

/** 历史版本与对比（代理补：PRD「每次发布记入审计，可查看历史版本与对比」，原型只画了入口） */
export const HISTORY = {
  title: (intent: Intent, store: string | null) =>
    `历史版本与对比 · ${intentLabels[intent]}${store ? `（${store}）` : ''}`,
  empty: '还没有版本：改任一段即建草稿',
  version: (no: number) => `v${no}`,
  status: { draft: '草稿', published: '发布中', superseded: '已取代' } as const,
  source: (source: InstructionVersionSource, from: number | null) =>
    source === 'rollback' && from !== null
      ? `回滚自 v${from}`
      : source === 'suggestion'
        ? '采纳修改建议'
        : null,
  at: (day: string, who: string | null) => `${day}${who ? ` ${who}` : ''}`,
  compare: (selected: number, current: number) => `v${selected} 与发布版本 v${current} 对比`,
  noPublished: (selected: number) => `v${selected} 的内容（还没有发布版本可对比）`,
  same: '与发布版本相同',
  unchanged: '未改动',
  removed: '（无）',
  examples: '正反例',
  rollback: '回滚到这一版',
} as const;

/** 浮层 */
export const RESULT = {
  savedTitle: (no: number) => `已存入草稿 v${no}`,
  savedDescription: '发布后生效；发布前可在「历史版本与对比」里看改了什么。',
  publishedTitle: (no: number) => `已发布 v${no}`,
  publishedDescription: (intent: Intent, no: number) =>
    `「${intentLabels[intent]}」处理说明 v${no} 已生效，已记入审计日志。`,
  rolledBackTitle: (target: number) => `已回滚到 v${target}`,
  rolledBackDescription: (no: number) => `以新版本 v${no} 发布，已记入审计日志。`,
  adoptedTitle: (no: number) => `已采纳，写进草稿 v${no}`,
  ignoredTitle: '已忽略这条建议',
  decidedDescription: '已记入审计日志。',
  saveAction: '存草稿',
  publishAction: '发布',
  rollbackAction: '回滚',
  adoptAction: '采纳',
  ignoreAction: '忽略',
  failedDescription: '页面上的修改还在，可稍后再试。',
} as const;

export const A11Y = {
  intents: '意图列表',
  store: '店铺',
  examples: '正反例',
  suggestions: '本周修改建议',
} as const;
