import type { ActionMapping, ActionMappingCell, ActionMappingRow } from '@forcome/contracts';
import { describe, expect, it } from 'vitest';
import {
  applyCellEdit,
  cellKey,
  conflictedCells,
  editsAfterReload,
  latestVersions,
  mappingChangeLines,
  mappingChangesOf,
  shownExecutor,
} from './action-mapping';

const cell = (overrides: Partial<ActionMappingCell>): ActionMappingCell => ({
  executor: 'sp_api',
  label: 'SP-API',
  editable: true,
  options: [],
  connection: null,
  unsupportedReason: null,
  version: 0,
  ...overrides,
});

const refund: ActionMappingRow = {
  action: 'refund',
  label: '退款',
  riskLevel: 'high',
  amazon: cell({}),
  shopify: cell({ executor: 'shopify_admin', label: 'Admin API', version: 2 }),
  execution: '主管审批或一步确认（按 P19「动作分级」），通过后执行',
};
const mapping: ActionMapping = { rows: [refund] };

describe('P22 页面上的修改', () => {
  it('改一格记下读到的版本；改回保存过的值不算修改', () => {
    const edited = applyCellEdit(new Map(), refund, 'amazon', 'manual_task');
    expect(edited.get(cellKey('refund', 'amazon'))).toEqual({
      action: 'refund',
      platform: 'amazon',
      executor: 'manual_task',
      version: 0,
    });
    expect(shownExecutor(edited, refund, 'amazon')).toBe('manual_task');
    expect(shownExecutor(edited, refund, 'shopify')).toBe('shopify_admin');
    expect(applyCellEdit(edited, refund, 'amazon', 'sp_api').size).toBe(0);
  });

  it('提交只交改过的格；摘要按 P27 的写法', () => {
    let edits = applyCellEdit(new Map(), refund, 'amazon', 'manual_task');
    edits = applyCellEdit(edits, refund, 'shopify', 'manual_task');
    expect(mappingChangesOf(edits)).toEqual({
      changes: [
        { action: 'refund', platform: 'amazon', executor: 'manual_task', version: 0 },
        { action: 'refund', platform: 'shopify', executor: 'manual_task', version: 2 },
      ],
    });
    expect(mappingChangeLines(edits, mapping)).toEqual([
      '退款 · 亚马逊店铺：SP-API → 人工操作清单',
      '退款 · Shopify 店铺：Admin API → 人工操作清单',
    ]);
  });

  it('冲突：版本对不上的格列出来；覆盖保存换最新版本号；查看最新放弃被别人改过的格、其余留着', () => {
    let edits = applyCellEdit(new Map(), refund, 'amazon', 'manual_task');
    edits = applyCellEdit(edits, refund, 'shopify', 'manual_task');
    const latest: ActionMapping = {
      rows: [{ ...refund, amazon: cell({ executor: 'manual_task', version: 1 }) }],
    };
    expect(conflictedCells(edits, latest)).toEqual(['退款 · 亚马逊店铺']);
    const versions = latestVersions(edits, latest);
    expect(mappingChangesOf(edits, versions).changes.map((c) => c.version)).toEqual([1, 2]);
    expect([...editsAfterReload(edits, latest).keys()]).toEqual([cellKey('refund', 'shopify')]);
  });
});
