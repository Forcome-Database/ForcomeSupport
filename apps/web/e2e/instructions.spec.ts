import {
  inboxQueueSchema,
  inboxTicketSchema,
  instructionDetailSchema,
  instructionSuggestionsResponseSchema,
  intentLabels,
  storeOptionsSchema,
  type InboxQueueItem,
  type Intent,
} from '@forcome/contracts';
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import path from 'node:path';

/*
 * P19「处理说明」页签（合并期待办 43；原型 StatesAdmin K21、补充小样 ③；PRD P19、R-KB-05、R-ST-04）。
 * 全走真实流程，数据都是此刻造的：客服主管周敏把「未收到与异常」的处理说明从代码初稿改起，存草稿、发布（发布门在 e2e 里是 Fake，
 * 默认通过）、再改再发、回滚到 v1（以新版本发布）、再发布，按原型 K21 的文字填满五段；给 Forcome Direct 写「何时给哪种方案」的
 * 本店铺口径并发布，P18「覆盖项」出「处理说明 1」、点进来就是这家店铺；「从工单添加」用一张真实工单的来信加反例。
 * ✦ 本周修改建议：先把一封判成「未收到与异常」、一封判成别的意图的示例来信改走（坐席改意图的真实接口；示例来信里判成「未收到
 * 与异常」的只有一封），经开发接口按此刻排本周的起草任务，worker 用 Fake 模型起草（依据的工单号是改过的那张，由代码核对），建议
 * 生成后把意图改回来，不影响后面的用例；选了店铺时这张卡只读（建议改的是全局），切回「全部店铺」后「未收到与异常」的那条采纳写进
 * 草稿，另一个意图的那条忽略。
 * 设 E2E_SHOTS=1 时把 1440 × 900 截图存到 .scratch/phase2-launch/shots/43-*.png（与原型 K21 逐块核对，见待办 43 Comments）。
 */

test.describe.configure({ mode: 'serial' });

const INTENT: Intent = 'not_received';
const LABEL = intentLabels[INTENT];
const STORE = 'Forcome Direct';
const PATH = '/api/settings/rules/instructions';

/** 原型 K21 的五段（design/spec/data.py INTENT_GUIDE） */
const TEXT = {
  steps:
    '先按订单号查平台订单与物流轨迹；轨迹停滞满 5 天或超过预计送达视为异常；签收但客户说没收到时先要投递证明。',
  schemes:
    '客户写明截止日期且查件来不及时先补发（报备快递费用）；否则先查件并承诺 2 个工作日内答复；高价值订单可提部分补偿。',
  versions:
    'A 先补发 · B 先查件再定 · C 部分补偿或部分退款；只有一种合理方案时只给 1 版并说明原因。',
  tone: '先致歉再给方案；不写具体送达时刻；亚马逊渠道不留站外联系方式。',
  storeSchemes: 'MX 站补发电池前先确认清关限制',
} as const;

async function loginAs(page: Page, name: string): Promise<void> {
  await page.goto('/dev-login');
  await page.getByRole('button', { name: new RegExp(name) }).click();
  await expect(page.getByRole('banner').getByText(name, { exact: true })).toBeVisible();
}

async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  if (process.env.E2E_SHOTS !== '1') return;
  const dir = path.resolve(testInfo.project.testDir, '../../../.scratch/phase2-launch/shots');
  await page.screenshot({ path: path.join(dir, `43-${name}.png`) });
}

/** 等 CSS 过渡放完再截图（弹窗与浮层滑入） */
async function settle(locator: Locator): Promise<void> {
  await locator.evaluate((el) =>
    Promise.all(
      el
        .getAnimations({ subtree: true })
        .filter((a) => a instanceof CSSTransition)
        .map((a) => a.finished.catch(() => undefined)),
    ),
  );
}

const body = (page: Page) => page.getByTestId('instruction-body');
const section = (page: Page, key: string) => page.getByTestId(`instruction-section-${key}`);
const toast = (page: Page, title: string) =>
  page.locator('[data-sonner-toast]').filter({ hasText: title });

async function openTab(page: Page, search = `intent=${INTENT}`): Promise<void> {
  await page.goto(`/settings/rules?tab=instructions&${search}`);
  await expect(body(page)).toBeVisible();
}

/** 段落旁 ✎ → 改 → 存入草稿，等「已存入草稿 vN」 */
async function editSection(page: Page, key: string, label: string, text: string, draftNo: number) {
  const card = section(page, key);
  await card.getByRole('button', { name: `编辑「${label}」` }).click();
  await card.getByRole('textbox').fill(text);
  await card.getByRole('button', { name: '存入草稿' }).click();
  await expect(toast(page, `已存入草稿 v${draftNo}`)).toBeVisible();
  await expect(card.getByRole('textbox')).toHaveCount(0);
}

/** 「发布 vN」→ 二次确认 →「已发布 vN」 */
async function publish(page: Page, no: number, testInfo?: TestInfo, name?: string) {
  await body(page)
    .getByRole('button', { name: `发布 v${no}` })
    .click();
  const dialog = page.getByTestId('instruction-publish-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('全部通过')).toBeVisible();
  if (testInfo && name) {
    await settle(dialog);
    await shot(page, testInfo, name);
  }
  await dialog.getByRole('button', { name: `发布 v${no}` }).click();
  await expect(toast(page, `已发布 v${no}`)).toBeVisible();
  await expect(dialog).toHaveCount(0);
}

async function queueItems(page: Page): Promise<InboxQueueItem[]> {
  const res = await page.request.get('/api/inbox/queue?segment=all');
  expect(res.ok()).toBe(true);
  return inboxQueueSchema.parse(await res.json()).items;
}

async function changeIntent(page: Page, number: string, intent: Intent): Promise<void> {
  const res = await page.request.get(`/api/inbox/tickets/${number}`);
  expect(res.ok()).toBe(true);
  const ticket = inboxTicketSchema.parse(await res.json());
  const changed = await page.request.post(`/api/inbox/tickets/${number}/intent`, {
    data: { messageId: ticket.analysis!.messageId, intent },
  });
  expect(changed.status(), await changed.text()).toBe(200);
}

/** 改走的两张工单（建议生成后改回来）：判成的意图与改成的意图 */
const corrected: { number: string; from: Intent; to: Intent }[] = [];

/** 等 worker 用 Fake 模型把这两批建议写下，再把意图改回模型判的（不影响后面的用例）；只做一次 */
let suggestionsReady = false;
async function waitSuggestions(page: Page): Promise<void> {
  if (suggestionsReady) return;
  for (const { from } of corrected) {
    await expect
      .poll(
        async () => {
          const res = await page.request.get(`${PATH}/${from}/suggestions`);
          return (
            instructionSuggestionsResponseSchema.parse(await res.json()).suggestions?.items
              .length ?? 0
          );
        },
        { timeout: 90_000, intervals: [2_000] },
      )
      .toBe(1);
  }
  for (const { number, from } of corrected) await changeIntent(page, number, from);
  suggestionsReady = true;
}

async function storeIdOf(page: Page, name: string): Promise<string> {
  const stores = storeOptionsSchema.parse(
    await (await page.request.get('/api/channel/store-options')).json(),
  );
  return stores.stores.find((s) => s.name === name)!.id;
}

test('本周修改建议的材料：一封判成「未收到与异常」、一封判成别的意图的来信被改走，按此刻排本周的起草', async ({
  page,
}) => {
  test.setTimeout(150_000);
  await loginAs(page, '周敏');
  let mine: InboxQueueItem | undefined;
  let other: InboxQueueItem | undefined;
  // 示例来信由 worker 回放、分诊（整套跑时前面的用例已等过）
  await expect(async () => {
    const items = await queueItems(page);
    mine = items.find((item) => item.intent === INTENT);
    other = items.find((item) => item.intent !== null && item.intent !== INTENT);
    expect(mine, '还没有判成「未收到与异常」的来信').toBeDefined();
    expect(other, '还没有判成别的意图的来信').toBeDefined();
  }).toPass({ timeout: 120_000 });
  const otherFrom = other!.intent!;
  for (const [item, from, to] of [
    [mine!, INTENT, 'arrival_issue'],
    [other!, otherFrom, otherFrom === 'order_status' ? 'not_received' : 'order_status'],
  ] as const) {
    await changeIntent(page, item.number, to);
    corrected.push({ number: item.number, from, to });
  }
  const res = await page.request.post('/api/dev/instruction-suggestions');
  expect(res.status(), await res.text()).toBe(202);
  const { intents } = (await res.json()) as { intents: Intent[] };
  expect(intents).toEqual(expect.arrayContaining([INTENT, otherFrom]));
});

test('意图列表与初稿：通知落点直达所选意图；没有草稿时「发布」置灰并写原因', async ({
  page,
}, testInfo) => {
  await loginAs(page, '周敏');
  // 定向抽检、回归连续 2 晚没过的通知落点（第 59 张）
  await openTab(page, 'intent=order_status');
  await expect(page.getByTestId('instruction-intent')).toHaveCount(12);
  await expect(
    page.locator('[data-testid="instruction-intent"][aria-current="true"]'),
  ).toContainText('订单查询');
  await expect(body(page).getByRole('heading', { name: '订单查询' })).toBeVisible();

  await page.getByTestId('instruction-intent').filter({ hasText: LABEL }).click();
  await expect(page).toHaveURL(/intent=not_received/);
  await expect(body(page).getByRole('heading', { name: LABEL })).toBeVisible();
  await expect(page.getByTestId('instruction-published')).toHaveText('未发布 · 代码初稿');
  await expect(section(page, 'applicability')).toContainText('适用：');
  // 结构化部分（只读 · 代码执行）
  await expect(page.getByText('只读 · 代码执行')).toBeVisible();
  const publishButton = body(page).getByRole('button', { name: '发布 v1' });
  await expect(publishButton).toBeDisabled();
  await publishButton.locator('..').hover();
  await expect(page.getByRole('tooltip')).toHaveText('没有未发布的草稿，改任一段后才能发布');
  await shot(page, testInfo, 'initial');
});

test('改段落存草稿、二次确认后发布；版本只增，发布、再发布', async ({ page }, testInfo) => {
  await loginAs(page, '周敏');
  await openTab(page);

  // 打开编辑框（截图），存进草稿 v1
  const steps = section(page, 'steps');
  await steps.getByRole('button', { name: '编辑「处理步骤」' }).click();
  await steps.getByRole('textbox').fill(TEXT.steps);
  await expect(steps.getByText(`${TEXT.steps.length} / 2000`)).toBeVisible();
  await shot(page, testInfo, 'editing');
  await steps.getByRole('button', { name: '存入草稿' }).click();
  await expect(toast(page, '已存入草稿 v1')).toBeVisible();
  await expect(page.getByTestId('instruction-draft')).toHaveText('草稿 v1（未发布）');
  await expect(
    body(page).getByText('正在编辑草稿 v1 · 每段可按店铺覆盖，覆盖的段落标「店铺覆盖」'),
  ).toBeVisible();
  await expect(page.getByTestId('instruction-intent').filter({ hasText: LABEL })).toContainText(
    '草稿 v1 未发布',
  );

  await publish(page, 1, testInfo, 'publish-confirm');
  await expect(page.getByTestId('instruction-published')).toHaveText(
    /^发布版本 v1 · \d{2}-\d{2} 周敏$/,
  );
  await expect(page.getByTestId('instruction-draft')).toHaveCount(0);
  await expect(page.getByTestId('instruction-intent').filter({ hasText: LABEL })).toContainText(
    '发布 v1',
  );

  // 再改三段 → 草稿 v2 → 发布 v2；再改一段留草稿 v3
  await editSection(page, 'schemes', '何时给哪种方案', TEXT.schemes, 2);
  await editSection(page, 'versions', '3 版草稿如何区分', TEXT.versions, 2);
  await publish(page, 2);
  await editSection(page, 'tone', '语气与禁忌', TEXT.tone, 3);
  await expect(page.getByTestId('instruction-intent').filter({ hasText: LABEL })).toContainText(
    '发布 v2',
  );
  await expect(page.getByTestId('instruction-intent').filter({ hasText: LABEL })).toContainText(
    '草稿 v3 未发布',
  );
});

test('历史版本与对比、回滚到 v1（以新版本发布，草稿顺延），再发布草稿', async ({
  page,
}, testInfo) => {
  await loginAs(page, '周敏');
  await openTab(page);
  await body(page).getByRole('button', { name: '历史版本与对比' }).click();
  const history = page.getByTestId('instruction-history');
  await expect(history.getByTestId('instruction-version')).toHaveCount(3);
  await history.getByTestId('instruction-version').filter({ hasText: /^v1/ }).click();
  await expect(history.getByText('v1 与发布版本 v2 对比')).toBeVisible();
  await expect(history.getByText(TEXT.schemes)).toBeVisible();
  await settle(history);
  await shot(page, testInfo, 'history');

  await history.getByRole('button', { name: '回滚到这一版' }).click();
  const dialog = page.getByTestId('instruction-publish-dialog');
  await expect(dialog.getByText(`把「${LABEL}」处理说明回滚到 v1？`)).toBeVisible();
  await expect(
    dialog.getByText(
      '用 v1 的内容发布新版本 v3，当前发布的 v2 被取代；旧版本都保留，记入审计日志。',
    ),
  ).toBeVisible();
  await expect(dialog.getByText('全部通过')).toBeVisible();
  await settle(dialog);
  await shot(page, testInfo, 'rollback-confirm');
  await dialog.getByRole('button', { name: '回滚到 v1' }).click();
  await expect(toast(page, '已回滚到 v1')).toBeVisible();
  await expect(page.getByTestId('instruction-published')).toHaveText(/^发布版本 v3 · /);
  // 草稿顺延成 v4，内容不变
  await expect(page.getByTestId('instruction-draft')).toHaveText('草稿 v4（未发布）');
  await expect(section(page, 'tone')).toContainText(TEXT.tone);

  await body(page).getByRole('button', { name: '历史版本与对比' }).click();
  await expect(history.getByTestId('instruction-version').first()).toContainText('v4');
  await expect(history.getByTestId('instruction-version').filter({ hasText: /^v3/ })).toContainText(
    '回滚自 v1',
  );
  await history.getByRole('button', { name: '关闭' }).click();

  await publish(page, 4);
  await expect(page.getByTestId('instruction-published')).toHaveText(/^发布版本 v4 · /);
});

test('按店铺覆盖：Forcome Direct 写「何时给哪种方案」的本店铺口径并发布；P18 覆盖项点进来就是这家店铺', async ({
  page,
}, testInfo) => {
  await loginAs(page, '周敏');
  await openTab(page);
  await body(page).getByRole('combobox', { name: '店铺' }).click();
  await page.getByRole('option', { name: STORE }).click();
  await expect(page).toHaveURL(/store=/);
  await expect(page.getByTestId('instruction-published')).toHaveText('本店铺未覆盖');
  // 适用与不适用、正反例只能全局
  await expect(
    section(page, 'applicability').getByRole('button', { name: '编辑「适用与不适用」' }),
  ).toBeDisabled();
  await expect(
    page.getByTestId('instruction-examples').getByRole('button', { name: '从工单添加' }),
  ).toBeDisabled();

  const schemes = section(page, 'schemes');
  await schemes.getByRole('button', { name: '编辑「何时给哪种方案」' }).click();
  await expect(schemes.getByText('全局正文（参照）')).toBeVisible();
  await expect(schemes.getByRole('textbox')).toHaveValue('');
  await schemes.getByRole('textbox').fill(TEXT.storeSchemes);
  await shot(page, testInfo, 'store-editing');
  await schemes.getByRole('button', { name: '存入草稿' }).click();
  await expect(toast(page, '已存入草稿 v1')).toBeVisible();
  await expect(schemes.getByText(`${STORE} 覆盖`)).toBeVisible();
  await expect(schemes.getByText(TEXT.storeSchemes)).toBeVisible();
  await publish(page, 1);
  await expect(page.getByTestId('instruction-published')).toHaveText(
    /^发布版本 v1 · \d{2}-\d{2} 周敏$/,
  );

  // 全局的不受影响（左栏写全局的版本）
  await expect(page.getByTestId('instruction-intent').filter({ hasText: LABEL })).toContainText(
    '发布 v4',
  );
  const storeId = await storeIdOf(page, STORE);
  const detail = instructionDetailSchema.parse(
    await (await page.request.get(`${PATH}/${INTENT}?storeId=${storeId}`)).json(),
  );
  expect(detail.overrides?.schemes).toBe(TEXT.storeSchemes);

  // P18 店铺表（管理员）：「处理说明 1」链到 P19 处理说明页签并选中这家店铺
  await loginAs(page, '刘洋');
  await page.goto('/settings/channels');
  const row = page.getByRole('row').filter({ hasText: STORE }).first();
  const link = row.getByRole('link', { name: '处理说明 1' });
  await expect(link).toBeVisible();
  const href = await link.getAttribute('href');
  expect(href).toContain('tab=instructions');
  expect(href).toContain(`store=${storeId}`);

  await loginAs(page, '周敏');
  await page.goto(href!);
  await expect(body(page).getByRole('combobox', { name: '店铺' })).toHaveText(STORE);
  // 链接只带店铺：落在第一个意图，换意图时店铺不变
  await page.getByTestId('instruction-intent').filter({ hasText: LABEL }).click();
  await expect(page).toHaveURL(
    new RegExp(`intent=${INTENT}.*store=${storeId}|store=${storeId}.*intent=${INTENT}`),
  );
  await expect(body(page).getByRole('combobox', { name: '店铺' })).toHaveText(STORE);
  await expect(section(page, 'schemes').getByText(TEXT.storeSchemes)).toBeVisible();
});

test('✦ 本周修改建议只改全局：选了店铺时卡只读，不出采纳与忽略，「全部店铺」切回全局处理', async ({
  page,
}, testInfo) => {
  test.setTimeout(150_000);
  await loginAs(page, '周敏');
  await waitSuggestions(page);
  const storeId = await storeIdOf(page, STORE);
  await openTab(page, `intent=${INTENT}&store=${storeId}`);
  await expect(body(page).getByRole('combobox', { name: '店铺' })).toHaveText(STORE);
  await expect(section(page, 'schemes').getByText(TEXT.storeSchemes)).toBeVisible();
  const card = page.getByTestId('instruction-suggestions');
  await expect(card).toContainText('建议改的是全局处理说明，切到「全部店铺」处理');
  await expect(card.getByText('采纳写进草稿', { exact: false })).toHaveCount(0);
  const item = card.getByTestId('instruction-suggestion');
  await expect(item).toHaveCount(1);
  await expect(item.getByText('改「适用与不适用」')).toBeVisible();
  await expect(item.getByRole('button')).toHaveCount(0);
  await shot(page, testInfo, 'store-override');

  // 「全部店铺」切回全局：卡头写采纳进哪一版，可采纳与忽略
  await card.getByRole('button', { name: '全部店铺' }).click();
  await expect(page).not.toHaveURL(/store=/);
  await expect(body(page).getByRole('combobox', { name: '店铺' })).toHaveText('全部店铺');
  await expect(card.getByText('采纳写进草稿 v5，发布后生效')).toBeVisible();
  await expect(item.getByRole('button', { name: '采纳' })).toBeVisible();
  await expect(item.getByRole('button', { name: '忽略' })).toBeVisible();
});

test('✦ 本周修改建议：逐条写改哪一段、改成什么、依据哪几张工单；采纳写进草稿、忽略记下', async ({
  page,
}, testInfo) => {
  test.setTimeout(150_000);
  await loginAs(page, '周敏');
  await waitSuggestions(page);
  const [mine, other] = corrected as [(typeof corrected)[0], (typeof corrected)[0]];

  // 本意图的一条：改「适用与不适用」，依据改过的那张工单；采纳写进全局草稿 v5
  await openTab(page);
  const card = page.getByTestId('instruction-suggestions');
  await expect(card.getByText('采纳写进草稿 v5，发布后生效')).toBeVisible();
  await expect(
    card.getByText(/^\d{2}-\d{2} \d{2}:\d{2} 生成 · 依据 上周 1 次意图纠正$/),
  ).toBeVisible();
  const item = card.getByTestId('instruction-suggestion');
  await expect(item).toHaveCount(1);
  await expect(item.getByText('改「适用与不适用」')).toBeVisible();
  await expect(item.getByText('意图纠正 1 次')).toBeVisible();
  await expect(item.getByText(`归「${intentLabels[mine.to]}」`)).toBeVisible();
  await expect(item.getByRole('link', { name: mine.number })).toBeVisible();
  await shot(page, testInfo, 'suggestions');
  const change = (await item.locator('p').textContent())!;
  await item.getByRole('button', { name: '采纳' }).click();
  await expect(toast(page, '已采纳，写进草稿 v5')).toBeVisible();
  await expect(item.getByText('已采纳，写进草稿 · 周敏')).toBeVisible();
  await expect(page.getByTestId('instruction-draft')).toHaveText('草稿 v5（未发布）');
  await expect(section(page, 'applicability')).toContainText(change);

  // 另一个意图的一条：忽略（记审计，草稿不变）
  await page
    .getByTestId('instruction-intent')
    .filter({ hasText: intentLabels[other.from] })
    .click();
  const otherItem = card.getByTestId('instruction-suggestion');
  await expect(card.getByText('采纳写进草稿 v1，发布后生效')).toBeVisible();
  await expect(otherItem.getByRole('link', { name: other.number })).toBeVisible();
  await otherItem.getByRole('button', { name: '忽略' }).click();
  await expect(toast(page, '已忽略这条建议')).toBeVisible();
  await expect(otherItem.getByText('已忽略 · 周敏')).toBeVisible();
  await expect(page.getByTestId('instruction-draft')).toHaveCount(0);
  await shot(page, testInfo, 'suggestion-ignored');
});

test('正反例「从工单添加」：读一张真实工单的来信，加成反例进草稿', async ({ page }, testInfo) => {
  await loginAs(page, '周敏');
  // 判成别的意图的来信：邮件、Shopify 的正文就是客户写的，优先挑；没有再挑亚马逊的
  const candidates = (await queueItems(page)).filter(
    (item) => item.intent !== null && item.intent !== INTENT,
  );
  const other = (['email', 'shopify', 'amazon'] as const)
    .map((channel) => candidates.find((item) => item.channel === channel))
    .find((item) => item !== undefined);
  expect(other, '没有判成别的意图的来信').toBeTruthy();
  await openTab(page);
  const examples = page.getByTestId('instruction-examples');
  await expect(examples.getByTestId('instruction-example')).toHaveCount(3);
  await examples.getByRole('button', { name: '从工单添加' }).click();
  const dialog = page.getByTestId('instruction-add-example');
  await dialog.getByLabel('工单号').fill(other!.number);
  await dialog.getByRole('button', { name: '读取来信' }).click();
  await expect(dialog.getByLabel('来信原文')).not.toHaveValue('');
  await expect(dialog.getByRole('radio', { name: '反例' })).toHaveAttribute('aria-checked', 'true');
  await expect(dialog.getByRole('combobox', { name: '判到的意图' })).toHaveText(
    intentLabels[other!.intent!],
  );
  await settle(dialog);
  await shot(page, testInfo, 'add-example');
  await dialog.getByRole('button', { name: '加入草稿' }).click();
  const saved = toast(page, '已存入草稿 v5');
  await expect(saved).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await expect(examples.getByTestId('instruction-example')).toHaveCount(4);
  await expect(examples.getByText(`→ ${intentLabels[other!.intent!]}`)).toBeVisible();
  // 正反例各满 2 条：入口置灰
  await expect(examples.getByRole('button', { name: '从工单添加' })).toBeDisabled();
  // 主画面的截图不带浮层
  await saved.getByRole('button', { name: '关闭' }).click();
  await expect(saved).toHaveCount(0);
  await shot(page, testInfo, 'k21');
  await examples.scrollIntoViewIfNeeded();
  await shot(page, testInfo, 'k21-examples');
});
