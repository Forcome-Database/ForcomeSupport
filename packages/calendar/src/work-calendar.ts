/*
 * 工作日历（R-CL-01、R-CL-02，合并期规格 1.5）：加 N 个工作日、加 N 个工作小时、两时刻之间的工作小时。
 * 工作时间配置作参数传入——配置存在 core.work_calendar，按版本取「起算时刻」那一刻生效的一版（K22 可改），
 * 这里不写死。时段按北京时间（固定 UTC+8，没有夏令时），不扣节假日。
 */

/** 工作时间配置：工作日（ISO 星期，1 = 周一 … 7 = 周日）与每日时段（北京时间 `HH:mm`，结束晚于开始） */
export interface WorkCalendar {
  workdays: readonly number[];
  start: string;
  end: string;
}

/** 上线时的初始值（R-CL-01）：周一至周五 09:00–18:00，1 个工作日 = 9 个工作小时 */
export const DEFAULT_WORK_CALENDAR: WorkCalendar = {
  workdays: [1, 2, 3, 4, 5],
  start: '09:00',
  end: '18:00',
};

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** 北京时间相对 UTC 的偏移 */
const OFFSET = 8 * HOUR;
const HH_MM = /^([01]\d|2[0-3]):([0-5]\d)$/;

interface Resolved {
  workdays: ReadonlySet<number>;
  /** 当天 0 点起的毫秒数 */
  start: number;
  end: number;
}

function minutesOf(text: string, caller: string): number {
  const match = HH_MM.exec(text);
  if (!match) throw new RangeError(`${caller}：时段写法不对：${text}`);
  return (Number(match[1]) * 60 + Number(match[2])) * MINUTE;
}

/** 校验配置（K22 的校验：至少一个工作日，结束晚于开始） */
function resolve(calendar: WorkCalendar, caller: string): Resolved {
  const workdays = new Set(calendar.workdays);
  if (workdays.size === 0 || [...workdays].some((d) => !Number.isInteger(d) || d < 1 || d > 7)) {
    throw new RangeError(`${caller}：工作日至少勾一个，取 1（周一）到 7（周日）`);
  }
  const start = minutesOf(calendar.start, caller);
  const end = minutesOf(calendar.end, caller);
  if (end <= start) throw new RangeError(`${caller}：时段的结束要晚于开始`);
  return { workdays, start, end };
}

function localOf(instant: Date, caller: string): number {
  const time = instant.getTime();
  if (Number.isNaN(time)) throw new RangeError(`${caller}：无效的时间`);
  return time + OFFSET;
}

/** 北京时间某天 0 点（以「本地毫秒」计）是不是工作日 */
function isWorkday(cal: Resolved, dayStart: number): boolean {
  const weekday = new Date(dayStart).getUTCDay();
  return cal.workdays.has(weekday === 0 ? 7 : weekday);
}

const dayStartOf = (local: number) => Math.floor(local / DAY) * DAY;

/** 起算时刻落在非工作时间时取下一个工作时间开始（R-CL-02）；时段的结束时刻本身不算工作时间 */
function firstWorkingInstant(cal: Resolved, local: number): number {
  let at = local;
  // 至少有一个工作日，8 天内必然遇到
  for (let i = 0; i < 8; i += 1) {
    const day = dayStartOf(at);
    if (isWorkday(cal, day)) {
      if (at < day + cal.start) return day + cal.start;
      if (at < day + cal.end) return at;
    }
    at = day + DAY;
  }
  throw new Error('firstWorkingInstant：找不到工作时间');
}

/**
 * 加 N 个工作日：起算时刻落在非工作时间时先取下一个工作时间开始，截止 = 按工作日顺延 N 天的同一时刻（R-CL-02：
 * 周五 08:50 派发、2 个工作日 → 周二 09:00）
 */
export function addWorkingDays(from: Date, days: number, calendar: WorkCalendar): Date {
  const cal = resolve(calendar, 'addWorkingDays');
  if (!Number.isInteger(days) || days < 0) {
    throw new RangeError(`addWorkingDays：工作日数要是非负整数：${days}`);
  }
  const start = firstWorkingInstant(cal, localOf(from, 'addWorkingDays'));
  const timeOfDay = start - dayStartOf(start);
  let day = dayStartOf(start);
  for (let counted = 0; counted < days;) {
    day += DAY;
    if (isWorkday(cal, day)) counted += 1;
  }
  return new Date(day + timeOfDay - OFFSET);
}

/**
 * 加 N 个工作小时：在工作时间内累加（R-CL-02：周五 16:00 起 4 个工作小时 → 下周一 11:00）；正好用完当天的工作时间
 * 时截止在当天下班时刻
 */
export function addWorkingHours(from: Date, hours: number, calendar: WorkCalendar): Date {
  const cal = resolve(calendar, 'addWorkingHours');
  if (!Number.isFinite(hours) || hours < 0) {
    throw new RangeError(`addWorkingHours：工作小时数要是非负数：${hours}`);
  }
  let remaining = Math.round(hours * HOUR);
  let at = firstWorkingInstant(cal, localOf(from, 'addWorkingHours'));
  for (;;) {
    const dayEnd = dayStartOf(at) + cal.end;
    if (remaining <= dayEnd - at) return new Date(at + remaining - OFFSET);
    remaining -= dayEnd - at;
    at = firstWorkingInstant(cal, dayEnd);
  }
}

/** 1 个工作日有几个工作小时（时段长度；默认 9，R-CL-01）：「剩 N 个工作日」按它换算 */
export function workingHoursPerDay(calendar: WorkCalendar): number {
  const cal = resolve(calendar, 'workingHoursPerDay');
  return (cal.end - cal.start) / HOUR;
}

/**
 * 两时刻之间的工作小时（只算工作时间内的部分，可有小数）；to 早于 from 时为负数，即已超时多少个工作小时。
 * 剩余的显示（「剩 N 个工作日」= 剩余工作小时 ÷ 每日工作小时，向上取整）由调用方按它换算
 */
export function workingHoursBetween(from: Date, to: Date, calendar: WorkCalendar): number {
  const cal = resolve(calendar, 'workingHoursBetween');
  const a = localOf(from, 'workingHoursBetween');
  const b = localOf(to, 'workingHoursBetween');
  if (b < a) return -workingHoursBetween(to, from, calendar);
  let total = 0;
  for (let day = dayStartOf(a); day <= b; day += DAY) {
    if (!isWorkday(cal, day)) continue;
    const begin = Math.max(a, day + cal.start);
    const finish = Math.min(b, day + cal.end);
    if (finish > begin) total += finish - begin;
  }
  return total / HOUR;
}
