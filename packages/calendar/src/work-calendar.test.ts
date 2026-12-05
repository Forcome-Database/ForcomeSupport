import { describe, expect, it } from 'vitest';
import {
  addWorkingDays,
  addWorkingHours,
  DEFAULT_WORK_CALENDAR,
  workingHoursBetween,
  type WorkCalendar,
} from './work-calendar';

/** 北京时间的时刻 */
const bj = (text: string) => new Date(`${text}+08:00`);
const iso = (instant: Date) => instant.toISOString();

describe('工作日历（R-CL-01、R-CL-02）', () => {
  const cal = DEFAULT_WORK_CALENDAR;

  it('上线时的初始值：周一至周五 09:00–18:00 北京时间，不扣节假日', () => {
    expect(cal).toEqual({ workdays: [1, 2, 3, 4, 5], start: '09:00', end: '18:00' });
  });

  describe('加 N 个工作日', () => {
    it('R-CL-02 的例子：周五 09-11 08:50 派发询价（2 个工作日）→ 从 09:00 起算 → 截止 09-15 周二 09:00', () => {
      expect(iso(addWorkingDays(bj('2026-09-11T08:50:00'), 2, cal))).toBe(
        iso(bj('2026-09-15T09:00:00')),
      );
    });

    it('起算时刻在工作时间内：按工作日顺延 N 天的同一时刻，跳过周末', () => {
      expect(iso(addWorkingDays(bj('2026-09-11T16:00:00'), 1, cal))).toBe(
        iso(bj('2026-09-14T16:00:00')),
      );
      expect(iso(addWorkingDays(bj('2026-09-09T10:30:00'), 3, cal))).toBe(
        iso(bj('2026-09-14T10:30:00')),
      );
    });

    it('落在下班后、周末：取下一个工作时间开始再顺延', () => {
      // 周三 18:00 下班即非工作时间 → 周四 09:00 起算
      expect(iso(addWorkingDays(bj('2026-09-09T18:00:00'), 1, cal))).toBe(
        iso(bj('2026-09-11T09:00:00')),
      );
      // 周六 → 周一 09:00 起算
      expect(iso(addWorkingDays(bj('2026-09-12T11:00:00'), 3, cal))).toBe(
        iso(bj('2026-09-17T09:00:00')),
      );
    });

    it('0 个工作日只做起算时刻的取整', () => {
      expect(iso(addWorkingDays(bj('2026-09-12T11:00:00'), 0, cal))).toBe(
        iso(bj('2026-09-14T09:00:00')),
      );
    });
  });

  describe('加 N 个工作小时', () => {
    it('R-CL-02 的例子：周五 16:00 生成的人工操作清单，4 个工作小时 → 下周一 11:00', () => {
      expect(iso(addWorkingHours(bj('2026-09-11T16:00:00'), 4, cal))).toBe(
        iso(bj('2026-09-14T11:00:00')),
      );
    });

    it('正好用完当天的工作时间时截止在当天 18:00，不顺延到下一个工作日', () => {
      expect(iso(addWorkingHours(bj('2026-09-11T09:00:00'), 9, cal))).toBe(
        iso(bj('2026-09-11T18:00:00')),
      );
    });

    it('1 个工作日 = 9 个工作小时；起算落在非工作时间取下一个 09:00', () => {
      expect(iso(addWorkingHours(bj('2026-09-11T08:50:00'), 18, cal))).toBe(
        iso(bj('2026-09-14T18:00:00')),
      );
      expect(iso(addWorkingHours(bj('2026-09-13T22:00:00'), 1.5, cal))).toBe(
        iso(bj('2026-09-14T10:30:00')),
      );
    });
  });

  describe('两时刻之间的工作小时', () => {
    it('R-CL-02 的例子：09-11 周五 10:20 到截止 09-15 周二 09:00 剩 16h40m 工作时间', () => {
      expect(workingHoursBetween(bj('2026-09-11T10:20:00'), bj('2026-09-15T09:00:00'), cal)).toBe(
        16 + 40 / 60,
      );
    });

    it('只算工作时间内的部分；周末与夜里不计', () => {
      expect(workingHoursBetween(bj('2026-09-11T16:00:00'), bj('2026-09-14T11:00:00'), cal)).toBe(
        4,
      );
      expect(workingHoursBetween(bj('2026-09-12T00:00:00'), bj('2026-09-13T23:59:00'), cal)).toBe(
        0,
      );
    });

    it('截止已过时为负数（已超时多少个工作小时）', () => {
      expect(workingHoursBetween(bj('2026-09-14T11:00:00'), bj('2026-09-11T16:00:00'), cal)).toBe(
        -4,
      );
    });

    it('与加工作小时互为逆运算', () => {
      const from = bj('2026-09-10T17:15:00');
      const due = addWorkingHours(from, 13.25, cal);
      expect(workingHoursBetween(from, due, cal)).toBe(13.25);
    });
  });

  describe('工作时间配置作参数传入（K22 可改）', () => {
    const custom: WorkCalendar = { workdays: [1, 2, 3, 4, 5, 6], start: '08:30', end: '17:30' };

    it('按传入的工作日与时段计算', () => {
      // 周五 16:30 + 2 个工作小时：周五 1 小时，周六 08:30 起再 1 小时
      expect(iso(addWorkingHours(bj('2026-09-11T16:30:00'), 2, custom))).toBe(
        iso(bj('2026-09-12T09:30:00')),
      );
      expect(iso(addWorkingDays(bj('2026-09-11T08:00:00'), 1, custom))).toBe(
        iso(bj('2026-09-12T08:30:00')),
      );
    });

    it('配置不合法时拒绝计算：至少一个工作日，结束晚于开始', () => {
      expect(() =>
        addWorkingDays(bj('2026-09-11T08:00:00'), 1, { ...custom, workdays: [] }),
      ).toThrow(RangeError);
      expect(() =>
        addWorkingHours(bj('2026-09-11T08:00:00'), 1, { ...custom, start: '18:00', end: '09:00' }),
      ).toThrow(RangeError);
    });
  });
});
