import { describe, expect, it } from 'vitest';
import { periodStart, periodWindow, shiftPeriod } from './periodic';

/* 周期任务的业务日期（规格 1.4 N-S10、S-6）：一期的第一天、前后挪几期、运行时刻的本期与回看窗口（北京时间） */

describe('一期的第一天', () => {
  it('天为当天，周为那一周的周一，月为 1 日', () => {
    expect(periodStart('2026-09-10', 'day')).toBe('2026-09-10');
    // 2026-09-10 是周四
    expect(periodStart('2026-09-10', 'week')).toBe('2026-09-07');
    expect(periodStart('2026-09-07', 'week')).toBe('2026-09-07');
    expect(periodStart('2026-09-13', 'week')).toBe('2026-09-07');
    expect(periodStart('2026-09-10', 'month')).toBe('2026-09-01');
  });
});

describe('前后挪几期', () => {
  it('跨月、跨年', () => {
    expect(shiftPeriod('2026-09-01', 'day', -1)).toBe('2026-08-31');
    expect(shiftPeriod('2026-09-07', 'week', -4)).toBe('2026-08-10');
    expect(shiftPeriod('2026-01-01', 'month', -1)).toBe('2025-12-01');
    expect(shiftPeriod('2026-12-01', 'month', 1)).toBe('2027-01-01');
    expect(shiftPeriod('2026-09-01', 'month', -3)).toBe('2026-06-01');
  });
});

describe('运行时刻的本期与回看窗口（按北京时间的业务日期）', () => {
  it('抽检：每天 09:30 取前一天，回看 7 天', () => {
    expect(
      periodWindow(new Date('2026-09-11T01:30:00Z'), { unit: 'day', offset: 1, lookback: 7 }),
    ).toEqual({ current: '2026-09-10', windowStart: '2026-09-03' });
  });

  it('北京时间零点前后：UTC 16:00 已是第二天', () => {
    const cadence = { unit: 'day', offset: 1, lookback: 7 } as const;
    expect(periodWindow(new Date('2026-09-10T15:59:59Z'), cadence).current).toBe('2026-09-09');
    expect(periodWindow(new Date('2026-09-10T16:00:00Z'), cadence).current).toBe('2026-09-10');
  });

  it('知识周任务：每周一 09:30 取本周，回看 4 周', () => {
    expect(
      periodWindow(new Date('2026-09-14T01:30:00Z'), { unit: 'week', offset: 0, lookback: 4 }),
    ).toEqual({ current: '2026-09-14', windowStart: '2026-08-17' });
  });

  it('月末批次：每月 1 日 00:30 取上月，回看 3 个月', () => {
    expect(
      periodWindow(new Date('2026-09-30T16:30:00Z'), { unit: 'month', offset: 1, lookback: 3 }),
    ).toEqual({ current: '2026-09-01', windowStart: '2026-06-01' });
  });
});
