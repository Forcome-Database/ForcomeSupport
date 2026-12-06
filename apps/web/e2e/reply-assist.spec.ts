import {
  inboxQueueSchema,
  replyComposerSchema,
  type InboxQueue,
  type ReplyComposer,
} from '@forcome/contracts';
import { expect, test, type Page } from '@playwright/test';

/*
 * 回复辅助（合并期待办 12；PRD R-LG-03、R-ST-04、E-22、AC-AI-06、07、09；原型 P01–P03 的工具行、I13、K14、I32、K16、K24、P18）：
 * - 亚马逊工单「插入图片」「插入链接」置灰，悬停写原因，工具行末尾「站内信不支持」（AC-AI-06）；
 * - 邮件工单：插入非白名单链接报「链接不在白名单：bit.ly。…」、「插入」置灰；白名单内的插入成链接卡；K14 选素材库图片插成
 *   图片卡；卡可移除（AC-AI-07、E-22）。不发出（不改示例工单的状态）；
 * - 用中文写：停输后生成译文与回译（e2e 是 Fake 模型的默认应答「（模拟）」）；改了中文稿马上点「发送」先生成、展开回译、不发出，
 *   再点一次才检查并发出译文（AC-AI-09，协调者 2026-12-06 定）；
 * - I4 ②：回复检查说模型不可用（接口桩）时，开着的「用中文写」保持开着、中文稿不丢，译文没生成出来可重试；关掉后置灰、悬停写原因；
 *   之后的检查说可用了照常能开（协调者 2026-12-06 定）；
 * - K16：「添加域名」行内报错（只填域名、重复），加一个限定店铺的域名在底部保存（加完输入行清空、店铺回到「全部店铺」），P18「覆盖项」
 *   的白名单计数随之加一；
 * - P19 的保存栏（与待办 16 合入时定）：风险信号与渠道内容能力的修改合在一条栏里，计数相加、两个页签名旁都有圆点，一起保存；
 *   处理说明、动作分级不带保存栏。阈值在 300 与 400 之间来回改、加的域名最后删掉，可重复执行；
 * - K24：编辑模板保存时检查「by Friday」，渠道含亚马逊时「插入链接」置灰。
 * 别的用例按状态断言的示例工单（RESERVED）不碰；真的发出一封的挑队列里最后一张亚马逊工单，留前面的给 reply.spec。
 */

const RESERVED = new Set([
  'James Walker',
  'Oliver Grant',
  'Emily Chen',
  'FQD 品质部',
  'Mateo Rivas',
  'Lucía Herrera',
  'Tom Harris',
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

async function composerOf(page: Page, number: string): Promise<ReplyComposer> {
  const res = await page.request.get(`/api/inbox/tickets/${number}/reply`);
  expect(res.ok()).toBe(true);
  return replyComposerSchema.parse(await res.json());
}

/** 等示例来信回放完：收件箱「全部」隔 3 秒取两次一样 */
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

/**
 * 离开回复框并等编辑锁释放：输入、插入会给这张工单加锁，用例结束时浏览器上下文直接关掉，keepalive 的释放请求可能送不到，锁要等
 * 5 分钟空闲才释放，会影响后面用同一张示例工单的用例（reply-send-failure.spec 断言「只是显示，不加编辑锁」）
 */
async function leaveComposer(page: Page, number: string): Promise<void> {
  await page.goto('about:blank');
  await expect.poll(async () => (await composerOf(page, number)).editLock).toBeNull();
}

/** 打开收件箱里的一张工单，返回它的回复框 */
async function openComposer(page: Page, number: string) {
  await page.goto(`/inbox?segment=all&ticket=${number}`);
  const composer = page.getByTestId('inbox-middle').getByTestId('reply-composer');
  await expect(composer).toBeVisible();
  return composer;
}

test.describe('收件箱的回复框', () => {
  test.beforeEach(async ({ page }, testInfo) => {
    testInfo.setTimeout(testInfo.timeout + 90_000);
    await loginAs(page, '李婷');
    await waitForReplay(page);
  });

  test('亚马逊工单：插入图片与链接置灰，悬停写原因，工具行写「站内信不支持」（AC-AI-06）', async ({
    page,
  }) => {
    const target = (await queueOf(page, '?segment=all')).items.find(
      (item) => item.channel === 'amazon' && !RESERVED.has(item.customer.name),
    );
    test.skip(!target, '没有亚马逊工单');
    const composer = await openComposer(page, target!.number);
    const toolbar = composer.getByTestId('reply-toolbar');
    await expect(toolbar).toContainText('回复语言');
    await expect(toolbar).toContainText('站内信不支持');
    await expect(composer.getByTestId('reply-insert-image')).toBeDisabled();
    await expect(composer.getByTestId('reply-insert-link')).toBeDisabled();
    await composer.getByTestId('reply-insert-link').hover({ force: true });
    await expect(page.getByRole('tooltip')).toHaveText('亚马逊站内信不支持图片和链接');
  });

  test('邮件工单：非白名单链接报错不能插入，白名单链接与素材库图片插成卡、可移除（AC-AI-07、E-22、K14、I13）', async ({
    page,
  }) => {
    const all = await queueOf(page, '?segment=all');
    const target = all.items.find(
      (item) => item.channel !== 'amazon' && !RESERVED.has(item.customer.name),
    );
    test.skip(!target, '没有可用的邮件工单');
    const before = await composerOf(page, target!.number);
    test.skip(!before.open, '这张邮件工单已关闭');
    const composer = await openComposer(page, target!.number);
    await expect(composer.getByTestId('reply-toolbar')).not.toContainText('站内信不支持');

    // I13：非白名单链接
    await composer.getByTestId('reply-insert-link').click();
    const popover = page.getByRole('dialog', { name: '插入链接' });
    await expect(popover).toBeVisible();
    await popover.getByLabel('网址').fill('https://bit.ly/v2-filter');
    await expect(popover).toContainText('链接不在白名单：bit.ly。请从素材库选择或联系客服主管加白');
    await expect(popover.getByRole('button', { name: '插入' })).toBeDisabled();
    // 白名单内的链接（子路径、带显示文字）
    await popover.getByLabel('网址').fill('https://forcome.com/support/v2-filter');
    await popover.getByLabel('显示文字').fill('V2 filter care guide');
    await popover.getByRole('button', { name: '插入' }).click();
    const linkCard = composer.getByTestId('reply-link-card');
    await expect(linkCard).toContainText('V2 filter care guide');
    await expect(linkCard).toContainText('forcome.com/support/v2-filter');
    await expect(linkCard).toContainText('白名单');

    // K14：素材库图片（打开时预选推荐的第一张）
    await composer.getByTestId('reply-insert-image').click();
    const picker = page.getByTestId('asset-picker');
    await expect(picker).toContainText('插入图片');
    await expect(picker).toContainText('只能插入素材库图片；需要新图请联系知识库负责人上传。');
    await expect(picker.getByTestId('asset-tile').first()).toBeVisible();
    await picker.getByPlaceholder('搜索素材').fill('HEPA');
    await picker.getByTestId('asset-tile').filter({ hasText: 'IMG-V2-014' }).click();
    await expect(picker.getByTestId('asset-insert')).toHaveText('插入 IMG-V2-014');
    await picker.getByTestId('asset-insert').click();
    await expect(picker).toBeHidden();
    const imageCard = composer.getByTestId('reply-image-card');
    await expect(imageCard).toContainText('拆下并清洗 HEPA 滤芯');
    await expect(imageCard).toContainText('IMG-V2-014 · 图文版');
    await expect(imageCard).toContainText('素材库');
    // 卡的图从素材库的读接口取
    await expect
      .poll(() => imageCard.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBeGreaterThan(0);

    // 移除
    await linkCard.getByRole('button', { name: /移除/ }).click();
    await imageCard.getByRole('button', { name: /移除/ }).click();
    await expect(composer.getByTestId('reply-inserts')).toHaveCount(0);
    await leaveComposer(page, target!.number);
  });

  test('用中文写：停输后生成译文与回译；改了中文稿马上点「发送」先生成、展开回译、不发出，再点一次才发出译文（AC-AI-09）', async ({
    page,
  }) => {
    const queue = await queueOf(page);
    const candidates = queue.items.filter(
      (item) => item.channel === 'amazon' && !RESERVED.has(item.customer.name),
    );
    // 留前面的给 reply.spec（它挑第一张后面还有下一张的）
    const target = candidates.length > 1 ? candidates[candidates.length - 1] : undefined;
    test.skip(!target, '需处理里的亚马逊工单不够');
    const composer = await openComposer(page, target!.number);
    const language = await composer.getByTestId('reply-language').textContent();
    const languageName = language?.includes('Español') ? '西班牙语' : '英语';

    await composer.getByTestId('reply-chinese-toggle').click();
    await expect(composer.getByTestId('reply-toolbar')).toContainText(
      `用中文写，自动译成${languageName}`,
    );
    const chinese = composer.getByTestId('reply-chinese-body');
    const draft = '您好，补发的包裹已经寄出，我们会继续跟进物流。';
    await chinese.fill(draft);
    await expect(composer).toContainText(`${draft.length} / 1000`);
    await expect(composer).toContainText(`${languageName}译文 · 将发送`);
    // 停输约 1.5 秒后生成（Fake 模型的默认应答）
    const translation = composer.getByTestId('reply-translation');
    await expect(translation).toHaveText('（模拟）', { timeout: 15_000 });
    await expect(composer.getByTestId('reply-translation-at')).toHaveText(
      /^\d{2}:\d{2} 生成 · 依据中文稿$/,
    );
    await composer.getByTestId('reply-back-toggle').click();
    await expect(composer.getByTestId('reply-back-translation')).toContainText('（模拟）');
    await composer.getByTestId('reply-back-toggle').click();
    await expect(composer.getByTestId('reply-back-translation')).toHaveCount(0);

    // 改了中文稿马上点「发送」：译文过期，先生成并展开回译，不发出
    await chinese.fill('您好，补发的包裹已经寄出，我们会继续跟进物流，有消息第一时间告诉您。');
    await composer.getByTestId('reply-send').click();
    await expect(composer.getByTestId('reply-back-translation')).toBeVisible();
    await expect(composer.getByTestId('reply-translation-at')).toBeVisible({ timeout: 15_000 });
    expect((await composerOf(page, target!.number)).lastOutbound).toBeNull();

    // 再点一次：检查并发出译文
    await composer.getByTestId('reply-send').click();
    await expect(page.getByText('回复已提交', { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect
      .poll(async () => (await composerOf(page, target!.number)).lastOutbound !== null)
      .toBe(true);
  });

  test('I4 ② 模型不可用：开着的「用中文写」保持开着、中文稿不丢、译文没生成出来可重试；关掉后置灰、悬停写原因；检查说可用了照常能开', async ({
    page,
  }) => {
    const target = (await queueOf(page, '?segment=all')).items.find(
      (item) => item.channel === 'amazon' && !RESERVED.has(item.customer.name),
    );
    test.skip(!target, '没有亚马逊工单');
    test.skip(!(await composerOf(page, target!.number)).open, '这张亚马逊工单已关闭');
    // 「模型不可用」是第 10 张回复检查的同一个信号（modelAvailable）：接口桩先返回不可用，恢复后返回可用、标一句可疑（要勾选，不会直接发出）
    let modelAvailable = false;
    await page.route('**/api/ai/tickets/*/reply-check', (route) =>
      route.fulfill({
        json: {
          items: [
            {
              item: 'facts',
              status: modelAvailable ? 'suspicious' : 'unavailable',
              findings: modelAvailable
                ? [{ excerpt: 'checking with UPS', reason: '来信与订单里没有 UPS 的记录' }]
                : [],
            },
            { item: 'policy', status: modelAvailable ? 'passed' : 'unavailable', findings: [] },
            { item: 'channel', status: 'passed', findings: [] },
            { item: 'language', status: 'passed', findings: [] },
            { item: 'internal', status: 'passed', findings: [] },
          ],
          modelAvailable,
          token: 'e2e-stub',
          expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
        },
      }),
    );
    const composer = await openComposer(page, target!.number);
    const toggle = composer.getByTestId('reply-chinese-toggle');
    const chinese = composer.getByTestId('reply-chinese-body');
    const translation = composer.getByTestId('reply-translation');
    await toggle.click();
    const draft = '您好，物流从 9 月 5 日起没有更新，我正在和 UPS 核实。';
    await chinese.fill(draft);
    await expect(translation).toHaveText('（模拟）', { timeout: 15_000 });

    // 检查说模型不可用：开着的保持开着、可以关，中文稿还在
    await composer.getByTestId('reply-send').click();
    await expect(composer.getByTestId('reply-check-unavailable')).toBeVisible();
    await expect(toggle).toBeChecked();
    await expect(toggle).toBeEnabled();
    await expect(chinese).toHaveValue(draft);
    // 生成译文走 I32 的失败与重试
    await page.route('**/api/ai/tickets/*/reply-translation', (route) =>
      route.fulfill({
        status: 503,
        json: { error: 'translation_unavailable', message: 'AI 暂时没有生成出来' },
      }),
    );
    await chinese.fill(`${draft}有消息第一时间告诉您。`);
    await expect(composer.getByTestId('reply-translation-failed')).toBeVisible({
      timeout: 15_000,
    });
    await page.unroute('**/api/ai/tickets/*/reply-translation');
    await composer
      .getByTestId('reply-translation-failed')
      .getByRole('button', { name: '重试' })
      .click();
    await expect(translation).toHaveText('（模拟）', { timeout: 15_000 });

    // 关掉后不能再打开：置灰，悬停写原因
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    await expect(toggle).toBeDisabled();
    await toggle.hover({ force: true });
    await expect(page.getByRole('tooltip')).toHaveText(
      '模型服务暂不可用，不能自动翻译；请直接用客户语言写，恢复后可切回中文写',
    );

    // 恢复：下一次检查说模型可用了，开关照常能开，中文稿没丢
    modelAvailable = true;
    await composer.getByTestId('reply-body').fill("Hi, I'm checking with UPS now.");
    await composer.getByTestId('reply-send').click();
    await expect(composer.getByTestId('reply-check-suspicious')).toBeVisible();
    await expect(toggle).toBeEnabled();
    await toggle.click();
    await expect(toggle).toBeChecked();
    await expect(chinese).toHaveValue(`${draft}有消息第一时间告诉您。`);
    await leaveComposer(page, target!.number);
  });
});

test.describe('设置', () => {
  test('K16 渠道内容能力：添加域名行内报错，限定店铺的域名在底部保存，P18 覆盖项随之加一（R-CC、R-ST-04）', async ({
    page,
    browser,
    baseURL,
  }) => {
    await loginAs(page, '周敏');
    await page.goto('/settings/rules?tab=channel_content');
    await expect(page.getByRole('tab', { selected: true })).toHaveText('渠道内容能力');
    const tab = page.getByTestId('channel-content');
    await expect(tab).toContainText('按渠道限制草稿里能放的图片与链接');
    await expect(tab).toContainText('插入按钮可用；非白名单链接报错');
    await expect(tab).toContainText('按纯文字生成，插入按钮置灰并说明原因');
    const domains = tab.getByTestId('whitelist-domain');
    const savedCount = await domains.count();
    expect(savedCount).toBeGreaterThan(0);
    await expect(tab).toContainText(`${savedCount} 个域名 · 邮件草稿只能放这些域名的链接`);

    await tab.getByTestId('whitelist-open-add').click();
    const input = tab.getByTestId('whitelist-domain-input');
    await input.fill('forcome.com/support');
    await input.press('Enter');
    await expect(tab).toContainText('请只填域名，例如 forcome.com');
    await input.fill('ups.com');
    await tab.getByTestId('whitelist-add').click();
    await expect(tab).toContainText('ups.com 已在白名单里');

    await input.fill('manuals.example.com');
    await tab.getByTestId('whitelist-store').click();
    await page.getByRole('option', { name: 'forcome.com' }).click();
    await tab.getByTestId('whitelist-add').click();
    const added = domains.filter({ hasText: 'manuals.example.com' });
    await expect(added).toContainText('forcome.com');
    await expect(added).toHaveAttribute('data-pending', 'true');
    // 加完输入行留着继续加：输入框清空，「适用店铺」回到默认的「全部店铺」（免得下一条误加到上一个店铺）
    await expect(input).toHaveValue('');
    await expect(tab.getByTestId('whitelist-store')).toHaveText('全部店铺');
    const bar = page.getByTestId('save-bar');
    await expect(bar).toContainText('有 1 项未保存修改');
    await expect(bar).toContainText('链接白名单 · 添加 manuals.example.com（forcome.com）');
    await bar.getByRole('button', { name: '保存' }).click();
    await expect(page.getByText('设置已保存', { exact: true })).toBeVisible();
    await page.reload();
    await expect(
      page.getByTestId('whitelist-domain').filter({ hasText: 'manuals.example.com' }),
    ).not.toHaveAttribute('data-pending');

    // P18（管理员）：forcome.com 的「覆盖项」白名单计数含刚加的域名，点进 P19 渠道内容能力
    const context = await browser.newContext({ baseURL });
    const admin = await context.newPage();
    await loginAs(admin, '刘洋');
    await admin.goto('/settings/channels');
    const row = admin
      .getByTestId('store-row')
      .filter({ has: admin.getByText('forcome.com', { exact: true }) });
    await expect(row.getByTestId('store-overrides')).toContainText(/白名单 \d+/);
    await context.close();

    // 删掉刚加的域名，恢复示例数据
    await page
      .getByTestId('whitelist-domain')
      .filter({ hasText: 'manuals.example.com' })
      .getByRole('button', { name: '删除 manuals.example.com' })
      .click();
    await page.getByTestId('save-bar').getByRole('button', { name: '保存' }).click();
    await expect(page.getByTestId('whitelist-domain')).toHaveCount(savedCount);
  });

  test('P19 风险信号与渠道内容能力的修改合在一条保存栏，一起保存；处理说明不带保存栏（K6）', async ({
    page,
  }) => {
    await loginAs(page, '周敏');
    await page.goto('/settings/rules?tab=risk_signals');
    const threshold = page.getByLabel('高价值阈值（美元）');
    await expect(threshold).toBeVisible();
    const from = await threshold.inputValue();
    const to = from === '300' ? '400' : '300';
    await threshold.fill(to);
    await threshold.press('Enter');
    await page.getByRole('alertdialog').getByRole('button', { name: '确定' }).click();

    await page.getByRole('tab', { name: /渠道内容能力/ }).click();
    const tab = page.getByTestId('channel-content');
    await tab.getByTestId('whitelist-open-add').click();
    await tab.getByTestId('whitelist-domain-input').fill('help.example.com');
    await tab.getByTestId('whitelist-add').click();

    const bar = page.getByTestId('save-bar');
    await expect(bar).toContainText('有 2 项未保存修改');
    await expect(bar).toContainText(
      `高价值阈值：$${from} → $${to}；链接白名单 · 添加 help.example.com；离开页面前会提示`,
    );
    for (const name of [/风险信号/, /渠道内容能力/]) {
      await expect(
        page.getByRole('tab', { name }).getByRole('img', { name: '有未保存修改' }),
      ).toBeVisible();
    }
    // 处理说明另行发布：不带保存栏，切回来修改还在
    await page.getByRole('tab', { name: '处理说明' }).click();
    await expect(bar).toHaveCount(0);
    await page.getByRole('tab', { name: /渠道内容能力/ }).click();
    await expect(bar).toContainText('有 2 项未保存修改');

    await bar.getByRole('button', { name: '保存' }).click();
    await expect(page.getByText('设置已保存', { exact: true })).toBeVisible();
    await expect(bar).toContainText('没有未保存的修改');
    await page.reload();
    await expect(
      page.getByTestId('whitelist-domain').filter({ hasText: 'help.example.com' }),
    ).not.toHaveAttribute('data-pending');
    await page.getByRole('tab', { name: /风险信号/ }).click();
    await expect(threshold).toHaveValue(to);

    // 删掉刚加的域名，恢复示例数据
    await page.getByRole('tab', { name: /渠道内容能力/ }).click();
    await page.getByRole('button', { name: '删除 help.example.com' }).click();
    await bar.getByRole('button', { name: '保存' }).click();
    await expect(
      page.getByTestId('whitelist-domain').filter({ hasText: 'help.example.com' }),
    ).toHaveCount(0);
  });

  test('K24 模板：编辑抽屉保存时检查「by Friday」，渠道含亚马逊时插入链接置灰；有未保存的输入关闭先确认（R-SL-05、G8）', async ({
    page,
  }) => {
    await loginAs(page, '周敏');
    await page.goto('/settings/templates');
    await expect(page.getByRole('heading', { name: '模板', exact: true })).toBeVisible();
    const rows = page.getByTestId('template-row');
    await expect(rows.first()).toBeVisible();
    await expect(
      page.getByText('签名在「渠道与店铺」的店铺抽屉里维护，不在这里。', { exact: false }),
    ).toBeVisible();

    await rows.filter({ hasText: '进展回复 · 英语' }).getByRole('button', { name: '编辑' }).click();
    const drawer = page.getByTestId('template-drawer');
    await expect(drawer).toContainText('编辑模板 · 进展回复 · 英语');
    await expect(drawer).toContainText('渠道含亚马逊时按纯文字保存，插入链接置灰。');
    await expect(drawer.getByRole('button', { name: '插入链接' })).toBeDisabled();
    const body = drawer.getByLabel('正文');
    await body.fill('Hi {客户名}, we are checking order {订单号} and will update you by Friday.');
    await drawer.getByRole('button', { name: '保存' }).click();
    await expect(drawer).toContainText('进展回复不得含具体时刻：「by Friday」');

    // 有未保存的输入：关闭先确认，放弃
    await drawer.getByRole('button', { name: '取消' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: '放弃修改' }).click();
    await expect(drawer).toHaveCount(0);
  });
});
