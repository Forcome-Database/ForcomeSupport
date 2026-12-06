import { expect, test, type Page } from '@playwright/test';

/*
 * SC-08（PRD 2.2「新店铺上线」，合并期待办 09）：管理员在 P18 新增店铺、登记进线邮箱（163 企业邮箱，含 SMTP 服务器与端口，K8 完整版）
 * → 在 P20 给成员授权这个店铺 → 该成员登录后只看到这个店铺。
 * 开发测试环境长期运行、店铺没有删除（同 stores.spec.ts）：测试店铺固定为「E2E 上线店铺」，只在还没有时新增（本机每次启动重建 e2e 库，
 * 所以本机每次都走新增）；已经有了（之前部署的冒烟建过）就打开编辑抽屉核对上次保存的 163 企业邮箱行（SMTP 字段、授权码「已保存」）。
 * 成员用示例数据里新入职待添加的吴桐（同 team.spec.ts：开头经开发工具「模拟回到通讯录」让他回到没有角色的样子）。
 */

const STORE = 'E2E 上线店铺';
const MAILBOX = 'e2e-launch@forcome.test';
const NEWCOMER = '吴桐';
const NEWCOMER_ID = 'wutong';

async function loginAs(page: Page, name: string): Promise<void> {
  await page.goto('/dev-login');
  await page.getByRole('button', { name: new RegExp(name) }).click();
  await expect(page.getByRole('banner').getByText(name, { exact: true })).toBeVisible();
}

const drawer = (page: Page) => page.getByRole('dialog');
const save = (page: Page) => drawer(page).getByRole('button', { name: '保存', exact: true });

/** 让吴桐回到「钉钉通讯录里、还没分配角色」的样子（开发工具：模拟回到通讯录） */
async function resetNewcomer(page: Page): Promise<void> {
  const status = await page.evaluate(async (userId) => {
    const res = await fetch('/api/dev/dingtalk/rejoin', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userId }),
    });
    return res.status;
  }, NEWCOMER_ID);
  expect(status).toBe(200);
}

/** P18 新增店铺：Shopify · CA，一个 163 企业邮箱进线邮箱（SMTP 按 IMAP 推出，改成杭州机房），测试连接两行都通过后保存 */
async function createStore(page: Page): Promise<void> {
  await page.getByRole('button', { name: '新增店铺' }).click();
  await expect(drawer(page).getByRole('heading', { name: '新增店铺' })).toBeVisible();
  await drawer(page).getByRole('combobox', { name: '平台' }).click();
  await page.getByRole('option', { name: 'Shopify', exact: true }).click();
  await drawer(page).getByRole('textbox', { name: '店铺名' }).fill(STORE);
  await drawer(page).getByRole('button', { name: '站点（多选）' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'CA' }).click();
  await page.keyboard.press('Escape');
  await drawer(page)
    .getByRole('textbox', { name: '平台标识 · Shopify 店铺域名' })
    .fill('e2e-launch.myshopify.com');

  const row = drawer(page).getByTestId('mailbox-row').first();
  await row.getByRole('textbox', { name: '进线邮箱 1', exact: true }).fill(MAILBOX);
  await row.getByRole('combobox').click();
  await page.getByRole('option', { name: '163 企业邮箱' }).click();
  // SMTP 按 IMAP 服务器推出（imaphz → smtphz），端口 465
  await row.getByRole('textbox', { name: 'IMAP 服务器' }).fill('imaphz.qiye.163.com');
  await expect(row.getByRole('textbox', { name: 'SMTP 服务器' })).toHaveValue(
    'smtphz.qiye.163.com',
  );
  await expect(row.getByRole('textbox', { name: 'SMTP 端口' })).toHaveValue('465');
  await expect(row.getByText('按 IMAP 服务器推出；手动改过就不再跟着变')).toBeVisible();
  await row.getByLabel('客户端授权码').fill('e2e-launch-code');
  await row.getByRole('button', { name: '测试连接' }).click();
  await expect(row.getByTestId('mailbox-test-result')).toHaveText([
    'IMAP：收件箱与「已发送」均可访问',
    'SMTP：登录正常（未发信）',
  ]);
  await save(page).click();
  await expect(drawer(page)).toHaveCount(0);
  await expect(page.getByText('店铺已保存').last()).toBeVisible();
}

test('SC-08：P18 新增店铺并登记 163 企业邮箱（含 SMTP）→ P20 给成员授权这个店铺 → 成员只看到这个店铺', async ({
  page,
}) => {
  await loginAs(page, '刘洋');
  await page.goto('/settings/channels');
  const storeRows = page.getByTestId('store-row');
  await expect(storeRows.filter({ hasText: 'Forcome Direct' })).toBeVisible();
  const launchRow = storeRows.filter({ hasText: MAILBOX });
  if ((await launchRow.count()) === 0) await createStore(page);
  await expect(launchRow).toContainText(STORE);
  await expect(launchRow).toContainText('Shopify 客服邮箱 · 163 企业邮箱');

  // 重开：SMTP 字段照保存的写，授权码只写「已保存」
  await page.getByRole('button', { name: `编辑 ${STORE}` }).click();
  const saved = drawer(page).locator(`[data-testid="mailbox-row"][data-address="${MAILBOX}"]`);
  await expect(saved.getByRole('textbox', { name: 'IMAP 服务器' })).toHaveValue(
    'imaphz.qiye.163.com',
  );
  await expect(saved.getByRole('textbox', { name: 'SMTP 服务器' })).toHaveValue(
    'smtphz.qiye.163.com',
  );
  await expect(saved.getByRole('textbox', { name: 'SMTP 端口' })).toHaveValue('465');
  await expect(saved.getByTestId('auth-code-saved')).toHaveValue('已保存');
  await page.keyboard.press('Escape');
  await expect(drawer(page)).toHaveCount(0);

  // P20：从钉钉添加吴桐，坐席，指定店铺只勾新店铺
  await resetNewcomer(page);
  await page.goto('/settings/team');
  await expect(page.getByRole('heading', { name: '团队与权限' })).toBeVisible();
  await page.getByRole('button', { name: '从钉钉添加' }).click();
  await drawer(page).getByLabel(/^成员/).click();
  await page.getByPlaceholder('搜索姓名或邮箱').fill(NEWCOMER_ID);
  await page.getByRole('option', { name: new RegExp(NEWCOMER) }).click();
  await drawer(page).getByRole('checkbox', { name: '坐席' }).click();
  await drawer(page).getByRole('radio', { name: '指定店铺' }).click();
  await drawer(page).getByRole('checkbox', { name: STORE }).click();
  await save(page).click();
  await expect(drawer(page)).toHaveCount(0);
  await expect(page.getByText('已添加成员')).toBeVisible();
  const member = page.getByTestId('team-row').filter({ hasText: new RegExp(`^.?${NEWCOMER}`) });
  await expect(member).toContainText(STORE);

  // 以吴桐登录：店铺筛选只有授权的新店铺
  await page.context().clearCookies();
  await loginAs(page, NEWCOMER);
  const stores = await page.evaluate(async () => {
    const res = await fetch('/api/channel/store-options');
    return ((await res.json()) as { stores: { name: string }[] }).stores.map((s) => s.name);
  });
  expect(stores).toEqual([STORE]);
});
