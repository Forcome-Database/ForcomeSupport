import {
  inboxQueueSchema,
  replyComposerSchema,
  type InboxQueue,
  type InboxQueueItem,
  type ReplyComposer,
  type ReplyLanguage,
} from '@forcome/contracts';
import { expect, test, type Browser, type Page } from '@playwright/test';

/*
 * 回复框（合并期待办 10；PRD R-TK-06、E-12，P01 回复框与底栏）：在 P01 写回复并发送。
 * - 开始输入即加编辑锁（接口里持锁人是自己），字数随输入；
 * - 点「发送」先经回复检查（规则项 + Fake 模型的模型项，都通过），直接发出：浮层「回复已提交 · 正在从 〈进线邮箱〉 发出」，
 *   发出后释放编辑锁，自动打开当前分段的下一张；原工单的回复框底栏写这封的发信状态。
 * - 两人同时处理（AC-TK-06、E-12）：后来的坐席只读并看到「谁在处理」，客服主管可强制接手，被接手的人转只读、写的内容保留。
 * 真的发出一封：不碰 tickets.spec、ticket-detail.spec 依赖的示例工单（James Walker、Oliver Grant、Emily Chen、FQD 品质部）。
 * worker 启动后陆续回放示例来信、归并成工单，先等收件箱「全部」稳定下来。
 */

/** 别的用例按状态与往来断言的示例工单，不在它们上面发回复 */
const RESERVED = new Set(['James Walker', 'Oliver Grant', 'Emily Chen', 'FQD 品质部']);

/**
 * 发出的回复按回复框的回复语言写（默认取来信的语言）：回复检查「语言一致」会拦下与来信语言不同的回复。
 * Fake 模型的 translate 按正文识别来信语言后（待办 12），西班牙语客户的工单回复语言是 es，不能再一律写英语
 */
const SENT_BODY: Record<ReplyLanguage, string> = {
  en:
    'Hi, thank you for your patience. We have checked your order and a replacement is on the way. ' +
    'Please let us know if there is anything else we can help with.',
  es:
    'Hola, gracias por su paciencia. Hemos revisado su pedido y el reemplazo ya está en camino. ' +
    'Por favor, avísenos si podemos ayudarle con algo más.',
};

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

async function composerOf(page: Page, number: string): Promise<ReplyComposer> {
  const res = await page.request.get(`/api/inbox/tickets/${number}/reply`);
  expect(res.ok()).toBe(true);
  return replyComposerSchema.parse(await res.json());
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

test('在 P01 写回复并发送：输入即加编辑锁，检查都通过直接发出，浮层写进线邮箱，自动打开下一张', async ({
  page,
}) => {
  const queue = await queueOf(page);
  // 需处理里的亚马逊工单（P01），后面还有下一张
  const index = queue.items.findIndex(
    (item: InboxQueueItem, i) =>
      item.channel === 'amazon' && !RESERVED.has(item.customer.name) && i < queue.items.length - 1,
  );
  test.skip(index < 0, '需处理里没有可以发回复的亚马逊工单');
  const target = queue.items[index]!;
  const next = queue.items[index + 1]!;
  const before = await composerOf(page, target.number);
  expect(before.open).toBe(true);
  expect(before.editLock).toBeNull();
  expect(before.mailbox).not.toBeNull();

  await page.goto(`/inbox?ticket=${target.number}`);
  const middle = page.getByTestId('inbox-middle');
  await expect(middle.getByRole('heading', { level: 2 })).toHaveText(target.subject);
  const composer = middle.getByTestId('reply-composer');
  await expect(composer).toBeVisible();
  await expect(composer).toContainText(`经亚马逊买家消息以 ${target.store.name} 发出`);
  await expect(composer).toContainText('发送后自动打开下一张');
  // 没写字时「发送」不可点
  await expect(composer.getByTestId('reply-send')).toBeDisabled();

  const body = SENT_BODY[before.replyLanguage];
  await composer.getByTestId('reply-body').fill(body);
  await expect(composer).toContainText(`${body.length} / 2000`);
  // 开始编辑即加锁：持锁人是李婷
  await expect
    .poll(async () => (await composerOf(page, target.number)).editLock?.holder.name)
    .toBe('李婷');

  await composer.getByTestId('reply-send').click();
  await expect(page.getByText('回复已提交', { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(`正在从 ${before.mailbox} 发出`, { exact: true })).toBeVisible();
  // 自动打开当前分段的下一张
  await expect(page).toHaveURL((url) => url.searchParams.get('ticket') === next.number);
  await expect(middle.getByRole('heading', { level: 2 })).toHaveText(next.subject);

  // 原工单：编辑锁已释放，回复框底栏有这封的发信状态
  const after = await composerOf(page, target.number);
  expect(after.editLock).toBeNull();
  expect(after.lastOutbound).not.toBeNull();
  await page.goto(`/inbox?segment=all&ticket=${target.number}`);
  await expect(page.getByTestId('reply-outbound-status')).toHaveText(
    /^\d{2}:\d{2} 发送 · (排队|发送中|已发出)$/,
  );
  await expect(page.getByTestId('reply-body')).toHaveValue('');
});

/** 另一个成员的浏览器（同一个 e2e 库，各自登录） */
async function pageAs(browser: Browser, baseURL: string, name: string): Promise<Page> {
  const context = await browser.newContext({ baseURL });
  const other = await context.newPage();
  await loginAs(other, name);
  return other;
}

test('两人同时处理（AC-TK-06、E-12）：李婷在编辑，陈晨打开只读并看到「李婷正在处理」；周敏强制接手，李婷转只读、写的内容保留', async ({
  page,
  browser,
}, testInfo) => {
  const queue = await queueOf(page);
  const target = queue.items.findLast((item) => !RESERVED.has(item.customer.name));
  test.skip(!target, '需处理里没有可以用的工单');
  const baseURL = testInfo.project.use.baseURL!;
  const middle = (p: Page) => p.getByTestId('inbox-middle');

  // 李婷开始编辑：加锁
  await page.goto(`/inbox?ticket=${target!.number}`);
  const draft = 'Hi, thanks for your message. Let me check this for you.';
  await middle(page).getByTestId('reply-body').fill(draft);
  await expect
    .poll(async () => (await composerOf(page, target!.number)).editLock?.holder.name)
    .toBe('李婷');

  // 陈晨（坐席）打开同一张：横幅「李婷正在处理这张工单」、正文只读、「发送」不可点、底栏「李婷 编辑中」，没有「强制接手」
  const chen = await pageAs(browser, baseURL, '陈晨');
  await chen.goto(`/inbox?ticket=${target!.number}`);
  const chenComposer = middle(chen).getByTestId('reply-composer');
  await expect(chenComposer.getByText('李婷正在处理这张工单', { exact: true })).toBeVisible();
  await expect(chenComposer.getByText(/开始编辑回复。.*5 分钟无操作后自动释放。$/)).toBeVisible();
  await expect(chenComposer.getByTestId('reply-body')).toHaveAttribute('readonly', '');
  await expect(chenComposer.getByTestId('reply-send')).toBeDisabled();
  await expect(chenComposer.getByTestId('reply-lock-holder')).toContainText('李婷 编辑中');
  await expect(chenComposer.getByRole('button', { name: '强制接手' })).toHaveCount(0);
  // 陈晨加锁被拒：锁还是李婷的
  const refused = await chen.request.post(`/api/inbox/tickets/${target!.number}/edit-lock`, {
    data: {},
  });
  expect(refused.status()).toBe(409);
  await chen.context().close();

  // 周敏（客服主管）：横幅多一个「强制接手」，点了自己持锁、可以写
  const zhou = await pageAs(browser, baseURL, '周敏');
  await zhou.goto(`/inbox?ticket=${target!.number}`);
  const zhouComposer = middle(zhou).getByTestId('reply-composer');
  await zhouComposer.getByRole('button', { name: '强制接手' }).click();
  await expect
    .poll(async () => (await composerOf(page, target!.number)).editLock?.holder.name)
    .toBe('周敏');
  await expect(zhouComposer.getByText('李婷正在处理这张工单')).toHaveCount(0);
  await expect(zhouComposer.getByTestId('reply-body')).not.toHaveAttribute('readonly', '');

  // 李婷（推送刷新）：G7「周敏已强制接手这张工单」，正文只读、写的内容保留
  const liComposer = middle(page).getByTestId('reply-composer');
  await expect(liComposer.getByText('周敏已强制接手这张工单', { exact: true })).toBeVisible({
    timeout: 15_000,
  });
  await expect(liComposer.getByTestId('reply-body')).toHaveValue(draft);
  await expect(liComposer.getByTestId('reply-body')).toHaveAttribute('readonly', '');
  await expect(liComposer.getByTestId('reply-send')).toBeDisabled();
  await zhou.context().close();
});
