import { describe, expect, it } from 'vitest';
import { STALE_CASES, STALE_NOW, STALE_RULE } from '../../../test/stale-cases';
import { isStale } from './claim';

describe('判死只看对象自己（规格 1.8「判死」）', () => {
  it.each(STALE_CASES)('$name', ({ nextAttemptAt, lastActivityAt, stale }) => {
    expect(isStale({ nextAttemptAt, lastActivityAt }, STALE_RULE, STALE_NOW)).toBe(stale);
  });

  it('不给下次尝试时刻（undefined）与给空值一样，按最近一次活动判断', () => {
    const lastActivityAt = new Date(STALE_NOW.getTime() - 11 * 60_000);
    expect(isStale({ lastActivityAt }, STALE_RULE, STALE_NOW)).toBe(true);
    expect(isStale({ lastActivityAt, nextAttemptAt: null }, STALE_RULE, STALE_NOW)).toBe(true);
  });
});
