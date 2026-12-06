import { actionMappingSchema, type ActionMapping } from '@forcome/contracts';
import { expect, test, type Page } from '@playwright/test';

/*
 * P22 设置 · 动作映射（合并期待办 23；原型 SettingsActions、StatesAdmin K7 小样；PRD P22、K6、G8）：
 * - 管理员从设置菜单进来：说明卡、十行映射、平台不支持悬停原因；
 * - 改一格（退款 · 亚马逊店铺 → 人工操作清单）：保存栏写修改摘要，保存后成功浮层；改回去再保存（共用的 e2e 库不留改动）；
 * - 积加连接异常（接口桩，按真实响应只改连接状态）：映射到积加的格加「连接异常」；
 * - 客服主管打不开（G2）。
 */

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

async function loginAs(page: Page, name: string): Promise<void> {
  await page.goto('/dev-login');
  await page.getByRole('button', { name: new RegExp(name) }).click();
  await expect(page.getByRole('banner').getByText(name, { exact: true })).toBeVisible();
}

const saveBar = (page: Page) => page.getByTestId('save-bar');
const row = (page: Page, label: string) =>
  page.getByTestId('action-mapping-row').filter({ has: page.getByText(label, { exact: true }) });

test('管理员：设置菜单「动作映射」、说明卡与十行映射；平台不支持悬停写原因', async ({ page }) => {
  await loginAs(page, '刘洋');
  await page.goto('/settings/channels');
  await page
    .getByRole('navigation', { name: '设置' })
    .getByRole('link', { name: '动作映射' })
    .click();
  await expect(page).toHaveURL(/\/settings\/actions$/);
  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { level: 1, name: '动作映射' })).toBeVisible();
  await expect(main.getByTestId('action-mapping-explain')).toContainText('易仓经积加对接');
  await expect(main.getByTestId('action-mapping-row')).toHaveCount(10);
  await expect(main.getByTestId('action-mapping-row').locator('td:first-child')).toHaveText([
    '查订单',
    '查物流',
    '查库存',
    '回复客户',
    '创建售后出库单',
    '订单备注',
    '退款',
    '改地址',
    '取消',
    '查件',
  ]);
  await expect(row(page, '查件')).toContainText('人工操作清单（暂无接口）');
  await row(page, '改地址').getByText('平台不支持').hover();
  await expect(page.getByRole('tooltip')).toHaveText(
    '亚马逊不允许卖家改地址：草稿引导买家取消后重新下单',
  );
  await expect(saveBar(page)).toContainText('没有未保存的修改');
});

test('改一格：下拉只列该格的接口与人工操作清单；保存栏写摘要，保存后成功浮层；改回去再保存', async ({
  page,
}) => {
  await loginAs(page, '刘洋');
  await page.goto('/settings/actions');
  await row(page, '退款')
    .getByRole('button', { name: /退款 · 亚马逊店铺/ })
    .click();
  const menu = page.getByRole('menu');
  await expect(menu).toContainText('退款 · 亚马逊店铺');
  await expect(menu.getByRole('menuitemradio')).toHaveText(['SP-API', '人工操作清单']);
  await expect(menu).toContainText('选「人工操作清单」：批准后不调接口');
  await menu.getByRole('menuitemradio', { name: '人工操作清单' }).click();
  await expect(saveBar(page)).toContainText('有 1 项未保存修改');
  await expect(saveBar(page)).toContainText('退款 · 亚马逊店铺：SP-API → 人工操作清单');
  // 改过的格旁标「已修改」（同 P20，K6 ③）
  await expect(row(page, '退款')).toContainText('已修改');
  await saveBar(page).getByRole('button', { name: '保存' }).click();
  await expect(page.getByText('设置已保存')).toBeVisible();
  await expect(saveBar(page)).toContainText('没有未保存的修改');
  await expect(row(page, '退款')).not.toContainText('已修改');
  await expect(row(page, '退款')).toContainText('人工操作清单');

  await row(page, '退款')
    .getByRole('button', { name: /退款 · 亚马逊店铺/ })
    .click();
  await page.getByRole('menuitemradio', { name: 'SP-API' }).click();
  await saveBar(page).getByRole('button', { name: '保存' }).click();
  await expect(saveBar(page)).toContainText('没有未保存的修改');
  await expect(row(page, '退款').getByRole('button', { name: /退款 · 亚马逊店铺/ })).toContainText(
    'SP-API',
  );
});

/** 按真实响应只改积加的连接状态 */
export async function stubJijiaAbnormal(page: Page): Promise<void> {
  await page.route('**/api/settings/action-mapping', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const real = actionMappingSchema.parse(await (await route.fetch()).json());
    const body: ActionMapping = {
      rows: real.rows.map((r) => ({
        ...r,
        amazon: r.amazon.executor === 'jijia' ? { ...r.amazon, connection: 'abnormal' } : r.amazon,
        shopify:
          r.shopify.executor === 'jijia' ? { ...r.shopify, connection: 'abnormal' } : r.shopify,
      })),
    };
    await route.fulfill({ json: body });
  });
}

test('积加连接异常（K7 小样，接口桩）：查库存、创建售后出库单两行加「连接异常」', async ({
  page,
}) => {
  await stubJijiaAbnormal(page);
  await loginAs(page, '刘洋');
  await page.goto('/settings/actions');
  for (const label of ['查库存', '创建售后出库单']) {
    await expect(row(page, label).getByText('连接异常')).toHaveCount(2);
  }
  await expect(row(page, '退款').getByText('连接异常')).toHaveCount(0);
});

test('客服主管打不开动作映射（G2）', async ({ page }) => {
  await loginAs(page, '周敏');
  await page.goto('/settings/actions');
  await expect(page.getByText('没有访问权限')).toBeVisible();
});
