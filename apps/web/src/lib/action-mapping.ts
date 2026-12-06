import {
  actionExecutorLabel,
  actionPlatformLabels,
  actionPlatforms,
  type ActionExecutor,
  type ActionMapping,
  type ActionMappingRow,
  type ActionMappingUpdate,
  type ActionPlatform,
  type UnifiedAction,
} from '@forcome/contracts';
import { queryOptions } from '@tanstack/react-query';
import { api } from './api';

/*
 * P22 动作映射（原型 SettingsActions、StatesAdmin K7 小样；PRD P22）的查询与页面上的修改：
 * 改过的格留在页面上，底部统一保存（PUT 只交改过的格，带读到时的版本号；任何一格被别人改过整批 409，G7）。
 */

export const actionMappingQuery = queryOptions({
  queryKey: ['settings', 'action-mapping'],
  queryFn: api.actionMapping,
});

/** 一格：哪个动作在哪类店铺上 */
export type CellKey = `${UnifiedAction}:${ActionPlatform}`;

export const cellKey = (action: UnifiedAction, platform: ActionPlatform): CellKey =>
  `${action}:${platform}`;

/** 页面上改过的一格：改成哪个执行方式，改的时候读到的版本 */
export interface CellEdit {
  readonly action: UnifiedAction;
  readonly platform: ActionPlatform;
  readonly executor: ActionExecutor;
  readonly version: number;
}

export type MappingEdits = ReadonlyMap<CellKey, CellEdit>;

/** 改一格：改回保存过的值就不算修改 */
export function applyCellEdit(
  edits: MappingEdits,
  row: ActionMappingRow,
  platform: ActionPlatform,
  executor: ActionExecutor,
): MappingEdits {
  const next = new Map(edits);
  const key = cellKey(row.action, platform);
  const saved = row[platform];
  if (executor === saved.executor) next.delete(key);
  else next.set(key, { action: row.action, platform, executor, version: saved.version });
  return next;
}

/** 这一格现在显示的执行方式（改过的取页面上的） */
export function shownExecutor(
  edits: MappingEdits,
  row: ActionMappingRow,
  platform: ActionPlatform,
): ActionExecutor {
  return edits.get(cellKey(row.action, platform))?.executor ?? row[platform].executor;
}

/** 提交的内容；versions 为「覆盖保存」时换上的最新版本号 */
export function mappingChangesOf(
  edits: MappingEdits,
  versions?: ReadonlyMap<CellKey, number>,
): ActionMappingUpdate {
  return {
    changes: [...edits.entries()].map(([key, edit]) => ({
      action: edit.action,
      platform: edit.platform,
      executor: edit.executor,
      version: versions?.get(key) ?? edit.version,
    })),
  };
}

/**
 * 修改摘要的每一项（保存栏、成功浮层；写法同 P27 的「退款 · 亚马逊店铺：SP-API → 人工操作清单」）：按表里的顺序
 */
export function mappingChangeLines(edits: MappingEdits, mapping: ActionMapping): string[] {
  const lines: string[] = [];
  for (const row of mapping.rows) {
    for (const platform of actionPlatforms) {
      const edit = edits.get(cellKey(row.action, platform));
      if (!edit) continue;
      const before = actionExecutorLabel(row.action, platform, row[platform].executor);
      const after = actionExecutorLabel(row.action, platform, edit.executor);
      lines.push(`${row.label} · ${actionPlatformLabels[platform]}：${before} → ${after}`);
    }
  }
  return lines;
}

/** 保存冲突（409）后，最新映射表里被别人改过的格（版本号对不上的），按表里的顺序写「退款 · 亚马逊店铺」 */
export function conflictedCells(edits: MappingEdits, latest: ActionMapping): string[] {
  const names: string[] = [];
  for (const row of latest.rows) {
    for (const platform of actionPlatforms) {
      const edit = edits.get(cellKey(row.action, platform));
      if (edit && edit.version !== row[platform].version) {
        names.push(`${row.label} · ${actionPlatformLabels[platform]}`);
      }
    }
  }
  return names;
}

/** 「覆盖保存」用的版本号：改过的格换成最新的 */
export function latestVersions(
  edits: MappingEdits,
  latest: ActionMapping,
): ReadonlyMap<CellKey, number> {
  const versions = new Map<CellKey, number>();
  for (const row of latest.rows) {
    for (const platform of actionPlatforms) {
      const key = cellKey(row.action, platform);
      if (edits.has(key)) versions.set(key, row[platform].version);
    }
  }
  return versions;
}

/**
 * 「查看最新」或保存成功之后：被别人改过的格放弃（换成最新的），其余改动留着；
 * 改成的值与最新保存的值相同的也不再算修改
 */
export function editsAfterReload(edits: MappingEdits, latest: ActionMapping): MappingEdits {
  const next = new Map<CellKey, CellEdit>();
  for (const row of latest.rows) {
    for (const platform of actionPlatforms) {
      const key = cellKey(row.action, platform);
      const edit = edits.get(key);
      if (!edit) continue;
      const saved = row[platform];
      if (edit.version !== saved.version || edit.executor === saved.executor) continue;
      next.set(key, edit);
    }
  }
  return next;
}
