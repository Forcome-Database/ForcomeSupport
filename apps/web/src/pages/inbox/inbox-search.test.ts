import { describe, expect, it } from 'vitest';
import { inboxSearchSchema, nextSelection, queueQueryOf } from './inbox-search';

/* 收件箱地址栏的条件与选中规则（待办 06，协调者 2026-12-05） */

const A = 'T-20260910-0001';
const B = 'T-20260910-0002';
const C = 'T-20260910-0003';

describe('地址栏的条件', () => {
  it('分段、只看我的（地址栏解析成数字 1）、选中的工单号；写错的丢掉', () => {
    expect(inboxSearchSchema.parse({ segment: 'waiting', mine: 1, ticket: A })).toEqual({
      segment: 'waiting',
      mine: 1,
      ticket: A,
    });
    expect(inboxSearchSchema.parse({ segment: 'nope', mine: 2, ticket: '1063' })).toEqual({});
  });

  it('队列接口的条件：默认分段不写；只看我的写 mine=1；顶栏店铺', () => {
    expect(queueQueryOf({}, undefined)).toEqual({});
    expect(queueQueryOf({ segment: 'needs_action' }, undefined)).toEqual({});
    expect(queueQueryOf({ segment: 'all', mine: 1 }, 'store-1')).toEqual({
      segment: 'all',
      mine: '1',
      store: 'store-1',
    });
  });
});

describe('队列刷新后选中哪一张', () => {
  it('没有选中的：自动选第一行；列表为空不选', () => {
    expect(nextSelection(undefined, [A, B], null)).toBe(A);
    expect(nextSelection(undefined, [], null)).toBeUndefined();
  });

  it('按工单号保持：重新排序、来了排在前面的新工单都不跳', () => {
    expect(nextSelection(B, [C, A, B], [A, B])).toBe(B);
  });

  it('选中的离开了当前分段（上一次有、这一次没有）：改选这时的第一行；列表空了就不选', () => {
    expect(nextSelection(A, [B, C], [A, B, C])).toBe(B);
    expect(nextSelection(A, [], [A])).toBeUndefined();
  });

  it('打开分享的链接、刷新时它在别的分段（上一次的列表里也没有它）：照旧选它', () => {
    expect(nextSelection(C, [A, B], null)).toBe(C);
    expect(nextSelection(C, [A, B], [A, B])).toBe(C);
  });

  it('用户自己在这张上的操作（标记解决、标记无需回复、改派、转客服主管）让它离开分段：中栏留在这张，不改选（待办 14，协调者定 B）', () => {
    expect(nextSelection(A, [B, C], [A, B, C], A)).toBe(A);
    expect(nextSelection(A, [], [A], A)).toBe(A);
  });

  it('别人的操作、新来信等外部变化让它离开分段：照旧改选第一行（留着的是别的工单也一样）', () => {
    expect(nextSelection(A, [B, C], [A, B, C], null)).toBe(B);
    expect(nextSelection(A, [B, C], [A, B, C], C)).toBe(B);
  });
});
