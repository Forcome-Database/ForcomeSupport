import { addWorkingHours, DEFAULT_WORK_CALENDAR } from '@forcome/calendar';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createTestDatabase,
  createTestRuntime,
  type TestDatabase,
  type TestRuntime,
} from '../../../test/database';
import { saveWorkCalendar, transaction, workCalendarAt } from './index';

/*
 * 工作时间配置的版本（合并期规格 1.5，R-CL-01、R-CL-02，待办 05）：迁移写入上线初始值（周一至周五 09:00–18:00 北京时间），
 * 每次保存一个版本、从保存时刻起生效；按起算时刻取那一刻生效的一版——保存后到达的来信按新的算，已到达的不重算（D-33 ⑨）。
 */

let database: TestDatabase;
let t: TestRuntime;

beforeAll(async () => {
  database = await createTestDatabase();
  t = await createTestRuntime(database.url);
});

afterAll(async () => {
  await t.close();
  await database.drop();
});

describe('工作时间的版本', () => {
  it('上线初始值：任何时刻都取得到周一至周五 09:00–18:00', async () => {
    expect(await workCalendarAt(t.runtime.db, new Date('2020-01-01T00:00:00Z'))).toEqual(
      DEFAULT_WORK_CALENDAR,
    );
  });

  it('保存一版从保存时刻起生效：之前的时刻取旧的，之后取新的；按版本算出的截止时刻不同', async () => {
    t.clock.set('2026-09-14T10:00:00+08:00');
    await transaction(t.runtime, (tx) =>
      saveWorkCalendar(tx, { workdays: [6, 1, 2, 3, 4, 5, 1], start: '08:30', end: '17:30' }),
    );

    const before = new Date('2026-09-14T09:59:59+08:00');
    const after = new Date('2026-09-14T10:00:00+08:00');
    expect(await workCalendarAt(t.runtime.db, before)).toEqual(DEFAULT_WORK_CALENDAR);
    const saved = await workCalendarAt(t.runtime.db, after);
    // 工作日去重并按星期排好
    expect(saved).toEqual({ workdays: [1, 2, 3, 4, 5, 6], start: '08:30', end: '17:30' });

    // 周五 17:00 到达的来信，24 个工作小时：旧版（每天 9 小时、周末休）到下周三 14:00，新版周六也上班、到下周二 14:00
    const friday = new Date('2026-09-18T17:00:00+08:00');
    expect(addWorkingHours(friday, 24, DEFAULT_WORK_CALENDAR).toISOString()).toBe(
      new Date('2026-09-23T14:00:00+08:00').toISOString(),
    );
    expect(addWorkingHours(friday, 24, saved).toISOString()).toBe(
      new Date('2026-09-22T14:00:00+08:00').toISOString(),
    );
  });

  it('时段不合法时数据库拒绝（结束要晚于开始）', async () => {
    t.clock.set('2026-09-15T10:00:00+08:00');
    await expect(
      transaction(t.runtime, (tx) =>
        saveWorkCalendar(tx, { workdays: [1], start: '18:00', end: '09:00' }),
      ),
    ).rejects.toThrow();
  });
});
