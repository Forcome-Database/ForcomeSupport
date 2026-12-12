import { REFERENCE_DRAFT_BADGE } from '@forcome/contracts';

/*
 * 收件箱右栏「✦ AI 分析」卡、I26 ③ 改意图下拉、队列行与 I4 的文案（PRD P01–P03 右栏、R-AI-02；原型 Main、TicketEmail、
 * TicketEscalated、StatesInbox I4、StatesInboxAI I26；合并期待办 18）。逐字取自画面本身，analysis-copy.test.ts 读同名 .dc.html 核对。
 * 原型没画、本张定的几句（「不确定」、发送方式为转人工时的几种原因、风险信号由代码判的不写来源）登记在
 * docs/agents/prototype.md「当期没有原型的界面（首次上线）」。
 */

export const ANALYSIS = {
  title: 'AI 分析',
  /** 标题右侧「09-10 16:00 · 依据来信与订单」（I26 ③ 的画面只依据来信「09-10 11:49 · 依据来信」） */
  meta: (at: string, basis: string) => `${at} · ${basis}`,
  basis: { letter: '依据来信', letterAndOrder: '依据来信与订单' },
  /** 折叠时标题右侧的摘要「负面 · 平台风险 · 09-10 11:15」「中性 · 未命中风险 · 09-11 09:12」（P02、P03） */
  collapsed: (sentiment: string, risk: string, at: string) => `${sentiment} · ${risk} · ${at}`,
  collapsedNoRisk: '未命中风险',
  rows: {
    intent: '意图',
    secondary: '次意图',
    sentimentLanguage: '情绪 · 语言',
    risk: '风险信号',
    urgency: '紧急度',
  },
  /** 次意图没有、风险信号没命中 */
  none: '无',
  /** 12 个意图都不适用（PRD 7.3「模型给『不确定』」；原型没画，本张定） */
  uncertain: '不确定',
  noRisk: '未命中',
  /** 没命中时写的来源（关键词规则与模型都判过） */
  noRiskSources: '关键词规则与模型',
  /** 原文片段「「Is the package lost?」」 */
  quote: (text: string) => `「${text}」`,
  /** 次意图「未收到与异常 ·「lleva más de una semana sin llegar」」 */
  secondaryWithQuote: (intent: string, quote: string) => `${intent} ·「${quote}」`,
  /** 紧急度「高 · 09-15（周二）前」「低 · 没写期限」 */
  due: (level: string, day: string, weekday: string) => `${level} · ${day}（周${weekday}）前`,
  noDue: (level: string) => `${level} · 没写期限`,
  /** 分隔线下「发送方式 · 转人工」 */
  sendMode: (mode: string) => `发送方式 · ${mode}`,
  handoff: '转人工',
  /** 意图旁的「改」 */
  change: '改',
  /** 改过之后意图下一行「李婷 09:58 改 · 原判 购买咨询」（I26 ③） */
  corrected: (by: string, at: string, model: string) => `${by} ${at} 改 · 原判 ${model}`,
  /** 改意图下拉（I26 ③，宽 220） */
  menuTitle: '改意图 · 标签、筛选与报表立即按新值',
  modelPick: '模型判定',
  failedAction: '改意图',
} as const;

/**
 * 发送方式为转人工时的原因（R-AI-02「转人工时写原因」）。平台风险照原型 TicketEscalated（示例数据 data.py）「命中平台风险（硬规则）；
 * 已预先起草参考草稿，标「风险工单 · 仅供参考」，永不自动发送。」，后半句只在有参考草稿时写（第 21 张）。其余几种原型没画，第 18 张定
 * （登记在 prototype.md）
 */
export const SEND_REASON = {
  risk: (signals: string, predrafted: boolean) =>
    predrafted
      ? `命中${signals}（硬规则）；已预先起草参考草稿，标「${REFERENCE_DRAFT_BADGE}」，永不自动发送。`
      : `命中${signals}（硬规则）。`,
  intentRule: (intent: string) => `「${intent}」在亚马逊按意图规则转人工。`,
  intentUnknown: '12 个意图都不适用，按规则转人工。',
} as const;

/** 队列行第三行（原型 Main、StatesInbox I4 ①） */
export const ROW = {
  negative: '负面',
  aiUnprocessed: 'AI 未处理',
  /** 分诊中、在排队等模型重试「分诊中 · 16:25 重试」 */
  retrying: (clock: string) => `分诊中 · ${clock} 重试`,
} as const;
