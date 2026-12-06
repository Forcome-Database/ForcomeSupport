import type { ConfigScope, Platform } from '@forcome/contracts';

/*
 * 配置的三层取值（PRD R-ST-04「全局 → 平台 → 店铺」；合并期待办 12，协调者 2026-12-06 定）：
 * - 每条配置带一个适用范围（contracts 的 ConfigScope：渠道 = 平台，null 为全部；适用店铺，空为全部店铺）；
 * - 对一个店铺生效的是范围盖得住它的那些条（scopeCovers）：列表项（链接白名单、素材）全都生效；
 * - 单值项（模板，以后的 SLA、处理说明段）在盖得住的里面按 店铺 > 平台 > 全局 取一个（pickNearest），同一层有几条时取最近改的。
 * 签名只有店铺层（channel.store.signature），不经这里。纯函数，放在各模块都能用的 core。
 */

/** 取值的一层 */
export type ConfigLayer = 'store' | 'platform' | 'global';

/** 取值的店铺：id 与平台 */
export interface ScopedStore {
  readonly id: string;
  readonly platform: Platform;
}

/** 范围在哪一层：指定了店铺为店铺层，只限定了平台为平台层，都没限定为全局层 */
export function configLayerOf(scope: ConfigScope): ConfigLayer {
  if (scope.storeIds.length > 0) return 'store';
  if (scope.platform !== null) return 'platform';
  return 'global';
}

/** 范围盖不盖得住这个店铺：平台对得上（或全部），店铺在指定的里面（或全部店铺） */
export function scopeCovers(scope: ConfigScope, store: ScopedStore): boolean {
  if (scope.platform !== null && scope.platform !== store.platform) return false;
  return scope.storeIds.length === 0 || scope.storeIds.includes(store.id);
}

const LAYER_RANK: Record<ConfigLayer, number> = { store: 0, platform: 1, global: 2 };

/**
 * 单值项按层取一个：盖得住这个店铺的里面，店铺层优先，其次平台层，最后全局层；同一层有几条取 updatedAt 最晚的。
 * 一条都盖不住为 null
 */
export function pickNearest<T extends { readonly scope: ConfigScope; readonly updatedAt: Date }>(
  items: readonly T[],
  store: ScopedStore,
): T | null {
  let best: T | null = null;
  for (const item of items) {
    if (!scopeCovers(item.scope, store)) continue;
    if (!best) {
      best = item;
      continue;
    }
    const rank = LAYER_RANK[configLayerOf(item.scope)];
    const bestRank = LAYER_RANK[configLayerOf(best.scope)];
    if (rank < bestRank || (rank === bestRank && item.updatedAt > best.updatedAt)) best = item;
  }
  return best;
}
