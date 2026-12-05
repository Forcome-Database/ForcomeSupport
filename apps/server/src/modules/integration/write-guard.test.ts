import { describe, expect, it } from 'vitest';
import { ExternalServiceError } from './faults';
import { WriteGuard, WriteNotAllowedError } from './write-guard';

const SHOP = 'forcome-dev.myshopify.com';
const SELLER = 'A1EXAMPLESELLER';

describe('写操作守卫（规格 1.7、ADR 0013 修订）', () => {
  it('开关关闭（生产环境默认）时什么都放行', () => {
    const guard = new WriteGuard({ allowlistOnly: false, allowlist: [] });
    expect(guard.isAllowed({ storePlatformId: SHOP })).toBe(true);
    expect(guard.isAllowed({ storePlatformId: null })).toBe(true);
  });

  it('打开且白名单为空时一个写请求也不放行', () => {
    const guard = new WriteGuard({ allowlistOnly: true, allowlist: [] });
    expect(guard.isAllowed({ storePlatformId: SHOP })).toBe(false);
    expect(guard.isAllowed({ storePlatformId: SHOP, orderId: '1' })).toBe(false);
  });

  it('按店铺放行：平台标识不分大小写', () => {
    const guard = new WriteGuard({ allowlistOnly: true, allowlist: [SHOP] });
    expect(guard.isAllowed({ storePlatformId: 'Forcome-Dev.myshopify.com' })).toBe(true);
    expect(guard.isAllowed({ storePlatformId: SHOP, orderId: 'gid://shopify/Order/9' })).toBe(true);
    expect(guard.isAllowed({ storePlatformId: 'forcome-us.myshopify.com' })).toBe(false);
    expect(guard.isAllowed({ storePlatformId: null })).toBe(false);
  });

  it('细到订单：只放行登记的那几单；写请求没带订单号时只按店铺级白名单判断', () => {
    const guard = new WriteGuard({
      allowlistOnly: true,
      allowlist: [`${SELLER}/114-0000000-0000001`, `${SHOP}/gid://shopify/Order/1`],
    });
    expect(guard.isAllowed({ storePlatformId: SELLER, orderId: '114-0000000-0000001' })).toBe(true);
    expect(guard.isAllowed({ storePlatformId: SELLER, orderId: '114-0000000-0000002' })).toBe(
      false,
    );
    expect(guard.isAllowed({ storePlatformId: SELLER })).toBe(false);
    expect(guard.isAllowed({ storePlatformId: SHOP, orderId: 'gid://shopify/Order/1' })).toBe(true);
  });

  it('不放行时抛 WriteNotAllowedError：外部错误、不可重试，说明哪个店铺哪一单', () => {
    const guard = new WriteGuard({ allowlistOnly: true, allowlist: [] });
    let error: unknown;
    try {
      guard.assertAllowed('shopify', 'refundCreate', { storePlatformId: SHOP, orderId: '1' });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(WriteNotAllowedError);
    expect(error).toBeInstanceOf(ExternalServiceError);
    expect((error as WriteNotAllowedError).retryable).toBe(false);
    expect((error as Error).message).toContain(`店铺 ${SHOP} 的订单 1 不在写操作白名单里`);
  });
});
