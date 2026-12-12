import {
  predraftRiskSignals,
  type PredraftRiskSignal,
  type RiskSignalCode,
} from '@forcome/contracts';
import type {
  AfterSendExecutor,
  DraftAction,
  DraftSource,
  HandoffReason,
  Intent,
  RecommendReason,
  ReplyCheckItem,
  SendDecision,
  SendModeReason,
} from '@forcome/contracts';
import { ACTION_META, INTENT_FLOWS } from './intent-flow';

/*
 * 起草之后由代码判的几件事（规格 4.1 ③e ⑤、4.2 左列、R-SD-05、PRD 5.2；合并期待办 21）。都是纯函数：计算 ② 调一次，提交段按当前值
 * 再调一次（N-M1），自动发送到点时（4.7，第 49 张）再调一次——三处同一个函数；第 44 张的回归直接调。
 * - 置信度 = 依据齐全度 × 采纳率因子 × 一致性系数，取整到百分数；不用模型自报的数，界面不显示，只用于第 2、4 条与知识缺口（低于 60%）。
 * - 推荐版：依次取检查全部通过的、依据齐全度高的、模型给出的顺序靠前的（C-03）。
 * - 发送方式五条按顺序命中即停；判定理由列出命中的那一条与第 4 条没满足的各项（R-AI-02「待审草稿时写为什么没有自动发送」）。
 *   发送配置（P19 三态、阈值、暂停、熔断、按店铺降回，ai.send_config 第 47 张）建好之前一律「关」（SEND_CONFIG_OFF）：上线时全部
 *   意图的自动发送为关（PRD 5.2 表下）。
 */

/** 置信度低于它进知识缺口（R-KB-04）；也是 I30 ③「AI 没把握」的门槛 */
export const LOW_CONFIDENCE = 60;
/** 第 2 条：改写一次后仍有未通过项且置信度低于它 → 转人工 */
export const CHECK_FAILED_HANDOFF_BELOW = 50;
/** 采纳率因子：近 30 天样本不到这么多封取 1 */
export const ADOPTION_MIN_SAMPLES = 50;
/** 采纳率的统计窗口（天） */
export const ADOPTION_WINDOW_DAYS = 30;

export function adoptionFactor(stats: {
  readonly samples: number;
  readonly adopted: number;
}): number {
  if (stats.samples < ADOPTION_MIN_SAMPLES) return 1;
  return stats.adopted / stats.samples;
}

export function confidenceOf(input: {
  /** 依据齐全度（0–1） */
  readonly completeness: number;
  readonly adoption: { readonly samples: number; readonly adopted: number };
  /** 一致性系数（③b：1、0.8、0.64） */
  readonly consistency: number;
}): number {
  return Math.round(input.completeness * adoptionFactor(input.adoption) * input.consistency * 100);
}

/** 推荐版（C-03）：返回下标与怎么选出来的 */
export function recommendVersion(
  versions: readonly { readonly checkPassed: boolean; readonly basisScore: number }[],
): { readonly index: number; readonly reason: RecommendReason } {
  if (versions.length <= 1) return { index: 0, reason: 'only_version' };
  const indexed = versions.map((v, index) => ({ ...v, index }));
  const passed = indexed.filter((v) => v.checkPassed);
  const pool = passed.length > 0 ? passed : indexed;
  const narrowedByCheck = passed.length > 0 && passed.length < versions.length;
  const best = Math.max(...pool.map((v) => v.basisScore));
  const top = pool.filter((v) => v.basisScore === best);
  const reason: RecommendReason =
    top.length < pool.length ? 'basis' : narrowedByCheck ? 'checks_passed' : 'order';
  return { index: top[0]!.index, reason };
}

/** 意图的发送配置（P19 发送方式，第 47 张建表；在那之前用 SEND_CONFIG_OFF） */
export interface SendConfigView {
  /** 关 · 试运行 50% · 全量 */
  readonly mode: 'off' | 'trial' | 'full';
  /** 试运行时这张工单落在哪一侧（R-SD-02：按工单号确定性分成两半） */
  readonly trialSide: 'auto' | 'review';
  /** 置信度阈值（百分数） */
  readonly threshold: number;
  readonly paused: boolean;
  readonly breaker: boolean;
  /** 「意图 × 店铺」降回待审草稿（R-ST-05） */
  readonly storeDowngraded: boolean;
}

export const SEND_CONFIG_OFF: SendConfigView = {
  mode: 'off',
  trialSide: 'review',
  threshold: 90,
  paused: false,
  breaker: false,
  storeDowngraded: false,
};

/** R-SD-07 的三个条件 */
export interface Sd07Conditions {
  readonly negative: boolean;
  readonly otherOpenTickets: boolean;
  readonly repeatOnce: boolean;
}

export interface SendModeInput {
  /** 第 1 条：已判出的转人工原因（风险信号、意图规则、无法识别意图、生产厂与其他供应商）；没有为 null */
  readonly handoff: HandoffReason | null;
  readonly source: DraftSource;
  /** 备用模型出的（E-03） */
  readonly fallbackModel: boolean;
  /** 置信度（百分数） */
  readonly confidence: number;
  /** 依据齐全（齐全度 = 1） */
  readonly basisComplete: boolean;
  /** 推荐版 */
  readonly recommended: {
    readonly label: string;
    /** 检查没过的项（改写之后的） */
    readonly failedItems: readonly ReplyCheckItem[];
    /** 5 项都通过（模型不可用记 unavailable 的不算） */
    readonly checksAllPassed: boolean;
    /** 改写过一次 */
    readonly rewritten: boolean;
    /** 正文对客户有承诺（补偿、补发、退款、时限） */
    readonly commitment: boolean;
    /** 审批项的动作 */
    readonly approvalActions: readonly DraftAction[];
    /** 「发出后 · 不需审批」的动作与谁做 */
    readonly afterSend: readonly {
      readonly action: DraftAction;
      readonly executor: AfterSendExecutor | null;
    }[];
  };
  readonly intent: Intent | null;
  readonly config: SendConfigView;
  readonly sd07: Sd07Conditions;
  /** R-SD-07 三个开关（P19，默认全开） */
  readonly sd07Switches: Sd07Conditions;
  /** 工单有注入嫌疑（S-12） */
  readonly injectionSuspected: boolean;
}

/** 发送方式五条（PRD 5.2；见文件头） */
export function decideSendMode(input: SendModeInput): SendDecision {
  const none = { recommended: null, failedItems: [] as ReplyCheckItem[] };
  // 第 1 条（风险工单的参考草稿也在这里：仍是转人工，永不自动发送）
  if (input.handoff !== null || input.source === 'risk_ticket') {
    return {
      mode: 'handoff',
      rule: 1,
      reasons: input.source === 'risk_ticket' ? ['risk_ticket'] : [],
      ...none,
    };
  }
  const rec = input.recommended;
  // 第 2 条
  if (
    rec.rewritten &&
    rec.failedItems.length > 0 &&
    input.confidence < CHECK_FAILED_HANDOFF_BELOW
  ) {
    return {
      mode: 'handoff',
      rule: 2,
      reasons: ['check_failed_low_confidence'],
      recommended: null,
      failedItems: [...rec.failedItems],
    };
  }
  // 第 4 条逐项（第 3 条命中时也列出来，AI 分析卡写「未放开自动发送；A 版承诺补发…」）
  const unmet: SendModeReason[] = [];
  const config = input.config;
  const locked = input.intent !== null && INTENT_FLOWS[input.intent].autoSendLocked;
  if (config.mode === 'off' || locked || input.intent === null) unmet.push('not_enabled');
  else if (config.mode === 'trial' && config.trialSide === 'review')
    unmet.push('trial_review_side');
  if (config.paused) unmet.push('paused');
  if (config.breaker) unmet.push('breaker');
  if (config.storeDowngraded) unmet.push('store_downgraded');
  if (input.confidence < config.threshold) unmet.push('below_threshold');
  if (!input.basisComplete) unmet.push('basis_incomplete');
  if (!rec.checksAllPassed) unmet.push('check_not_passed');
  if (rec.afterSend.some((line) => line.executor === 'agent')) unmet.push('human_after_send');
  const sw = input.sd07Switches;
  if (sw.negative && input.sd07.negative) unmet.push('sd07_negative');
  if (sw.otherOpenTickets && input.sd07.otherOpenTickets) unmet.push('sd07_other_open');
  if (sw.repeatOnce && input.sd07.repeatOnce) unmet.push('sd07_repeat_once');
  if (input.injectionSuspected) unmet.push('injection_suspected');
  if (input.fallbackModel) unmet.push('fallback_model');
  // 上线补跑的结果只会是待审草稿或转人工（规格 4.1）；坐席发起的永不自动发送（R-DF-03）
  if (input.source === 'launch_rerun') unmet.push('launch_rerun');

  // 第 3 条
  const rule3: SendModeReason[] = [];
  if (rec.approvalActions.length > 0) rule3.push('approval_items');
  else if (rec.commitment) rule3.push('commitment');
  if (rec.approvalActions.some((action) => ACTION_META[action].cashOut)) rule3.push('cash_out');
  if (rule3.length > 0) {
    return {
      mode: 'pending_review',
      rule: 3,
      reasons: [...unmet.filter((r) => CONFIG_REASONS.has(r)), ...rule3],
      recommended: { label: rec.label, actions: [...rec.approvalActions] },
      failedItems: [...rec.failedItems],
    };
  }
  if (unmet.length === 0 && input.source !== 'agent_requested') {
    return { mode: 'auto_send', rule: 4, reasons: [], ...none };
  }
  return {
    mode: 'pending_review',
    rule: 5,
    reasons: unmet,
    recommended: null,
    failedItems: [...rec.failedItems],
  };
}

/** 第 3 条命中时理由里还写的配置一级的原因（「「未收到与异常」未放开自动发送；A 版承诺补发，审阅后提交审批。」） */
const CONFIG_REASONS: ReadonlySet<SendModeReason> = new Set([
  'not_enabled',
  'trial_review_side',
  'paused',
  'breaker',
  'store_downgraded',
]);

/**
 * 风险工单要不要预先起草参考草稿（R-RS、K15「命中后预先起草」）：命中的信号里有一个是四类之一（平台风险、要求真人、重复联系 2 次、
 * 高价值）且它的开关开着；命中了不起草的信号（安全事故、疑似提示注入、无法处理的内容）的一律不起草
 */
export function referenceDraftWanted(
  hits: readonly { readonly code: RiskSignalCode }[],
  predraft: Readonly<Record<PredraftRiskSignal, boolean>>,
): boolean {
  if (hits.length === 0) return false;
  const isPredraft = (code: RiskSignalCode): code is PredraftRiskSignal =>
    (predraftRiskSignals as readonly string[]).includes(code);
  if (hits.some((hit) => !isPredraft(hit.code))) return false;
  return hits.some((hit) => isPredraft(hit.code) && predraft[hit.code]);
}
