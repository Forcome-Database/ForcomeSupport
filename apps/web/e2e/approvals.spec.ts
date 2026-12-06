import type {
  ManualTaskItem,
  ManualTaskList,
  Notification,
  NotificationList,
} from '@forcome/contracts';
import { expect, test, type Page } from '@playwright/test';

/*
 * P15 审批的骨架与「人工操作清单」页签（合并期待办 23；原型 Actions、StatesApproval A6 与补充小样、A8）：
 * - 页头「审批」与右侧说明、页签条（按角色：客服主管四个、坐席两个）与右侧处理顺序；还没接上的页签只写一行；
 * - 示例环境里没有人工操作清单：页签为空；清单卡用接口桩（A6 的示例数据：兜底的亚马逊退款、「核对后确认」的 Shopify 部分退款），
 *   着色由服务端算好（tone），页面照着上色；操作步骤可勾选；
 * - 地址栏照第 59 张的 approvals-search.ts：从通知（铃铛、钉钉卡片「打开」）点进清单选中那一张，审批单号、一步确认落在对应页签。
 */

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

async function loginAs(page: Page, name: string): Promise<void> {
  await page.goto('/dev-login');
  await page.getByRole('button', { name: new RegExp(name) }).click();
  await expect(page.getByRole('banner').getByText(name, { exact: true })).toBeVisible();
}

const tabList = (page: Page) => page.getByRole('main').getByRole('tablist');

/** A6 主卡：SP-API 退款重试用尽后转交的人工操作清单（原型示例数据） */
export const A6_FALLBACK: ManualTaskItem = {
  id: '6d2a1c3e-8f4b-4a2d-9c1e-1b2c3d4e5f60',
  kind: 'fallback',
  status: 'open',
  action: 'refund',
  title: '亚马逊退款 MX$889.00',
  sourceNo: 'AP-20260911-001',
  customer: 'Mateo Rivas',
  storeId: '0b6f4f2e-6a1d-4c8e-9a51-3f1b2c4d5e60',
  storeName: 'Forcome Direct',
  platform: 'amazon',
  site: 'MX',
  orderId: '302-8811234-9901122',
  steps: [
    '登录亚马逊卖家中心，切换到 Forcome Direct · MX',
    '订单 302-8811234-9901122 →「退款」',
    '全额退款 MX$889.00，备注填 AP-20260911-001',
    '提交后截图退款确认页',
  ],
  createdAt: '2026-09-11T02:45:00.000Z',
  dueAt: '2026-09-11T06:45:00.000Z',
  timing: {
    remaining: '剩 4 个工作小时',
    overdue: false,
    tone: 'normal',
    limit: '4 个工作小时',
    created: '10:45',
    deadline: '14:45 截止',
  },
  assigneeId: '7e3b2d4f-9a5c-4b3e-8d2f-2c3d4e5f6071',
  assigneeName: '陈晨',
  reconcile: null,
};

/** A6 补充小样：结果不明的 Shopify 部分退款，「核对后确认」（原型示例数据 RECONCILE_DEMO） */
export const A6_RECONCILE: ManualTaskItem = {
  ...A6_FALLBACK,
  id: '8f4c3e5a-0b6d-4c4f-9e3a-3d4e5f607182',
  kind: 'reconcile',
  title: 'Shopify 部分退款 $64.00',
  sourceNo: 'AP-20260911-007',
  customer: 'Chloe Adams',
  storeId: '1c7a5b3f-7b2e-4d9f-8b62-4a2c3d5e6f71',
  storeName: 'forcome.com',
  platform: 'shopify',
  site: 'US',
  orderId: '#1059',
  steps: [
    '登录 Shopify 后台 forcome.com，打开订单 #1059',
    '看「退款」记录里有没有 09-11 10:03 前后的 $64.00',
    '有：点「已生效」，回填退款编号与金额；没有：点「确认未生效，重试」',
  ],
  createdAt: '2026-09-11T02:04:00.000Z',
  dueAt: '2026-09-11T06:04:00.000Z',
  timing: {
    remaining: '剩 4 个工作小时',
    overdue: false,
    tone: 'normal',
    limit: '4 个工作小时',
    created: '10:04',
    deadline: '14:04 截止',
  },
  reconcile: {
    actionLabel: 'Shopify 部分退款',
    amount: '$64.00',
    submittedAt: '2026-09-11T02:03:00.000Z',
    checkedAt: '2026-09-11T02:04:00.000Z',
    clues: [],
    detail:
      '10:03 经 Shopify Admin API 提交，接口超时没有返回结果；10:04 按幂等键与订单 #1059 的退款记录核对，没有查到这笔。为防重复退款，系统不会自动重试。',
  },
};

/** 人工操作清单与页签上的数用接口桩 */
export async function stubManualTasks(page: Page, items: ManualTaskItem[]): Promise<void> {
  const list: ManualTaskList = { items };
  await page.route('**/api/approvals/manual-tasks', (route) => route.fulfill({ json: list }));
  await page.route('**/api/approvals/tabs', (route) =>
    route.fulfill({ json: { awaitingMe: 0, manualTasks: items.length } }),
  );
}

test('客服主管：页头、四个页签（待我审批默认）与右侧处理顺序；还没接上的页签只写一行', async ({
  page,
}) => {
  await loginAs(page, '周敏');
  await page.goto('/approvals');
  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { level: 1, name: '审批' })).toBeVisible();
  await expect(main.getByText('含报备的由客服主管审批，时限 4 小时')).toBeVisible();
  await expect(main.getByText('按截止时间排序 · 批准后自动展开下一张')).toBeVisible();
  await expect(tabList(page).getByRole('tab')).toHaveText([
    /^待我审批\d+$/,
    '我发起的',
    /^人工操作清单\d+$/,
    '已处理',
  ]);
  await expect(tabList(page).getByRole('tab', { name: /待我审批/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(main.getByTestId('approvals-tab-not-yet')).toHaveText('本页签由待办 24 实现');
  await tabList(page).getByRole('tab', { name: '已处理' }).click();
  await expect(page).toHaveURL(/tab=processed/);
  await expect(main.getByTestId('approvals-tab-not-yet')).toHaveText(
    '本页签由待办 24 实现（一步确认与抽检由第 53 张）',
  );
  // 默认的「待我审批」不写进地址栏（第 59 张的 approvals-search.ts）
  await tabList(page)
    .getByRole('tab', { name: /待我审批/ })
    .click();
  await expect(page).toHaveURL(
    (url) => url.pathname === '/approvals' && !url.searchParams.has('tab'),
  );
});

test('坐席（A8）：只有「我发起的」「人工操作清单」，默认我发起的；示例环境里清单为空', async ({
  page,
}) => {
  await loginAs(page, '李婷');
  await page.goto('/approvals');
  await expect(tabList(page).getByRole('tab')).toHaveText(['我发起的', '人工操作清单0']);
  await tabList(page)
    .getByRole('tab', { name: /人工操作清单/ })
    .click();
  await expect(page).toHaveURL(/tab=manual_tasks/);
  await expect(page.getByTestId('manual-tasks-empty')).toContainText('没有待你操作的人工操作清单');
  // 地址里带这位成员看不到的页签时落到第一个
  await page.goto('/approvals?tab=processed');
  await expect(tabList(page).getByRole('tab', { name: '我发起的' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
});

test('人工操作清单卡（A6 与「核对后确认」，接口桩）：卡头、时限、来源行、操作步骤可勾选；结果不明的横幅与四格', async ({
  page,
}) => {
  await stubManualTasks(page, [A6_FALLBACK, A6_RECONCILE]);
  await loginAs(page, '陈晨');
  await page.goto('/approvals?tab=manual_tasks');
  await expect(tabList(page).getByRole('tab', { name: /人工操作清单/ })).toHaveText(
    '人工操作清单2',
  );
  const cards = page.getByTestId('manual-task-card');
  await expect(cards).toHaveCount(2);

  const fallback = cards.nth(0);
  await expect(fallback.getByRole('heading', { name: '亚马逊退款 MX$889.00' })).toBeVisible();
  await expect(fallback).toContainText('待操作');
  await expect(fallback.getByTestId('time-left-badge')).toHaveText('剩 4 个工作小时');
  await expect(fallback.getByTestId('time-left-badge')).toHaveAttribute('data-tone', 'normal');
  await expect(fallback).toContainText('4 个工作小时 · 10:45 生成 · 14:45 截止');
  await expect(fallback).toContainText('AP-20260911-001');
  await expect(fallback).toContainText('亚马逊 MX');
  await expect(fallback).toContainText('订单 302-8811234-9901122');
  const step = fallback.getByRole('checkbox', {
    name: '1. 登录亚马逊卖家中心，切换到 Forcome Direct · MX',
  });
  await step.click();
  await expect(step).toBeChecked();

  const reconcile = cards.nth(1);
  await expect(reconcile).toContainText('结果不明 · 请核对');
  await expect(reconcile.getByRole('alert')).toContainText('这笔退款可能已经生效，系统无法确认');
  await expect(reconcile).toContainText('09-11 10:03');
  await expect(reconcile).toContainText('10:04 · 未查到');
  await expect(reconcile).toContainText('核对步骤');
  await expect(reconcile).toContainText('Shopify US');
});

test('清单卡的着色照服务端给的 tone：快到了黄、已超时红', async ({ page }) => {
  await stubManualTasks(page, [
    {
      ...A6_FALLBACK,
      timing: { ...A6_FALLBACK.timing, remaining: '剩 1 个工作小时', tone: 'warning' },
    },
    {
      ...A6_RECONCILE,
      timing: {
        ...A6_RECONCILE.timing,
        remaining: '已超时 1 个工作小时',
        overdue: true,
        tone: 'danger',
      },
    },
  ]);
  await loginAs(page, '陈晨');
  await page.goto('/approvals?tab=manual_tasks');
  const badges = page.getByTestId('time-left-badge');
  await expect(badges.nth(0)).toHaveAttribute('data-tone', 'warning');
  await expect(badges.nth(1)).toHaveAttribute('data-tone', 'danger');
  await expect(badges.nth(1)).toHaveText('已超时 1 个工作小时');
});

test('通知落点的另两个键（第 59 张）：带审批单号进来落在默认页签、不报错；一步确认落在「已处理」', async ({
  page,
}) => {
  await loginAs(page, '周敏');
  // 展开这张审批单由第 24 张接上：这里只核对落在哪个页签
  await page.goto('/approvals?approval=AP-20260911-004');
  await expect(tabList(page).getByRole('tab', { name: /待我审批/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.goto('/approvals?tab=processed&kind=one_step');
  await expect(tabList(page).getByRole('tab', { name: '已处理' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
});

test('从通知点进人工操作清单能打开该项：铃铛里点一条、钉钉卡片「打开」都落到「人工操作清单」并选中这一张（第 59 张落点）', async ({
  page,
}) => {
  await stubManualTasks(page, [A6_FALLBACK, A6_RECONCILE]);
  // 示例通知接口按角色取人，清单通知的接收人是执行人（由业务给出）：通知列表用接口桩，点了标为已读照常提交
  const notice: Notification = {
    id: '9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d',
    type: 'manual_task',
    title: '人工操作清单 · 结果不明请核对',
    body: 'Shopify 部分退款 $64.00 结果不明，请到平台后台核对 · 14:04 截止',
    object: { type: 'manual_task', id: A6_RECONCILE.id, label: 'AP-20260911-007' },
    createdAt: new Date().toISOString(),
    read: false,
    inScope: true,
  };
  await page.route('**/api/notifications/unread-count', (route) =>
    route.fulfill({ json: { unread: 1 } }),
  );
  await page.route('**/api/notifications?view=*', (route) =>
    route.fulfill({
      json: {
        items: [notice],
        unread: 1,
        now: new Date().toISOString(),
      } satisfies NotificationList,
    }),
  );
  await page.route('**/api/notifications/*/read', (route) => route.fulfill({ status: 204 }));
  await loginAs(page, '陈晨');
  await page
    .getByRole('banner')
    .getByRole('button', { name: /站内通知/ })
    .click();
  await page.getByRole('dialog', { name: '通知' }).getByText(notice.body).click();

  await expect(page).toHaveURL(
    (url) =>
      url.pathname === '/approvals' &&
      url.searchParams.get('tab') === 'manual_tasks' &&
      url.searchParams.get('task') === A6_RECONCILE.id,
  );
  await expect(tabList(page).getByRole('tab', { name: /人工操作清单/ })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  const cards = page.getByTestId('manual-task-card');
  const chosen = cards.filter({ hasText: 'Shopify 部分退款 $64.00' });
  await expect(chosen).toHaveAttribute('aria-current', 'true');
  await expect(chosen).toBeInViewport();
  await expect(cards.filter({ hasText: '亚马逊退款 MX$889.00' })).not.toHaveAttribute(
    'aria-current',
  );

  // 钉钉工作通知卡片的「打开」（/open）同一张落点表
  await page.goto(`/open?type=manual_task&objectType=manual_task&objectId=${A6_FALLBACK.id}`);
  await expect(page).toHaveURL(
    (url) =>
      url.pathname === '/approvals' &&
      url.searchParams.get('tab') === 'manual_tasks' &&
      url.searchParams.get('task') === A6_FALLBACK.id,
  );
  await expect(cards.filter({ hasText: '亚马逊退款 MX$889.00' })).toHaveAttribute(
    'aria-current',
    'true',
  );
});
