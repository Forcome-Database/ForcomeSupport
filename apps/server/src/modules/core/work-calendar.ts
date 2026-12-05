import type { WorkCalendar } from '@forcome/calendar';
import { desc, lte } from 'drizzle-orm';
import type { DbExecutor } from './db';
import type { Tx } from './runtime';
import { workCalendar } from './schema';

/*
 * 工作时间配置的版本（合并期规格 1.5，R-CL-01、R-CL-02，待办 05）：每次保存一个版本、生效时刻为保存时刻；算时限时取
 * 「起算时刻」那一刻生效的一版——从保存后到达的来信起按新工作时间算，已到达的不重算（D-33 ⑨）。三个纯函数在
 * packages/calendar（addWorkingDays、addWorkingHours、workingHoursBetween），配置作参数传入。
 * K22 页面（客服主管编辑、记审计）随待办 60；这里只有读与存。
 */

/** 某一刻生效的一版工作时间（迁移 0047 写入了 1970-01-01 起生效的初始值，任何时刻都有一版） */
export async function workCalendarAt(db: DbExecutor, at: Date): Promise<WorkCalendar> {
  const [row] = await db
    .select({
      workdays: workCalendar.workdays,
      start: workCalendar.startTime,
      end: workCalendar.endTime,
    })
    .from(workCalendar)
    .where(lte(workCalendar.effectiveAt, at))
    .orderBy(desc(workCalendar.effectiveAt))
    .limit(1);
  if (!row) throw new Error(`${at.toISOString()} 没有生效的工作时间（迁移 0047 写入初始值）`);
  return row;
}

/**
 * 保存一版工作时间：从事务的当前时间（tx.now）起生效。审计由调用方（K22，待办 60）记。
 * 工作日去重、按星期排好；时段格式与先后由数据库约束把关
 */
export async function saveWorkCalendar(tx: Tx, calendar: WorkCalendar): Promise<void> {
  await tx.db.insert(workCalendar).values({
    effectiveAt: tx.now,
    workdays: [...new Set(calendar.workdays)].sort((a, b) => a - b),
    startTime: calendar.start,
    endTime: calendar.end,
    createdAt: tx.now,
  });
}
