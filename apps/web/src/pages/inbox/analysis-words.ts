import { businessDateTime } from '@forcome/calendar';
import {
  intentLabels,
  languageName,
  riskHitSourceLabels,
  riskSignalLabels,
  sentimentLabels,
  ticketUrgencyLabels,
  type InboxHandoff,
  type LetterAnalysis,
  type RiskSignalHit,
  type TicketChannel,
  type TicketStatus,
} from '@forcome/contracts';
import { clockOf, dayClockOf } from '@/pages/tickets/p05-words';
import { ANALYSIS, SEND_REASON } from './analysis-copy';

/*
 * 「✦ AI 分析」卡的写法（纯函数，analysis-words.test.ts 覆盖；PRD R-AI-02，原型 Main、TicketEmail、TicketEscalated 与
 * StatesInboxAI I26 ③；合并期待办 18）。时刻都按北京时间。
 */

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'] as const;

/** 一行的值：正文、正文后面接的灰字（「 · 关键词规则与模型」）、下一行的灰字（原文片段）与色调 */
export interface AnalysisValue {
  readonly text: string;
  readonly suffix?: string;
  readonly sub?: string;
  /** muted：「无」「未命中」「没写期限」；danger：命中的风险信号 */
  readonly tone?: 'muted' | 'danger';
}

/** 标题右侧「09-10 16:00 · 依据来信与订单」 */
export function analysisMeta(analysis: LetterAnalysis): string {
  const basis = analysis.basis.includes('order')
    ? ANALYSIS.basis.letterAndOrder
    : ANALYSIS.basis.letter;
  return ANALYSIS.meta(dayClockOf(analysis.at), basis);
}

/** 折叠时标题右侧的摘要「负面 · 平台风险 · 09-10 11:15」（风险写优先级最高的一条） */
export function analysisCollapsed(analysis: LetterAnalysis): string {
  const top = analysis.riskSignals[0];
  return ANALYSIS.collapsed(
    sentimentLabels[analysis.sentiment],
    top ? riskSignalLabels[top.code] : ANALYSIS.collapsedNoRisk,
    dayClockOf(analysis.at),
  );
}

/**
 * P01 默认展开；P02（Shopify 与邮件）、P03（转人工）默认折叠（PRD P02、P03 右栏「同 P01 的结构，默认折叠」）
 */
export function analysisOpenByDefault(channel: TicketChannel, status: TicketStatus): boolean {
  return channel === 'amazon' && status !== 'handoff';
}

/**
 * 意图一行：主意图（12 个都不适用写「不确定」）；坐席改过的下一行写谁何时改、原判（I26 ③「李婷 09:58 改 · 原判 购买咨询」）；
 * 再下一行是模型判断依据的原文
 */
export function intentValue(analysis: LetterAnalysis): AnalysisValue & { readonly note?: string } {
  const text = analysis.intent ? intentLabels[analysis.intent] : ANALYSIS.uncertain;
  const { correction } = analysis;
  const model = analysis.modelIntent ? intentLabels[analysis.modelIntent] : ANALYSIS.uncertain;
  return {
    text,
    ...(correction
      ? { note: ANALYSIS.corrected(correction.by, sameDayClock(correction.at, analysis.at), model) }
      : {}),
    ...(analysis.intentExcerpt ? { sub: ANALYSIS.quote(analysis.intentExcerpt) } : {}),
  };
}

/** 次意图：「无」或「未收到与异常 ·「lleva más de una semana sin llegar」」 */
export function secondaryValue(analysis: LetterAnalysis): AnalysisValue {
  if (!analysis.secondaryIntent) return { text: ANALYSIS.none, tone: 'muted' };
  const label = intentLabels[analysis.secondaryIntent];
  return {
    text: analysis.secondaryExcerpt
      ? ANALYSIS.secondaryWithQuote(label, analysis.secondaryExcerpt)
      : label,
  };
}

/** 情绪 · 语言的语言半边「· 英语」；没判出语言的不写 */
export function languageValue(analysis: LetterAnalysis): string | null {
  return analysis.language ? `· ${languageName(analysis.language)}` : null;
}

/**
 * 风险信号：没命中写「未命中 · 关键词规则与模型」；命中的每条一行「平台风险 · 差评威胁」，下一行「「dejar una reseña negativa」· 关键词规则与模型 · 11:15」
 * （由代码按数判的重复联系、高价值没有片段与来源，只写时刻）
 */
export function riskValues(analysis: LetterAnalysis): AnalysisValue[] {
  if (analysis.riskSignals.length === 0) {
    return [{ text: ANALYSIS.noRisk, suffix: ` · ${ANALYSIS.noRiskSources}`, tone: 'muted' }];
  }
  const at = clockOf(analysis.at);
  return analysis.riskSignals.map((hit) => ({
    text: `${riskSignalLabels[hit.code]}${hit.topic ? ` · ${hit.topic}` : ''}`,
    sub: riskSub(hit, at),
    tone: 'danger',
  }));
}

function riskSub(hit: RiskSignalHit, at: string): string {
  const rest = [riskHitSourceLabels[hit.source], at].filter((part): part is string =>
    Boolean(part),
  );
  return hit.excerpt ? `${ANALYSIS.quote(hit.excerpt)}· ${rest.join(' · ')}` : rest.join(' · ');
}

/** 紧急度：「高 · 09-15（周二）前」+ 原文；没写期限「低 · 没写期限」（灰） */
export function urgencyValue(analysis: LetterAnalysis): AnalysisValue {
  const level = ticketUrgencyLabels[analysis.urgency];
  if (!analysis.dueDate) {
    return {
      text: ANALYSIS.noDue(level),
      ...(analysis.dueExcerpt ? { sub: ANALYSIS.quote(analysis.dueExcerpt) } : { tone: 'muted' }),
    };
  }
  const weekday = WEEKDAYS[new Date(`${analysis.dueDate}T00:00:00Z`).getUTCDay()]!;
  return {
    text: ANALYSIS.due(level, analysis.dueDate.slice(5), weekday),
    ...(analysis.dueExcerpt ? { sub: ANALYSIS.quote(analysis.dueExcerpt) } : {}),
  };
}

/**
 * 发送方式一段（分隔线下）：本张只有转人工（第 21 张接上起草后补待审草稿、自动发送的理由）。不是转人工的为 null
 */
export function sendModeWords(
  status: TicketStatus,
  handoff: InboxHandoff | null,
): { readonly title: string; readonly reason: string | null } | null {
  if (status !== 'handoff' || !handoff) return null;
  return { title: ANALYSIS.sendMode(ANALYSIS.handoff), reason: handoffReason(handoff) };
}

function handoffReason(handoff: InboxHandoff): string | null {
  switch (handoff.reason) {
    case 'risk_signal': {
      const labels = [...new Set(handoff.signals.map((hit) => riskSignalLabels[hit.code]))];
      return labels.length > 0 ? SEND_REASON.risk(labels.join('、')) : null;
    }
    case 'intent_rule':
      // 转人工说明是「评价与反馈（亚马逊）」，原因里只要意图
      return handoff.note ? SEND_REASON.intentRule(handoff.note.replace(/（亚马逊）$/, '')) : null;
    case 'intent_unknown':
      return SEND_REASON.intentUnknown;
    case 'triage_result':
      return handoff.note ? SEND_REASON.triaged(handoff.note) : null;
    default:
      return null;
  }
}

/** 时刻：与分析同一天的写「09:58」，不同天的「09-11 09:58」 */
function sameDayClock(at: string, reference: string): string {
  const day = (iso: string) => businessDateTime(new Date(iso)).slice(0, 10);
  return day(at) === day(reference) ? clockOf(at) : dayClockOf(at);
}
