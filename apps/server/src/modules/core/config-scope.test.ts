import { GLOBAL_CONFIG_SCOPE, type ConfigScope } from '@forcome/contracts';
import { describe, expect, it } from 'vitest';
import { configLayerOf, pickNearest, scopeCovers } from './config-scope';

/*
 * 店铺覆盖的三层取值（PRD R-ST-04「全局 → 平台 → 店铺」，合并期待办 12 验收「店铺覆盖：全局 → 平台 → 店铺三层取值」）
 */

const DIRECT = { id: 'direct', platform: 'amazon' } as const;
const AUTO = { id: 'auto', platform: 'amazon' } as const;
const MX = { id: 'mx', platform: 'shopify' } as const;

const item = (name: string, scope: ConfigScope, updatedAt = '2026-09-02T00:00:00Z') => ({
  name,
  scope,
  updatedAt: new Date(updatedAt),
});

describe('适用范围', () => {
  it('分三层：都没限定为全局，只限定渠道为平台，指定了店铺为店铺', () => {
    expect(configLayerOf(GLOBAL_CONFIG_SCOPE)).toBe('global');
    expect(configLayerOf({ platform: 'amazon', storeIds: [] })).toBe('platform');
    expect(configLayerOf({ platform: null, storeIds: ['mx'] })).toBe('store');
  });

  it('盖得住：平台对得上（或全部），店铺在指定的里面（或全部店铺）', () => {
    expect(scopeCovers(GLOBAL_CONFIG_SCOPE, MX)).toBe(true);
    expect(scopeCovers({ platform: 'amazon', storeIds: [] }, DIRECT)).toBe(true);
    expect(scopeCovers({ platform: 'amazon', storeIds: [] }, MX)).toBe(false);
    expect(scopeCovers({ platform: null, storeIds: ['direct', 'mx'] }, MX)).toBe(true);
    expect(scopeCovers({ platform: null, storeIds: ['direct', 'mx'] }, AUTO)).toBe(false);
    // 渠道与店铺都写了：两样都要对得上
    expect(scopeCovers({ platform: 'shopify', storeIds: ['direct'] }, DIRECT)).toBe(false);
  });
});

describe('单值项按 店铺 > 平台 > 全局 取一个（R-ST-04）', () => {
  const global = item('全局', GLOBAL_CONFIG_SCOPE, '2026-09-05T00:00:00Z');
  const amazon = item('亚马逊', { platform: 'amazon', storeIds: [] });
  const direct = item('Forcome Direct', { platform: null, storeIds: ['direct'] });

  it('三层都有：店铺层的店铺取店铺层，同平台别的店铺取平台层，别的平台取全局层', () => {
    const items = [global, amazon, direct];
    expect(pickNearest(items, DIRECT)?.name).toBe('Forcome Direct');
    expect(pickNearest(items, AUTO)?.name).toBe('亚马逊');
    expect(pickNearest(items, MX)?.name).toBe('全局');
  });

  it('与登记顺序无关；比全局层新也不压过店铺层', () => {
    expect(pickNearest([direct, amazon, global], DIRECT)?.name).toBe('Forcome Direct');
    expect(pickNearest([global, direct], DIRECT)?.name).toBe('Forcome Direct');
  });

  it('同一层有几条取最近改的；一条都盖不住为 null', () => {
    const older = item('旧', { platform: null, storeIds: ['mx'] }, '2026-09-01T00:00:00Z');
    const newer = item(
      '新',
      { platform: null, storeIds: ['mx', 'direct'] },
      '2026-09-03T00:00:00Z',
    );
    expect(pickNearest([older, newer], MX)?.name).toBe('新');
    expect(pickNearest([amazon, direct], MX)).toBeNull();
  });
});
