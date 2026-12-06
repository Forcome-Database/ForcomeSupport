import { describe, expect, it } from 'vitest';
import { heldAfter, holding, type Held, type SelectionHold } from './selection-hold';

/* 自己的操作不跳：留住与放开（合并期待办 14，协调者定 B） */

const A = 'T-20260910-0001';
const B = 'T-20260910-0002';

describe('队列刷新时还留不留', () => {
  const submitting: Held = { number: A, since: null };
  const done: Held = { number: A, since: 2_000 };

  it('还在提交：不管队列里有没有它都留着', () => {
    expect(heldAfter(submitting, A, [B], 1_000)).toBe(submitting);
    expect(heldAfter(submitting, A, [A, B], 3_000)).toBe(submitting);
  });

  it('操作完成后它不在分段里了：一直留着（撤销窗口过去也不放），直到用户切走', () => {
    expect(heldAfter(done, A, [B], 2_000)).toBe(done);
    expect(heldAfter(done, A, [B], 60_000)).toBe(done);
    expect(heldAfter(done, B, [B], 60_000)).toBeNull();
  });

  it('重新拉取之后的队列里有它（没离开，或撤销、新来信让它回来了）：放开，以后再离开按外部变化', () => {
    expect(heldAfter(done, A, [A, B], 2_000)).toBeNull();
  });

  it('操作完成前取到的旧队列里还有它：不算回来，照旧留着', () => {
    expect(heldAfter(done, A, [A, B], 1_999)).toBe(done);
  });

  it('没有留着的', () => {
    expect(heldAfter(null, A, [B], 1_000)).toBeNull();
  });
});

describe('在留住这张的情况下做一次操作', () => {
  function recorder() {
    const calls: string[] = [];
    const hold: SelectionHold = {
      begin: (number) => calls.push(`begin ${number}`),
      end: (number, ok) => calls.push(`end ${number} ${ok}`),
    };
    return { calls, hold };
  }

  it('提交前留住，成功后放到重新拉取之后（end ok）', async () => {
    const { calls, hold } = recorder();
    await expect(holding(hold, A, () => Promise.resolve('done'))).resolves.toBe('done');
    expect(calls).toEqual([`begin ${A}`, `end ${A} true`]);
  });

  it('失败照样抛出，结束时说明没成功', async () => {
    const { calls, hold } = recorder();
    await expect(holding(hold, A, () => Promise.reject(new Error('网络断了')))).rejects.toThrow(
      '网络断了',
    );
    expect(calls).toEqual([`begin ${A}`, `end ${A} false`]);
  });

  it('没有 hold（P05）就直接做', async () => {
    await expect(holding(undefined, A, () => Promise.resolve(1))).resolves.toBe(1);
  });
});
