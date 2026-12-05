import type { WriteGuardPolicy } from '../core';
import { ExternalServiceError } from './faults';

/*
 * 写操作守卫（规格 1.7、6.1，ADR 0013 修订 2026-10-24 与第 7 片落地）：非生产环境的写请求按运行配置的白名单放行——
 * 按店铺（平台标识：Shopify 店铺域名、亚马逊卖家 ID），可细到订单（「平台标识/平台订单号」）。开关与白名单来自
 * WRITE_ALLOWLIST_ONLY、WRITE_ALLOWLIST（core 的 loadConfig），非生产环境默认打开、白名单为空（一个写请求也不发），生产环境不检查。
 *
 * 守卫放在离网络最近的一层：出站 HTTP 工厂（http.ts）对发往平台写接口主机的非 GET 请求一律当写操作检查，只放过显式标了
 * readOnly 的（Shopify GraphQL 的查询、换令牌也是 POST）。漏标 readOnly 的后果只是非生产环境被拦、测试里看得见，是安全的那一边。
 * Fake 不是外部调用，不检查。
 */

/** 写请求不在白名单里，没有发出（不可重试：统一动作以 failed_permanent 结束） */
export class WriteNotAllowedError extends ExternalServiceError {
  override name = 'WriteNotAllowedError';

  constructor(system: string, operation: string, target: string) {
    super(system, operation, `写操作守卫：${target} 不在写操作白名单里，未发送`, false);
  }
}

/** 守卫要的写请求目标：店铺的平台标识（没有店铺的全局客户端为 null），与写请求带的平台订单号 */
export interface WriteTarget {
  readonly storePlatformId: string | null;
  readonly orderId?: string;
}

export class WriteGuard {
  readonly allowlistOnly: boolean;
  /** 整个店铺放行：平台标识（小写） */
  readonly #stores: ReadonlySet<string>;
  /** 只放行某几单：平台标识（小写）→ 平台订单号 */
  readonly #orders: ReadonlyMap<string, ReadonlySet<string>>;

  constructor(policy: WriteGuardPolicy) {
    this.allowlistOnly = policy.allowlistOnly;
    const stores = new Set<string>();
    const orders = new Map<string, Set<string>>();
    for (const entry of policy.allowlist) {
      const slash = entry.indexOf('/');
      if (slash < 0) {
        stores.add(entry.trim().toLowerCase());
        continue;
      }
      const store = entry.slice(0, slash).trim().toLowerCase();
      const order = entry.slice(slash + 1).trim();
      const set = orders.get(store) ?? new Set<string>();
      set.add(order);
      orders.set(store, set);
    }
    this.#stores = stores;
    this.#orders = orders;
  }

  /**
   * 开关关闭时都放行。打开时：店铺在白名单里的放行；只登记了某几单的，写请求带的订单号在其中才放行，
   * 没带订单号的写请求只按店铺级白名单判断（不放行）。没有店铺的写请求不放行
   */
  isAllowed(target: WriteTarget): boolean {
    if (!this.allowlistOnly) return true;
    if (target.storePlatformId === null) return false;
    const store = target.storePlatformId.trim().toLowerCase();
    if (this.#stores.has(store)) return true;
    if (target.orderId === undefined) return false;
    return this.#orders.get(store)?.has(target.orderId.trim()) ?? false;
  }

  /** 放行返回 null，不放行返回要抛的 WriteNotAllowedError（出站 HTTP 工厂先记调用记录再抛） */
  check(system: string, operation: string, target: WriteTarget): WriteNotAllowedError | null {
    if (this.isAllowed(target)) return null;
    const store = target.storePlatformId ?? '（没有店铺）';
    return new WriteNotAllowedError(
      system,
      operation,
      target.orderId === undefined ? `店铺 ${store}` : `店铺 ${store} 的订单 ${target.orderId}`,
    );
  }

  /** 写请求发出前调用：不放行就抛 WriteNotAllowedError */
  assertAllowed(system: string, operation: string, target: WriteTarget): void {
    const error = this.check(system, operation, target);
    if (error) throw error;
  }
}
