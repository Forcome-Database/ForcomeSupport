import {
  ALL_INTENTS_LABEL,
  gapLanguageLabels,
  intentLabels,
  KNOWLEDGE_EXPIRING_DAYS,
  KNOWLEDGE_GAP_DRAFTS_PER_WEEK,
  KNOWLEDGE_RETURN_REASON_MAX,
  knowledgeLayerLabels,
  NO_EXPIRY_LABEL,
  roleLabels,
  reviewerRoleOf,
  type Intent,
  type KnowledgeLayer,
  type ReplyLanguage,
  type Role,
  type Site,
} from '@forcome/contracts';

/*
 * P16 知识库的文案（原型 KnowledgeBase、StatesAdmin K2、K11–K13、StatesAdminAI K29；PRD P16；合并期待办 20）。
 * 逐字照原型画面；画面文字不带规则号（docs/agents/prototype.md），原型里的「（R-CC）」去掉。原型没画的几句为代理自拟，
 * 登记在 docs/agents/prototype.md，待用户过目。
 */

export const PAGE_TITLE = '知识库';
export const PAGE_DESCRIPTION = '四层知识与沉淀问答，按店铺、语言、渠道与意图生效';

/** 页头的新建按钮：只能新建排查树的（售后负责人，K29 ③）写「新建排查树」 */
export function createButtonLabel(layers: readonly KnowledgeLayer[]): string {
  return layers.length === 1 && layers[0] === 'troubleshooting' ? '新建排查树' : '新建条目';
}

export const TABS = {
  entries: '条目',
  assets: '素材库',
  review: '待审核',
  gaps: '知识缺口',
} as const;

// ---------------------------------------------------------------- 条目页签

export const SIDEBAR = {
  categories: '分类',
  all: '全部',
  validity: '有效期',
  expiring: '即将过期',
  expired: '已过期',
} as const;

/** 即将过期横幅：一条写全；几条写最早到期的那条（代理自拟），续期、停用作用于它 */
export const EXPIRING = {
  title: (count: number) => `${count} 条知识将在 ${KNOWLEDGE_EXPIRING_DAYS} 天内过期`,
  description: (
    first: {
      readonly title: string;
      readonly validUntil: string;
      readonly ownerName: string | null;
    },
    count: number,
  ) =>
    count === 1
      ? `${first.title} ${first.validUntil} 到期，已提醒负责人${first.ownerName ?? '—'}。过期后不参与 AI 检索。`
      : `${first.title} 等 ${count} 条将陆续到期（最早 ${first.validUntil}），已提醒各自的负责人。过期后不参与 AI 检索。`,
  renew: '续期',
  archive: '停用',
} as const;

export const REVIEW_CARD = {
  title: '待审核',
  mine: '分给我的',
  go: '去审核',
  /** 没有分给自己的（同 K2 的标题） */
  empty: '没有分给你的待审核条目',
} as const;

export const GAP_CARD = {
  title: '知识缺口',
  clusters: (count: number) => `按问题聚成 ${count} 类`,
  all: '全部缺口',
  note: `每周一聚类，系统为新出现的簇自动 ✦ 起草（每周最多 ${KNOWLEDGE_GAP_DRAFTS_PER_WEEK} 条）。AI 起草的条目进入待审核，审核后才生效。`,
  /** 没有开着的簇（代理自拟） */
  empty: '没有待处理的知识缺口',
} as const;

export const FILTERS = {
  search: '搜索标题、正文',
  store: '店铺',
  language: '语言',
  channel: '渠道',
  intent: '意图',
  state: '状态',
  clear: '清除筛选',
} as const;

/** 意图筛选（K29 ①） */
export const INTENT_FILTER = {
  search: '搜索意图',
  note: '适用意图为「全部意图」的条目在每个意图下都算。',
  clear: '清除',
  apply: '应用',
  /** 芯片上的值：一个写意图名，几个写第一个加「等 N 个」（代理自拟） */
  shown: (selected: readonly Intent[]) =>
    selected.length === 1
      ? intentLabels[selected[0]!]
      : `${intentLabels[selected[0]!]} 等 ${selected.length} 个`,
  none: '没有匹配的意图',
} as const;

export const COLUMNS = {
  title: '标题',
  layer: '层',
  stores: '适用店铺',
  language: '语言',
  channel: '渠道',
  owner: '负责人',
  validUntil: '有效期',
  hits: '30 天命中',
  state: '状态',
} as const;

export const PAGER = {
  summary: (total: number) => `共 ${total} 条`,
  prev: '上一页',
  next: '下一页',
  position: (page: number, pages: number) => `${page} / ${pages}`,
  first: '已是第一页',
  last: '已是最后一页',
} as const;

/** 条目表为空（代理自拟，同 P27 的写法） */
export const EMPTY = {
  title: '没有符合条件的条目',
  filtered: '换个条件试试，或清除筛选。',
  none: '这一类还没有条目。',
} as const;

export const PREVIEW = {
  meta: (owner: string | null, updated: string, version: number) =>
    `负责人 ${owner ?? '—'} · 更新于 ${updated} · 版本 ${version}`,
  summary: '正文摘要',
  scope: '适用范围',
  store: '店铺',
  language: '语言',
  channel: '渠道',
  intent: '意图',
  validUntil: '有效期',
  hits: '近 30 天命中',
  hitsValue: (hits: number) => `${hits} 次`,
  citations: '引用它的最近工单',
  /** 没有工单引用（代理自拟） */
  noCitations: '还没有工单引用这一条',
  edit: '编辑',
  archive: '停用',
  restore: '重新启用',
  full: '查看全文',
  /** 有一版修改在待审核（代理自拟，审核前旧版继续生效） */
  pendingReview: '有一版修改在待审核，审核前这一版继续生效',
  /** K29 ④ */
  linkedByGap: '被缺口引用',
  /** 没选中条目（代理自拟） */
  none: '在左侧表格里选一条查看',
} as const;

/** 适用意图的写法：没限定为「全部意图」，否则意图名用「、」相连 */
export function intentsLabel(intents: readonly Intent[]): string {
  return intents.length === 0 ? ALL_INTENTS_LABEL : intents.map((i) => intentLabels[i]).join('、');
}

/** 有效期的写法：长期有效写「长期」 */
export function validUntilLabel(validUntil: string | null): string {
  return validUntil ?? NO_EXPIRY_LABEL;
}

/** 停用、重新启用、续期的结果（代理自拟） */
export const TOGGLE = {
  archived: (title: string) => `已停用「${title}」`,
  archivedDescription: '停用后不参与 AI 检索，可以重新启用',
  restored: (title: string) => `已重新启用「${title}」`,
  renewed: (title: string, date: string) => `已续期「${title}」至 ${date}`,
  submitted: '已提交审核',
  submittedDescription: '政策规则由客服主管审核后生效，审核前旧版继续生效',
  archiveFailed: '停用',
  restoreFailed: '重新启用',
  renewFailed: '续期',
  stale: '条目刚被他人修改，已刷新为最新内容。',
  refreshed: '已刷新为最新内容。',
} as const;

/** 续期的浮层（代理自拟：选新的到期日，默认原到期日后 1 年） */
export const RENEW = {
  title: '续期到',
  confirm: '续期',
  cancel: '取消',
} as const;

/** 查看全文的抽屉（代理自拟：只读，结构同预览） */
export const FULL = {
  body: '正文',
} as const;

// ---------------------------------------------------------------- 新建与编辑条目（K29 ②）

export const ENTRY_DRAWER = {
  createTitle: '新建条目',
  editTitle: '编辑条目',
  description: '保存记审计；政策规则由客服主管审核后生效。',
  labels: {
    layer: '层',
    owner: '负责人',
    title: '标题',
    body: '正文',
    stores: '适用店铺',
    languages: '语言',
    channel: '渠道',
    validUntil: '有效期',
    intents: '适用意图',
  },
  validUntilHint: '政策规则必填；新建默认 1 年',
  intentsHint: '默认全部意图；AI 检索按「店铺 × 语言 × 渠道 × 意图 × 有效期」过滤',
  /** 不是政策规则的可以长期有效（代理自拟） */
  noExpiry: '长期有效',
  ownerPlaceholder: '选择负责人',
  /** 代理自拟 */
  languagesPlaceholder: '选择语言',
  cancel: '取消',
  save: '保存',
  saved: (title: string) => `已保存「${title}」`,
  savedDescription: '已记入审计日志',
  failedAction: '保存',
  failedDescription: '你的输入还在抽屉里，可以重试。',
} as const;

/** 关闭有未保存输入的抽屉（G8 的说明，代理自拟） */
export const LEAVE = {
  create: '「新建条目」填写的内容还没保存，放弃后不保留。',
  edit: (count: number) => `「编辑条目」有 ${count} 项未保存的修改。放弃后恢复为上次保存的值。`,
  asset: '「上传素材」填写的内容还没保存，放弃后不保留。',
  assetEdit: (count: number) =>
    `「编辑素材」有 ${count} 项未保存的修改。放弃后恢复为上次保存的值。`,
  faq: '「标记为 FAQ 候选」改过的问答还没提交，放弃后不保留。',
} as const;

// ---------------------------------------------------------------- 待审核（K12、K2）

export const REVIEW = {
  heading: '审核',
  sourceTicket: '来源工单',
  source: '来源',
  submitter: '提交人',
  aiDrafted: 'AI 起草',
  basis: (at: string, basis: string) => `· ${at} · 依据 ${basis}`,
  edited: '已改动',
  layer: '归入',
  question: '问题',
  answer: '答案',
  title: '标题',
  body: '正文',
  stores: '适用店铺',
  languages: '语言',
  channel: '渠道',
  intents: '适用意图',
  aiPrefilled: 'AI 预填，请确认',
  owner: '负责人',
  validUntil: '有效期',
  returnReason: '退回原因',
  returnPlaceholder: '写明需要补充或修改的地方',
  counter: (length: number) => `${length} / ${KNOWLEDGE_RETURN_REASON_MAX}`,
  note: '通过（或改后通过）后进入检索；有效期默认 1 年。',
  editedNote: '正文改过后，主按钮由「通过」变为「改后通过」；记入审计，保留 AI 原稿。',
  return: '退回',
  approve: '通过',
  approveEdited: '改后通过',
  suggestionNote:
    'AI 起草的条目与已有条目相近，合并为对已有条目的修改建议，不新建；改动处高亮（新增浅底、删去的删除线）。',
  current: '现有',
  proposed: '建议',
  currentHead: (title: string, version: number, owner: string | null) =>
    `${title} · v${version}${owner ? ` · ${owner}` : ''}`,
  suggestionFoot: (title: string, version: number) =>
    `通过后改的是原条目「${title}」，版本 v${version} → v${version + 1}。`,
  /** 列表里一行的第二行：提交人（✦ 起草的写 ✦）与日期 */
  byline: (submitter: string | null, day: string) =>
    submitter ? `${submitter} · ${day}` : `✦ ${day}`,
  approved: (title: string) => `已通过「${title}」`,
  approvedDescription: '已进入检索，记入审计日志',
  returned: (title: string) => `已退回「${title}」`,
  returnedDescription: '已记入审计日志',
  approveFailed: '通过',
  returnFailed: '退回',
  failedDescription: '抽屉里的内容还在，可以重试。',
  /** 期间有人改过原条目（代理自拟） */
  stale: '原条目刚被他人修改，已刷新待审核列表，请重新核对。',
} as const;

/** K2 待审核为空 */
export const REVIEW_EMPTY = {
  title: '没有分给你的待审核条目',
  description:
    'FAQ 候选（坐席标记或系统提议）、✦ 按知识缺口起草的条目和 ✦ 上线前从历史回信起草的种子，按所属层分给审核人，分给你的会出现在这里。',
  gaps: (count: number) => `查看知识缺口 ${count}`,
  faq: '查看已入库沉淀',
} as const;

// ---------------------------------------------------------------- 知识缺口（K13、K29 ④）

const reviewerOf = (layer: KnowledgeLayer) => roleLabels[reviewerRoleOf(layer)];

export const GAPS = {
  intro: (week: {
    readonly gaps: number;
    readonly clusters: number;
    readonly newClusters: number;
    readonly drafted: number;
    readonly at: string;
  }) =>
    `上周 ${week.gaps} 个缺口按问题聚成 ${week.clusters} 类，${week.at} 聚类后${
      week.drafted >= week.newClusters
        ? '都已 ✦ 自动起草。'
        : `已自动起草前 ${week.drafted} 类（每周最多 ${KNOWLEDGE_GAP_DRAFTS_PER_WEEK} 条）。`
    }` +
    '来源：转人工（无法识别意图、检查不通过且置信度极低、坐席选「AI 知识不足」）、拒绝或抽检原因为知识错误、置信度低于 60% 的草稿、修改被归为改事实。' +
    `每周一 09:30 聚类，系统为新出现的簇自动 ✦ 起草（按簇内来信数从多到少，每周最多 ${KNOWLEDGE_GAP_DRAFTS_PER_WEEK} 条）；已有草稿的点「重新起草」，新草稿替换待审核里的旧草稿。`,
  /** 还没聚过类（代理自拟） */
  introNone:
    '每周一 09:30 把上周客服答不上来的问题按问题聚类，系统为新出现的簇自动 ✦ 起草（按簇内来信数从多到少，每周最多 10 条），草稿进入待审核，审核后才生效。',
  /** 上次聚类之后新来的（代理自拟） */
  waiting: (count: number) => `另有 ${count} 个新缺口，下周一聚类。`,
  /** K13 ② 超出上限时的表头 */
  overLimit: (at: string, created: number, drafted: number) =>
    `${at} 聚类 · 新增 ${created} 类 · 已自动起草前 ${drafted} 类（每周最多 ${KNOWLEDGE_GAP_DRAFTS_PER_WEEK} 条）`,
  count: (count: number) => `×${count}`,
  where: (site: Site, language: ReplyLanguage) => `${site} · ${gapLanguageLabels[language]}`,
  /** 起草状态 */
  pending: (layer: KnowledgeLayer) =>
    layer === 'policy' || layer === 'troubleshooting'
      ? `${knowledgeLayerLabels[layer]} · 待${reviewerOf(layer)}审核`
      : '已起草 · 待审核',
  drafting: '起草中',
  failed: '没生成出来',
  latest: (day: string) => `最近 ${day}`,
  link: '关联已有条目',
  dismiss: '无需处理',
  redraft: '重新起草',
  draft: 'AI 起草条目',
  drafted: (automatic: boolean) => (automatic ? '已自动起草' : '已起草'),
  draftBasis: (at: string, basis: string) => (basis ? `${at} · 依据 ${basis}` : at),
  /** 店铺名后带全角括号站点的，括号后的分隔点不留前空格（K13「Forcome Direct（MX）· 西语」） */
  draftScope: (layer: KnowledgeLayer, stores: string, language: string) =>
    `${knowledgeLayerLabels[layer]} · ${stores} · ${language} · 待${reviewerOf(layer)}审核后生效`.replaceAll(
      '） · ',
      '）· ',
    ),
  empty: '没有待处理的知识缺口',
  emptyDescription: '客服答不上来的问题会在这里按问题聚类，每周一 09:30 更新。',
  draftFailed: '起草',
  dismissFailed: '标记无需处理',
  dismissFailedDescription: '这一簇缺口仍在列表里，可以重试。',
  dismissed: (name: string) => `已标记无需处理 · ${name}`,
  dismissedDescription: '这一簇缺口不再出现在本周汇总里',
  linkFailed: '关联',
  linked: (name: string) => `已关联 · ${name}`,
  linkedDescription: '这一簇缺口已关闭，条目标了「被缺口引用」',
} as const;

/** 关联已有条目的选择器（K29 ④） */
export const LINK_PICKER = {
  /** 原型 k29_gap 的 search_box 占位文字（画板上框里是输入值「电池」，所以 .dc.html 里没有这几个字） */
  search: '搜索条目',
  note: '关联后这一簇缺口关闭；该条目会标「被缺口引用」，提醒负责人检查是否要补充。',
  cancel: '取消',
  confirm: '关联',
  /** 代理自拟 */
  empty: '没有匹配的条目',
  loading: '正在加载…',
} as const;

// ---------------------------------------------------------------- 素材库（K11、K29 ⑥）

export const ASSETS = {
  search: '搜索素材名称或编号',
  upload: '上传素材',
  note: '同一内容成对保存：邮件用图文版，亚马逊站内信用纯文字版。草稿只能插入这里的图片。',
  uses: (count: number) => `近 30 天引用 ${count} 次`,
  picture: '图文版',
  plain: '纯文字版',
  email: '邮件',
  amazon: '亚马逊',
  meta: (code: string, steps: number) => `${code} · ${steps} 步 · 已定稿`,
  synced: '与图文版同步更新',
  edit: '编辑',
  /** 代理自拟 */
  empty: '还没有素材',
  emptyFiltered: '没有符合条件的素材',
  emptyDescription: '同一内容成对保存：邮件用图文版，亚马逊站内信用纯文字版。',
  /** 按店铺筛（P18 店铺表「素材 N」跳过来，代理自拟） */
  storeFilter: (name: string) => `适用于 ${name} 的素材`,
  clearStore: '看全部素材',
} as const;

export const ASSET_DRAWER = {
  createTitle: '上传素材',
  editTitle: '编辑素材',
  description: '图文版与纯文字版成对保存，步数一致。',
  name: '名称',
  steps: '逐步内容',
  stepsHint: '每一步：图文版的图片 + 纯文字版的一句（亚马逊站内信用纯文字版）',
  uploaded: (file: string) => `已上传 ${file}`,
  missing: '缺图片',
  uploading: '正在上传…',
  pick: '选图片',
  replace: '换一张',
  addStep: '添加一步',
  removeStep: (step: number) => `删去第 ${step} 步`,
  stepPlaceholder: '这一步怎么做（英文）',
  channels: '适用渠道',
  channelsHint: '邮件用图文版，亚马逊用纯文字版',
  stores: '适用店铺',
  cancel: '取消',
  save: '保存',
  saved: (title: string) => `已保存素材「${title}」`,
  failedAction: '保存',
  failedDescription: '你的输入还在抽屉里，可以重试。',
  uploadFailed: '上传图片',
  uploadFailedDescription: '换一张图片再试。',
} as const;

// ---------------------------------------------------------------- 标记为 FAQ 候选（P05「更多」，K29 ⑤）

export const FAQ_DRAWER = {
  /** 「更多」菜单里的一项，也是抽屉标题 */
  menu: '标记为 FAQ 候选',
  aiBadge: '问答起草',
  basis: (at: string, basis: string) => `${at} · 依据 ${basis}`,
  question: '问题',
  answer: '答案',
  layer: '归入',
  intents: '适用意图',
  aiMark: '✦',
  /** 「提交后进「待审核」，分给知识库负责人赵倩」：该层的审核角色只有一个人时写名字 */
  note: (role: Role, names: readonly string[]) =>
    `提交后进「待审核」，分给${roleLabels[role]}${names.length === 1 ? names[0] : ''}`,
  cancel: '取消',
  submit: '提交',
  /** 代理自拟 */
  drafting: '正在起草问答…',
  retry: '重试',
  writeYourself: '也可以自己写问题与答案后提交。',
  submitted: '已提交 FAQ 候选',
  submittedDescription: '已进「待审核」，审核通过后才参与 AI 检索',
  merged: (title: string) => `与已有条目「${title}」相近，已作为「建议修改」进待审核`,
  failedAction: '提交 FAQ 候选',
  failedDescription: '你的输入还在抽屉里，可以重试。',
} as const;
