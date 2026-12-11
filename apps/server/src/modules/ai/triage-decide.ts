import { addDays } from '@forcome/calendar';
import {
  higherPriority,
  intentLabels,
  intentRuleHandsOff,
  intentRuleNote,
  raisePriority,
  riskSignalPriorities,
  sentimentLabels,
  ticketUrgencyLabels,
  UNPROCESSABLE_SIGNAL,
  URGENT_WITHIN_DAYS,
  type CustomerMaterial,
  type HandoffReason,
  type Intent,
  type MissingFactType,
  type RiskSignalHit,
  type Sentiment,
  type TicketChannel,
  type TicketPriority,
  type TicketUrgency,
} from '@forcome/contracts';
import { businessDaysBetween, type OrderFacts } from '../order';
import { locateExcerpt } from './excerpt';
import { SUPPORTED_LETTER_LANGUAGES, type LetterLanguage } from './language';
import { weekdays, type TriageOutput } from './prompts/triage';
import { keywordIntentConflict, unionRiskHits, type RiskAssessment } from './risk-signals';

/*
 * ③b 代码判定（规格 4.1 ③b，PRD 7.3、7.4、R-SD-05；合并期待办 18）：吃「分诊输出 + 代码信号 + 事实」的纯函数，不取数、不写库、
 * 不调模型——流水线、上线补跑与回归（第 44 张）都直接调：
 * - decideTriage：核对原文片段、算截止日期与紧急度、定语言（检测库把握高的为准）、风险信号取并集并重算优先级、算一致性系数、定
 *   转人工的原因（风险信号 > 无法识别意图 > 意图规则；都没有为 null，由流水线按发送方式判，第 21 张）；
 * - applyLogistics：取到订单事实之后，主意图为订单查询且物流停滞满 5 天、超过预计送达、显示签收但客户说没收到的改判为未收到与异常，
 *   只此单向（AC-AI-33）；轨迹取不到（17TRACK 不可用等，E-33）不改判、记「信息不全」。
 */

/** 物流停滞满这么多天（北京时间的业务日）改判（PRD 7.3、18-2） */
export const STALLED_DAYS = 5;

/** R-SD-05 一致性系数的两种情况各乘这么多（起点值，回放校准） */
export const CONSISTENCY_FACTOR = 0.8;

/** 判定要看的来信 */
export interface TriageLetter {
  readonly subject: string;
  /** 本封正文（剥掉引用与签名） */
  readonly body: string;
  /** 到达时刻：相对的截止日期从它起算 */
  readonly receivedAt: Date;
  /** 来信自己的渠道（同一张工单里可能有亚马逊与直邮）：意图规则按它 */
  readonly channel: TicketChannel;
  /** 工单所在站点的时区（contracts 的 siteTimeZones） */
  readonly timeZone: string;
}

/** 代码算出的信号：② 代码风险信号与语言检测 */
export interface TriageCodeSignals {
  readonly risk: RiskAssessment;
  readonly language: LetterLanguage;
}

/** 代码改判了什么（调用记录「代码改判」） */
export type TriageOverride = 'language' | LogisticsOverride;
export type LogisticsOverride = 'stalled' | 'overdue' | 'delivered_not_received';

export interface MissingFact {
  readonly type: MissingFactType;
  /** 在来信里核对过的原文片段；对不上为 null */
  readonly excerpt: string | null;
}

export interface TriageDecision {
  /** 主意图；12 个都不适用为 null */
  readonly intent: Intent | null;
  readonly intentExcerpt: string | null;
  readonly secondaryIntent: Intent | null;
  readonly secondaryExcerpt: string | null;
  readonly sentiment: Sentiment;
  readonly language: string;
  readonly urgency: TicketUrgency;
  /** 客户写明的截止日期（店铺时区的日期）与原文片段 */
  readonly dueDate: string | null;
  readonly dueExcerpt: string | null;
  /** 分诊给的是不是「确定」 */
  readonly certain: boolean;
  /** 意图判断与关键词规则冲突 */
  readonly conflict: boolean;
  /** R-SD-05 的一致性系数：1、0.8 或 0.64 */
  readonly consistency: number;
  /** 风险信号（代码与模型的并集）与优先级；有命中即转人工 */
  readonly risk: RiskAssessment;
  readonly missingFacts: readonly MissingFact[];
  readonly customerMaterials: readonly CustomerMaterial[];
  /** 客户说没收到包裹 */
  readonly reportsNotReceived: boolean;
  /** 模型给的理由（一句） */
  readonly reason: string;
  readonly overrides: readonly TriageOverride[];
  /** 信息不全（物流轨迹取不到，E-33） */
  readonly incomplete: boolean;
  /** 转人工的原因；null 为不因分诊转人工 */
  readonly handoff: { readonly reason: HandoffReason; readonly note: string | null } | null;
}

// ---------------------------------------------------------------- 截止日期与紧急度

const DAY_MS = 86_400_000;
const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / DAY_MS;

/** 某个时刻在一个时区的日期（YYYY-MM-DD） */
export function dateInTimeZone(instant: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(instant);
}

/**
 * 客户写的期限换成日期，从来信那天（店铺时区）起算：星期几取来信之后的第一个（来信当天写当天的星期几，取下一周）；几天内的从来信那天
 * 往后数。早于来信那天的不是期限。没写日期的（没有、只说急）为 null
 */
export function dueDateOf(
  deadline: TriageOutput['deadline'],
  letterDate: string,
): string | null {
  switch (deadline.kind) {
    case 'date':
      return deadline.date !== null && dayNumber(deadline.date) >= dayNumber(letterDate)
        ? deadline.date
        : null;
    case 'weekday': {
      if (deadline.weekday === null) return null;
      // 1970-01-01 是星期四：日号 +3 对 7 取余，0 为星期一
      const today = (dayNumber(letterDate) + 3) % 7;
      const ahead = (weekdays.indexOf(deadline.weekday) - today + 7) % 7;
      return addDays(letterDate, ahead === 0 ? 7 : ahead);
    }
    case 'in_days':
      return deadline.days === null ? null : addDays(letterDate, deadline.days);
    case 'urgent_no_date':
    case 'none':
      return null;
  }
}

/**
 * 紧急度（PRD 7.4）：截止日期距来信 7 个自然日内为高，写明的期限更远、或只说急没写日期为中，没写为低。原文片段对不上的期限不作
 * 依据，按没写算
 */
function urgencyOf(
  deadline: TriageOutput['deadline'],
  source: string,
  letterDate: string,
): Pick<TriageDecision, 'urgency' | 'dueDate' | 'dueExcerpt'> {
  const none = { urgency: 'low', dueDate: null, dueExcerpt: null } as const;
  if (deadline.kind === 'none') return none;
  const dueExcerpt = locateExcerpt(source, deadline.excerpt);
  if (!dueExcerpt) return none;
  if (deadline.kind === 'urgent_no_date') return { urgency: 'medium', dueDate: null, dueExcerpt };
  const dueDate = dueDateOf(deadline, letterDate);
  if (!dueDate) return none;
  const days = dayNumber(dueDate) - dayNumber(letterDate);
  return { urgency: days <= URGENT_WITHIN_DAYS ? 'high' : 'medium', dueDate, dueExcerpt };
}

// ---------------------------------------------------------------- 风险信号

/** 模型报的风险信号：同一个信号只留一条（片段对得上的优先）；片段在来信里对不上的照样算命中，不带片段 */
function modelRiskHits(output: TriageOutput, source: string): RiskSignalHit[] {
  const hits = new Map<string, RiskSignalHit>();
  for (const { signal, topic, excerpt } of output.riskSignals) {
    const located = locateExcerpt(source, excerpt) ?? '';
    const existing = hits.get(signal);
    if (existing && (existing.excerpt || !located)) continue;
    hits.set(signal, {
      code: signal,
      excerpt: located,
      source: 'model',
      ...(signal === 'platform_risk' ? { topic } : {}),
    });
  }
  return [...hits.values()];
}

/** 代码信号与模型信号取并集，重算优先级：命中里最高的一级，重复联系 1 次再升一级，紧急度高的至少「高」（PRD 7.4） */
function withModelRisk(
  code: RiskAssessment,
  model: readonly RiskSignalHit[],
  urgency: TicketUrgency,
): RiskAssessment {
  const hits = unionRiskHits(code.hits, model);
  const top = hits.reduce<TicketPriority>(
    (priority, hit) => higherPriority(priority, riskSignalPriorities[hit.code]),
    'normal',
  );
  const bumped = code.bumped ? raisePriority(top) : top;
  return {
    ...code,
    hits,
    handoff: hits.length > 0,
    priority: urgency === 'high' ? higherPriority(bumped, 'high') : bumped,
  };
}

// ---------------------------------------------------------------- 判定

const intentOf = (value: TriageOutput['primaryIntent']): Intent | null =>
  value === 'none' ? null : value;

export function decideTriage(
  output: TriageOutput,
  letter: TriageLetter,
  code: TriageCodeSignals,
): TriageDecision {
  const source = `${letter.subject}\n${letter.body}`;
  const intent = intentOf(output.primaryIntent);
  const second = intentOf(output.secondaryIntent);
  const secondaryIntent = intent && second !== intent ? second : null;

  const { language, confident } = code.language;
  const detected = confident ? language : null;
  const finalLanguage = detected ?? output.language;
  const overrides: TriageOverride[] = finalLanguage === output.language ? [] : ['language'];

  const urgency = urgencyOf(
    output.deadline,
    source,
    dateInTimeZone(letter.receivedAt, letter.timeZone),
  );
  const modelHits = modelRiskHits(output, source);
  // 检测库没把握、模型判出英西以外的语言：按无法处理的内容（R-LG-02；把握高的在 ① 短路已拦下）
  if (!SUPPORTED_LETTER_LANGUAGES.includes(finalLanguage)) {
    modelHits.push({
      code: UNPROCESSABLE_SIGNAL,
      excerpt: '',
      source: 'model',
      detail: 'unsupported_language',
      language: finalLanguage,
    });
  }
  const risk = withModelRisk(code.risk, modelHits, urgency.urgency);
  const certain = output.certainty === 'certain';
  const conflict =
    intent !== null && keywordIntentConflict(code.risk.intents, intent, secondaryIntent);
  const ruled = [intent, secondaryIntent].find((i) => intentRuleHandsOff(i, letter.channel));

  return {
    intent,
    intentExcerpt: intent ? locateExcerpt(source, output.primaryExcerpt) : null,
    secondaryIntent,
    secondaryExcerpt: secondaryIntent ? locateExcerpt(source, output.secondaryExcerpt) : null,
    sentiment: output.sentiment,
    language: finalLanguage,
    ...urgency,
    certain,
    conflict,
    consistency: consistencyOf({ certain, conflict }),
    risk,
    missingFacts: output.missingFacts.map(({ type, excerpt }) => ({
      type,
      excerpt: locateExcerpt(source, excerpt),
    })),
    customerMaterials: [...new Set(output.customerMaterials)],
    reportsNotReceived: output.reportsNotReceived,
    reason: output.reason,
    overrides,
    incomplete: false,
    handoff: risk.handoff
      ? { reason: 'risk_signal', note: null }
      : intent === null
        ? { reason: 'intent_unknown', note: null }
        : ruled
          ? { reason: 'intent_rule', note: intentRuleNote(ruled) }
          : null,
  };
}

/** R-SD-05 的一致性系数（规格 4.1 ③b）：意图判断与关键词规则冲突、模型给「不确定」各乘 0.8 */
export function consistencyOf(input: {
  readonly certain: boolean;
  readonly conflict: boolean;
}): number {
  const factors = [input.certain, !input.conflict].filter((ok) => !ok).length;
  return Math.round(CONSISTENCY_FACTOR ** factors * 100) / 100;
}

// ---------------------------------------------------------------- 物流改判

/** 要不要取订单事实：主意图为订单查询（可能改判），或为未收到与异常（AI 分析卡「依据来信与订单」） */
export function needsOrderFacts(decision: Pick<TriageDecision, 'intent'>): boolean {
  return decision.intent === 'order_status' || decision.intent === 'not_received';
}

/** 订单事实里判物流要看的几项（order 的 OrderFacts） */
export type LogisticsFacts = Pick<OrderFacts, 'asOf' | 'tracking' | 'expectedDelivery'>;

/** 物流出了哪种异常；没有为 null，看不出来（轨迹都没取到）为 'unknown' */
export function logisticsOverride(
  facts: LogisticsFacts | null,
  reportsNotReceived: boolean,
): LogisticsOverride | 'unknown' | null {
  const packages = facts?.tracking.filter((t) => t.state === 'available') ?? [];
  if (!facts || packages.length === 0) return 'unknown';
  const asOf = new Date(facts.asOf);
  const onTheWay = packages.filter((t) => t.deliveredAt === null);
  if (reportsNotReceived && onTheWay.length < packages.length) return 'delivered_not_received';
  const stalled = onTheWay.some((t) => {
    const last = t.events.at(-1);
    return last !== undefined && businessDaysBetween(asOf, new Date(last.at)) >= STALLED_DAYS;
  });
  if (stalled) return 'stalled';
  const { platform, carrier } = facts.expectedDelivery;
  const expected = platform?.by ?? carrier?.to ?? carrier?.from ?? null;
  if (onTheWay.length > 0 && expected && businessDaysBetween(asOf, new Date(expected)) > 0) {
    return 'overdue';
  }
  // 有的单号取到了、有的没取到，取到的都正常：看不全
  return packages.length < facts.tracking.length ? 'unknown' : null;
}

/**
 * 取到订单事实之后的改判（AC-AI-33，只此单向）：主意图为订单查询、物流异常 → 未收到与异常。facts 为 null：没有关联订单，或事实取不到。
 * 取不到轨迹的不改判、记「信息不全」（E-33）
 */
export function applyLogistics(
  decision: TriageDecision,
  facts: LogisticsFacts | null,
): TriageDecision {
  if (decision.intent !== 'order_status') return decision;
  const override = logisticsOverride(facts, decision.reportsNotReceived);
  if (override === null) return decision;
  if (override === 'unknown') return { ...decision, incomplete: true };
  return {
    ...decision,
    intent: 'not_received',
    secondaryIntent: decision.secondaryIntent === 'not_received' ? null : decision.secondaryIntent,
    secondaryExcerpt:
      decision.secondaryIntent === 'not_received' ? null : decision.secondaryExcerpt,
    overrides: [...decision.overrides, override],
  };
}

// ---------------------------------------------------------------- 转人工的说明（N-C4 过渡）

const overrideWords: Record<LogisticsOverride, string> = {
  stalled: `物流停滞满 ${STALLED_DAYS} 天`,
  overdue: '已过预计送达',
  delivered_not_received: '显示签收但客户说没收到',
};

/**
 * 分诊结果写成一句（工单的转人工说明）：「未收到与异常（次意图：订单查询）· 负面 · 紧急度高」，物流改判、判断不确定、与关键词规则冲突、
 * 信息不全的接在后面写明
 */
export function triageNote(decision: TriageDecision): string {
  const intent = decision.intent ? intentLabels[decision.intent] : '无法识别意图';
  const secondary = decision.secondaryIntent
    ? `（次意图：${intentLabels[decision.secondaryIntent]}）`
    : '';
  const logistics = decision.overrides.find((o): o is LogisticsOverride => o !== 'language');
  return [
    `${intent}${secondary}`,
    sentimentLabels[decision.sentiment],
    `紧急度${ticketUrgencyLabels[decision.urgency]}`,
    ...(logistics ? [`代码改判：${overrideWords[logistics]}`] : []),
    ...(decision.conflict ? ['意图判断与关键词规则冲突'] : []),
    ...(decision.certain ? [] : ['模型给「不确定」']),
    ...(decision.incomplete ? ['物流轨迹取不到，信息不全'] : []),
  ].join(' · ');
}
