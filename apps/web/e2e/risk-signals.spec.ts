import { expect, test, type Page } from '@playwright/test';

/*
 * P19「风险信号」页签（K15，合并期待办 16；PRD P19、7.4，原型 StatesAdmin K15）：
 * - 客服主管进处理规则，切到「风险信号」：地址栏带 tab=risk_signals，7 行，锁定的五类写「不可关闭」；平台风险的关键词只读展开；
 * - 关掉「重复联系」先二次确认，取消则开关恢复；确认后进吸底保存栏、页签名旁有圆点；放弃后恢复；
 * - 改阈值：不是 1–100000 的整数时报错；有效值回车后二次确认，确定后进保存栏，保存后浮层「设置已保存」，刷新后是新值。
 * 可在开发测试环境重复执行：阈值在 300 与 400 之间来回（取当时的值），开关只改不存。
 */

async function loginAs(page: Page, name: string): Promise<void> {
  await page.goto('/dev-login');
  await page.getByRole('button', { name: new RegExp(name) }).click();
  await expect(page.getByRole('banner').getByText(name, { exact: true })).toBeVisible();
}

const signal = (page: Page, code: string) => page.getByTestId(`risk-signal-${code}`);
const saveBar = (page: Page) => page.getByTestId('save-bar');
const threshold = (page: Page) => page.getByLabel('高价值阈值（美元）');

test.beforeEach(async ({ page }) => {
  await loginAs(page, '周敏');
});

test('K15：7 行、锁定的写「不可关闭」，关键词只读展开；关掉重复联系先二次确认，取消恢复、确认进保存栏', async ({
  page,
}) => {
  await page.goto('/settings/rules');
  await page.getByRole('tab', { name: /风险信号/ }).click();
  await expect(page).toHaveURL(/\/settings\/rules\?tab=risk_signals$/);
  await expect(page.locator('[data-testid^="risk-signal-"]')).toHaveCount(7);
  await expect(page.getByText('7 条 · 命中即转人工，多条命中取优先级最高的一条')).toBeVisible();
  await expect(page.getByText('不可关闭', { exact: true })).toHaveCount(5);
  await expect(signal(page, 'safety_incident').getByRole('switch')).toBeDisabled();

  // 平台风险的关键词只读展开
  await signal(page, 'platform_risk')
    .getByRole('button', { name: /关键词 \d+ 个/ })
    .click();
  await expect(signal(page, 'platform_risk')).toContainText('只读 · 代码仓库维护，随回归发布');
  await expect(page.getByTestId('risk-keywords-platform_risk')).toContainText('A-to-Z');

  // 关掉重复联系：二次确认，取消则开关恢复
  const repeat = signal(page, 'repeat_contact').getByRole('switch', {
    name: '风险信号「重复联系」',
  });
  await expect(repeat).toBeChecked();
  await repeat.click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('关闭风险信号「重复联系」？');
  await expect(dialog).toContainText('关闭后，重复联系 2 次的来信不再转人工，可能自动发送');
  await dialog.getByRole('button', { name: '取消' }).click();
  await expect(dialog).toBeHidden();
  await expect(repeat).toBeChecked();
  await expect(saveBar(page)).toContainText('没有未保存的修改');

  // 确认：进保存栏，页签名旁有圆点；放弃后恢复
  await repeat.click();
  // 弹窗右上角的 × 读屏名也是「关闭」，按按钮上的字找
  await page.getByRole('alertdialog').getByText('关闭', { exact: true }).click();
  await expect(repeat).not.toBeChecked();
  await expect(saveBar(page)).toContainText('有 1 项未保存修改');
  await expect(saveBar(page)).toContainText('重复联系：开 → 关；离开页面前会提示');
  await expect(page.getByRole('img', { name: '有未保存修改' })).toBeVisible();
  await saveBar(page).getByRole('button', { name: '放弃' }).click();
  await expect(repeat).toBeChecked();
  await expect(saveBar(page)).toContainText('没有未保存的修改');
});

test('K15：改阈值报错与二次确认，保存后刷新是新值', async ({ page }) => {
  await page.goto('/settings/rules?tab=risk_signals');
  const input = threshold(page);
  await expect(input).toBeVisible();
  const from = await input.inputValue();
  const to = from === '300' ? '400' : '300';

  await input.fill('0');
  await input.press('Enter');
  await expect(page.getByText('请填写 1–100000 的整数')).toBeVisible();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);

  await input.fill(to);
  await input.press('Enter');
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('修改高价值阈值？');
  await expect(dialog).toContainText(`高价值阈值改为 $${to}`);
  await expect(dialog).toContainText('超过 $300 的审批项仍一律走主管审批，不随这里变。');
  await dialog.getByRole('button', { name: '确定' }).click();
  await expect(saveBar(page)).toContainText(`高价值阈值：$${from} → $${to}`);

  await saveBar(page).getByRole('button', { name: '保存' }).click();
  await expect(page.getByText('设置已保存')).toBeVisible();
  await expect(saveBar(page)).toContainText('没有未保存的修改');

  await page.reload();
  await expect(threshold(page)).toHaveValue(to);
});
