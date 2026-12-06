import { workingHoursBetween, workingHoursPerDay, type WorkCalendar } from './work-calendar';

/*
 * 工作时间时限的显示（R-CL-02「显示」；协调者 2026-12-05 定：人工操作清单、生产厂任务、待升级录入结果等按工作时间计的时限
 * 都用这一个函数，页面不各算各的）：
 * - 剩余 ≥ 1 个工作日的工作小时：「剩 N 个工作日」（剩余工作小时 ÷ 每日工作小时，向上取整）；不足：「剩 N 个工作小时」（向上取整）；
 * - 已过截止：「已超时 N 个工作小时 / 个工作日」，取整同上（过了截止、还没进下一段工作时间的，算 1 个工作小时）；
 * - 截止时刻：与当前同一天只写「14:45 截止」，跨天写「09-15 周二 09:00 截止」；
 * - 着色（协调者 2026-12-05 定，同审批单卡）：剩余超过 1 个工作小时 normal（灰），不超过 1 个工作小时 warning（黄），
 *   已过截止 danger（红）；阈值按工作小时算，不按自然时间。页面照 tone 着色，不自己判。
 * 每日工作小时从工作日历取，不写死 9。时刻一律按北京时间。
 */

const OFFSET = 8 * 3_600_000;
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

function local(at: Date): Date {
  return new Date(at.getTime() + OFFSET);
}

/** 时刻的写法：与 now 同一天（北京时间）只写「HH:mm」，跨天写「MM-DD 周X HH:mm」 */
export function formatBusinessMoment(at: Date, now: Date): string {
  const shown = local(at);
  const text = shown.toISOString();
  const time = text.slice(11, 16);
  if (text.slice(0, 10) === local(now).toISOString().slice(0, 10)) return time;
  return `${text.slice(5, 10)} ${WEEKDAYS[shown.getUTCDay()] ?? ''} ${time}`;
}

/** 时限芯片的着色：normal 灰、warning 黄、danger 红 */
export type WorkingDeadlineTone = 'normal' | 'warning' | 'danger';

/** 剩余不超过这么多工作小时就转黄 */
const WARNING_WORKING_HOURS = 1;

/** 一个工作时间时限此刻的显示 */
export interface WorkingDeadlineText {
  /** 「剩 4 个工作小时」「剩 2 个工作日」「已超时 1 个工作小时」 */
  readonly remaining: string;
  /** 「14:45 截止」「09-14 周一 11:00 截止」 */
  readonly deadline: string;
  /** 已过截止 */
  readonly overdue: boolean;
  /** 芯片的着色 */
  readonly tone: WorkingDeadlineTone;
}

function amount(hours: number, perDay: number): string {
  return hours >= perDay
    ? `${Math.ceil(hours / perDay)} 个工作日`
    : `${Math.ceil(hours)} 个工作小时`;
}

/** 按 R-CL-02 写剩余（或已超时）与截止 */
export function formatWorkingDeadline(
  now: Date,
  due: Date,
  calendar: WorkCalendar,
): WorkingDeadlineText {
  const perDay = workingHoursPerDay(calendar);
  const deadline = `${formatBusinessMoment(due, now)} 截止`;
  if (now.getTime() >= due.getTime()) {
    const late = Math.max(-workingHoursBetween(now, due, calendar), Number.EPSILON);
    return {
      remaining: `已超时 ${amount(late, perDay)}`,
      deadline,
      overdue: true,
      tone: 'danger',
    };
  }
  const left = workingHoursBetween(now, due, calendar);
  return {
    remaining: `剩 ${amount(left, perDay)}`,
    deadline,
    overdue: false,
    tone: left <= WARNING_WORKING_HOURS ? 'warning' : 'normal',
  };
}
