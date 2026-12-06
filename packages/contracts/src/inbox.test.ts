import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  inboxNoSlaStatusOrder,
  inboxSegmentLabels,
  inboxSegments,
  inboxSegmentStatuses,
  inboxStatuses,
} from './inbox';
import { isOpenStatus, ticketStatuses, ticketStatusLabels } from './ticket';

/*
 * 收件箱队列的口径对照 PRD 正文（待办 06）：R-SL-04 的分组先后逐字取自 design/spec/prd_b.md，P01 的分段与叫法取自 prd_c.md。
 */

const PRD_B = readFileSync(new URL('../../../design/spec/prd_b.md', import.meta.url), 'utf8');
const PRD_C = readFileSync(new URL('../../../design/spec/prd_c.md', import.meta.url), 'utf8');

describe('收件箱队列的口径（PRD P01、R-SL-04）', () => {
  it('没有 SLA 计时的分组先后与 R-SL-04 正文逐项一致（v2.59 补了待审草稿与分诊中）', () => {
    const row = PRD_B.split(/\r?\n/).find((line) => line.startsWith('| R-SL-04 |'))!;
    const order = /按状态分组：([^，]+)，/.exec(row)![1]!.split(' → ');
    expect(inboxNoSlaStatusOrder.map((status) => ticketStatusLabels[status])).toEqual(order);
  });

  it('分组覆盖收件箱里的每个状态各一次；收件箱 = 开着且不是已解决', () => {
    expect([...inboxNoSlaStatusOrder].sort()).toEqual([...inboxStatuses].sort());
    expect([...inboxStatuses].sort()).toEqual(
      ticketStatuses.filter((status) => isOpenStatus(status) && status !== 'resolved').sort(),
    );
  });

  it('分段与叫法照 P01 正文「分段筛选」的先后；需处理 = 待审草稿 + 转人工，等待中 = 等客户 + 等内部 + 等外部，全部 = 收件箱', () => {
    const line = PRD_C.split(/\r?\n/).find((l) => l.startsWith('- 分段筛选：'))!;
    const labels = [...line.matchAll(/(?:：|· )([一-龥]+) \d+/g)].map((m) => m[1]);
    expect(inboxSegments.map((segment) => inboxSegmentLabels[segment])).toEqual(labels);
    expect(inboxSegmentStatuses.needs_action).toEqual(['draft_review', 'handoff']);
    expect([...inboxSegmentStatuses.waiting].sort()).toEqual(
      ['awaiting_customer', 'awaiting_external', 'awaiting_internal'].sort(),
    );
    expect(inboxSegmentStatuses.all).toEqual(inboxStatuses);
  });
});
