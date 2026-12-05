import { describe, expect, it } from 'vitest';
import { shownBadges } from './nav-badges';

describe('导航角标：为 0 时不显示（PRD 4.1）', () => {
  it('只留大于 0 的入口', () => {
    expect(
      shownBadges([
        { section: 'inbox', count: 4 },
        { section: 'approvals', count: 0 },
        { section: 'aftersales', count: 2 },
      ]),
    ).toEqual({ inbox: 4, aftersales: 2 });
    expect(shownBadges([])).toEqual({});
    expect(shownBadges(undefined)).toEqual({});
  });
});
