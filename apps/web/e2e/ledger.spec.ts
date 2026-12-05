import { expect, test, type Page } from '@playwright/test';

/** 示例台账的单（原型数据）都在 2026 年 9 月；台账默认只列本月，看它们要带上费用发生日 */
const SEPTEMBER = '/aftersales/ledger?from=2026-09-01&to=2026-09-30';

/*
 * P13 登记台账（第一期待办 19；PRD P13、S13）。台账上已没有「新建登记」（D-36）：原来点它的四个用例（新建寄配件登记、
 * 保存时校验全部、定位到靠近底部的错误、责任与承担比例一节的布局）随合并期待办 01 删去；编辑登记抽屉的校验与布局见
 * ledger-states.spec.ts 等，造数走非生产环境的 POST /api/aftersales/registrations。
 */

async function loginAs(page: Page, name: string): Promise<void> {
  await page.goto('/dev-login');
  await page.getByRole('button', { name: new RegExp(name) }).click();
  await expect(page.getByRole('banner').getByText(name, { exact: true })).toBeVisible();
}

test('坐席只读查看台账：不显示金额列（P13）', async ({ page }) => {
  await loginAs(page, '李婷');
  await page.goto(SEPTEMBER);
  await expect(page.getByText('售后单的处理方式与寄件登记 · 只读，不含财务字段')).toBeVisible();
  await expect(page.getByTestId('ledger-row').first()).toBeVisible();
  for (const column of ['售后单号', '客户', '店铺与站点', '处理方式', '责任', '状态']) {
    await expect(page.getByRole('columnheader', { name: column, exact: true })).toBeVisible();
  }
  for (const column of ['产品成本', '运费', '额外赔偿']) {
    await expect(page.getByRole('columnheader', { name: column })).toHaveCount(0);
  }
});

test('台账上没有「新建登记」（D-36）：售后负责人、客服主管、坐席都没有', async ({ page }) => {
  for (const name of ['王磊', '周敏', '李婷']) {
    await loginAs(page, name);
    await page.goto(SEPTEMBER);
    await expect(page.getByTestId('ledger-row').first()).toBeVisible();
    await expect(page.getByRole('button', { name: '导出 Excel' })).toBeVisible();
    await expect(page.getByRole('button', { name: '新建登记' })).toHaveCount(0);
  }
});
