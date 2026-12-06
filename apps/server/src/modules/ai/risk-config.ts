import {
  predraftRiskSignals,
  riskSignalCodes,
  riskSignalPriorities,
  switchableRiskSignals,
  type PredraftRiskSignal,
  type RiskSignalCode,
  type RiskSignalRow,
  type RiskSignalSettings,
  type RiskSignalSettingsUpdate,
} from '@forcome/contracts';
import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { recordAudit, type Actor, type DbExecutor, type Tx } from '../core';
import { keywordSignals, keywordsOf, type KeywordSignal } from './risk-keywords';
import { DEFAULT_RISK_SIGNAL_CONFIG, type RiskSignalConfigView } from './risk-signals';
import { pipelineRun, riskSignalConfig } from './schema';

/*
 * P19「风险信号」页签（K15）的读写（规格 3.8 ai.risk_signal_config，PRD 7.4、P19；合并期待办 16）：
 * - 读：7 个信号按原型顺序，锁定与否、开关、命中后预先起草、关键词清单（只读）、可关的两类的关闭影响（近 30 天只因这个信号转人工的
 *   来信封数）与改阈值的影响要用的金额（近 30 天每封来信高价值判定所依据的较大金额，只取没有别的信号的）。影响按流水线运行记录的
 *   结果算（每封来信取最近一次提交的那一次，ai 自己的表）。
 * - 写：整份提交、带 version（别人先保存过 409，G7）；改了才记审计「修改风险信号」（前后值为可改的几项）。
 */

const CONFIG_ID = 'risk_signals';
/** 关闭影响与改阈值影响按近 30 天算 */
const IMPACT_DAYS = 30;

type ConfigRow = typeof riskSignalConfig.$inferSelect;

function viewOf(row: ConfigRow | undefined): RiskSignalConfigView & { readonly version: number } {
  if (!row) return { ...DEFAULT_RISK_SIGNAL_CONFIG, version: 1 };
  return {
    repeatContactEnabled: row.repeatContactEnabled,
    highValueEnabled: row.highValueEnabled,
    highValueThresholdUsd: row.highValueThresholdUsd,
    predraft: {
      platform_risk: row.predraftPlatformRisk,
      repeat_contact: row.predraftRepeatContact,
      high_value: row.predraftHighValue,
      human_requested: row.predraftHumanRequested,
    },
    version: row.version,
  };
}

/** K15 的当前值（计算 ① 前置快照读它，读而不锁） */
export async function loadRiskSignalConfig(
  db: DbExecutor,
): Promise<RiskSignalConfigView & { readonly version: number }> {
  const [row] = await db.select().from(riskSignalConfig).where(eq(riskSignalConfig.id, CONFIG_ID));
  return viewOf(row);
}

/** 运行记录结果里风险信号那一段（pipeline.ts 写，见 riskResultOf） */
interface RiskResult {
  readonly hits?: readonly string[];
  readonly amounts?: { readonly orderUsd: string | null; readonly lifetimeUsd: string | null };
}

/** 近 30 天每封来信最近一次提交的风险结果 */
async function recentRiskResults(db: DbExecutor, now: Date): Promise<RiskResult[]> {
  const since = new Date(now.getTime() - IMPACT_DAYS * 24 * 60 * 60 * 1000);
  const rows = await db
    .selectDistinctOn([pipelineRun.messageId], {
      risk: sql<RiskResult | null>`${pipelineRun.result} -> 'risk'`,
    })
    .from(pipelineRun)
    .where(and(eq(pipelineRun.status, 'done'), gte(pipelineRun.finishedAt, since)))
    .orderBy(pipelineRun.messageId, desc(pipelineRun.finishedAt));
  return rows.flatMap((row) => (row.risk ? [row.risk] : []));
}

/** 只因这个信号转人工（没有别的信号）的封数：关掉它就不转人工了 */
function onlyBecauseOf(results: readonly RiskResult[], code: RiskSignalCode): number {
  return results.filter((r) => r.hits?.length === 1 && r.hits[0] === code).length;
}

/** 没有别的信号（高价值以外）的来信高价值判定依据的较大金额（美元） */
function highValueAmounts(results: readonly RiskResult[]): number[] {
  return results.flatMap((r) => {
    if ((r.hits ?? []).some((code) => code !== 'high_value')) return [];
    const values = [r.amounts?.orderUsd, r.amounts?.lifetimeUsd]
      .filter((v): v is string => typeof v === 'string')
      .map(Number);
    return values.length > 0 ? [Math.max(...values)] : [];
  });
}

const isKeywordSignal = (code: RiskSignalCode): code is KeywordSignal =>
  (keywordSignals as readonly string[]).includes(code);
const isPredraft = (code: RiskSignalCode): code is PredraftRiskSignal =>
  (predraftRiskSignals as readonly string[]).includes(code);
const isSwitchable = (code: RiskSignalCode) =>
  (switchableRiskSignals as readonly string[]).includes(code);

/** GET /api/settings/rules/risk-signals */
export async function riskSignalSettings(db: DbExecutor, now: Date): Promise<RiskSignalSettings> {
  const config = await loadRiskSignalConfig(db);
  const results = await recentRiskResults(db, now);
  const enabledOf = (code: RiskSignalCode) =>
    code === 'repeat_contact'
      ? config.repeatContactEnabled
      : code === 'high_value'
        ? config.highValueEnabled
        : true;
  const signals: RiskSignalRow[] = riskSignalCodes.map((code) => ({
    code,
    priority: riskSignalPriorities[code],
    locked: !isSwitchable(code),
    enabled: enabledOf(code),
    predraft: isPredraft(code) ? config.predraft[code] : null,
    keywords: isKeywordSignal(code)
      ? keywordsOf(code).map((k) => ({ language: k.language, word: k.word, intent: k.intent }))
      : null,
    handoffs30d: isSwitchable(code) ? onlyBecauseOf(results, code) : null,
  }));
  return {
    version: config.version,
    now: now.toISOString(),
    highValueThresholdUsd: config.highValueThresholdUsd,
    highValueAmounts30d: highValueAmounts(results),
    signals,
  };
}

/** 保存 K15 被拒：别人先保存过 */
export class RiskSignalConfigConflictError extends Error {
  constructor() {
    super('风险信号的设置刚被别人改过，没有保存，请刷新后重改');
    this.name = 'RiskSignalConfigConflictError';
  }
}

/** PUT /api/settings/rules/risk-signals：按 version 乐观并发；改了才记审计 */
export async function saveRiskSignalConfig(
  tx: Tx,
  actor: Actor,
  update: RiskSignalSettingsUpdate,
): Promise<void> {
  const [row] = await tx.db
    .select()
    .from(riskSignalConfig)
    .where(eq(riskSignalConfig.id, CONFIG_ID))
    .for('update');
  const current = viewOf(row);
  if (!row || current.version !== update.version) throw new RiskSignalConfigConflictError();
  const before = {
    repeatContactEnabled: current.repeatContactEnabled,
    highValueEnabled: current.highValueEnabled,
    highValueThresholdUsd: current.highValueThresholdUsd,
    predraft: { ...current.predraft },
  };
  const after = {
    repeatContactEnabled: update.repeatContactEnabled,
    highValueEnabled: update.highValueEnabled,
    highValueThresholdUsd: update.highValueThresholdUsd,
    predraft: { ...update.predraft },
  };
  if (JSON.stringify(before) === JSON.stringify(after)) return;
  await tx.db
    .update(riskSignalConfig)
    .set({
      repeatContactEnabled: after.repeatContactEnabled,
      highValueEnabled: after.highValueEnabled,
      highValueThresholdUsd: after.highValueThresholdUsd,
      predraftPlatformRisk: after.predraft.platform_risk,
      predraftRepeatContact: after.predraft.repeat_contact,
      predraftHighValue: after.predraft.high_value,
      predraftHumanRequested: after.predraft.human_requested,
      updatedAt: tx.now,
      updatedById: actor.kind === 'member' ? actor.memberId : null,
      version: sql`${riskSignalConfig.version} + 1`,
    })
    .where(eq(riskSignalConfig.id, CONFIG_ID));
  await recordAudit(tx, actor, {
    action: 'setting.risk_signals',
    objectType: 'setting',
    objectId: CONFIG_ID,
    objectLabel: '处理规则 · 风险信号',
    before,
    after,
  });
}
