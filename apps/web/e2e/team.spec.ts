import {
  apiErrorSchema,
  devMembersResponseSchema,
  teamCandidatesSchema,
  teamSchema,
  type DevLoginRequest,
  type TeamRole,
  type TeamSave,
} from '@forcome/contracts';
import { expect, test, type Browser, type Page } from '@playwright/test';

/*
 * P20 团队与权限（待办 06；PRD P20「第一阶段」v2.24、K6、K17 与 P20 补充小样、G2、G7、G8，AC-ST-06）：
 * 成员表与角色权限页签、非管理员无权限、「从钉钉添加」（必填与报错、角色里没有生产厂对接人、添加后以该成员开发登录进入默认首页）、
 * 格内修改与吸底保存栏（已修改、摘要、成功浮层、只剩一个角色不能取消）、保存时的报错、离开本页（G8）、并发（G7）、断网后自动重试（K6），
 * 以及 P27 点成员进 P20 选中该行。
 * 开发测试环境长期运行、数据会累积：用例只动示例数据里新入职待添加的吴桐（钉钉用户 ID wutong），开头经开发工具
 * 「模拟回到通讯录」（POST /api/dev/dingtalk/rejoin）让他回到没有角色的样子，「添加成员」每次都能重复执行；
 * 示例成员只改不存（放弃或报错不保存）。接口调用在页面里 fetch（与页面同一个会话）。
 */

const NEWCOMER = '吴桐';
const NEWCOMER_ID = 'wutong';

async function loginAs(page: Page, name: string): Promise<void> {
  await page.goto('/dev-login');
  await page.getByRole('button', { name: new RegExp(name) }).click();
  await expect(page.getByRole('banner').getByText(name, { exact: true })).toBeVisible();
}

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

/** 经接口把吴桐设成已添加的样子（坐席、只限 Forcome Direct），供后面的用例改他 */
async function addNewcomerByApi(page: Page): Promise<void> {
  await resetNewcomer(page);
  await addNewcomerDirect(page);
}

/** 经接口直接添加吴桐（坐席、只限 Forcome Direct）；他要是候选 */
async function addNewcomerDirect(page: Page): Promise<void> {
  const status = await page.evaluate(async (name) => {
    const json = async (res: Response) => {
      if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
      return res.json() as Promise<Record<string, unknown>>;
    };
    const { candidates } = (await json(await fetch('/api/org/team/candidates'))) as unknown as {
      candidates: { id: string; name: string }[];
    };
    const { stores } = (await json(await fetch('/api/org/team'))) as unknown as {
      stores: { id: string; name: string }[];
    };
    const res = await fetch('/api/org/team/members', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        memberId: candidates.find((c) => c.name === name)?.id,
        roles: ['agent'],
        stores: { all: false, storeIds: [stores.find((s) => s.name === 'Forcome Direct')?.id] },
      }),
    });
    return res.status;
  }, NEWCOMER);
  expect(status).toBe(201);
}

/** 在抽屉的成员下拉里选吴桐 */
async function pickNewcomer(page: Page): Promise<void> {
  await drawer(page).getByLabel(/^成员/).click();
  await page.getByPlaceholder('搜索姓名或邮箱').fill('wutong');
  await page.getByRole('option', { name: new RegExp(NEWCOMER) }).click();
}

const row = (page: Page, name: string) =>
  page.getByTestId('team-row').filter({ hasText: new RegExp(`^.?${name}`) });
const saveBar = (page: Page) => page.getByTestId('save-bar');
const drawer = (page: Page) => page.getByRole('dialog');

async function openTeam(page: Page): Promise<void> {
  await page.goto('/settings/team');
  await expect(page.getByRole('heading', { name: '团队与权限' })).toBeVisible();
  await expect(page.getByTestId('team-row').first()).toBeVisible();
}

test('P20 成员表（参照图 P20_SettingsTeam）：页头、页签、示例成员的各列，第一阶段没有「语言」列，保存栏没有修改', async ({
  page,
}) => {
  await loginAs(page, '刘洋');
  await openTeam(page);
  await expect(
    page.getByText(
      '成员与部门来自钉钉通讯录；在这里分配角色与店铺数据范围。钉钉离职的成员自动停用。',
    ),
  ).toBeVisible();
  await expect(page.getByRole('tab', { name: /成员 \d+/ })).toHaveAttribute('data-state', 'active');
  await expect(page.getByText(/^\d+ 人 · 来自钉钉通讯录，(\S+ )?\d{2}:\d{2} 同步$/)).toBeVisible();
  const headers = page.getByTestId('team-table').getByRole('columnheader');
  // 行尾「更多」一列没有表头（待办 23）
  await expect(headers).toHaveText([
    '成员',
    '钉钉部门',
    '角色',
    '数据范围',
    '状态',
    '最近登录',
    '',
  ]);

  const liting = row(page, '李婷');
  await expect(liting).toContainText('liting@forcome.com');
  await expect(liting).toContainText('FSH / 客服部');
  await expect(liting).toContainText('坐席');
  await expect(liting).toContainText('全部店铺');
  await expect(liting).toContainText('已启用');
  await expect(row(page, '刘洋')).toContainText('刘洋（我）');
  // 生产厂对接人不在 P20（随第二期 P24）
  await expect(page.getByTestId('team-row').filter({ hasText: '陈工' })).toHaveCount(0);

  await expect(saveBar(page)).toContainText('没有未保存的修改');
  await expect(saveBar(page)).toContainText('角色与数据范围的修改在这里统一保存');
  await expect(saveBar(page).getByRole('button', { name: '保存' })).toBeDisabled();
  await expect(saveBar(page).getByRole('button', { name: '放弃' })).toBeDisabled();
});

test('「角色权限」页签（K17）：由能力矩阵渲染，列出 PRD 10.1 的全部 32 项能力（不分阶段）', async ({
  page,
}) => {
  await loginAs(page, '刘洋');
  await openTeam(page);
  await page.getByRole('tab', { name: '角色权限' }).click();
  const matrix = page.getByTestId('permission-matrix');
  await expect(
    page.getByText('只读 · 按角色固定；系统发起的审批单由关联售后单的负责人撤回'),
  ).toBeVisible();
  await expect(matrix.getByRole('rowheader')).toHaveCount(32);
  for (const label of [
    '渠道与店铺（P18）、成员与角色、店铺数据范围（P20）',
    '提交审批单；提交时同时创建售后单（路径 B）；一步确认的「确认执行并发送」与撤销',
    '设置动作分级（P19「动作分级」：升档、降回）',
    '动作映射（P22）、备用审批人与对接人（P20）、工厂账号（P24）、模型（P25）、系统状态（P26）',
  ]) {
    await expect(matrix.getByRole('rowheader', { name: label, exact: true })).toBeVisible();
  }
  // 第一期的「新建登记（手工登记）」一行已删（D-36）
  await expect(matrix.getByRole('rowheader', { name: '新建登记（手工登记）' })).toHaveCount(0);
  await expect(matrix.getByRole('columnheader', { name: '生产厂对接人' })).toBeVisible();
});

test('非管理员访问 P20 显示无权限（G2）', async ({ page }) => {
  await loginAs(page, '周敏');
  await page.goto('/settings/team');
  await expect(
    page.getByText(
      '「团队与权限」只对管理员开放。你当前的角色是客服主管，如需开通请联系管理员刘洋。',
    ),
  ).toBeVisible();
  await expect(page.getByRole('main').getByRole('link')).toHaveText(['返回首页']);
  await expect(page.getByTestId('team-table')).toHaveCount(0);
});

test('从钉钉添加（AC-ST-06）：不填时一次报全；角色里没有生产厂对接人；分配后以该成员登录进入默认首页、只看到授权店铺', async ({
  page,
}) => {
  await loginAs(page, '刘洋');
  await resetNewcomer(page);
  await openTeam(page);
  await page.getByRole('button', { name: '从钉钉添加' }).click();
  await expect(drawer(page).getByRole('heading', { name: '从钉钉添加成员' })).toBeVisible();
  // 角色只有五个，没有生产厂对接人
  const roleBoxes = drawer(page).getByRole('group', { name: '角色' }).getByRole('checkbox');
  await expect(roleBoxes).toHaveCount(5);
  await expect(drawer(page).getByText('生产厂对接人')).toHaveCount(0);

  await drawer(page).getByRole('button', { name: '保存' }).click();
  for (const message of ['请选择成员', '请至少选择一个角色', '请选择数据范围']) {
    await expect(drawer(page).getByText(message, { exact: true })).toBeVisible();
  }
  // 定位到第一个错误：成员
  const memberPicker = drawer(page).getByLabel(/^成员/);
  await expect(memberPicker).toBeFocused();

  await memberPicker.click();
  await page.getByPlaceholder('搜索姓名或邮箱').fill('wutong');
  await page.getByRole('option', { name: new RegExp(NEWCOMER) }).click();
  await drawer(page).getByRole('checkbox', { name: '售后负责人' }).click();
  await drawer(page).getByRole('radio', { name: '指定店铺' }).click();
  // 指定店铺却没勾：保存后报「请至少选择一个店铺」
  await drawer(page).getByRole('button', { name: '保存' }).click();
  await expect(drawer(page).getByText('请至少选择一个店铺', { exact: true })).toBeVisible();
  await drawer(page).getByRole('checkbox', { name: 'Forcome Direct' }).click();
  await drawer(page).getByRole('button', { name: '保存' }).click();

  await expect(drawer(page)).toHaveCount(0);
  await expect(page.getByText('已添加成员')).toBeVisible();
  await expect(
    page.getByText(
      new RegExp(`^${NEWCOMER} · 售后负责人，已记入审计日志（刘洋 \\d{2}:\\d{2}）。$`),
    ),
  ).toBeVisible();
  const added = row(page, NEWCOMER);
  await expect(added).toContainText('售后负责人');
  await expect(added).toContainText('Forcome Direct');

  // 以该成员开发登录：售后负责人的默认首页是登记台账（PRD 4.1），店铺筛选只有授权的店铺
  await page.context().clearCookies();
  await loginAs(page, NEWCOMER);
  await expect(page).toHaveURL((url) => url.pathname === '/aftersales/ledger');
  await expect(page.getByRole('banner').getByText('售后负责人')).toBeVisible();
  const stores = await page.evaluate(async () => {
    const res = await fetch('/api/channel/store-options');
    return ((await res.json()) as { stores: { name: string }[] }).stores.map((s) => s.name);
  });
  expect(stores).toEqual(['Forcome Direct']);
});

test('「从钉钉添加」：有输入时关闭弹 G8；保存失败浮层的「立即重试」提交此刻填的内容；选的人刚被别人添加过，报在「成员」上', async ({
  page,
}) => {
  await loginAs(page, '刘洋');
  await resetNewcomer(page);
  await openTeam(page);
  await page.getByRole('button', { name: '从钉钉添加' }).click();
  await drawer(page).getByRole('checkbox', { name: '坐席' }).click();
  await drawer(page).getByRole('button', { name: '取消' }).click();
  const leave = page.getByRole('alertdialog');
  await expect(leave.getByRole('heading', { name: '离开前保存修改？' })).toBeVisible();
  await expect(leave).toContainText('「从钉钉添加成员」填写的内容还没保存，放弃后不保留。');
  await leave.getByRole('button', { name: '继续编辑' }).click();
  await expect(drawer(page).getByRole('heading', { name: '从钉钉添加成员' })).toBeVisible();

  await pickNewcomer(page);
  await drawer(page).getByRole('radio', { name: '全部店铺（含以后新增的）' }).click();
  // 接口连不上：失败浮层（G5），填的内容留在抽屉里
  await page.route('**/api/org/team/members', (route) => route.abort());
  await drawer(page).getByRole('button', { name: '保存' }).click();
  await expect(page.getByText('保存失败：网络不可用')).toBeVisible();
  await expect(page.getByText('填写的内容已保留在抽屉里。')).toBeVisible();
  // 又加了一个角色再重试：提交的是此刻填的
  await drawer(page).getByRole('checkbox', { name: '客服主管' }).click();
  await page.unroute('**/api/org/team/members');
  await page.getByRole('button', { name: '立即重试' }).click();
  await expect(page.getByText('已添加成员')).toBeVisible();
  await expect(
    page.getByText(
      new RegExp(`^${NEWCOMER} · 坐席、客服主管，已记入审计日志（刘洋 \\d{2}:\\d{2}）。$`),
    ),
  ).toBeVisible();
  await expect(drawer(page)).toHaveCount(0);

  // 选的人刚被别人添加过：报在「成员」上，触发框仍写他
  await resetNewcomer(page);
  await page.reload();
  await page.getByRole('button', { name: '从钉钉添加' }).click();
  await pickNewcomer(page);
  await drawer(page).getByRole('checkbox', { name: '坐席' }).click();
  await drawer(page).getByRole('radio', { name: '全部店铺（含以后新增的）' }).click();
  await addNewcomerDirect(page);
  await drawer(page).getByRole('button', { name: '保存' }).click();
  await expect(drawer(page).getByText(`${NEWCOMER}已经分配过角色`, { exact: true })).toBeVisible();
  await expect(drawer(page).getByLabel(/^成员/)).toHaveText(NEWCOMER);
});

test('「从钉钉添加」：选的人刚被停用时清掉选择、触发框回到「请选择」；放弃并关闭抽屉后失败浮层一并撤掉（接口桩按 contracts 严格解析）', async ({
  page,
}) => {
  await loginAs(page, '刘洋');
  await resetNewcomer(page);
  await openTeam(page);
  await page.getByRole('button', { name: '从钉钉添加' }).click();
  await pickNewcomer(page);
  await drawer(page).getByRole('checkbox', { name: '坐席' }).click();
  await drawer(page).getByRole('radio', { name: '全部店铺（含以后新增的）' }).click();
  await page.route('**/api/org/team/members', (route) =>
    route.fulfill({
      status: 400,
      json: apiErrorSchema.parse({
        error: 'invalid_request',
        message: '请按提示修改后再保存',
        fields: { memberId: '请选择成员' },
      }),
    }),
  );
  await drawer(page).getByRole('button', { name: '保存' }).click();
  await expect(drawer(page).getByText('请选择成员', { exact: true })).toBeVisible();
  await expect(drawer(page).getByLabel(/^成员/)).toHaveText('请选择');
  await page.unroute('**/api/org/team/members');

  await pickNewcomer(page);
  await page.route('**/api/org/team/members', (route) => route.abort());
  await drawer(page).getByRole('button', { name: '保存' }).click();
  await expect(page.getByText('保存失败：网络不可用')).toBeVisible();
  await drawer(page).getByRole('button', { name: '取消' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '放弃修改' }).click();
  await expect(drawer(page)).toHaveCount(0);
  await expect(page.getByText('保存失败：网络不可用')).toHaveCount(0);
  await page.unroute('**/api/org/team/members');
});

test('格内修改（K6）：改角色与数据范围 → 已修改与保存栏摘要 → 保存成功浮层；只剩一个角色时不能取消；改回原值不算修改', async ({
  page,
}) => {
  await loginAs(page, '刘洋');
  await addNewcomerByApi(page);
  await openTeam(page);
  const newcomer = row(page, NEWCOMER);

  // 只剩一个角色：不能取消，悬停写原因
  await page.getByRole('button', { name: `修改${NEWCOMER}的角色` }).click();
  const only = page.getByRole('menuitemcheckbox', { name: '坐席' });
  await expect(only).toHaveAttribute('aria-disabled', 'true');
  await only.hover();
  await expect(page.getByRole('tooltip')).toHaveText('至少保留一个角色；不再需要的成员请停用');
  await page.getByRole('menuitemcheckbox', { name: '客服主管' }).click();
  await page.keyboard.press('Escape');
  await expect(newcomer).toContainText('客服主管');
  await expect(newcomer.getByText('已修改')).toHaveCount(1);
  await expect(saveBar(page)).toContainText('有 1 项未保存修改');

  await page.getByRole('button', { name: `修改${NEWCOMER}的数据范围` }).click();
  await page.getByRole('radio', { name: '全部店铺（含以后新增的）' }).click();
  await page.keyboard.press('Escape');
  await expect(newcomer.getByText('已修改')).toHaveCount(2);
  await expect(saveBar(page)).toContainText('有 2 项未保存修改');
  await expect(saveBar(page)).toContainText(
    `${NEWCOMER} 角色：坐席 → 坐席、客服主管；${NEWCOMER} 店铺范围：Forcome Direct → 全部店铺`,
  );

  // 改回原值不算修改
  await page.getByRole('button', { name: `修改${NEWCOMER}的数据范围` }).click();
  await page.getByRole('radio', { name: '指定店铺' }).click();
  await page.getByRole('checkbox', { name: 'Forcome Direct' }).click();
  await page.keyboard.press('Escape');
  await expect(saveBar(page)).toContainText('有 1 项未保存修改');

  await saveBar(page).getByRole('button', { name: '保存' }).click();
  await expect(page.getByText('设置已保存')).toBeVisible();
  await expect(
    page.getByText(
      new RegExp(
        `^${NEWCOMER} 角色：坐席 → 坐席、客服主管，已记入审计日志（刘洋 \\d{2}:\\d{2}）。$`,
      ),
    ),
  ).toBeVisible();
  await expect(saveBar(page)).toContainText('没有未保存的修改');
  await expect(newcomer.getByText('已修改')).toHaveCount(0);
  await expect(newcomer).toContainText('客服主管');
});

test('保存时的报错写在格子下方：指定店铺没勾店铺、去掉最后一位在职管理员的「管理员」角色；整批不保存，放弃后恢复', async ({
  page,
}) => {
  await loginAs(page, '刘洋');
  await addNewcomerByApi(page);
  await openTeam(page);

  await page.getByRole('button', { name: `修改${NEWCOMER}的数据范围` }).click();
  await page.getByRole('checkbox', { name: 'Forcome Direct' }).click();
  await page.keyboard.press('Escape');
  await expect(row(page, NEWCOMER)).toContainText('—');

  await page.getByRole('button', { name: '修改刘洋的角色' }).click();
  await page.getByRole('menuitemcheckbox', { name: '坐席' }).click();
  await page.getByRole('menuitemcheckbox', { name: '管理员' }).click();
  await page.keyboard.press('Escape');

  await saveBar(page).getByRole('button', { name: '保存' }).click();
  await expect(row(page, NEWCOMER).getByText('请至少选择一个店铺')).toBeVisible();
  await expect(row(page, '刘洋').getByText('至少要有一位在职的管理员')).toBeVisible();
  await expect(saveBar(page)).toContainText('有 2 项未保存修改');

  await saveBar(page).getByRole('button', { name: '放弃' }).click();
  await expect(saveBar(page)).toContainText('没有未保存的修改');
  await expect(row(page, '刘洋')).toContainText('管理员');
  await expect(row(page, NEWCOMER)).toContainText('Forcome Direct');
  await expect(page.getByText('请至少选择一个店铺')).toHaveCount(0);
});

test('有未保存的修改时离开本页（G8）：继续编辑留在本页；放弃修改后离开；切页签不算离开', async ({
  page,
}) => {
  await loginAs(page, '刘洋');
  await addNewcomerByApi(page);
  await openTeam(page);
  await page.getByRole('button', { name: `修改${NEWCOMER}的角色` }).click();
  await page.getByRole('menuitemcheckbox', { name: '知识库负责人' }).click();
  await page.keyboard.press('Escape');

  await page.getByRole('tab', { name: '角色权限' }).click();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(saveBar(page)).toContainText('有 1 项未保存修改');
  await page.getByRole('tab', { name: /成员/ }).click();

  await page
    .getByRole('navigation', { name: '设置' })
    .getByRole('link', { name: '渠道与店铺' })
    .click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog.getByRole('heading', { name: '离开前保存修改？' })).toBeVisible();
  await expect(dialog).toContainText(
    '「团队与权限」有 1 项未保存的修改。放弃后恢复为上次保存的值。',
  );
  await expect(dialog.getByRole('button', { name: '继续编辑' })).toBeFocused();
  await dialog.getByRole('button', { name: '继续编辑' }).click();
  await expect(page).toHaveURL(/\/settings\/team/);
  await expect(saveBar(page)).toContainText('有 1 项未保存修改');

  await page
    .getByRole('navigation', { name: '设置' })
    .getByRole('link', { name: '渠道与店铺' })
    .click();
  await page.getByRole('alertdialog').getByRole('button', { name: '放弃修改' }).click();
  await expect(page).toHaveURL(/\/settings\/channels/);
  await page.goto('/settings/team');
  await expect(row(page, NEWCOMER)).not.toContainText('知识库负责人');
});

test('有未保存的修改时退出登录（G8，验收返工）：先弹 G8 再结束会话——继续编辑后会话仍有效、修改仍在；放弃修改后退出；保存并离开后保存成功再退出', async ({
  page,
}) => {
  await loginAs(page, '刘洋');
  await addNewcomerByApi(page);
  await openTeam(page);
  const startLogout = async () => {
    await page.getByRole('banner').getByRole('button', { name: /刘洋/ }).click();
    await page.getByRole('menuitem', { name: '退出登录' }).click();
  };
  const sessionStatus = () => page.evaluate(async () => (await fetch('/api/me')).status);
  const dialog = page.getByRole('alertdialog');

  // 继续编辑：留在本页，会话没有结束，修改还在
  await editScope(page, '全部店铺（含以后新增的）');
  await startLogout();
  await expect(dialog.getByRole('heading', { name: '离开前保存修改？' })).toBeVisible();
  await expect(dialog).toContainText(
    '「团队与权限」有 1 项未保存的修改。放弃后恢复为上次保存的值。',
  );
  await dialog.getByRole('button', { name: '继续编辑' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/\/settings\/team$/);
  expect(await sessionStatus()).toBe(200);
  await expect(page.getByTestId('team-row').first()).toBeVisible();
  await expect(saveBar(page)).toContainText('有 1 项未保存修改');
  await expect(row(page, NEWCOMER)).toContainText('全部店铺');

  // 放弃修改：不保存，退出登录
  await startLogout();
  await dialog.getByRole('button', { name: '放弃修改' }).click();
  await expect(page).toHaveURL(/\/dev-login$/);
  expect(await sessionStatus()).toBe(401);

  // 保存并离开：先保存成功，再退出登录
  await loginAs(page, '刘洋');
  await openTeam(page);
  await expect(row(page, NEWCOMER)).toContainText('Forcome Direct');
  await editScope(page, '全部店铺（含以后新增的）');
  await startLogout();
  await dialog.getByRole('button', { name: '保存并离开' }).click();
  await expect(page).toHaveURL(/\/dev-login$/);
  expect(await sessionStatus()).toBe(401);
  await loginAs(page, '刘洋');
  await openTeam(page);
  await expect(row(page, NEWCOMER)).toContainText('全部店铺');
  await expect(saveBar(page)).toContainText('没有未保存的修改');
});

/**
 * 另一位管理员（另一个会话）把吴桐的角色加上或去掉这一个并保存。他的操作只是制造冲突的前提、不是本用例要测的，所以经接口做：
 * 走界面的话每次要另开浏览器上下文、整站加载三遍，机器忙时单这一步就要十几秒，整条超过 30 秒的时限
 */
async function otherAdminTogglesRole(
  browser: Browser,
  baseURL: string | undefined,
  role: TeamRole,
): Promise<void> {
  const context = await browser.newContext({ baseURL });
  const { request } = context;
  const { members } = devMembersResponseSchema.parse(
    await (await request.get('/api/dev/members')).json(),
  );
  const login = await request.post('/api/dev/login', {
    data: { memberId: members.find((m) => m.name === '刘洋')!.id } satisfies DevLoginRequest,
  });
  expect(login.ok()).toBe(true);
  const team = teamSchema.parse(await (await request.get('/api/org/team')).json());
  const { id, version, roles, stores } = team.members.find((m) => m.name === NEWCOMER)!;
  const saved = await request.put('/api/org/team', {
    data: {
      changes: [
        {
          id,
          version,
          roles: roles.includes(role) ? roles.filter((r) => r !== role) : [...roles, role],
          stores,
        },
      ],
    } satisfies TeamSave,
  });
  expect(saved.ok()).toBe(true);
  await context.close();
}

async function editScope(page: Page, option: '全部店铺（含以后新增的）' | 'Forcome Direct') {
  await page.getByRole('button', { name: `修改${NEWCOMER}的数据范围` }).click();
  if (option === 'Forcome Direct') {
    await page.getByRole('radio', { name: '指定店铺' }).click();
    await page.getByRole('checkbox', { name: 'Forcome Direct' }).click();
  } else {
    await page.getByRole('radio', { name: option }).click();
  }
  await page.keyboard.press('Escape');
}

test('并发（G7）：别人先保存了，整批不保存并给横幅；覆盖保存（二次确认）用我的修改覆盖；查看最新放弃这个人的修改', async ({
  page,
  browser,
  baseURL,
}) => {
  await loginAs(page, '刘洋');
  await addNewcomerByApi(page);
  await openTeam(page);
  await editScope(page, '全部店铺（含以后新增的）');
  await otherAdminTogglesRole(browser, baseURL, 'supervisor');

  await saveBar(page).getByRole('button', { name: '保存' }).click();
  const alert = page.getByRole('alert').filter({ hasText: '刚被' });
  await expect(alert).toContainText(new RegExp(`${NEWCOMER}刚被刘洋修改（\\d{2}:\\d{2}）`));
  await expect(alert).toContainText(
    '刘洋改了：角色。你的修改还没保存，已保留在表格中；可先查看最新内容再改，或用你的内容覆盖。',
  );
  await expect(saveBar(page)).toContainText('有 1 项未保存修改');

  // 覆盖保存：二次确认（默认焦点在「取消」）后用我的修改覆盖
  await alert.getByRole('button', { name: '覆盖保存' }).click();
  const confirm = page.getByRole('alertdialog');
  await expect(confirm.getByRole('heading', { name: '覆盖刘洋的修改？' })).toBeVisible();
  await expect(confirm.getByRole('button', { name: '取消' })).toBeFocused();
  await confirm.getByRole('button', { name: '覆盖保存' }).click();
  await expect(page.getByText('设置已保存')).toBeVisible();
  await expect(alert).toHaveCount(0);
  await expect(saveBar(page)).toContainText('没有未保存的修改');
  await expect(row(page, NEWCOMER)).toContainText('全部店铺');

  // 再冲突一次，这回「查看最新」：放弃这个人的修改，表格换成最新的
  await editScope(page, 'Forcome Direct');
  await otherAdminTogglesRole(browser, baseURL, 'aftersales_owner');
  await saveBar(page).getByRole('button', { name: '保存' }).click();
  await alert.getByRole('button', { name: '查看最新' }).click();
  await expect(alert).toHaveCount(0);
  await expect(saveBar(page)).toContainText('没有未保存的修改');
  await expect(row(page, NEWCOMER)).toContainText('售后负责人');
  await expect(row(page, NEWCOMER)).toContainText('全部店铺');
});

test('并发（G7）几个人同时冲突：标题写「等 N 人」、不写是谁；查看最新放弃这几个人的修改（接口桩按 contracts 严格解析）', async ({
  page,
}) => {
  await loginAs(page, '刘洋');
  await addNewcomerByApi(page);
  await openTeam(page);
  await editScope(page, '全部店铺（含以后新增的）');
  await page.getByRole('button', { name: '修改李婷的角色' }).click();
  await page.getByRole('menuitemcheckbox', { name: '客服主管' }).click();
  await page.keyboard.press('Escape');
  // 别人先改了吴桐与李婷：保存 409，之后取到的成员表里两人都换了版本
  await page.route('**/api/org/team', async (route) => {
    if (route.request().method() === 'PUT') {
      return route.fulfill({
        status: 409,
        json: apiErrorSchema.parse({ error: 'optimistic_lock', message: '数据已被他人修改' }),
      });
    }
    const team = teamSchema.parse(await (await route.fetch()).json());
    return route.fulfill({
      json: teamSchema.parse({
        ...team,
        members: team.members.map((m) =>
          m.name === NEWCOMER || m.name === '李婷' ? { ...m, version: m.version + 1 } : m,
        ),
      }),
    });
  });
  await saveBar(page).getByRole('button', { name: '保存' }).click();
  const alert = page.getByRole('alert').filter({ hasText: '刚被' });
  await expect(alert).toContainText(`${NEWCOMER}等 2 人刚被他人修改`);
  await expect(alert).toContainText(
    '你的修改还没保存，已保留在表格中；可先查看最新内容再改，或用你的内容覆盖。',
  );
  await alert.getByRole('button', { name: '查看最新' }).click();
  await expect(alert).toHaveCount(0);
  await expect(saveBar(page)).toContainText('没有未保存的修改');
  await page.unroute('**/api/org/team');

  // 一个人但对不出是谁改的（他已不在成员表里，例如刚回到通讯录、角色被清空）：同样写「他人」，不写时刻（协调者 10-06 决定）；
  // 覆盖保存时这个人放弃修改，一个都不剩就不提交
  await editScope(page, 'Forcome Direct');
  let saves = 0;
  await page.route('**/api/org/team', async (route) => {
    if (route.request().method() === 'PUT') {
      saves += 1;
      return route.fulfill({
        status: 409,
        json: apiErrorSchema.parse({ error: 'optimistic_lock', message: '数据已被他人修改' }),
      });
    }
    const team = teamSchema.parse(await (await route.fetch()).json());
    return route.fulfill({
      json: teamSchema.parse({
        ...team,
        members: team.members.filter((m) => m.name !== NEWCOMER),
      }),
    });
  });
  await saveBar(page).getByRole('button', { name: '保存' }).click();
  await expect(alert).toContainText(`${NEWCOMER}刚被他人修改`);
  await expect(alert).not.toContainText('（');
  await alert.getByRole('button', { name: '覆盖保存' }).click();
  const confirm = page.getByRole('alertdialog');
  await expect(confirm.getByRole('heading', { name: '覆盖他人的修改？' })).toBeVisible();
  await expect(confirm).toContainText('他人 保存的内容会被你的内容替换，覆盖后记入审计日志。');
  await confirm.getByRole('button', { name: '覆盖保存' }).click();
  await expect(alert).toHaveCount(0);
  await expect(saveBar(page)).toContainText('没有未保存的修改');
  expect(saves).toBe(1);
  await page.unroute('**/api/org/team');
});

test('断网（K6）：恢复后自动重试仍失败，转红色失败浮层并保留修改；「立即重试」后保存', async ({
  page,
  context,
}) => {
  await loginAs(page, '刘洋');
  await addNewcomerByApi(page);
  await openTeam(page);
  await editScope(page, '全部店铺（含以后新增的）');
  await context.setOffline(true);
  await saveBar(page).getByRole('button', { name: '保存' }).click();
  await expect(page.getByText('网络已断开，暂未保存')).toBeVisible();
  // 网络恢复了，服务却连不上：自动重试失败
  await page.route('**/api/org/team', (route) =>
    route.request().method() === 'PUT' ? route.abort() : route.continue(),
  );
  await context.setOffline(false);
  await expect(page.getByText('保存失败：网络不可用')).toBeVisible();
  await expect(page.getByText('修改已保留在页面上。', { exact: true })).toBeVisible();
  await expect(page.getByText('网络已断开，暂未保存')).toHaveCount(0);
  await expect(saveBar(page)).toContainText('有 1 项未保存修改');
  await page.unroute('**/api/org/team');
  await page.getByRole('button', { name: '立即重试' }).click();
  await expect(page.getByText('设置已保存')).toBeVisible();
  await expect(saveBar(page)).toContainText('没有未保存的修改');
});

test('断网（K6）：保存时断网保留修改，恢复后自动重试并保存', async ({ page, context }) => {
  await loginAs(page, '刘洋');
  await addNewcomerByApi(page);
  await openTeam(page);
  await page.getByRole('button', { name: `修改${NEWCOMER}的数据范围` }).click();
  await page.getByRole('radio', { name: '全部店铺（含以后新增的）' }).click();
  await page.keyboard.press('Escape');

  await context.setOffline(true);
  await saveBar(page).getByRole('button', { name: '保存' }).click();
  await expect(page.getByText('网络已断开，暂未保存')).toBeVisible();
  await expect(
    page.getByText('修改已保留在页面上。恢复连接后自动重试保存，无需手动操作。'),
  ).toBeVisible();
  await expect(page.getByText('等待网络恢复…')).toBeVisible();
  await expect(saveBar(page)).toContainText('有 1 项未保存修改');

  await context.setOffline(false);
  await expect(page.getByText('已自动重试并保存')).toBeVisible();
  await expect(
    page.getByText(
      new RegExp(
        `^\\d{2}:\\d{2} 网络恢复后重试成功：${NEWCOMER} 店铺范围：Forcome Direct → 全部店铺，已记入审计日志。$`,
      ),
    ),
  ).toBeVisible();
  await expect(page.getByText('网络已断开，暂未保存')).toHaveCount(0);
  await expect(saveBar(page)).toContainText('没有未保存的修改');
  await expect(row(page, NEWCOMER)).toContainText('全部店铺');
});

test('P27 点成员进 P20 并选中该行（PRD P27 v2.24）', async ({ page }) => {
  await loginAs(page, '刘洋');
  await addNewcomerByApi(page);
  await page.goto(`/audit?q=${encodeURIComponent(NEWCOMER)}`);
  const record = page.getByRole('row').filter({ hasText: '添加成员' }).first();
  await record.getByRole('link', { name: NEWCOMER }).click();
  await expect(page).toHaveURL(/\/settings\/team\?member=/);
  await expect(row(page, NEWCOMER)).toHaveAttribute('aria-selected', 'true');
});

test('已停用的成员不能改（悬停写原因）；「从钉钉添加」没有可添加的人、搜不到人时的写法', async ({
  page,
}) => {
  await loginAs(page, '刘洋');
  // 接口桩：按 contracts 严格解析（钉钉离职停用由集成测试覆盖；e2e 里不改 Fake 通讯录）。陈晨停用、候选为空
  await page.route('**/api/org/team', async (route) => {
    const team = teamSchema.parse(await (await route.fetch()).json());
    await route.fulfill({
      json: teamSchema.parse({
        ...team,
        members: team.members.map((m) => (m.name === '陈晨' ? { ...m, status: 'disabled' } : m)),
      }),
    });
  });
  await openTeam(page);
  const chenchen = row(page, '陈晨');
  await expect(chenchen).toContainText('已停用');
  await expect(page.getByRole('button', { name: '修改陈晨的角色' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '修改陈晨的数据范围' })).toHaveCount(0);
  await chenchen.getByText('坐席').hover();
  await expect(page.getByRole('tooltip')).toHaveText('已停用的成员不能修改角色与数据范围');

  // 搜不到人
  await page.getByRole('button', { name: '从钉钉添加' }).click();
  await drawer(page).getByLabel(/^成员/).click();
  await page.getByPlaceholder('搜索姓名或邮箱').fill('不存在的人');
  await expect(page.getByText('没有匹配的人', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await drawer(page).getByRole('button', { name: '取消' }).click();

  // 候选取不到：加载失败，可以重试（设计规范第 9 节）
  await page.route('**/api/org/team/candidates', (route) => route.abort());
  await page.reload();
  await page.getByRole('button', { name: '从钉钉添加' }).click();
  await drawer(page).getByLabel(/^成员/).click();
  // 查询失败前会按默认的退避重试 3 次（约 7 秒）
  await expect(page.getByText('加载失败', { exact: true })).toBeVisible({ timeout: 15_000 });
  await page.unroute('**/api/org/team/candidates');
  await page.getByRole('button', { name: '重试' }).click();
  await expect(page.getByPlaceholder('搜索姓名或邮箱')).toBeVisible();
  await page.keyboard.press('Escape');
  await drawer(page).getByRole('button', { name: '取消' }).click();

  // 没有可添加的人
  await page.route('**/api/org/team/candidates', (route) =>
    route.fulfill({ json: teamCandidatesSchema.parse({ candidates: [] }) }),
  );
  await page.reload();
  await page.getByRole('button', { name: '从钉钉添加' }).click();
  await drawer(page).getByLabel(/^成员/).click();
  await expect(page.getByText('钉钉通讯录里的人都已分配角色', { exact: true })).toBeVisible();
});
