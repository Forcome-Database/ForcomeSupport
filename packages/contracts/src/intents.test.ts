import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  flowKeys,
  flowKeySchema,
  flowLabels,
  intentLabels,
  intents,
  intentSchema,
} from './intents';

/*
 * 意图键的守护（合并期待办 13，协调者 2026-12-05 定）：12 个中文名与顺序逐字取自 PRD 7.3 意图表（design/spec/prd_b.md）；
 * PRD 改了意图（增删、改名、调顺序）这里就失败，提醒同步 contracts——键不跟着中文名改，只改标签。
 */

const PRD_B = readFileSync(new URL('../../../design/spec/prd_b.md', import.meta.url), 'utf8');

/** PRD 7.3 意图表第一列：从「### 7.3」之后第一张表的表头取到表尾 */
function prdIntentNames(): string[] {
  const section = PRD_B.slice(PRD_B.indexOf('### 7.3 意图与处理规则'));
  const lines = section.split(/\r?\n/);
  const header = lines.findIndex((line) => line.startsWith('| 意图 |'));
  expect(header, 'PRD 7.3 找不到意图表的表头').toBeGreaterThanOrEqual(0);
  const rows: string[] = [];
  for (const line of lines.slice(header + 2)) {
    if (!line.startsWith('|')) break;
    rows.push(line.split('|')[1]!.trim());
  }
  return rows;
}

describe('意图键（PRD 7.3）', () => {
  it('12 个意图的中文名与顺序和 PRD 7.3 意图表一致', () => {
    expect(prdIntentNames()).toEqual(Object.values(intentLabels));
    expect(intents).toHaveLength(12);
  });

  it('键名照协调者定的一套（落库后不改名）', () => {
    expect(intents).toEqual([
      'product_inquiry',
      'purchase_inquiry',
      'wholesale_partnership',
      'order_status',
      'not_received',
      'order_change',
      'arrival_issue',
      'product_issue',
      'return_refund',
      'warranty_parts',
      'invoice_receipt',
      'review_feedback',
    ]);
    expect(intentSchema.safeParse('order_status').success).toBe(true);
    expect(intentSchema.safeParse('progress_reply').success).toBe(false);
  });

  it('流程键 = 12 个意图 + 进展回复（progress_reply，P19 第 13 行）', () => {
    expect(flowKeys).toEqual([...intents, 'progress_reply']);
    expect(flowLabels.progress_reply).toBe('进展回复');
    expect(flowKeySchema.safeParse('progress_reply').success).toBe(true);
  });
});
