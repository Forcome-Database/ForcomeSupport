import { searchResultSchema, ticketListSchema, ticketReportSchema } from '@forcome/contracts';
import { getDemoFixture } from '@forcome/fixtures';
import { expect, test, type Page } from '@playwright/test';

/*
 * 顶栏与设置入口（合并期待办 05；PRD 4.1、R-ST-06、AC-RP-02，GlobalStates G10 ⑥⑦）：
 * - 店铺范围：列出「全部店铺」与本人数据范围内的店铺；选了店铺后报表、工单列表都只看该店铺（页面里的店铺筛选跟随、选项只剩它），
 *   刷新后保持；
 * - 全局搜索：Ctrl K 聚焦，按组列出命中，点一条进对象、「查看全部」进 P04 带搜索条件；
 * - 导航角标：收件箱挂上了需处理计数（待办 06，同口径的核对在 inbox.spec.ts），其余入口的计数函数还没挂上，不显示；
 * - 「设置」落到有权限的第一个设置页（客服主管 P19，管理员 P18），没有 G2；菜单带锁的项与脚注。
 * 店铺范围记在本机浏览器，每条用例是新的浏览器上下文，互不影响；只读示例数据，可在开发测试环境重复执行。
 */

const fixture = getDemoFixture();
const DIRECT = fixture.stores.find((s) => s.key === 'amz-direct')!;

async function loginAs(page: Page, name: string): Promise<void> {
  await page.goto('/dev-login');
  await page.getByRole('button', { name: new RegExp(name) }).click();
  await expect(page.getByRole('banner').getByText(name, { exact: true })).toBeVisible();
}

const scope = (page: Page) => page.getByTestId('store-scope');

async function pickScope(page: Page, name: string): Promise<void> {
  await scope(page).click();
  await page.getByRole('option', { name, exact: true }).click();
  await expect(scope(page)).toHaveText(`店铺：${name}`);
}

test('店铺范围（G10 ⑥）：全部店铺与本人范围内的店铺；选 Forcome Direct 后报表只统计该店铺（AC-RP-02），工单列表跟随，刷新后保持（R-ST-06）', async ({
  page,
}) => {
  await loginAs(page, '周敏');
  await expect(scope(page)).toHaveText('店铺：全部店铺');
  const options = (await (await page.request.get('/api/channel/store-options')).json()) as {
    stores: { name: string }[];
  };
  await scope(page).click();
  await expect(page.getByRole('option')).toHaveText([
    '全部店铺',
    ...options.stores.map((s) => s.name),
  ]);
  await page.keyboard.press('Escape');

  await pickScope(page, DIRECT.name);

  // 报表：请求带该店铺，数与只选该店铺的接口一致；店铺筛选显示该店铺，地址栏不写（跟随顶栏）
  const reportRequest = page.waitForRequest(
    (request) =>
      new URL(request.url()).pathname === '/api/reports/tickets' &&
      new URL(request.url()).searchParams.get('store') === DIRECT.id,
  );
  await page.getByRole('navigation', { name: '导航' }).getByRole('link', { name: '报表' }).click();
  await reportRequest;
  const direct = ticketReportSchema.parse(
    await (await page.request.get(`/api/reports/tickets?store=${DIRECT.id}`)).json(),
  );
  // 该店铺所选范围没有工单时，工单量卡写「所选范围无数据」（AC-RP-03）
  await expect(page.getByTestId('report-kpi').nth(0)).toContainText(
    direct.current.volume > 0 ? String(direct.current.volume) : '所选范围无数据',
  );
  const storeFilter = page.getByTestId('report-filters').getByRole('button', { name: /^店铺：/ });
  await expect(storeFilter).toHaveText(`店铺：${DIRECT.name}`);
  expect(new URL(page.url()).searchParams.get('store')).toBeNull();
  // 选项只剩顶栏的店铺（可再收窄，不能放宽；筛选自带的「全部」即顶栏范围内的全部）
  await storeFilter.click();
  await expect(page.getByRole('option')).toHaveText(['全部', DIRECT.name]);
  await page.keyboard.press('Escape');

  // 工单列表：请求带该店铺
  const ticketsRequest = page.waitForRequest(
    (request) =>
      new URL(request.url()).pathname === '/api/tickets' &&
      new URL(request.url()).searchParams.get('store') === DIRECT.id,
  );
  await page.getByRole('navigation', { name: '导航' }).getByRole('link', { name: '工单' }).click();
  await ticketsRequest;

  // 刷新后保持
  await page.reload();
  await expect(scope(page)).toHaveText(`店铺：${DIRECT.name}`);

  // 切回全部店铺：请求不再带店铺
  const allRequest = page.waitForRequest(
    (request) =>
      new URL(request.url()).pathname === '/api/tickets' &&
      !new URL(request.url()).searchParams.has('store'),
  );
  await pickScope(page, '全部店铺');
  await allRequest;
});

test('全局搜索（G10 ⑦）：文字不压键帽、超出省略号截断；Ctrl K 聚焦，按组列出命中（组头「组名 · 数」），点一条进 P05；「查看全部」进 P04 带搜索条件', async ({
  page,
}) => {
  await loginAs(page, '周敏');
  const list = ticketListSchema.parse(await (await page.request.get('/api/tickets')).json());
  const number = list.tickets[0]!.number;
  const result = searchResultSchema.parse(
    await (await page.request.get(`/api/search?q=${encodeURIComponent(number)}`)).json(),
  );
  const tickets = result.groups.find((group) => group.kind === 'tickets')!;

  // 照原型 search_box：文字与键帽之间留 8px，占位文字和输入的文字不换行、超出用省略号截断，不压到键帽
  const box = page.getByPlaceholder('搜索工单、订单号、客户邮箱');
  const keycap = page.getByTestId('global-search-keycap');
  const [boxRect, keycapRect] = [(await box.boundingBox())!, (await keycap.boundingBox())!];
  expect(boxRect.x + boxRect.width).toBeLessThanOrEqual(keycapRect.x - 8);
  for (const target of [null, '::placeholder'] as const) {
    const [whiteSpace, overflow, textOverflow] = await box.evaluate((input, pseudo) => {
      const style = getComputedStyle(input, pseudo);
      return [style.whiteSpace, style.overflow, style.textOverflow];
    }, target);
    expect([whiteSpace, textOverflow]).toEqual(['nowrap', 'ellipsis']);
    // 输入框本身的 overflow: hidden 在 Chrome 里算成 clip，都是截掉超出的部分
    expect(['hidden', 'clip']).toContain(overflow);
  }

  await page.keyboard.press('Control+k');
  await expect(box).toBeFocused();
  await box.fill(number);
  const panel = page.getByTestId('global-search-panel');
  await expect(panel.getByText(`工单号 · ${tickets.total}`, { exact: true })).toBeVisible();
  await expect(panel.getByText('只搜你数据范围内的店铺；没有命中的组不显示')).toBeVisible();
  await panel.getByRole('option').filter({ hasText: number }).first().click();
  await expect(page).toHaveURL((url) => url.pathname === `/tickets/${number}`);

  await box.fill(number);
  await panel
    .getByRole('group', { name: '工单号' })
    .getByRole('button', { name: '查看全部' })
    .click();
  await expect(page).toHaveURL(
    (url) =>
      url.pathname === '/tickets' &&
      url.searchParams.get('q') === number &&
      url.searchParams.get('in') === 'number',
  );
  await expect(page.getByRole('button', { name: '移除这条筛选' })).toBeVisible();

  // Esc 关闭面板
  await box.fill(number);
  await expect(panel).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
});

test('导航角标：收件箱显示需处理计数（待办 06），其余入口的计数还没挂上，不显示', async ({
  page,
}) => {
  await loginAs(page, '周敏');
  const res = await page.request.get('/api/nav/badges');
  expect(res.ok()).toBe(true);
  const { badges } = (await res.json()) as { badges: { section: string; count: number }[] };
  const inbox = badges.find((b) => b.section === 'inbox')!.count;
  expect(inbox).toBeGreaterThan(0);
  await expect(page.locator('[data-testid^="nav-badge-"]')).toHaveCount(1);
  await expect(page.getByTestId('nav-badge-inbox')).toHaveText(String(inbox));
});

test('「设置」：客服主管落到处理规则（P19），没有 G2；管理员落到渠道与店铺；菜单带锁的项与脚注', async ({
  page,
}) => {
  const menu = (p: Page) => p.getByRole('navigation', { name: '设置' });
  await loginAs(page, '周敏');
  await page.getByRole('navigation', { name: '导航' }).getByRole('link', { name: '设置' }).click();
  await expect(page).toHaveURL((url) => url.pathname === '/settings/rules');
  await expect(page.getByText('没有访问权限')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '处理规则' })).toBeVisible();
  // 五个页签（合并期待办 16 接上风险信号、12 接上渠道内容能力），默认「发送方式与阈值」（由待办 47 接上，先是开发占位）
  await expect(page.getByRole('tab')).toHaveText([
    '发送方式与阈值',
    '风险信号7',
    '渠道内容能力',
    '处理说明',
    '动作分级',
  ]);
  await expect(page.getByRole('tab', { selected: true })).toHaveText('发送方式与阈值');
  await expect(page.getByTestId('rules-tab-placeholder-send_mode')).toHaveText(
    '本页签由待办 47 实现',
  );
  // 动作映射 P22（待办 23）、模型 P25 与系统状态 P26（合并期待办 07）由管理员维护：客服主管看到的是带锁的项（原型 SETTINGS_MENU 的顺序）
  await expect(menu(page).getByRole('link')).toHaveText([
    '渠道与店铺',
    '动作映射',
    '处理规则',
    '团队与权限',
    '模型',
    '系统状态',
    '模板',
  ]);
  await expect(menu(page).locator('[data-locked]')).toHaveText([
    '渠道与店铺',
    '动作映射',
    '团队与权限',
    '模型',
    '系统状态',
  ]);
  await expect(menu(page).getByText('带锁的项由管理员维护', { exact: true })).toBeVisible();

  await page.goto('/dev-login');
  await page.getByRole('button', { name: /刘洋/ }).click();
  await expect(page.getByRole('banner').getByText('刘洋', { exact: true })).toBeVisible();
  await page.getByRole('navigation', { name: '导航' }).getByRole('link', { name: '设置' }).click();
  await expect(page).toHaveURL((url) => url.pathname === '/settings/channels');
  await expect(menu(page).locator('[data-locked]')).toHaveText(['处理规则', '模板']);
  await expect(menu(page).getByText('带锁的项由客服主管维护', { exact: true })).toBeVisible();
});
