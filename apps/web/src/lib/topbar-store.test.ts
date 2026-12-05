import { describe, expect, it } from 'vitest';
import { effectiveStore, storeFilterOptions, topbarStoreOf } from './topbar-store';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const all = { stores: { all: true as const } };
const onlyA = { stores: { all: false as const, storeIds: [A] } };

describe('顶栏店铺范围（R-ST-06）', () => {
  it('只认本人数据范围内、店铺选项里有的店铺；其余当作全部店铺', () => {
    expect(topbarStoreOf(all, null, undefined)).toBeUndefined();
    expect(topbarStoreOf(all, A, undefined)).toBe(A);
    expect(topbarStoreOf(all, A, [{ id: A }, { id: B }])).toBe(A);
    // 店铺已删除
    expect(topbarStoreOf(all, A, [{ id: B }])).toBeUndefined();
    // 成员的范围收窄了
    expect(topbarStoreOf(onlyA, B, undefined)).toBeUndefined();
    expect(topbarStoreOf(onlyA, A, [{ id: A }])).toBe(A);
  });

  it('页面里的店铺筛选：初始值跟随顶栏、顶栏选了店铺时不能放宽到别的店铺', () => {
    expect(effectiveStore(undefined, undefined)).toBeUndefined();
    // 顶栏全部店铺：可再收窄到一个店铺
    expect(effectiveStore(B, undefined)).toBe(B);
    // 顶栏选了 A：跟随 A；地址栏写了别的也按 A
    expect(effectiveStore(undefined, A)).toBe(A);
    expect(effectiveStore(B, A)).toBe(A);
  });

  it('筛选的选项：顶栏选了店铺时只剩它', () => {
    const options = [
      { value: A, label: 'Forcome Direct' },
      { value: B, label: 'forcome.com' },
    ];
    expect(storeFilterOptions(options, undefined)).toEqual(options);
    expect(storeFilterOptions(options, A)).toEqual([options[0]]);
  });
});
