import {
  DEFAULT_HIGH_VALUE_USD,
  higherPriority,
  priorityRank,
  raisePriority,
  riskSignalCodes,
  riskSignalPriorities,
  type HighValueBasis,
  type Intent,
  type PredraftRiskSignal,
  type RiskSignalHit,
  type TicketPriority,
} from '@forcome/contracts';
import Big from 'big.js';
import { excerptAround } from './keyword-match';
import { scanKeywords } from './risk-keywords';

/*
 * 代码风险信号（规格 4.1 ②「代码风险信号与语言（计算 ①）」，PRD 7.4、R-TK-03；合并期待办 16）：计算 ① 前置快照上的纯函数，
 * 不读库、不调模型，回归与回放直接造快照算（C-4）。
 * - 关键词规则（安全事故、平台风险、疑似提示注入、要求真人）：扫本封正文（剥掉引用之后），每个命中的信号带最早命中那句的原文
 *   片段、命中位置与类别，来源「关键词规则」。
 * - 重复联系（K15 开着）：次数 ≥ 2 → 信号「重复联系」（紧急）；次数为 1 不拦截，只升一级。K15 关掉时次数 ≥ 2 按 1 处理
 *   （只升一级、不转人工、不提醒；协调者 2026-12-06 定）。
 * - 高价值（K15 开着）：订单金额或客户累计消费超过阈值（不含等于）→ 信号「高价值」（高）；横幅优先写累计消费（原型 I29），
 *   累计读不到时按本单判、记一笔说明（spend_unavailable，写进运行记录）。
 * - 优先级：命中的信号中最高的一级，没有为普通；重复联系 1 次在此之上升一级（7.4「优先级与紧急度」）。写回工单时只升不降、
 *   从已关闭重开的按这封重算（nextPriority，ADR 0014 第 10 片修订）。
 * - 无法处理的内容（语言、乱码、只有附件）由第 15 张的规则判；模型一侧的信号（含疑似提示注入）由第 18 张接上，经 unionRiskHits
 *   取并集。
 */

/** K15 的开关与阈值（ai.risk_signal_config 的当前值） */
export interface RiskSignalConfigView {
  readonly repeatContactEnabled: boolean;
  readonly highValueEnabled: boolean;
  readonly highValueThresholdUsd: number;
  readonly predraft: Readonly<Record<PredraftRiskSignal, boolean>>;
}

/** 出厂设置：两个可关的信号都开着、阈值 $300、四类都预先起草 */
export const DEFAULT_RISK_SIGNAL_CONFIG: RiskSignalConfigView = {
  repeatContactEnabled: true,
  highValueEnabled: true,
  highValueThresholdUsd: DEFAULT_HIGH_VALUE_USD,
  predraft: { platform_risk: true, repeat_contact: true, high_value: true, human_requested: true },
};

/** 计算 ① 前置快照里风险信号要的几项（规格 4.0「计算 ① 的输入」） */
export interface RiskInputs {
  /** 本封正文（剥掉引用与签名之后） */
  readonly body: string;
  /** 工单当前的重复联系次数（ticket.getRepeatContactCount，已含本封） */
  readonly repeatContactCount: number;
  /** 本单的订单金额（美元，两位小数）；没关联订单或读不到金额为空 */
  readonly orderAmountUsd: string | null;
  /** 客户累计消费（美元，两位小数）；读不到为空 */
  readonly lifetimeSpendUsd: string | null;
  /** 累计消费读不到（缺汇率等）：不按累计判，记一笔说明 */
  readonly spendUnavailable: boolean;
  readonly config: RiskSignalConfigView;
  /** 关键词清单的版本（写进运行记录，回放时核对） */
  readonly keywordListVersion: string;
}

/** 算的过程中要记下的说明（写进运行记录） */
export type RiskNote = 'spend_unavailable';

export interface RiskAssessment {
  /** 命中的信号：优先级高的在前，同级按 K15 的顺序 */
  readonly hits: readonly RiskSignalHit[];
  /** 有命中即转人工（原因 risk_signal） */
  readonly handoff: boolean;
  /** 算出的优先级（写回工单前还要按 nextPriority 与当前值比） */
  readonly priority: TicketPriority;
  /** 重复联系 1 次（或 K15 关掉时 ≥ 2）：升了一级 */
  readonly bumped: boolean;
  readonly repeatContactCount: number;
  /** 命中的词带的意图标注 */
  readonly intents: readonly Intent[];
  /** 判高价值用的两个数（照快照原样；K15 改阈值的影响按它算） */
  readonly orderAmountUsd: string | null;
  readonly lifetimeSpendUsd: string | null;
  readonly notes: readonly RiskNote[];
  readonly keywordListVersion: string;
}

const SIGNAL_ORDER = new Map(riskSignalCodes.map((code, index) => [code, index]));

/** 命中按优先级从高到低、同级按 K15 的顺序排 */
export function sortRiskHits(hits: readonly RiskSignalHit[]): RiskSignalHit[] {
  return [...hits].sort(
    (a, b) =>
      priorityRank(riskSignalPriorities[b.code]) - priorityRank(riskSignalPriorities[a.code]) ||
      SIGNAL_ORDER.get(a.code)! - SIGNAL_ORDER.get(b.code)!,
  );
}

function highValueHit(inputs: RiskInputs): RiskSignalHit | null {
  const { config } = inputs;
  if (!config.highValueEnabled) return null;
  const threshold = new Big(config.highValueThresholdUsd);
  const over = (amount: string | null) => amount !== null && new Big(amount).gt(threshold);
  // 横幅优先写累计消费（原型 I29「累计消费 $386，超过阈值 $300」）；累计读不到或没超过时看本单
  const lifetime = inputs.spendUnavailable ? null : inputs.lifetimeSpendUsd;
  const basis: HighValueBasis | null = over(lifetime)
    ? 'lifetime'
    : over(inputs.orderAmountUsd)
      ? 'order'
      : null;
  if (!basis) return null;
  return {
    code: 'high_value',
    excerpt: '',
    source: 'code',
    highValue: {
      basis,
      amountUsd: (basis === 'lifetime' ? lifetime : inputs.orderAmountUsd)!,
      thresholdUsd: config.highValueThresholdUsd,
    },
  };
}

/** 代码风险信号（见文件头） */
export function assessRiskSignals(inputs: RiskInputs): RiskAssessment {
  const scan = scanKeywords(inputs.body);
  const hits: RiskSignalHit[] = scan.signals.map((signal) => {
    const { excerpt, highlight } = excerptAround(inputs.body, signal);
    return {
      code: signal.signal,
      excerpt,
      highlight: [highlight[0], highlight[1]],
      source: 'keyword',
      topic: signal.entry.topic,
    };
  });

  const count = inputs.repeatContactCount;
  const repeatSignal = inputs.config.repeatContactEnabled && count >= 2;
  if (repeatSignal) {
    hits.push({ code: 'repeat_contact', excerpt: '', source: 'code', repeatCount: count });
  }
  const bumped = !repeatSignal && count >= 1;

  const highValue = highValueHit(inputs);
  if (highValue) hits.push(highValue);

  const sorted = sortRiskHits(hits);
  const top = sorted.reduce<TicketPriority>(
    (priority, hit) => higherPriority(priority, riskSignalPriorities[hit.code]),
    'normal',
  );
  const notes: RiskNote[] = inputs.spendUnavailable ? ['spend_unavailable'] : [];
  return {
    hits: sorted,
    handoff: sorted.length > 0,
    priority: bumped ? raisePriority(top) : top,
    bumped,
    repeatContactCount: count,
    intents: scan.intents,
    orderAmountUsd: inputs.orderAmountUsd,
    lifetimeSpendUsd: inputs.spendUnavailable ? null : inputs.lifetimeSpendUsd,
    notes,
    keywordListVersion: inputs.keywordListVersion,
  };
}

/**
 * 写回工单的优先级（协调者 2026-12-06 定，ADR 0014 第 10 片修订）：只升不降——取当前与算出的较高者，坐席或客服主管调高的、
 * 上一封升上去的都不会被这一封降下来；从已关闭重开的工单不继承上一轮的优先级，按这封算出的来
 */
export function nextPriority(input: {
  readonly current: TicketPriority;
  readonly computed: TicketPriority;
  readonly reopenedFromClosed: boolean;
}): TicketPriority {
  return input.reopenedFromClosed ? input.computed : higherPriority(input.current, input.computed);
}

/**
 * ③b「意图判断与关键词规则冲突」（规格 4.1 ③b、R-SD-05，S-14）：带意图标注的词命中了某个意图，而模型的主意图与次意图都不是它。
 * 第 18 张算一致性系数时用
 */
export function keywordIntentConflict(
  keywordIntents: readonly Intent[],
  primary: Intent,
  secondary: Intent | null,
): boolean {
  return keywordIntents.some((intent) => intent !== primary && intent !== secondary);
}

/**
 * 代码信号与模型信号取并集（PRD 7.4「关键词规则与模型并行判定、结果取并集」，S-12）：同一个信号两边都命中的来源记「两者」，
 * 片段与命中位置用关键词那边的（能标出命中的词）；只有一边命中的照那一边。第 18 张接上分诊后用
 */
export function unionRiskHits(
  code: readonly RiskSignalHit[],
  model: readonly RiskSignalHit[],
): RiskSignalHit[] {
  const merged = new Map(code.map((hit) => [hit.code, hit]));
  for (const hit of model) {
    const existing = merged.get(hit.code);
    if (!existing) {
      merged.set(hit.code, { ...hit, source: 'model' });
    } else if (existing.source === 'keyword') {
      merged.set(hit.code, { ...existing, source: 'both' });
    }
  }
  return sortRiskHits([...merged.values()]);
}
