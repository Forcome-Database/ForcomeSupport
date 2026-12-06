import { expect, test, type Page } from '@playwright/test';

/*
 * 外壳（第一期待办 04）：按角色的导航与默认首页（PRD 4.1 导航表，7 个入口；合并期待办 01；顶栏店铺范围、全局搜索、角标与设置落点
 * 见 topbar.spec.ts，合并期待办 05）、收件箱 / 审批 / 知识库的开发占位页、
 * 无权限页面 G2（AC-ST-03）、密度切换并保存在服务端（AC-ST-04、G9）与保存失败的浮层（G5）、退出登录、
 * 只有生产厂对接人角色的成员登录被拒（G12 第四种「请在钉钉手机端打开」）。
 * 开发测试环境长期运行、数据会累积：改了密度的用例最后改回舒适，开头也不假定当前是哪一档。
 */

async function loginAs(page: Page, name: string): Promise<void> {
  await page.goto('/dev-login');
  await page.getByRole('button', { name: new RegExp(name) }).click();
  await expect(page.getByRole('banner').getByText(name, { exact: true })).toBeVisible();
}

async function logout(page: Page): Promise<void> {
  await page
    .getByRole('banner')
    .getByRole('button', { name: /售后负责人|客服主管|坐席|管理员|知识库负责人/ })
    .click();
  await page.getByRole('menuitem', { name: '退出登录' }).click();
  await expect(page).toHaveURL(/\/dev-login$/);
}

const navLinks = (page: Page) => page.getByRole('navigation', { name: '导航' }).getByRole('link');

test('各角色登录后进入自己的默认首页（PRD 4.1），导航只有有权限的入口', async ({ page }) => {
  const table: [string, string, string[]][] = [
    ['李婷', '/inbox', ['收件箱', '工单', '售后', '审批', '知识库']],
    ['周敏', '/inbox', ['收件箱', '工单', '售后', '审批', '知识库', '报表', '设置']],
    ['王磊', '/aftersales/ledger', ['收件箱', '工单', '售后', '审批', '知识库', '报表']],
    ['赵倩', '/knowledge', ['工单', '知识库', '报表']],
    ['刘洋', '/reports', ['报表', '设置']],
  ];
  for (const [name, home, nav] of table) {
    await loginAs(page, name);
    await expect(page).toHaveURL((url) => url.pathname === home);
    // 入口名后可能跟着角标的数（收件箱的需处理，待办 06；角标的核对见 topbar.spec.ts、inbox.spec.ts）
    await expect(navLinks(page)).toHaveText(nav.map((label) => new RegExp(`^${label}\\d*$`)));
    // 当前页面对应的入口标为当前项
    await expect(navLinks(page).and(page.locator('[aria-current="page"]'))).toHaveCount(1);
    // 顶栏的店铺范围与全局搜索（合并期待办 05，细节见 topbar.spec.ts）
    await expect(page.getByTestId('store-scope')).toHaveText('店铺：全部店铺');
    await expect(page.getByPlaceholder('搜索工单、订单号、客户邮箱')).toBeVisible();
    await logout(page);
  }
});

test('坐席从链接打开设置页显示无权限，只能返回首页（AC-ST-03、G2）', async ({ page }) => {
  await loginAs(page, '李婷');
  await page.goto('/settings');

  await expect(page.getByText('没有访问权限')).toBeVisible();
  await expect(
    page.getByText('「渠道与店铺」只对管理员开放。你当前的角色是坐席，如需开通请联系管理员刘洋。'),
  ).toBeVisible();
  const main = page.getByRole('main');
  await expect(main.getByRole('link')).toHaveText(['返回首页']);
  await expect(main.getByRole('button')).toHaveCount(0);

  await main.getByRole('link', { name: '返回首页' }).click();
  await expect(page).toHaveURL((url) => url.pathname === '/inbox');
  await expect(page.getByText('没有访问权限')).toHaveCount(0);
});

test('收件箱入口进 P01（待办 06）；知识库入口先落到开发占位页，页面里只有一行「本页由待办 NN 实现」；审批进 P15（待办 23）', async ({
  page,
}) => {
  await loginAs(page, '李婷');
  const nav = page.getByRole('navigation', { name: '导航' });
  await nav.getByRole('link', { name: '收件箱' }).click();
  await expect(page).toHaveURL((url) => url.pathname === '/inbox');
  await expect(page.getByRole('heading', { name: '待处理', exact: true })).toBeVisible();
  await expect(nav.getByRole('link', { name: '收件箱' })).toHaveAttribute('aria-current', 'page');
  for (const [entry, path, text] of [['知识库', '/knowledge', '本页由待办 20 实现']] as const) {
    await nav.getByRole('link', { name: entry }).click();
    await expect(page).toHaveURL((url) => url.pathname === path);
    await expect(page.getByRole('main')).toHaveText(text);
    await expect(nav.getByRole('link', { name: entry })).toHaveAttribute('aria-current', 'page');
  }
  await nav.getByRole('link', { name: '审批' }).click();
  await expect(page).toHaveURL((url) => url.pathname === '/approvals');
  await expect(page.getByRole('heading', { level: 1, name: '审批' })).toBeVisible();
  await expect(nav.getByRole('link', { name: '审批' })).toHaveAttribute('aria-current', 'page');
  // 没有权限的占位页同样显示 G2：管理员没有审批
  await logout(page);
  await loginAs(page, '刘洋');
  await page.goto('/approvals');
  await expect(page.getByText('没有访问权限')).toBeVisible();
});

async function chooseDensity(page: Page, label: '舒适' | '紧凑'): Promise<void> {
  await page.getByRole('banner').getByRole('button', { name: /周敏/ }).click();
  await page.getByRole('menuitem', { name: /密度/ }).click();
  await page.getByRole('menuitemradio', { name: label }).click();
  await page.keyboard.press('Escape');
}

const density = (page: Page) => page.locator('html').getAttribute('data-density');

/** 等这次密度保存完：界面先换密度再保存，保存还没回来就刷新会读到旧值（开发测试环境慢一些时出现过） */
const densitySaved = (page: Page) =>
  page.waitForResponse(
    (res) =>
      res.url().endsWith('/api/me/preferences') && res.request().method() === 'PUT' && res.ok(),
  );
const bodyFontSize = (page: Page) => page.evaluate(() => getComputedStyle(document.body).fontSize);

/** 打开头像菜单量「审计日志」菜单项的字号，再关上 */
async function menuItemFontSize(page: Page): Promise<string> {
  await page.getByRole('banner').getByRole('button', { name: /周敏/ }).click();
  const size = await page
    .getByRole('menuitem', { name: /审计日志/ })
    .evaluate((el) => getComputedStyle(el).fontSize);
  await page.keyboard.press('Escape');
  return size;
}

test('密度切到紧凑后，刷新与重新登录都保持（AC-ST-04、G9）', async ({ page }) => {
  await loginAs(page, '周敏');
  await chooseDensity(page, '舒适');
  await expect.poll(() => density(page)).toBe('comfortable');
  expect(await bodyFontSize(page)).toBe('13px');

  expect(await menuItemFontSize(page)).toBe('13px');

  const savedCompact = densitySaved(page);
  await chooseDensity(page, '紧凑');
  await expect.poll(() => density(page)).toBe('compact');
  await savedCompact;
  // 设计规范第 12 节紧凑档：正文 12（页面正文与菜单项都随之变化）
  expect(await bodyFontSize(page)).toBe('12px');
  expect(await menuItemFontSize(page)).toBe('12px');

  await page.reload();
  await expect(page.getByRole('banner').getByText('周敏')).toBeVisible();
  expect(await density(page)).toBe('compact');

  await logout(page);
  await loginAs(page, '周敏');
  expect(await density(page)).toBe('compact');
  expect(await bodyFontSize(page)).toBe('12px');

  // 顶栏「密度」按钮在两档之间切换
  const savedComfortable = densitySaved(page);
  await page.getByRole('button', { name: /^密度：紧凑/ }).click();
  await expect.poll(() => density(page)).toBe('comfortable');
  await savedComfortable;
  await page.reload();
  await expect(page.getByRole('banner').getByText('周敏')).toBeVisible();
  expect(await density(page)).toBe('comfortable');
});

test('头像菜单：审计日志、密度、退出登录', async ({ page }) => {
  await loginAs(page, '王磊');
  await page.getByRole('banner').getByRole('button', { name: /王磊/ }).click();
  const menu = page.getByRole('menu');
  await expect(menu.getByText('售后负责人 · FSH / 售后部')).toBeVisible();
  await expect(menu.getByRole('menuitem')).toHaveText([/审计日志/, /密度/, '退出登录']);

  await menu.getByRole('menuitem', { name: /审计日志/ }).click();
  await expect(page).toHaveURL((url) => url.pathname === '/audit');
  // 审计日志不是导航入口，没有当前项
  await expect(page.locator('nav [aria-current="page"]')).toHaveCount(0);

  await logout(page);
  await page.goto('/reports');
  await expect(page).toHaveURL(/\/dev-login$/);
});

test('只有生产厂对接人角色的成员登录被拒，显示「请在钉钉手机端打开」（G12 第四种）', async ({
  page,
}) => {
  await page.goto('/dev-login');
  await page.getByRole('button', { name: /陈工/ }).click();

  await expect(page.getByText('请在钉钉手机端打开', { exact: true })).toBeVisible();
  await expect(
    page.getByText('你的角色是生产厂对接人，请在钉钉手机端从「工作台」打开「工厂工作台」。'),
  ).toBeVisible();
  await expect(page.getByText('陈工 · FQD / 品质部 · 生产厂对接人')).toHaveCount(0);

  await page.getByRole('button', { name: '返回登录页' }).click();
  await expect(page.getByRole('heading', { name: '开发登录' })).toBeVisible();
  await page.goto('/');
  await expect(page).toHaveURL(/\/dev-login$/);
});

/** 让偏好保存接口按顺序给出的结果：'500' 失败、'401' 会话已结束、'ok' 放行；'slow500' 等 release() 后才失败 */
async function scriptPreferences(page: Page, script: ('500' | '401' | 'ok' | 'slow500')[]) {
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/api/me/preferences', async (route) => {
    const next = script.shift() ?? 'ok';
    if (next === 'ok') return route.continue();
    if (next === 'slow500') await gate;
    const status = next === '401' ? 401 : 500;
    const body =
      status === 401
        ? { error: 'session_expired', message: '7 天未操作，已退出登录' }
        : { error: 'internal', message: '服务器内部错误' };
    return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  });
  return { release };
}

const toasts = (page: Page) => page.locator('[data-sonner-toast]');

test('密度保存失败：弹出不自动消失的失败浮层，点「立即重试」成功后浮层消失、密度保持（G5）', async ({
  page,
}) => {
  await loginAs(page, '周敏');
  await chooseDensity(page, '舒适');
  await expect.poll(() => density(page)).toBe('comfortable');
  const { release } = await scriptPreferences(page, ['500', 'slow500', '500', 'ok']);
  const saved = () => page.waitForResponse('**/api/me/preferences');

  await page.getByRole('button', { name: /^密度：舒适/ }).click();
  const toast = toasts(page);
  await expect(toast).toContainText('保存失败：服务器内部错误');
  await expect(toast).toContainText('密度已恢复为「舒适」，重试成功后改为「紧凑」。');
  expect(await density(page)).toBe('comfortable');
  // 失败浮层不自动消失（成功与信息才 3 秒消失）
  await page.waitForTimeout(3500);
  await expect(toast).toBeVisible();

  // 重试中：处理中、不能重复点；再失败：标题换成「保存仍失败」，浮层留着
  const retry = toast.getByRole('button', { name: '立即重试' });
  await retry.click();
  await expect(retry).toHaveAttribute('aria-busy', 'true');
  release();
  await expect(toast).toContainText('保存仍失败：服务器内部错误');
  await expect(retry).not.toHaveAttribute('aria-busy');

  // 同一件事再失败：替换旧浮层（不叠一条），也不沿用上一条的「仍失败」
  const failedAgain = saved();
  await page.getByRole('button', { name: /^密度：舒适/ }).click();
  await failedAgain;
  await expect(toast).toHaveCount(1);
  await expect(toast).toContainText('保存失败：服务器内部错误');
  await expect(toast).not.toContainText('仍失败');

  // 再重试成功：浮层消失，改为紧凑
  await toast.getByRole('button', { name: '立即重试' }).click();
  await expect(toast).toHaveCount(0);
  await expect.poll(() => density(page)).toBe('compact');

  // 重试保存到了服务端：刷新后仍是紧凑；最后改回舒适
  await page.unroute('**/api/me/preferences');
  await page.reload();
  await expect(page.getByRole('banner').getByText('周敏')).toBeVisible();
  expect(await density(page)).toBe('compact');
  await chooseDensity(page, '舒适');
  await expect.poll(() => density(page)).toBe('comfortable');
});

test('重试时会话已结束（401）：浮层撤掉，回到登录入口', async ({ page }) => {
  await loginAs(page, '周敏');
  await chooseDensity(page, '舒适');
  await expect.poll(() => density(page)).toBe('comfortable');
  await scriptPreferences(page, ['500', '401']);

  await page.getByRole('button', { name: /^密度：舒适/ }).click();
  await expect(toasts(page)).toContainText('保存失败：服务器内部错误');
  await toasts(page).getByRole('button', { name: '立即重试' }).click();

  await expect(page).toHaveURL(/\/dev-login$/);
  await expect(toasts(page)).toHaveCount(0);
});
