import type { IntegrationClients, StoreClientSelection } from './clients';
import { ExternalServiceError } from './faults';
import { shopifyClient, WRITE_ORDERS } from './shopify';

/*
 * Shopify 店铺的写权限（write_orders）检测（规格 6.2「accessScopes 检测」、P18 Shopify 卡「写权限 write_orders」行；协调者 2026-12-05
 * 答 Q5）：读 currentAppInstallation.accessScopes，进程内缓存 10 分钟，「测试连接」强制刷新；不建表。
 * actionCapability 与 P18 读它：没授权的店铺，退款、改地址、取消、订单备注（orderUpdate 也要 write_orders）不能执行。
 * 查不成（店铺连不上）时为 null（P18 不下结论，写「未检测」），不缓存，下次再查
 */

/** 缓存多久 */
export const WRITE_SCOPE_CACHE_MS = 10 * 60_000;

interface Cached {
  readonly granted: boolean;
  readonly at: number;
}

const cache = new Map<string, Cached>();

/**
 * 店铺有没有 write_orders：缓存未过期的直接给；refresh（测试连接）或过期时重新查。
 * store 要带店铺 id（缓存按它），clients 选真实现或 Fake
 */
export async function shopifyWriteAccess(
  clients: IntegrationClients,
  store: StoreClientSelection & { readonly id: string },
  now: Date,
  options: { readonly refresh?: boolean } = {},
): Promise<boolean | null> {
  const hit = cache.get(store.id);
  if (!options.refresh && hit && now.getTime() - hit.at < WRITE_SCOPE_CACHE_MS) return hit.granted;
  try {
    const scopes = await clients.forStore(shopifyClient, store).accessScopes();
    const granted = scopes.includes(WRITE_ORDERS);
    cache.set(store.id, { granted, at: now.getTime() });
    return granted;
  } catch (error) {
    if (error instanceof ExternalServiceError) return null;
    throw error;
  }
}

/** 测试：清空缓存 */
export function clearShopifyScopeCache(): void {
  cache.clear();
}
