import {
  MIN_OUTPUT_TOKENS_WITH_THINKING,
  MODEL_OUTPUT_TOKENS_MAX,
  MODEL_OUTPUT_TOKENS_MIN,
  MODEL_TIMEOUT_SECONDS_MAX,
  MODEL_TIMEOUT_SECONDS_MIN,
  modelThinkingLabels,
  NO_FALLBACK_LABEL,
  type ModelUse,
  type ModelUseEdit,
  type ModelUseRow,
} from '@forcome/contracts';
import { CHANGE_LINE, DRAWER_ERRORS, FIELD_NAMES } from './p25-copy';

/*
 * P25 的待保存修改（K28「确定」后进吸底保存栏，K6）：按用途记一份改后的值（带开始改时的行版本，保存时做乐观并发）；
 * 改回原值的用途不算修改。修改数按改了的字段数（「有 N 项未保存修改」），摘要每个字段一项。
 */

export type ModelEdits = ReadonlyMap<ModelUse, ModelUseEdit>;

/** K28 里可改的字段（顺序同抽屉自上而下，也是摘要的顺序） */
export const EDIT_FIELDS = [
  'primaryModel',
  'fallbackModel',
  'thinking',
  'maxOutputTokens',
  'timeoutSeconds',
  'promptVersion',
  'schemaVersion',
] as const satisfies readonly (keyof ModelUseEdit)[];
export type EditField = (typeof EDIT_FIELDS)[number];

/** 一行现在的值，作为改动的起点 */
export function editOf(row: ModelUseRow): ModelUseEdit {
  return {
    use: row.use,
    version: row.version,
    primaryModel: row.primaryModel,
    fallbackModel: row.fallbackModel,
    thinking: row.thinking,
    maxOutputTokens: row.maxOutputTokens,
    timeoutSeconds: row.timeoutSeconds,
    promptVersion: row.promptVersion,
    schemaVersion: row.schemaVersion,
  };
}

/** 改了哪些字段（按抽屉顺序） */
export function changedFields(row: ModelUseRow, edit: ModelUseEdit): EditField[] {
  return EDIT_FIELDS.filter((field) => row[field] !== edit[field]);
}

/** 抽屉「确定」：记下这一行改后的值；和现在的值一样时撤掉这一行的修改 */
export function applyModelEdit(
  edits: ModelEdits,
  row: ModelUseRow,
  edit: ModelUseEdit,
): ModelEdits {
  const next = new Map(edits);
  if (changedFields(row, edit).length === 0) next.delete(row.use);
  else next.set(row.use, edit);
  return next;
}

/** 修改数：改了的字段数 */
export function changedFieldCount(edits: ModelEdits, rows: readonly ModelUseRow[]): number {
  return rows.reduce((sum, row) => {
    const edit = edits.get(row.use);
    return sum + (edit ? changedFields(row, edit).length : 0);
  }, 0);
}

function valueWords(field: EditField, value: ModelUseEdit[EditField]): string {
  if (value === null) return field === 'fallbackModel' ? NO_FALLBACK_LABEL : '—';
  if (field === 'thinking') return modelThinkingLabels[value as keyof typeof modelThinkingLabels];
  if (field === 'maxOutputTokens') return (value as number).toLocaleString('en-US');
  return String(value);
}

/** 修改摘要（吸底栏与保存成功浮层）：「草稿 draft 思考（后台）：关 → 开」，按表格行序、抽屉字段序 */
export function changeLines(edits: ModelEdits, rows: readonly ModelUseRow[]): string[] {
  return rows.flatMap((row) => {
    const edit = edits.get(row.use);
    if (!edit) return [];
    return changedFields(row, edit).map((field) =>
      CHANGE_LINE(
        row.use,
        FIELD_NAMES[field],
        valueWords(field, row[field]),
        valueWords(field, edit[field]),
      ),
    );
  });
}

/** 表格里显示的值：改过的行显示改后的值（改了的格另标「已修改」） */
export function displayRow(row: ModelUseRow, edits: ModelEdits): ModelUseRow {
  const edit = edits.get(row.use);
  return edit ? { ...row, ...edit, version: row.version } : row;
}

/** 保存的请求：改过的用途 */
export function modelChangesOf(edits: ModelEdits): ModelUseEdit[] {
  return [...edits.values()];
}

/**
 * 保存成功后剩下的修改：提交出去的那份清掉；提交期间又改了的（同一用途、值不同）留着，行版本换成保存后的
 */
export function editsAfterSave(
  current: ModelEdits,
  sent: ModelEdits,
  latest: readonly ModelUseRow[],
): ModelEdits {
  const next = new Map<ModelUse, ModelUseEdit>();
  for (const [use, edit] of current) {
    const row = latest.find((r) => r.use === use);
    if (!row) continue;
    if (sent.get(use) === edit) continue;
    const rebased = { ...edit, version: row.version };
    if (changedFields(row, rebased).length > 0) next.set(use, rebased);
  }
  return next;
}

/** 保存冲突（409）：哪些用途的行版本对不上了（被别人先保存了），按表格行序 */
export function conflictsOf(edits: ModelEdits, latest: readonly ModelUseRow[]): ModelUse[] {
  return latest
    .filter((row) => {
      const edit = edits.get(row.use);
      return edit !== undefined && edit.version !== row.version;
    })
    .map((row) => row.use);
}

/** G7「查看最新」：冲突的用途放弃修改、换成最新的值，其余的修改留着 */
export function editsAfterReload(edits: ModelEdits, conflicts: readonly ModelUse[]): ModelEdits {
  const next = new Map(edits);
  for (const use of conflicts) next.delete(use);
  return next;
}

/** G7「覆盖保存」：冲突的用途改用最新的行版本 */
export function editsWithLatestVersions(
  edits: ModelEdits,
  latest: readonly ModelUseRow[],
): ModelEdits {
  const next = new Map<ModelUse, ModelUseEdit>();
  for (const [use, edit] of edits) {
    const row = latest.find((r) => r.use === use);
    next.set(use, row ? { ...edit, version: row.version } : edit);
  }
  return next;
}

/** K28 抽屉里填错的字段（「确定」时核对；可选的模型与版本由下拉限定，不在这里） */
export type DrawerErrors = Partial<
  Record<'fallbackModel' | 'maxOutputTokens' | 'timeoutSeconds', string>
>;

export function drawerErrorsOf(edit: ModelUseEdit): DrawerErrors {
  const errors: DrawerErrors = {};
  if (edit.fallbackModel !== null && edit.fallbackModel === edit.primaryModel) {
    errors.fallbackModel = DRAWER_ERRORS.sameAsPrimary;
  }
  if (edit.maxOutputTokens !== null) {
    const tokens = edit.maxOutputTokens;
    const floor = MIN_OUTPUT_TOKENS_WITH_THINKING[edit.use];
    if (
      !Number.isInteger(tokens) ||
      tokens < MODEL_OUTPUT_TOKENS_MIN ||
      tokens > MODEL_OUTPUT_TOKENS_MAX
    ) {
      errors.maxOutputTokens = DRAWER_ERRORS.tokens(
        MODEL_OUTPUT_TOKENS_MIN,
        MODEL_OUTPUT_TOKENS_MAX,
      );
    } else if (edit.thinking === 'on' && floor !== undefined && tokens < floor) {
      // 只在选「开」时校验（协调者 2026-12-05：模型默认不触发）
      errors.maxOutputTokens = DRAWER_ERRORS.floor(floor);
    }
  }
  const seconds = edit.timeoutSeconds;
  if (
    !Number.isInteger(seconds) ||
    seconds < MODEL_TIMEOUT_SECONDS_MIN ||
    seconds > MODEL_TIMEOUT_SECONDS_MAX
  ) {
    errors.timeoutSeconds = DRAWER_ERRORS.timeout(
      MODEL_TIMEOUT_SECONDS_MIN,
      MODEL_TIMEOUT_SECONDS_MAX,
    );
  }
  return errors;
}
