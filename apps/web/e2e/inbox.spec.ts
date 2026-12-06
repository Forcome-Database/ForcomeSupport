import { randomUUID } from 'node:crypto';
import { businessDate } from '@forcome/calendar';
import {
  inboxQueueSchema,
  inboxTicketSchema,
  type InboxQueue,
  type OrderLogistics,
  type TicketMessage,
} from '@forcome/contracts';
import { expect, test, type Page } from '@playwright/test';

/*
 * 收件箱 P01–P03（合并期待办 06；PRD P01「左栏 · 工单队列」、R-SL-04、4.1 角标表）：打开收件箱、切分段、开关「只看我的」。
 * - 默认分段「需处理」，进来时自动选第一行（地址栏 ticket=工单号），中栏是这张工单；分段计数与导航角标同一口径；
 * - 切分段、开关「只看我的」写进地址栏，重新从第一行选起；行数等于该分段的计数；
 * - 点一行切到该工单，刷新后回到同一张；
 * - 客户来信不止一封时，较早的往来折成历史折叠条，点「展开历史」就地展开，最新一封留在原处（接口桩加较早的往来）。
 * - 订单卡的物流（待办 17）：「最后扫描」「预计送达」两行、「超预计送达」，已签收的状态与 P03 折叠摘要「MX$889.00 · 08-27 签收」，
 *   17TRACK 异常时「轨迹暂不可用」；订单卡显示时发一次即时查询。e2e 用真实时间，示例订单下单都已超过 60 天、不注册 17TRACK，
 *   物流用接口桩（取真实响应只换 order.logistics），即时查询答「没查到新的」。
 * 只读示例数据，可在开发测试环境重复执行（数据会变，断言都取当时接口的值）。
 * worker 启动后陆续回放示例来信、归并成工单（机器忙时要更久），每条用例先等收件箱「全部」稳定下来再比对。
 */

async function loginAs(page: Page, name: string): Promise<void> {
  await page.goto('/dev-login');
  await page.getByRole('button', { name: new RegExp(name) }).click();
  await expect(page.getByRole('banner').getByText(name, { exact: true })).toBeVisible();
}

async function queueOf(page: Page, query = ''): Promise<InboxQueue> {
  const res = await page.request.get(`/api/inbox/queue${query}`);
  expect(res.ok()).toBe(true);
  return inboxQueueSchema.parse(await res.json());
}

/** 等示例来信回放完：收件箱「全部」隔 3 秒取两次一样（工单号、状态、SLA 截止） */
async function waitForReplay(page: Page): Promise<void> {
  let last = '';
  await expect(async () => {
    const all = await queueOf(page, '?segment=all');
    const current = JSON.stringify(all.items.map((i) => [i.number, i.status, i.sla?.dueAt]));
    const settled = current === last;
    last = current;
    expect(settled, '示例来信还在回放').toBe(true);
  }).toPass({ intervals: [3_000], timeout: 90_000 });
}

test.beforeEach(async ({ page }, testInfo) => {
  testInfo.setTimeout(testInfo.timeout + 90_000);
  await loginAs(page, '李婷');
  await waitForReplay(page);
});

const rows = (page: Page) => page.getByTestId('inbox-row');
const segment = (page: Page, key: string) => page.getByTestId(`inbox-segment-${key}`);
const middleTitle = (page: Page) =>
  page.getByTestId('inbox-middle').getByRole('heading', { level: 2 });

test('打开收件箱：默认「需处理」，计数与导航角标同一口径，自动选中第一行，中栏是这张工单', async ({
  page,
}) => {
  await page.goto('/inbox');
  const queue = await queueOf(page);
  expect(queue.items.length).toBeGreaterThan(0);
  await expect(page.getByRole('heading', { name: '待处理', exact: true })).toBeVisible();
  await expect(segment(page, 'needs_action')).toHaveAttribute('aria-pressed', 'true');
  await expect(segment(page, 'needs_action')).toContainText(String(queue.counts.needs_action));
  await expect(page.getByTestId('nav-badge-inbox')).toHaveText(String(queue.counts.needs_action));
  await expect(rows(page)).toHaveCount(queue.items.length);
  await expect(page.getByText(`${queue.items.length} 张 · 按 SLA 剩余升序`)).toBeVisible();

  // 自动选中第一行：地址栏写工单号，行高亮，中栏是这张
  const first = queue.items[0]!;
  await expect(page).toHaveURL((url) => url.searchParams.get('ticket') === first.number);
  await expect(rows(page).first()).toHaveAttribute('aria-current', 'true');
  await expect(middleTitle(page)).toHaveText(first.subject);
  await expect(page.getByTestId('inbox-meta')).toContainText(first.number);
  await expect(page.getByTestId('inbox-context').getByText('工单上下文')).toBeVisible();
});

test('切分段：写进地址栏，行数等于计数，重新从第一行选起；点一行切到该工单，刷新后回到同一张', async ({
  page,
}) => {
  await page.goto('/inbox');
  await expect(rows(page).first()).toHaveAttribute('aria-current', 'true');

  const all = await queueOf(page, '?segment=all');
  await segment(page, 'all').click();
  await expect(page).toHaveURL((url) => url.searchParams.get('segment') === 'all');
  await expect(segment(page, 'all')).toHaveAttribute('aria-pressed', 'true');
  await expect(rows(page)).toHaveCount(all.counts.all);
  await expect(page).toHaveURL((url) => url.searchParams.get('ticket') === all.items[0]!.number);

  const waiting = await queueOf(page, '?segment=waiting');
  await segment(page, 'waiting').click();
  await expect(rows(page)).toHaveCount(waiting.counts.waiting);

  // 点第二行（没有第二行时点第一行）：中栏切过去，刷新后还是这张
  const pick = waiting.items[1] ?? waiting.items[0]!;
  await page.locator(`[data-testid="inbox-row"][data-number="${pick.number}"]`).click();
  await expect(page).toHaveURL((url) => url.searchParams.get('ticket') === pick.number);
  await expect(middleTitle(page)).toHaveText(pick.subject);
  await page.reload();
  await expect(segment(page, 'waiting')).toHaveAttribute('aria-pressed', 'true');
  await expect(middleTitle(page)).toHaveText(pick.subject);
  await expect(
    page.locator(`[data-testid="inbox-row"][data-number="${pick.number}"]`),
  ).toHaveAttribute('aria-current', 'true');
});

test('只看我的：写进地址栏，分段计数只算我的，导航角标仍是团队的需处理；再关掉回到团队队列', async ({
  page,
}) => {
  await page.goto('/inbox?segment=all');
  const team = await queueOf(page, '?segment=all');
  const mine = await queueOf(page, '?segment=all&mine=1');
  await expect(rows(page)).toHaveCount(team.items.length);

  await page.getByTestId('inbox-mine').click();
  await expect(page).toHaveURL((url) => url.searchParams.get('mine') === '1');
  await expect(page.getByTestId('inbox-mine')).toHaveAttribute('aria-checked', 'true');
  await expect(segment(page, 'all')).toContainText(String(mine.counts.all));
  await expect(segment(page, 'needs_action')).toContainText(String(mine.counts.needs_action));
  await expect(page.getByTestId('nav-badge-inbox')).toHaveText(String(team.counts.needs_action));
  if (mine.items.length > 0) {
    await expect(rows(page)).toHaveCount(mine.items.length);
    for (const item of mine.items) expect(item.owner?.name).toBe('李婷');
  } else {
    await expect(rows(page)).toHaveCount(0);
  }

  await page.getByTestId('inbox-mine').click();
  await expect(page).toHaveURL((url) => !url.searchParams.has('mine'));
  await expect(rows(page)).toHaveCount(team.items.length);
});

test('历史折叠：客户来信不止一封时折起较早的往来；「展开历史」就地展开，最新一封留在原处、仍在视野里；可再收起', async ({
  page,
}) => {
  const first = (await queueOf(page)).items[0]!;
  const DAY = 86_400_000;
  let firstLetterAt = '';
  // 接口桩：在真实的往来之前加 6 来 6 往（长到中栏放不下）
  await page.route(`**/api/inbox/tickets/${first.number}`, async (route) => {
    const res = await route.fetch();
    const body = inboxTicketSchema.parse(await res.json());
    const base = new Date(body.messages[0]!.arrivedAt).getTime() - 8 * DAY;
    const template = body.messages.find((m) => m.direction === 'inbound')!;
    const earlier: TicketMessage[] = Array.from({ length: 6 }, (_, i) => {
      const at = base + i * DAY;
      return [
        {
          ...template,
          id: randomUUID(),
          source: 'customer' as const,
          arrivedAt: new Date(at).toISOString(),
          firstReplyAt: null,
          sla: null,
          noReply: null,
          body: `较早的来信 ${i + 1}\n`.repeat(4),
        },
        {
          ...template,
          id: randomUUID(),
          direction: 'outbound' as const,
          source: null,
          from: { name: 'Forcome Support', address: template.mailbox },
          arrivedAt: new Date(at + 3_600_000).toISOString(),
          autoReply: false,
          autoReplyHeader: null,
          firstReplyAt: null,
          sla: null,
          noReply: null,
          body: `较早的回复 ${i + 1}\n`.repeat(4),
        },
      ];
    }).flat();
    firstLetterAt = earlier[0]!.arrivedAt;
    await route.fulfill({
      response: res,
      json: { ...body, messages: [...earlier, ...body.messages] },
    });
  });
  await page.goto(`/inbox?ticket=${first.number}`);

  const thread = page.getByTestId('inbox-thread');
  const strip = page.getByTestId('inbox-history');
  const letters = thread.getByTestId('inbox-letter');
  await expect(strip).toBeVisible();
  await expect(strip).toContainText(
    `本工单 ${businessDate(new Date(firstLetterAt)).slice(5)} 首次来信`,
  );
  await expect(thread.getByText('较早的来信 1', { exact: false })).toHaveCount(0);
  await expect(letters.last()).toContainText(/第 \d+ 封来信/);
  const collapsedCount = await letters.count();

  await strip.getByRole('button', { name: '展开历史' }).click();
  await expect(strip.getByRole('button', { name: '收起历史' })).toHaveAttribute(
    'aria-expanded',
    'true',
  );
  // 加的 6 封之外，这张工单原有的较早来信也一起展开
  await expect.poll(() => letters.count()).toBeGreaterThanOrEqual(collapsedCount + 6);
  // 就地展开：历史在最新一封上面；最新一封整封仍在视野里（这里最新一封下面没什么内容，滚到底后它停在视野底部），
  // 最早的在上面、往上滚着看；视图没有跳回会话开头
  await expect(letters.last()).toBeInViewport({ ratio: 1 });
  await expect(letters.first()).toContainText('较早的来信 1');
  await expect(letters.first()).not.toBeInViewport();
  expect(await thread.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);

  await strip.getByRole('button', { name: '收起历史' }).click();
  await expect(letters).toHaveCount(collapsedCount);
  await expect(letters.last()).toBeInViewport();
});

/** 工单详情的接口桩：取真实响应，只把订单卡的物流换成给定的；打开订单卡的即时查询答「没查到新的」并记下发过几次 */
async function stubLogistics(
  page: Page,
  number: string,
  logistics: OrderLogistics,
): Promise<{ refreshes: () => number }> {
  let refreshes = 0;
  await page.route(`**/api/inbox/tickets/${number}`, async (route) => {
    const body = inboxTicketSchema.parse(await (await route.fetch()).json());
    expect(body.order, `工单 ${number} 没有关联订单`).not.toBeNull();
    await route.fulfill({ json: { ...body, order: { ...body.order!, logistics } } });
  });
  await page.route(`**/api/inbox/tickets/${number}/tracking-refresh`, (route) => {
    refreshes += 1;
    return route.fulfill({ json: { refreshed: false } });
  });
  return { refreshes: () => refreshes };
}

/** 示例数据里按主题找工单（工单号随回放而定） */
async function ticketBySubject(page: Page, subject: string) {
  const all = await queueOf(page, '?segment=all');
  const item = all.items.find((i) => i.subject === subject);
  expect(item, `收件箱里没有「${subject}」`).toBeDefined();
  return item!;
}

/** 订单卡：折叠着就展开（转人工的工单默认折叠） */
async function openOrderCard(page: Page) {
  const order = page.getByTestId('inbox-order');
  const toggle = order.getByRole('button', { name: /^(展开|收起)订单$/ });
  if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  return order;
}

/** 订单卡里一行键值的值（KeyValue：标签与值相邻） */
const orderValue = (page: Page, label: string) =>
  page
    .getByTestId('inbox-order')
    .getByText(label, { exact: true })
    .locator('xpath=following-sibling::*[1]');

test.describe('订单卡的物流（待办 17）', () => {
  test.afterEach(async ({ page }) => {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });

  test('在途且超预计送达：状态旁「超预计送达」，承运商之后「最后扫描 09-05 Louisville, KY」「预计送达 09-09（已超 2 天）」（标黄）；打开时发一次即时查询', async ({
    page,
  }) => {
    const sarah = await ticketBySubject(page, "Tracking hasn't updated since Sep 5");
    const stub = await stubLogistics(page, sarah.number, {
      tracking: 'available',
      lastScan: { at: '2026-09-05T11:35:00.000Z', location: 'Louisville, KY' },
      deliveredAt: null,
      expectedDelivery: { at: '2026-09-09T15:59:00.000Z', source: 'platform' },
      overdueDays: 2,
    });
    await page.goto(`/inbox?segment=all&ticket=${sarah.number}`);
    const order = await openOrderCard(page);
    await expect(order.getByText('超预计送达', { exact: true })).toBeVisible();
    await expect(orderValue(page, '最后扫描')).toHaveText('09-05 Louisville, KY');
    await expect(orderValue(page, '预计送达')).toHaveText('09-09（已超 2 天）');
    await expect(orderValue(page, '预计送达').locator('span')).toHaveClass(/text-warning-text/);
    // 键值的顺序：商品、承运商、最后扫描、预计送达
    await expect(order.locator('div.justify-between > span:first-child')).toHaveText([
      '商品',
      '承运商',
      '最后扫描',
      '预计送达',
    ]);
    await expect.poll(stub.refreshes).toBeGreaterThanOrEqual(1);
  });

  test('已签收：状态「已签收」，不写预计送达；转人工的订单卡默认折叠，标题行「MX$889.00 · 08-27 签收」', async ({
    page,
  }) => {
    const mateo = await ticketBySubject(
      page,
      'El aspirador dejó de funcionar en menos de una semana',
    );
    await stubLogistics(page, mateo.number, {
      tracking: 'available',
      lastScan: { at: '2026-08-27T05:05:00.000Z', location: 'Monterrey, NL' },
      deliveredAt: '2026-08-27T05:05:00.000Z',
      expectedDelivery: { at: '2026-08-28T05:59:59.000Z', source: 'platform' },
      overdueDays: null,
    });
    await page.goto(`/inbox?segment=all&ticket=${mateo.number}`);
    const order = page.getByTestId('inbox-order');
    if (mateo.status === 'handoff') {
      await expect(order.getByRole('button', { name: '展开订单' })).toHaveAttribute(
        'aria-expanded',
        'false',
      );
      await expect(order).toContainText('MX$889.00 · 08-27 签收');
    }
    await openOrderCard(page);
    await expect(order.getByText('已签收', { exact: true })).toBeVisible();
    await expect(order.getByText('超预计送达', { exact: true })).toHaveCount(0);
    await expect(orderValue(page, '最后扫描')).toHaveText('08-27 Monterrey, NL');
    await expect(order.getByText('预计送达', { exact: true })).toHaveCount(0);
  });

  test('17TRACK 连接异常：「最后扫描」写「轨迹暂不可用」（标黄），不判超预计送达；轨迹还没取回写「轨迹查询中」', async ({
    page,
  }) => {
    const sarah = await ticketBySubject(page, "Tracking hasn't updated since Sep 5");
    await stubLogistics(page, sarah.number, {
      tracking: 'unavailable',
      lastScan: null,
      deliveredAt: null,
      expectedDelivery: { at: '2026-09-09T15:59:00.000Z', source: 'platform' },
      overdueDays: null,
    });
    await page.goto(`/inbox?segment=all&ticket=${sarah.number}`);
    await openOrderCard(page);
    await expect(orderValue(page, '最后扫描')).toHaveText('轨迹暂不可用');
    await expect(orderValue(page, '最后扫描').locator('span')).toHaveClass(/text-warning-text/);
    await expect(orderValue(page, '预计送达')).toHaveText('09-09');
    await expect(
      page.getByTestId('inbox-order').getByText('超预计送达', { exact: true }),
    ).toHaveCount(0);

    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await stubLogistics(page, sarah.number, {
      tracking: 'querying',
      lastScan: null,
      deliveredAt: null,
      expectedDelivery: null,
      overdueDays: null,
    });
    await page.reload();
    await openOrderCard(page);
    await expect(orderValue(page, '最后扫描')).toHaveText('轨迹查询中');
    await expect(
      page.getByTestId('inbox-order').getByText('预计送达', { exact: true }),
    ).toHaveCount(0);
  });
});
