import { describe, expect, it } from 'vitest';
import { orderAdminUrl } from './order-admin-url';

/* 收件箱右栏订单卡的卖家后台外链（待办 06）：三个亚马逊站点与 Shopify 拼出的地址 */

describe('卖家后台订单外链', () => {
  it('亚马逊三个站点：各站点的 Seller Central 域名 + /orders-v3/order/<订单号>', () => {
    const platformOrderId = '113-4567890-1234567';
    expect(orderAdminUrl({ platform: 'amazon', site: 'US', platformOrderId })).toBe(
      'https://sellercentral.amazon.com/orders-v3/order/113-4567890-1234567',
    );
    expect(orderAdminUrl({ platform: 'amazon', site: 'CA', platformOrderId })).toBe(
      'https://sellercentral.amazon.ca/orders-v3/order/113-4567890-1234567',
    );
    expect(orderAdminUrl({ platform: 'amazon', site: 'MX', platformOrderId })).toBe(
      'https://sellercentral.amazon.com.mx/orders-v3/order/113-4567890-1234567',
    );
  });

  it('Shopify：admin.shopify.com/store/<myshopify 域名前缀>/orders/<全局 ID 的数字末段>', () => {
    expect(
      orderAdminUrl({
        platform: 'shopify',
        shopDomain: 'forcome-us.myshopify.com',
        platformOrderId: 'gid://shopify/Order/5550001',
      }),
    ).toBe('https://admin.shopify.com/store/forcome-us/orders/5550001');
  });

  it('拼不出来时为空：订单号或平台标识不是预期的样子', () => {
    expect(orderAdminUrl({ platform: 'amazon', site: 'US', platformOrderId: '#1063' })).toBeNull();
    expect(
      orderAdminUrl({
        platform: 'shopify',
        shopDomain: 'forcome.com',
        platformOrderId: 'gid://shopify/Order/5550001',
      }),
    ).toBeNull();
    expect(
      orderAdminUrl({
        platform: 'shopify',
        shopDomain: 'forcome-us.myshopify.com',
        platformOrderId: '#1063',
      }),
    ).toBeNull();
  });
});
