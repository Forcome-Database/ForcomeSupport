import { describe, expect, it } from 'vitest';
import { containsPattern } from './like';

describe('包含匹配的模式（ILIKE）', () => {
  it('前后加 %，% _ \\ 按字面', () => {
    expect(containsPattern('2026')).toBe('%2026%');
    expect(containsPattern('50%_off\\x')).toBe('%50\\%\\_off\\\\x%');
  });
});
