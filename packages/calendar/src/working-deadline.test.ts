import { describe, expect, it } from 'vitest';
import {
  addWorkingDays,
  addWorkingHours,
  DEFAULT_WORK_CALENDAR,
  type WorkCalendar,
} from './work-calendar';
import { formatBusinessMoment, formatWorkingDeadline } from './working-deadline';

/** 北京时间的时刻 */
const bj = (text: string) => new Date(`${text}+08:00`);
const cal = DEFAULT_WORK_CALENDAR;

describe('工作时间时限的显示（R-CL-02「显示」）', () => {
  it('R-CL-02 的例子：周五 09-11 08:50 派发询价（2 个工作日），10:20 时剩 16h40m →「剩 2 个工作日 · 09-15 周二 09:00 截止」', () => {
    const due = addWorkingDays(bj('2026-09-11T08:50:00'), 2, cal);
    expect(formatWorkingDeadline(bj('2026-09-11T10:20:00'), due, cal)).toEqual({
      remaining: '剩 2 个工作日',
      deadline: '09-15 周二 09:00 截止',
      overdue: false,
      tone: 'normal',
    });
  });

  it('AC-AP-11：周五 16:00 生成的人工操作清单（4 个工作小时）→ 下周一 11:00 截止，此刻剩 4 个工作小时', () => {
    const created = bj('2026-09-11T16:00:00');
    const due = addWorkingHours(created, 4, cal);
    expect(due.toISOString()).toBe(bj('2026-09-14T11:00:00').toISOString());
    expect(formatWorkingDeadline(created, due, cal)).toEqual({
      remaining: '剩 4 个工作小时',
      deadline: '09-14 周一 11:00 截止',
      overdue: false,
      tone: 'normal',
    });
    // 周末还是剩 2 个工作小时（周五下班后不计时）
    expect(formatWorkingDeadline(bj('2026-09-12T15:00:00'), due, cal).remaining).toBe(
      '剩 2 个工作小时',
    );
  });

  it('同一天的截止只写时:分；不足 1 个工作日的向上取整到工作小时', () => {
    const due = addWorkingHours(bj('2026-09-11T10:45:00'), 4, cal);
    expect(formatWorkingDeadline(bj('2026-09-11T11:00:00'), due, cal)).toEqual({
      remaining: '剩 4 个工作小时',
      deadline: '14:45 截止',
      overdue: false,
      tone: 'normal',
    });
    expect(formatWorkingDeadline(bj('2026-09-11T14:44:00'), due, cal).remaining).toBe(
      '剩 1 个工作小时',
    );
  });

  it('已超时：按超出的工作时间写，取整同剩余；过了截止、还没到下一段工作时间的算 1 个工作小时', () => {
    const due = bj('2026-09-11T14:45:00');
    expect(formatWorkingDeadline(bj('2026-09-11T15:10:00'), due, cal)).toEqual({
      remaining: '已超时 1 个工作小时',
      deadline: '14:45 截止',
      overdue: true,
      tone: 'danger',
    });
    // 周五 14:45 → 下周一 15:00：超出 3h15m + 6h = 9h15m ≥ 1 个工作日 → 2 个工作日
    expect(formatWorkingDeadline(bj('2026-09-14T15:00:00'), due, cal)).toEqual({
      remaining: '已超时 2 个工作日',
      deadline: '09-11 周五 14:45 截止',
      overdue: true,
      tone: 'danger',
    });
    expect(
      formatWorkingDeadline(bj('2026-09-11T19:00:00'), bj('2026-09-11T18:00:00'), cal).remaining,
    ).toBe('已超时 1 个工作小时');
  });

  it('着色同审批单卡：剩余超过 1 个工作小时灰，正好 1 个工作小时黄，过截止红；阈值按工作小时算', () => {
    const due = bj('2026-09-11T14:45:00');
    // 1 个工作小时零 1 分：灰
    expect(formatWorkingDeadline(bj('2026-09-11T13:44:00'), due, cal)).toMatchObject({
      remaining: '剩 2 个工作小时',
      tone: 'normal',
    });
    // 正好 1 个工作小时：黄
    expect(formatWorkingDeadline(bj('2026-09-11T13:45:00'), due, cal)).toMatchObject({
      remaining: '剩 1 个工作小时',
      tone: 'warning',
    });
    expect(formatWorkingDeadline(bj('2026-09-11T14:44:00'), due, cal).tone).toBe('warning');
    // 到了截止：红
    expect(formatWorkingDeadline(due, due, cal)).toMatchObject({ overdue: true, tone: 'danger' });
    // 按工作小时，不按自然时间：周五 17:30 离下周一 09:30 的截止自然时间 64 小时，工作时间只剩 1 小时 → 黄
    const monday = bj('2026-09-14T09:30:00');
    expect(formatWorkingDeadline(bj('2026-09-11T17:30:00'), monday, cal)).toMatchObject({
      remaining: '剩 1 个工作小时',
      tone: 'warning',
    });
    // 跨周末的 1 个工作小时零 1 分（周五 17:59 → 下周一 10:00 截止：周五 1 分 + 周一 1 小时）：灰
    expect(
      formatWorkingDeadline(bj('2026-09-11T17:59:00'), bj('2026-09-14T10:00:00'), cal),
    ).toMatchObject({
      remaining: '剩 2 个工作小时',
      tone: 'normal',
    });
  });

  it('每日工作小时从工作日历取：改成 08:00–20:00（12 小时）后，剩 11 个工作小时不再写成工作日', () => {
    const long: WorkCalendar = { workdays: [1, 2, 3, 4, 5], start: '08:00', end: '20:00' };
    const now = bj('2026-09-11T09:00:00');
    expect(formatWorkingDeadline(now, addWorkingHours(now, 11, long), long)).toEqual({
      remaining: '剩 11 个工作小时',
      deadline: '20:00 截止',
      overdue: false,
      tone: 'normal',
    });
    // 同样剩 11 个工作小时，默认 9 小时一天就是 2 个工作日
    expect(formatWorkingDeadline(now, addWorkingHours(now, 11, cal), cal).remaining).toBe(
      '剩 2 个工作日',
    );
    expect(formatWorkingDeadline(now, addWorkingHours(now, 13, long), long).remaining).toBe(
      '剩 2 个工作日',
    );
  });

  it('时刻的写法按北京时间分日：过了北京时间零点就是另一天', () => {
    expect(formatBusinessMoment(bj('2026-09-11T10:45:00'), bj('2026-09-11T23:59:00'))).toBe(
      '10:45',
    );
    expect(formatBusinessMoment(bj('2026-09-12T00:10:00'), bj('2026-09-11T23:30:00'))).toBe(
      '09-12 周六 00:10',
    );
  });
});
