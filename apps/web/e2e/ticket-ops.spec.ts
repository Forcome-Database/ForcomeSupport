import {
  inboxQueueSchema,
  inboxTicketSchema,
  replyComposerSchema,
  type InboxQueue,
  type InboxQueueItem,
  type InboxTicket,
  type ReplyLanguage,
} from '@forcome/contracts';
import { getDemoFixture } from '@forcome/fixtures';
import { expect, test, type Page } from '@playwright/test';

/*
 * 工单操作（合并期待办 14；PRD P01 操作表与「工单「更多」菜单」，I22、I23 ①）：在收件箱中栏点。
 * - 认领：负责人为空时标题区「未分配 · 认领」，点了负责人是自己、按钮消失（I22 ②）；
 * - 「更多」菜单：坐席 转客服主管 · 标记解决；客服主管另有 改派 · 强制接手，没人编辑时强制接手置灰、悬停写原因（I22 ①）；
 * - 标记解决：浮层「已标记解决」「7 天无来信将于 … 自动关闭」，5 秒内撤销回到原状态（I23 ①）；
 * - 选中（协调者定 B）：自己的操作让工单离开当前分段时中栏留在这张、显示新状态，队列这一行照常移出；
 *   别人的操作等外部变化让它离开时照待办 06 改选第一行（这里用同一会话直接调接口模拟「不是在这个页面上点的」）；
 * - 改派（客服主管）：子菜单「姓名（角色）」「N 张未结」与底部范围说明，点了即改派，浮层写变更前后，5 秒内撤销负责人回去（I22 ③）；
 * - 转人工工单（P03）回复框底栏「转客服主管」：店铺范围里只有一位客服主管（周敏）时点了直接转给她，浮层同改派，5 秒内撤销；
 * - 回复类型与发送后转「等外部」（R-TK-03、I24 ②）：选「进展回复」、勾「发送后转『等外部』」选「平台申诉」后发出，工单转等外部，
 *   队列行写「等外部 · 平台申诉」，P04 的 SLA 列「在等：平台申诉 · 已等 0 天」，我方回复卡写「李婷 经〈进线邮箱〉· 时刻 · 进展回复」。
 * 改了的都撤销回去（认领、发送没有撤销：只认领没有负责人的工单、只回复别的用例不断言的工单），不碰别的用例按状态断言的示例工单。
 * worker 启动后陆续回放示例来信、归并成工单，先等收件箱「全部」稳定下来。
 * 示例来信照真实流程起草（合并期待办 21）：客户来信多半落待审草稿，转人工的只有生产厂来信 FQD 品质部（全量跑时 risk-banner.spec
 * 另让三张转人工）。「转客服主管」只在转人工的工单上有，可以用 FQD 品质部：改派 5 秒内撤销、负责人改回去，别的用例不断言它的负责人。
 */

/** 别的用例按状态与往来断言的示例工单（Ethan Brooks：repeat-contact.spec.ts 的重复联系联调） */
const RESERVED = new Set([
  'James Walker',
  'Oliver Grant',
  'Emily Chen',
  'FQD 品质部',
  'Priya Raman',
  'Ethan Brooks',
]);
/**
 * 只在示例数据的工单里挑：报表验收夹具（AC-P1-14，reports.spec.ts 投递）另造的 73 张来信在验收日（示例的 09-10），
 * P04 默认「最近来信：近 30 天」看不到它们
 */
const DEMO_CUSTOMERS = new Set(getDemoFixture().tickets.map((t) => t.customer));
const RESOLVABLE = new Set([
  'handoff',
  'awaiting_customer',
  'awaiting_internal',
  'awaiting_external',
]);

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

async function ticketOf(page: Page, number: string): Promise<InboxTicket> {
  const res = await page.request.get(`/api/inbox/tickets/${number}`);
  expect(res.ok()).toBe(true);
  return inboxTicketSchema.parse(await res.json());
}

/** 回复框的回复语言（默认取来信的语言；回复检查「语言一致」拦下与来信语言不同的回复） */
async function replyLanguageOf(page: Page, number: string): Promise<ReplyLanguage> {
  const res = await page.request.get(`/api/inbox/tickets/${number}/reply`);
  expect(res.ok()).toBe(true);
  return replyComposerSchema.parse(await res.json()).replyLanguage;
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

async function pick(
  page: Page,
  match: (item: InboxQueueItem) => boolean,
  reserved: ReadonlySet<string> = RESERVED,
): Promise<InboxQueueItem> {
  const all = await queueOf(page, '?segment=all');
  const found = all.items.find(
    (i) => DEMO_CUSTOMERS.has(i.customer.name) && !reserved.has(i.customer.name) && match(i),
  );
  expect(found, '没有合适的示例工单').toBeDefined();
  return found!;
}

const middle = (page: Page) => page.getByTestId('inbox-middle');
const rowOf = (page: Page, number: string) =>
  page.locator(`[data-testid="inbox-row"][data-number="${number}"]`);

async function openTicket(page: Page, number: string): Promise<void> {
  await page.goto(`/inbox?segment=all&ticket=${number}`);
  await expect(middle(page).getByText(number, { exact: true })).toBeVisible();
}

test.beforeEach(async ({ page }, testInfo) => {
  testInfo.setTimeout(testInfo.timeout + 90_000);
  await loginAs(page, '李婷');
  await waitForReplay(page);
});

test('认领：负责人为空时标题区「未分配 · 认领」，点了负责人是自己，按钮消失（I22 ②）', async ({
  page,
}) => {
  const item = await pick(page, (i) => i.owner === null && i.status !== 'closed');
  await openTicket(page, item.number);
  const empty = middle(page).getByTestId('inbox-owner-empty');
  await expect(empty).toContainText('未分配');
  await empty.getByRole('button', { name: '认领' }).click();
  await expect(
    middle(page).getByTestId('inbox-owner').getByText('李婷', { exact: true }),
  ).toBeVisible();
  await expect(middle(page).getByRole('button', { name: '认领' })).toHaveCount(0);
  expect((await ticketOf(page, item.number)).head.owner?.name).toBe('李婷');
});

test('坐席的「更多」：转客服主管 · 标记解决，没有改派与强制接手；标记解决后 5 秒内撤销回到原状态（I22 ①、I23 ①）', async ({
  page,
}) => {
  const item = await pick(page, (i) => RESOLVABLE.has(i.status));
  await openTicket(page, item.number);
  await middle(page).getByTestId('ticket-more').click();
  const menu = page.getByTestId('ticket-more-menu');
  await expect(menu.getByRole('menuitem')).toHaveText(['转客服主管', '标记解决']);

  await menu.getByRole('menuitem', { name: '标记解决' }).click();
  await expect(page.getByText('已标记解决', { exact: true })).toBeVisible();
  await expect(page.getByText(/^7 天无来信将于 \d{2}-\d{2} \d{2}:\d{2} 自动关闭$/)).toBeVisible();
  // 已解决不在任何分段里：队列这一行移出，中栏仍是这张、状态写「已解决」（I23 ①，自己的操作不跳）
  await expect(rowOf(page, item.number)).toHaveCount(0);
  await expect(middle(page).getByText('已解决', { exact: true })).toBeVisible();
  await expect(middle(page).getByText(item.number, { exact: true })).toBeVisible();
  expect(new URL(page.url()).searchParams.get('ticket')).toBe(item.number);
  expect((await ticketOf(page, item.number)).ticket.status).toBe('resolved');

  await page.getByRole('button', { name: '撤销' }).click();
  await expect(page.getByText('已标记解决', { exact: true })).toHaveCount(0);
  await expect
    .poll(async () => (await ticketOf(page, item.number)).ticket.status)
    .toBe(item.status);
  // 撤销后回到分段：这一行回来，中栏还是这张
  await expect(rowOf(page, item.number)).toHaveCount(1);
  await expect(middle(page).getByText(item.number, { exact: true })).toBeVisible();
  expect(new URL(page.url()).searchParams.get('ticket')).toBe(item.number);
});

test('外部变化让选中的工单离开分段：照待办 06 改选第一行（不是在这个页面上点的标记解决）', async ({
  page,
}) => {
  const item = await pick(page, (i) => RESOLVABLE.has(i.status));
  await openTicket(page, item.number);
  const path = `/api/tickets/${item.number}`;
  let undone: boolean;
  try {
    expect((await page.request.post(`${path}/resolve`, { data: {} })).ok()).toBe(true);
    await expect(rowOf(page, item.number)).toHaveCount(0);
    await expect.poll(() => new URL(page.url()).searchParams.get('ticket')).not.toBe(item.number);
    const first = await page.getByTestId('inbox-row').first().getAttribute('data-number');
    expect(new URL(page.url()).searchParams.get('ticket')).toBe(first);
    await expect(middle(page).getByText(first!, { exact: true })).toBeVisible();
  } finally {
    undone = (await page.request.post(`${path}/undo-resolve`, { data: {} })).ok();
  }
  expect(undone, '标记解决没能撤销').toBe(true);
});

test('客服主管改派：子菜单「姓名（角色）」「N 张未结」与范围说明，点了即改派，浮层写变更前后，5 秒内撤销（I22 ③）', async ({
  page,
}) => {
  await loginAs(page, '周敏');
  const item = await pick(page, (i) => i.status !== 'closed' && i.status !== 'merged');
  const before = (await ticketOf(page, item.number)).head.owner;
  await openTicket(page, item.number);
  await middle(page).getByTestId('ticket-more').click();
  const menu = page.getByTestId('ticket-more-menu');
  await expect(menu.getByRole('menuitem')).toHaveText([
    '转客服主管',
    '标记解决',
    '改派',
    '强制接手',
  ]);

  // 没有人在编辑：强制接手置灰，悬停写原因
  await menu.getByRole('menuitem', { name: '强制接手' }).hover();
  await expect(page.getByRole('tooltip')).toHaveText('没有其他人在编辑这张工单');

  await menu.getByRole('menuitem', { name: '改派' }).click();
  const target = before?.name === '陈晨' ? '李婷' : '陈晨';
  const row = page.getByTestId('owner-candidate').filter({ hasText: `${target}（坐席）` });
  await expect(row).toContainText(/\d+ 张未结/);
  await expect(
    page.getByText(`只列店铺范围包含 ${item.store.name} 的在职坐席与客服主管`, { exact: true }),
  ).toBeVisible();
  await row.click();

  await expect(page.getByText(`已改派 ${item.number}`, { exact: true })).toBeVisible();
  await expect(
    page.getByText(`负责人：${before?.name ?? '未分配'} → ${target}，已记入审计日志。`, {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    middle(page).getByTestId('inbox-owner').getByText(target, { exact: true }),
  ).toBeVisible();

  await page.getByRole('button', { name: '撤销' }).click();
  await expect
    .poll(async () => (await ticketOf(page, item.number)).head.owner?.id ?? null)
    .toBe(before?.id ?? null);
});

test('转人工工单（P03）回复框底栏「转客服主管」：只有一位客服主管时点了直接转，浮层写变更前后，5 秒内撤销', async ({
  page,
}) => {
  // 只撤销负责人，可以用 FQD 品质部（见文件头）
  const reserved = new Set([...RESERVED].filter((name) => name !== 'FQD 品质部'));
  const item = await pick(
    page,
    (i) => i.status === 'handoff' && i.owner?.name !== '周敏',
    reserved,
  );
  const before = (await ticketOf(page, item.number)).head.owner;
  await openTicket(page, item.number);
  const button = middle(page).getByTestId('reply-composer').getByTestId('composer-to-supervisor');
  await expect(button).toHaveText('转客服主管');
  await button.click();

  await expect(page.getByText(`已改派 ${item.number}`, { exact: true })).toBeVisible();
  await expect(
    page.getByText(`负责人：${before?.name ?? '未分配'} → 周敏，已记入审计日志。`, { exact: true }),
  ).toBeVisible();
  await expect(
    middle(page).getByTestId('inbox-owner').getByText('周敏', { exact: true }),
  ).toBeVisible();

  await page.getByRole('button', { name: '撤销' }).click();
  await expect
    .poll(async () => (await ticketOf(page, item.number)).head.owner?.id ?? null)
    .toBe(before?.id ?? null);
});

test('回复类型与发送后转「等外部」：选进展回复、勾等外部选平台申诉后发出，队列行、P04 与我方回复卡随之变化（R-TK-03、I24 ②）', async ({
  page,
}) => {
  // 待审草稿、转人工都可以由坐席直接发出（6.1）；示例的亚马逊客户来信多半落待审草稿
  const item = await pick(
    page,
    (i) => i.channel === 'amazon' && (i.status === 'draft_review' || i.status === 'handoff'),
  );
  await openTicket(page, item.number);
  const composer = middle(page).getByTestId('reply-composer');
  // 回复类型默认结论性回复，旁边写对重复联系计数的影响
  await expect(composer.getByTestId('reply-type')).toHaveText('结论性回复');
  await expect(composer).toContainText('给出方案、承诺或拒绝；客户再来信计重复联系');
  await composer.getByTestId('reply-type').click();
  await page.getByRole('option', { name: /^进展回复/ }).click();
  await expect(composer).toContainText('不含方案与承诺，客户再来信不计重复联系');

  await composer.getByRole('checkbox', { name: '发送后转「等外部」' }).click();
  await composer.getByRole('combobox', { name: '在等谁' }).click();
  await page.getByRole('option', { name: '平台申诉' }).click();
  // 按来信的语言写（Fake 模型按正文识别来信语言，待办 12）：这张是西班牙语客户时写西班牙语
  const appeal: Record<ReplyLanguage, string> = {
    en: 'Hi, we have opened an appeal with Amazon and will update you as soon as we hear back.',
    es: 'Hola, hemos abierto una apelación con Amazon y le informaremos en cuanto tengamos respuesta.',
  };
  await composer.getByTestId('reply-body').fill(appeal[await replyLanguageOf(page, item.number)]);
  await composer.getByTestId('reply-send').click();
  await expect(page.getByText('回复已提交', { exact: true })).toBeVisible({ timeout: 20_000 });

  // 回复真正发出（后台发信任务）之后才转等外部
  await expect
    .poll(async () => (await ticketOf(page, item.number)).ticket.waiting?.on ?? null, {
      timeout: 45_000,
    })
    .toBe('platform_appeal');
  await openTicket(page, item.number);
  const row = page.getByTestId('inbox-row').filter({ hasText: item.customer.name });
  await expect(row).toContainText('等外部 · 平台申诉');
  await expect(row).toContainText('已回复');
  await expect(middle(page)).toContainText('等外部 · 平台申诉');
  // 我方回复卡：发信同步回来后写发送人、经进线邮箱、时刻与回复类型
  await expect(middle(page).getByTestId('inbox-reply').last()).toContainText(
    /李婷.*经 \S+@\S+ · \d{2}-\d{2} \d{2}:\d{2} · 进展回复/,
    { timeout: 45_000 },
  );

  await page.goto('/tickets');
  const p04 = page.getByTestId('ticket-row').filter({ hasText: item.number });
  await expect(p04.getByRole('cell').nth(6)).toHaveText('等外部');
  await expect(p04.getByTestId('sla-waiting')).toHaveText('在等：平台申诉 · 已等 0 天');
});
