import type { Site } from './channel';

/*
 * 收件箱右栏订单卡标题右侧的「卖家后台」「Shopify 后台」外链（PRD P01、P02 右栏「订单」；待办 06，协调者 2026-12-05 定）：
 * 链接只在这里拼一处，页面在新标签页打开（rel="noopener noreferrer"）。拼不出来（平台标识或订单号不是预期的样子）时为空，页面不出链接。
 *
 * - 亚马逊：各站点的 Seller Central 域名取自官方文档 https://developer-docs.amazon.com/sp-api/docs/seller-central-urls ；
 *   订单详情页的路径「/orders-v3/order/<AmazonOrderId>」不是官方文档给的，是 Seller Central 实际在用的地址（官方文档没有写订单页的地址）。
 *   哪天亚马逊改了路径，只改这里；三个站点能否打开订单详情记在真实环境验收矩阵（规格 Testing「必须在真实环境验证的」）。
 * - Shopify：官方帮助页 https://help.shopify.com/en/manual/shopify-admin/using-json 的订单页写法
 *   「https://admin.shopify.com/store/<店铺名>/orders/<订单 id>」；店铺名取店铺平台标识（<店铺名>.myshopify.com）的前缀，
 *   订单 id 是 REST Admin API 的数字 id（GraphQL Order.legacyResourceId，即全局 ID gid://shopify/Order/<id> 的末段，
 *   https://shopify.dev/docs/api/admin-graphql/latest/objects/Order ）。
 */

/** 亚马逊各站点的 Seller Central 域名（官方文档 Seller Central URLs，北美三站） */
const SELLER_CENTRAL_HOSTS: Record<Site, string> = {
  US: 'sellercentral.amazon.com',
  CA: 'sellercentral.amazon.ca',
  MX: 'sellercentral.amazon.com.mx',
};

const SHOPIFY_DOMAIN = /^([a-z0-9][a-z0-9-]*)\.myshopify\.com$/i;
const SHOPIFY_ORDER_GID = /^gid:\/\/shopify\/Order\/(\d+)$/;
const AMAZON_ORDER_ID = /^\d{3}-\d{7}-\d{7}$/;

export type OrderAdminRef =
  | {
      readonly platform: 'amazon';
      /** 工单的站点 */
      readonly site: Site;
      /** AmazonOrderId（如 113-4567890-1234567） */
      readonly platformOrderId: string;
    }
  | {
      readonly platform: 'shopify';
      /** 店铺的平台标识：Shopify 店铺域名（<店铺名>.myshopify.com） */
      readonly shopDomain: string;
      /** 订单的 Admin API 全局 ID（gid://shopify/Order/<数字 id>） */
      readonly platformOrderId: string;
    };

/** 订单在卖家后台的详情页地址；拼不出来为空 */
export function orderAdminUrl(ref: OrderAdminRef): string | null {
  if (ref.platform === 'amazon') {
    const orderId = ref.platformOrderId.trim();
    if (!AMAZON_ORDER_ID.test(orderId)) return null;
    return `https://${SELLER_CENTRAL_HOSTS[ref.site]}/orders-v3/order/${orderId}`;
  }
  const shop = SHOPIFY_DOMAIN.exec(ref.shopDomain.trim())?.[1];
  const id = SHOPIFY_ORDER_GID.exec(ref.platformOrderId.trim())?.[1];
  if (!shop || !id) return null;
  return `https://admin.shopify.com/store/${shop.toLowerCase()}/orders/${id}`;
}
