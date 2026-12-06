import type { ModelUseRow } from '@forcome/contracts';
import { describe, expect, it } from 'vitest';
import {
  applyModelEdit,
  changedFieldCount,
  changeLines,
  conflictsOf,
  displayRow,
  drawerErrorsOf,
  editOf,
  editsAfterReload,
  editsAfterSave,
  editsWithLatestVersions,
  type ModelEdits,
} from './model-edits';

/* P25 的待保存修改（K28「确定」进保存栏，K6）与抽屉的校验 */

function row(use: ModelUseRow['use'], patch: Partial<ModelUseRow> = {}): ModelUseRow {
  return {
    use,
    version: 1,
    primaryModel: 'deepseek-v4.1-flash',
    fallbackModel: 'gemini-3.5-flash',
    thinking: use === 'draft' ? 'off' : 'default',
    maxOutputTokens: use === 'draft' ? 4000 : 8000,
    timeoutSeconds: 30,
    promptVersion: 'v1',
    schemaVersion: 'v1',
    fallbackHardRule: null,
    drift: { primary: null, fallback: null },
    status: { kind: 'normal' },
    breaker: null,
    last24h: { calls: 0, failureRate: 0, costUsd: '0.00' },
    ...patch,
  };
}

const draft = row('draft', { timeoutSeconds: 120 });
const summarize = row('summarize');
const rows = [summarize, draft];

describe('待保存的修改', () => {
  it('改回原值不算修改；修改数按改了的字段数', () => {
    let edits: ModelEdits = new Map();
    edits = applyModelEdit(edits, draft, {
      ...editOf(draft),
      thinking: 'on',
      maxOutputTokens: 8000,
    });
    expect(changedFieldCount(edits, rows)).toBe(2);
    edits = applyModelEdit(edits, draft, editOf(draft));
    expect(edits.size).toBe(0);
  });

  it('摘要按表格行序、抽屉字段序：「草稿 draft 思考（后台）：关 → 开」；备用留空写「未配置」', () => {
    let edits: ModelEdits = new Map();
    edits = applyModelEdit(edits, draft, {
      ...editOf(draft),
      thinking: 'on',
      maxOutputTokens: 8000,
    });
    edits = applyModelEdit(edits, summarize, { ...editOf(summarize), fallbackModel: null });
    expect(changeLines(edits, rows)).toEqual([
      '摘要 summarize 备用模型：gemini-3.5-flash → 未配置',
      '草稿 draft 思考（后台）：关 → 开',
      '草稿 draft 输出上限：4,000 → 8,000',
    ]);
  });

  it('表格显示改后的值，行版本仍是表格的', () => {
    const edits = applyModelEdit(new Map(), draft, { ...editOf(draft), timeoutSeconds: 90 });
    expect(displayRow(draft, edits)).toMatchObject({ timeoutSeconds: 90, version: 1 });
  });

  it('保存成功：提交的那份清掉，提交期间又改的留着并换成保存后的行版本', () => {
    const sent = applyModelEdit(new Map(), draft, { ...editOf(draft), timeoutSeconds: 90 });
    const during = applyModelEdit(sent, summarize, { ...editOf(summarize), timeoutSeconds: 40 });
    const latest = [summarize, row('draft', { version: 2, timeoutSeconds: 90 })];
    const left = editsAfterSave(during, sent, latest);
    expect([...left.keys()]).toEqual(['summarize']);
  });
});

describe('G7：有用途刚被别人改过', () => {
  const edits = applyModelEdit(
    applyModelEdit(new Map(), draft, { ...editOf(draft), timeoutSeconds: 90 }),
    summarize,
    { ...editOf(summarize), timeoutSeconds: 40 },
  );
  const latest = [summarize, row('draft', { version: 2, timeoutSeconds: 100 })];

  it('行版本对不上的是冲突', () => {
    expect(conflictsOf(edits, latest)).toEqual(['draft']);
  });

  it('查看最新：冲突的放弃，其余留着；覆盖保存：改用最新的行版本', () => {
    expect([...editsAfterReload(edits, ['draft']).keys()]).toEqual(['summarize']);
    expect(editsWithLatestVersions(edits, latest).get('draft')?.version).toBe(2);
  });
});

describe('K28 抽屉的校验', () => {
  it('备用不能与主模型相同', () => {
    expect(drawerErrorsOf({ ...editOf(summarize), fallbackModel: 'deepseek-v4.1-flash' })).toEqual({
      fallbackModel: '备用模型不能与主模型相同',
    });
  });

  it('输出上限的下限只在选「开」时校验：draft 8,000，模型默认不触发', () => {
    expect(drawerErrorsOf({ ...editOf(draft), thinking: 'on', maxOutputTokens: 4000 })).toEqual({
      maxOutputTokens: '开思考时输出上限不低于 8,000',
    });
    expect(
      drawerErrorsOf({ ...editOf(draft), thinking: 'default', maxOutputTokens: 4000 }),
    ).toEqual({});
  });

  it('数值范围', () => {
    expect(
      drawerErrorsOf({ ...editOf(summarize), timeoutSeconds: 0, maxOutputTokens: 10 }),
    ).toEqual({
      maxOutputTokens: '输出上限为 256–64,000 的整数',
      timeoutSeconds: '时限为 5–600 的整数秒',
    });
  });
});
