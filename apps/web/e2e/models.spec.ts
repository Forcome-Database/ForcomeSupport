import { modelBreakerCardSchema, modelSettingsSchema } from '@forcome/contracts';
import { expect, test, type Page } from '@playwright/test';

/*
 * P25 模型、K28 模型编辑抽屉与 P26 系统状态的模型熔断卡（合并期待办 07；PRD P25、P26、K28、K6、G8）：
 * - P25 列出 11 个用途；「查看调用记录」进 P26 并带 calls=1（K26 抽屉归第 60 张）；
 * - K28：思考三段「模型默认 · 关 · 开」，选「开」时输出上限低于下限报错，「模型默认」不触发；嵌入只配主模型与时限；
 * - 改时限 → 确定 → 吸底保存栏写修改摘要 → 保存 → 成功浮层，刷新后是新值；
 * - 有未保存的修改时离开本页先确认（G8），放弃后进 P26，模型熔断卡 11 行，「去模型设置」回到 P25。
 * 可在开发测试环境重复执行：只改摘要 summarize 的时限，在 30 与 40 秒之间来回（取当时的值）；其余只改不存。
 */

async function loginAs(page: Page, name: string): Promise<void> {
  await page.goto('/dev-login');
  await page.getByRole('button', { name: new RegExp(name) }).click();
  await expect(page.getByRole('banner').getByText(name, { exact: true })).toBeVisible();
}

const row = (page: Page, use: string) =>
  page.locator(`[data-testid="model-row"][data-use="${use}"]`);
const drawer = (page: Page) => page.getByTestId('model-drawer');
const saveBar = (page: Page) => page.getByTestId('save-bar');

test.beforeEach(async ({ page }) => {
  await loginAs(page, '刘洋');
});

test('P25 列出 11 个用途；「查看调用记录」进 P26 并带 calls=1', async ({ page }) => {
  await page.goto('/settings/models');
  await expect(page.getByRole('heading', { name: '模型', exact: true })).toBeVisible();
  await expect(page.getByTestId('model-row')).toHaveCount(11);
  await expect(page.getByText('11 个', { exact: true })).toBeVisible();
  await expect(row(page, 'embed')).toContainText('text-embedding-3-small');

  await page.getByRole('link', { name: '查看调用记录' }).click();
  await expect(page).toHaveURL(/\/settings\/health\?calls=1$/);
  await expect(page.getByRole('heading', { name: '系统状态', exact: true })).toBeVisible();
});

test('K28：思考三段，选「开」时输出上限低于下限报错，「模型默认」不触发；嵌入只配主模型与时限', async ({
  page,
}) => {
  await page.goto('/settings/models');
  await row(page, 'draft').getByRole('button', { name: '编辑草稿 draft' }).click();
  await expect(drawer(page).getByText('编辑用途 · 草稿 draft')).toBeVisible();
  const thinking = drawer(page).getByRole('radiogroup');
  await expect(thinking.getByRole('radio', { name: '关' })).toHaveAttribute('aria-checked', 'true');

  await thinking.getByRole('radio', { name: '开' }).click();
  await drawer(page).getByLabel('输出上限').fill('4,000');
  await drawer(page).getByRole('button', { name: '确定' }).click();
  await expect(drawer(page).getByText('开思考时输出上限不低于 8,000')).toBeVisible();

  // 改选「模型默认」：错误撤掉，确定后进保存栏
  await thinking.getByRole('radio', { name: '模型默认' }).click();
  await expect(drawer(page).getByText('开思考时输出上限不低于 8,000')).toBeHidden();
  await drawer(page).getByRole('button', { name: '确定' }).click();
  await expect(drawer(page)).toBeHidden();
  await expect(saveBar(page)).toContainText('有 1 项未保存修改');
  await expect(saveBar(page)).toContainText('草稿 draft 思考（后台）：关 → 模型默认');
  await expect(row(page, 'draft')).toContainText('已修改');
  await saveBar(page).getByRole('button', { name: '放弃' }).click();
  await expect(saveBar(page)).toContainText('没有未保存的修改');

  // 嵌入：只有主模型与时限
  await row(page, 'embed').getByRole('button', { name: '编辑嵌入 embed' }).click();
  await expect(drawer(page).getByLabel('主模型')).toBeVisible();
  await expect(drawer(page).getByLabel('时限（后台单次调用）')).toBeVisible();
  await expect(drawer(page).getByText('思考（后台）')).toHaveCount(0);
  await expect(drawer(page).getByText('备用模型')).toHaveCount(0);
});

test('改时限 → 确定 → 保存栏写摘要 → 保存成功，刷新后是新值', async ({ page }) => {
  const res = await page.request.get('/api/settings/models');
  const before = modelSettingsSchema
    .parse(await res.json())
    .rows.find((r) => r.use === 'summarize')!;
  const next = before.timeoutSeconds === 40 ? 30 : 40;

  await page.goto('/settings/models');
  await row(page, 'summarize').getByRole('button', { name: '编辑摘要 summarize' }).click();
  await drawer(page).getByLabel('时限（后台单次调用）').fill(String(next));
  await drawer(page).getByRole('button', { name: '确定' }).click();
  await expect(saveBar(page)).toContainText(
    `摘要 summarize 时限（秒）：${before.timeoutSeconds} → ${next}`,
  );
  await expect(row(page, 'summarize')).toContainText(`${next}s`);

  await saveBar(page).getByRole('button', { name: '保存' }).click();
  await expect(page.getByText('设置已保存')).toBeVisible();
  await expect(saveBar(page)).toContainText('没有未保存的修改');
  await page.reload();
  await expect(row(page, 'summarize')).toContainText(`${next}s`);
});

test('有未保存的修改时离开（G8）：放弃后进 P26，模型熔断卡 11 行，「去模型设置」回到 P25', async ({
  page,
}) => {
  await page.goto('/settings/models');
  await row(page, 'translate').getByRole('button', { name: '编辑译文 translate' }).click();
  await drawer(page).getByLabel('时限（后台单次调用）').fill('25');
  await drawer(page).getByRole('button', { name: '确定' }).click();

  await page.getByRole('link', { name: '系统状态' }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(
    dialog.getByText('「模型」有 1 项未保存的修改。放弃后恢复为上次保存的值。'),
  ).toBeVisible();
  await dialog.getByRole('button', { name: '放弃修改' }).click();

  await expect(page).toHaveURL(/\/settings\/health$/);
  const card = modelBreakerCardSchema.parse(
    await (await page.request.get('/api/system/model-breakers')).json(),
  );
  await expect(page.getByTestId('breaker-row')).toHaveCount(card.rows.length);
  expect(card.rows).toHaveLength(11);
  await page.getByRole('link', { name: '去模型设置' }).click();
  await expect(page).toHaveURL(/\/settings\/models$/);
  await expect(saveBar(page)).toContainText('没有未保存的修改');
});
