import {
  HIGH_VALUE_USD_RANGE,
  predraftRiskSignals,
  riskSignalLabels,
  type PredraftRiskSignal,
  type RiskSignalCode,
  type RiskSignalSettings,
  type RiskSignalSettingsUpdate,
} from '@forcome/contracts';
import { RISK } from './p19-copy';

/*
 * P19「风险信号」页签（K15）的编辑（合并期待办 16）：页面上的值（表单）与上次保存的值比出几项修改（保存栏的计数与摘要），
 * 保存时整份提交、带 version。摘要的写法同审计（P27「字段：前 → 后」，contracts audit-describe 的 riskSignalSettings）。
 */

/** 可改的几项 */
export type RiskForm = Omit<RiskSignalSettingsUpdate, 'version'>;

function rowOf(settings: RiskSignalSettings, code: RiskSignalCode) {
  return settings.signals.find((signal) => signal.code === code);
}

/** 读到的 K15 → 表单 */
export function riskFormOf(settings: RiskSignalSettings): RiskForm {
  const predraft = Object.fromEntries(
    predraftRiskSignals.map((code) => [code, rowOf(settings, code)?.predraft ?? true]),
  ) as Record<PredraftRiskSignal, boolean>;
  return {
    repeatContactEnabled: rowOf(settings, 'repeat_contact')?.enabled ?? true,
    highValueEnabled: rowOf(settings, 'high_value')?.enabled ?? true,
    highValueThresholdUsd: settings.highValueThresholdUsd,
    predraft,
  };
}

const onOff = (value: boolean) => (value ? '开' : '关');

/** 改了的几项（K15 的顺序），每项一行「字段：前 → 后」 */
export function riskChangeLines(saved: RiskForm, form: RiskForm): string[] {
  const lines: string[] = [];
  const predraft = (code: PredraftRiskSignal) => {
    if (saved.predraft[code] !== form.predraft[code]) {
      lines.push(
        `${riskSignalLabels[code]} · ${RISK.predraft}：${onOff(saved.predraft[code])} → ${onOff(form.predraft[code])}`,
      );
    }
  };
  predraft('platform_risk');
  if (saved.repeatContactEnabled !== form.repeatContactEnabled) {
    lines.push(
      `${riskSignalLabels.repeat_contact}：${onOff(saved.repeatContactEnabled)} → ${onOff(form.repeatContactEnabled)}`,
    );
  }
  predraft('repeat_contact');
  if (saved.highValueEnabled !== form.highValueEnabled) {
    lines.push(
      `${riskSignalLabels.high_value}：${onOff(saved.highValueEnabled)} → ${onOff(form.highValueEnabled)}`,
    );
  }
  if (saved.highValueThresholdUsd !== form.highValueThresholdUsd) {
    lines.push(`高价值阈值：$${saved.highValueThresholdUsd} → $${form.highValueThresholdUsd}`);
  }
  predraft('high_value');
  predraft('human_requested');
  return lines;
}

/** 保存的请求体 */
export function riskUpdateOf(form: RiskForm, version: number): RiskSignalSettingsUpdate {
  return { version, ...form, predraft: { ...form.predraft } };
}

/** 阈值输入框里的字：1–100000 的整数（美元），不是时为 null */
export function parseThreshold(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return value >= HIGH_VALUE_USD_RANGE.min && value <= HIGH_VALUE_USD_RANGE.max ? value : null;
}
