import {
  knowledgeEntriesSchema,
  knowledgeOverviewSchema,
  ticketListSchema,
  type KnowledgeGaps,
  type KnowledgeOverview,
  type KnowledgeReview,
  type TicketListItem,
} from '@forcome/contracts';
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import path from 'node:path';

/*
 * P16 知识库（合并期待办 20；原型 KnowledgeBase、StatesAdmin K2、K11–K13、StatesAdminAI K29；PRD P16、R-KB-01～04、AC-AI-38）。
 * 示例数据：9 条有效条目、4 个素材（夹具）；待审核由真实流程产生——李婷在 Oliver Grant 的已解决工单「更多 → 标记为 FAQ 候选」。
 * e2e 按真实时刻跑、示例条目的到期日是原型的绝对日期：先由客服主管周敏把「Q3 促销运费政策」续期到 4 天后、「延误补偿规则」
 * 续期一年（真实的续期接口），造出原型的「1 条即将过期、0 条已过期」。
 * 接口桩只用在 e2e 造不出来的两处：知识缺口要每周一的聚类任务才有（K13、K29 ④、P16 摘要卡，按原型 K13 的数据给
 * /api/knowledge/gaps，总览里的缺口数随之改成 5），K12 ②「建议修改」要相近的 AI 起草（按原型给一条）；FAQ 候选的 ✦ 起草先用
 * Fake 模型真走一遍，截图那次把起草结果换成原型的中文问答（真模型「用中文写」，Fake 只回原信）。
 * 设 E2E_SHOTS=1 时把 1440 × 900 截图存到 .scratch/phase2-launch/shots/20-*.png（与原型逐块核对，见待办 20 Comments）。
 */

test.describe.configure({ mode: 'serial' });

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

async function loginAs(page: Page, name: string): Promise<void> {
  await page.goto('/dev-login');
  await page.getByRole('button', { name: new RegExp(name) }).click();
  await expect(page.getByRole('banner').getByText(name, { exact: true })).toBeVisible();
}

async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  if (process.env.E2E_SHOTS !== '1') return;
  const dir = path.resolve(testInfo.project.testDir, '../../../.scratch/phase2-launch/shots');
  await page.screenshot({ path: path.join(dir, `20-${name}.png`) });
}

/** 等元素里的 CSS 过渡放完再截图（浮层滑入、按钮由禁用变可用的变色）；不等撤销倒计时那种关键帧动画 */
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

/** 北京时间的日期（YYYY-MM-DD），today + days */
function businessDay(days = 0): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(
    new Date(Date.now() + days * 86_400_000),
  );
}

async function overviewOf(page: Page): Promise<KnowledgeOverview> {
  const res = await page.request.get('/api/knowledge/overview');
  expect(res.ok()).toBe(true);
  return knowledgeOverviewSchema.parse(await res.json());
}

async function entryByTitle(page: Page, title: string) {
  const res = await page.request.get(`/api/knowledge/entries?q=${encodeURIComponent(title)}`);
  expect(res.ok()).toBe(true);
  const found = knowledgeEntriesSchema
    .parse(await res.json())
    .entries.find((e) => e.title === title);
  expect(found, `没有条目「${title}」`).toBeTruthy();
  return found!;
}

async function ticketOf(
  page: Page,
  customer: string,
  ready: (ticket: TicketListItem) => boolean,
): Promise<TicketListItem> {
  let found: TicketListItem | undefined;
  await expect(async () => {
    const res = await page.request.get(`/api/tickets?q=${encodeURIComponent(customer)}`);
    expect(res.ok()).toBe(true);
    const { tickets } = ticketListSchema.parse(await res.json());
    found = tickets.find((ticket) => ticket.customer.name === customer);
    expect(found && ready(found)).toBe(true);
  }).toPass({ timeout: 60_000 });
  return found!;
}

const at = (iso: string) => new Date(iso).toISOString();

/** 原型 K13 ① 的三簇（演示时刻 09-11，09-07 09:30 聚类后都已自动起草） */
function k13Clusters(stores: KnowledgeOverview['stores']): KnowledgeGaps {
  const direct = stores.find((s) => s.name === 'Forcome Direct')!.id;
  return {
    week: { at: at('2026-09-07T09:30:00+08:00'), gaps: 5, clusters: 3, newClusters: 3, drafted: 3 },
    waiting: 0,
    clusters: [
      {
        id: '5d0c1c0e-0b1f-4c2a-9a51-0f3c6a1e2b01',
        version: 1,
        name: '墨西哥站电池运输限制',
        site: 'MX',
        language: 'es',
        draftState: 'pending',
        draft: {
          automatic: true,
          at: at('2026-09-07T09:30:00+08:00'),
          basis: '2 条缺口来信与「FBM 补发标准」',
          layer: 'policy',
          body: '锂电池随机寄往墨西哥只能走陆运或海运，不能空运；补发电池预计 10–15 个工作日送达，清关期间不可加急。',
          storeIds: [direct],
          languages: ['es'],
        },
        gaps: [
          {
            id: '5d0c1c0e-0b1f-4c2a-9a51-0f3c6a1e2b11',
            question: '¿Por qué la batería de repuesto tarda tanto en llegar?',
            ticketNumber: 'T-20260905-0102',
            reason: 'knowledge_gap',
            at: at('2026-09-05T10:20:00+08:00'),
          },
          {
            id: '5d0c1c0e-0b1f-4c2a-9a51-0f3c6a1e2b12',
            question: 'La batería quedó retenida en aduana, ¿qué hago?',
            ticketNumber: 'T-20260903-0089',
            reason: 'low_confidence',
            at: at('2026-09-03T15:02:00+08:00'),
          },
        ],
      },
      {
        id: '5d0c1c0e-0b1f-4c2a-9a51-0f3c6a1e2b02',
        version: 1,
        name: 'V2 与 Model Y 12V 插座兼容',
        site: 'US',
        language: 'en',
        draftState: 'pending',
        draft: {
          automatic: true,
          at: at('2026-09-07T09:30:00+08:00'),
          basis: '2 条缺口来信',
          layer: 'faq',
          body: 'V2 的车充插头适配 Model Y 中控下方的 12V 插座；Model Y 的 USB-C 口功率不够，不能给 V2 充电。',
          storeIds: [],
          languages: ['en'],
        },
        gaps: [
          {
            id: '5d0c1c0e-0b1f-4c2a-9a51-0f3c6a1e2b21',
            question: 'Does the V2 fit the 12V socket in a Tesla Model Y?',
            ticketNumber: 'T-20260904-0095',
            reason: 'low_confidence',
            at: at('2026-09-04T11:40:00+08:00'),
          },
          {
            id: '5d0c1c0e-0b1f-4c2a-9a51-0f3c6a1e2b22',
            question: "Can it charge from the Model Y's USB-C port?",
            ticketNumber: 'T-20260902-0066',
            reason: 'edited_facts',
            at: at('2026-09-02T16:12:00+08:00'),
          },
        ],
      },
      {
        id: '5d0c1c0e-0b1f-4c2a-9a51-0f3c6a1e2b03',
        version: 1,
        name: '墨西哥站亚马逊退货退款到账时间',
        site: 'MX',
        language: 'es',
        draftState: 'pending',
        draft: {
          automatic: true,
          at: at('2026-09-07T09:30:00+08:00'),
          basis: '1 条缺口来信',
          layer: 'policy',
          body: '亚马逊墨西哥站退货签收后 3–5 个工作日退款到原支付方式，银行入账另需 3–7 个工作日。',
          storeIds: [direct],
          languages: ['es'],
        },
        gaps: [
          {
            id: '5d0c1c0e-0b1f-4c2a-9a51-0f3c6a1e2b31',
            question: '¿Cuándo recibo el reembolso después de la devolución?',
            ticketNumber: 'T-20260906-0109',
            reason: 'rejected_knowledge_error',
            at: at('2026-09-06T09:48:00+08:00'),
          },
        ],
      },
    ],
  };
}

/** 原型 K13 ②：09-14 聚类新增 12 类、自动起草前 10 类，超出上限的 2 类还没有草稿 */
const K13_OVER_LIMIT: KnowledgeGaps = {
  week: {
    at: at('2026-09-14T09:30:00+08:00'),
    gaps: 14,
    clusters: 12,
    newClusters: 12,
    drafted: 10,
  },
  waiting: 0,
  clusters: [
    {
      id: '6e1d2d1f-1c2a-4d3b-8b62-1a4d7b2f3c01',
      version: 1,
      name: 'V2 车充线长度与延长线',
      site: 'US',
      language: 'en',
      draftState: 'none',
      draft: null,
      gaps: [
        {
          id: '6e1d2d1f-1c2a-4d3b-8b62-1a4d7b2f3c11',
          question: 'Is there an extension cable for the V2 car charger?',
          ticketNumber: 'T-20260912-0140',
          reason: 'knowledge_gap',
          at: at('2026-09-12T14:05:00+08:00'),
        },
      ],
    },
    {
      id: '6e1d2d1f-1c2a-4d3b-8b62-1a4d7b2f3c02',
      version: 1,
      name: '加拿大站退货运费谁出',
      site: 'CA',
      language: 'en',
      draftState: 'none',
      draft: null,
      gaps: [
        {
          id: '6e1d2d1f-1c2a-4d3b-8b62-1a4d7b2f3c21',
          question: 'Who pays for return shipping to Canada?',
          ticketNumber: 'T-20260911-0052',
          reason: 'low_confidence',
          at: at('2026-09-11T10:31:00+08:00'),
        },
      ],
    },
  ],
};

/** 知识缺口接口与总览里的缺口数换成给定的（其余照真的返回） */
async function stubGaps(page: Page, gaps: (overview: KnowledgeOverview) => KnowledgeGaps) {
  const real = await overviewOf(page);
  const data = gaps(real);
  const count = data.clusters.reduce((n, c) => n + c.gaps.length, 0);
  await page.route('**/api/knowledge/gaps', (route) => route.fulfill({ json: data }));
  await page.route('**/api/knowledge/overview', async (route) => {
    const res = await route.fetch();
    const overview = knowledgeOverviewSchema.parse(await res.json());
    await route.fulfill({ response: res, json: { ...overview, gaps: count } });
  });
}

const tabs = (page: Page) => page.getByRole('tablist').first().getByRole('tab');
const entriesTable = (page: Page) => page.getByTestId('knowledge-entries');
const preview = (page: Page) => page.getByTestId('entry-preview');

test('坐席只读：页签只有条目与素材库，没有新建；预览只有「查看全文」（K29 ③）', async ({
  page,
}) => {
  await loginAs(page, '李婷');
  await page.goto('/knowledge');
  await expect(page.getByRole('heading', { level: 1, name: '知识库' })).toBeVisible();
  await expect(tabs(page)).toHaveText(['条目', '素材库']);
  await expect(page.getByRole('button', { name: /新建/ })).toHaveCount(0);
  await entriesTable(page).getByRole('row').nth(1).click();
  await expect(preview(page).getByRole('button', { name: '查看全文' })).toBeVisible();
  await expect(preview(page).getByRole('button', { name: '编辑' })).toHaveCount(0);
  await expect(preview(page).getByRole('button', { name: '停用' })).toHaveCount(0);
  // 待审核写在地址里也回到条目
  await page.goto('/knowledge?tab=review');
  await expect(tabs(page).and(page.locator('[data-state="active"]'))).toHaveText('条目');
});

test('售后负责人只能新建排查树（K29 ③）', async ({ page }) => {
  await loginAs(page, '王磊');
  await page.goto('/knowledge');
  await page.getByRole('button', { name: '新建排查树' }).click();
  const drawer = page.getByTestId('knowledge-entry-drawer');
  await expect(drawer.getByRole('heading', { name: '新建条目' })).toBeVisible();
  await drawer.getByRole('combobox', { name: '层', exact: true }).click();
  await expect(page.getByRole('option')).toHaveText(['故障排查树']);
});

test('K2：还没有分给知识库负责人的待审核', async ({ page }, testInfo) => {
  await loginAs(page, '赵倩');
  await stubGaps(page, (overview) => k13Clusters(overview.stores));
  await page.goto('/knowledge?tab=review');
  await expect(page.getByText('没有分给你的待审核条目', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '查看知识缺口 5' })).toBeVisible();
  await expect(page.getByRole('button', { name: '查看已入库沉淀' })).toBeVisible();
  await shot(page, testInfo, 'k2');
});

test('P05 已解决工单「更多 → 标记为 FAQ 候选」：✦ 起草问答，改后提交进待审核（K29 ⑤、AC-AI-38）', async ({
  page,
}, testInfo) => {
  await loginAs(page, '李婷');
  const oliver = await ticketOf(page, 'Oliver Grant', (t) =>
    ['resolved', 'closed'].includes(t.status),
  );
  await page.goto(`/tickets/${oliver.number}`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

  // Fake 模型真走一遍：问题是客户的第一封来信，答案是我方最后一封回复
  await page.getByTestId('ticket-more').click();
  await page.getByTestId('mark-faq').click();
  const drawer = page.getByTestId('faq-candidate-drawer');
  await expect(drawer.getByLabel('问题')).not.toHaveValue('');
  await expect(drawer.getByLabel('答案')).not.toHaveValue('');
  await expect(drawer.getByText(/依据/)).toBeVisible();
  await drawer.getByRole('button', { name: '取消' }).click();
  await expect(drawer).toHaveCount(0);

  // 截图那次：✦ 起草结果换成原型的中文问答
  await page.route(`**/api/ai/tickets/${oliver.number}/faq-draft`, (route) =>
    route.fulfill({
      json: {
        question: '充电线插上没反应怎么办？',
        answer:
          '先换一个 12V 插座并检查点烟器保险丝；仍不充电时换用其他 USB-C 线测试。其他线能充说明原装线故障，按保修寄新线。',
        intents: ['product_issue'],
        generatedAt: new Date().toISOString(),
        basis: '本工单来信与李婷的回复',
      },
    }),
  );
  await page.getByTestId('ticket-more').click();
  await page.getByTestId('mark-faq').click();
  await expect(drawer.getByLabel('问题')).toHaveValue('充电线插上没反应怎么办？');
  await expect(drawer.getByText('提交后进「待审核」，分给知识库负责人赵倩')).toBeVisible();
  await expect(drawer.getByLabel('适用意图')).toHaveText('产品故障与使用问题');
  await shot(page, testInfo, 'k29-5');

  // 问题带了客户姓名：服务端挡下，写在字段下
  await drawer.getByLabel('问题').fill('Oliver Grant 的充电线插上没反应怎么办？');
  await drawer.getByRole('button', { name: '提交' }).click();
  await expect(drawer.getByText(/问题里有客户的姓名/)).toBeVisible();
  await drawer.getByLabel('问题').fill('充电线插上没反应怎么办？');
  await drawer.getByRole('button', { name: '提交' }).click();
  await expect(page.getByText('已提交 FAQ 候选', { exact: true })).toBeVisible();
  await expect(drawer).toHaveCount(0);
});

test('客服主管续期政策规则（直接生效）：造出原型的「1 条即将过期」', async ({ page }) => {
  await loginAs(page, '周敏');
  const q3 = await entryByTitle(page, 'Q3 促销运费政策');
  const renewQ3 = await page.request.post(`/api/knowledge/entries/${q3.id}/renew`, {
    data: { version: q3.version, validUntil: businessDay(4) },
  });
  expect(renewQ3.ok()).toBe(true);
  const delay = await entryByTitle(page, '延误补偿规则');
  const renewDelay = await page.request.post(`/api/knowledge/entries/${delay.id}/renew`, {
    data: { version: delay.version, validUntil: '2027-10-31' },
  });
  expect(renewDelay.ok()).toBe(true);
  const overview = await overviewOf(page);
  expect(overview.counts.expiring).toBe(1);
  expect(overview.counts.expired).toBe(0);
});

test('P16 条目页签：即将过期横幅、待审核与缺口摘要卡、筛选、预览；意图下拉与编辑抽屉（K29 ①②）', async ({
  page,
}, testInfo) => {
  await loginAs(page, '赵倩');
  await stubGaps(page, (overview) => k13Clusters(overview.stores));
  await page.goto('/knowledge');
  await expect(tabs(page)).toHaveText(['条目', '素材库', '待审核1', '知识缺口5']);
  await expect(page.getByText('1 条知识将在 7 天内过期', { exact: true })).toBeVisible();
  await expect(
    page.getByText(
      `Q3 促销运费政策 ${businessDay(4)} 到期，已提醒负责人周敏。过期后不参与 AI 检索。`,
      { exact: true },
    ),
  ).toBeVisible();
  await expect(page.getByTestId('review-card')).toContainText('充电线插上没反应怎么办？');
  await expect(page.getByTestId('gap-card')).toContainText('按问题聚成 3 类');
  await expect(page.getByTestId('knowledge-sidebar')).toContainText('即将过期1');
  await entriesTable(page)
    .getByRole('row', { name: /物流停滞或超预计送达处理流程/ })
    .click();
  await expect(
    preview(page).getByRole('heading', { name: '物流停滞或超预计送达处理流程' }),
  ).toBeVisible();
  await expect(preview(page).getByRole('button', { name: '编辑' })).toBeVisible();
  await shot(page, testInfo, 'p16');

  // K29 ① 意图多选
  await page.getByRole('button', { name: /^意图/ }).click();
  await expect(page.getByPlaceholder('搜索意图')).toBeVisible();
  await expect(
    page.getByText('适用意图为「全部意图」的条目在每个意图下都算。', { exact: false }),
  ).toBeVisible();
  await page.getByRole('checkbox', { name: /未收到与异常/ }).check();
  await shot(page, testInfo, 'k29-1');
  await page.getByRole('button', { name: '应用' }).click();
  await expect(page).toHaveURL(/intents=/);
  await expect(page.getByRole('button', { name: /意图：\s*未收到与异常/ })).toBeVisible();
  await entriesTable(page)
    .getByRole('row', { name: /物流停滞/ })
    .click();
  await expect(
    preview(page).getByRole('heading', { name: '物流停滞或超预计送达处理流程' }),
  ).toBeVisible();

  // K29 ② 编辑抽屉
  await preview(page).getByRole('button', { name: '编辑' }).click();
  const drawer = page.getByTestId('knowledge-entry-drawer');
  await expect(drawer.getByRole('heading', { name: '编辑条目' })).toBeVisible();
  await expect(drawer.getByLabel('标题')).toHaveValue('物流停滞或超预计送达处理流程');
  await expect(drawer.getByText('政策规则必填；新建默认 1 年')).toBeVisible();
  await shot(page, testInfo, 'k29-2');
  // 政策规则改了保存进待审核（知识库负责人不审政策规则），审核前旧版继续生效
  await drawer.getByLabel('标题').fill('物流停滞或超预计送达处理流程（新版）');
  await drawer.getByRole('button', { name: '保存' }).click();
  await expect(page.getByText('已提交审核', { exact: true })).toBeVisible();
  await expect(preview(page).getByText('有一版修改在待审核，审核前这一版继续生效')).toBeVisible();
});

test('K12 待审核：未填原因点退回报错；改了正文主按钮变「改后通过」，通过后入库（①③）', async ({
  page,
}, testInfo) => {
  await loginAs(page, '赵倩');
  await page.goto('/knowledge?tab=review');
  const panel = page.getByTestId('knowledge-review-panel');
  await expect(panel.getByText('充电线插上没反应怎么办？', { exact: true })).toBeVisible();
  await panel.getByRole('button', { name: '退回' }).click();
  await expect(panel.getByText('退回需要填写原因', { exact: true })).toBeVisible();
  // 面板正文区自己滚动：把报错滚进视野再截
  await panel.getByText('退回需要填写原因', { exact: true }).scrollIntoViewIfNeeded();
  await shot(page, testInfo, 'k12-1');

  const body = panel.getByLabel(/^答案/);
  await body.fill(
    '先换一个 12V 插座并检查点烟器保险丝（10A）；仍不充电时换用其他 USB-C 线测试。其他线能充说明原装线故障，按保修寄新线。',
  );
  await expect(panel.getByText('已改动', { exact: true })).toBeVisible();
  await expect(panel.getByRole('button', { name: '改后通过' })).toBeVisible();
  await shot(page, testInfo, 'k12-3');
  await panel.getByRole('button', { name: '改后通过' }).click();
  await expect(page.getByText('已通过「充电线插上没反应怎么办？」', { exact: true })).toBeVisible();
  await expect(page.getByText('没有分给你的待审核条目', { exact: true })).toBeVisible();

  // 入库：沉淀问答里有了这一条
  await page.goto('/knowledge?layer=faq');
  await expect(
    entriesTable(page).getByRole('row', { name: /充电线插上没反应怎么办？/ }),
  ).toBeVisible();
});

test('K12 ②「建议修改」：现有 vs 建议两栏对照（接口桩）', async ({ page }, testInfo) => {
  await loginAs(page, '赵倩');
  const v2 = await entryByTitle(page, 'V2 规格与兼容车型');
  const suggestion: KnowledgeReview = {
    id: '8f2e3e2a-2d3b-4e4c-9c73-2b5e8c3a4d01',
    version: 1,
    source: 'suggestion',
    systemProposed: false,
    draft: {
      layer: v2.layer,
      title: v2.title,
      body: '车载 12V 点烟器插座通用，功率不超过 120W；线长 5 米。\n不适用于 24V 货车与房车插座：接入会烧保险丝，请改用 12V 转接头。',
      storeIds: v2.storeIds,
      languages: v2.languages,
      channels: v2.channels,
      intents: v2.intents,
      ownerId: v2.owner?.id ?? null,
      validUntil: v2.validUntil,
    },
    ticket: null,
    reference: v2.title,
    submitter: null,
    submittedAt: at('2026-09-14T09:31:00+08:00'),
    ai: { at: at('2026-09-14T09:31:00+08:00'), basis: 'FAQ 候选 T-20260908-0112' },
    existing: {
      id: v2.id,
      title: v2.title,
      body: '车载 12V 点烟器插座通用，功率不超过 120W；线长 5 米。\n不适用于 24V 货车插座以外的情况请咨询客服。',
      version: 3,
      ownerName: '赵倩',
    },
    gapTickets: [],
  };
  await page.route('**/api/knowledge/reviews', (route) =>
    route.fulfill({ json: { reviews: [suggestion] } }),
  );
  await page.goto('/knowledge?tab=review');
  const panel = page.getByTestId('knowledge-review-panel');
  await expect(panel.getByText('现有', { exact: true })).toBeVisible();
  await expect(panel.getByText('建议', { exact: true })).toBeVisible();
  await expect(
    panel.getByText('通过后改的是原条目「V2 规格与兼容车型」，版本 v3 → v4。'),
  ).toBeVisible();
  await shot(page, testInfo, 'k12-2');
});

test('K13 知识缺口与 K29 ④ 关联选择器、无需处理的撤销（接口桩）', async ({ page }, testInfo) => {
  await loginAs(page, '赵倩');
  await stubGaps(page, (overview) => k13Clusters(overview.stores));
  await page.goto('/knowledge?tab=gaps');
  const clusters = page.getByTestId('gap-cluster');
  await expect(clusters).toHaveCount(3);
  await expect(clusters.first()).toContainText('墨西哥站电池运输限制');
  await expect(clusters.first()).toContainText('政策规则 · 待客服主管审核');
  await expect(clusters.first()).toContainText('已自动起草');
  await expect(clusters.first()).toContainText(
    '政策规则 · Forcome Direct（MX）· 西语 · 待客服主管审核后生效',
  );
  await shot(page, testInfo, 'k13-1');

  // ④ 关联已有条目：搜真实的条目
  await clusters.first().getByRole('button', { name: '关联已有条目' }).click();
  await page.getByPlaceholder('搜索条目').fill('FBM');
  await page.getByRole('button', { name: /FBM 补发标准/ }).click();
  await expect(page.getByRole('button', { name: '关联', exact: true })).toBeEnabled();
  await settle(page.locator('[data-slot="popover-content"]'));
  await shot(page, testInfo, 'k29-4');
  await page.getByRole('button', { name: '取消' }).click();

  // 无需处理：5 秒撤销，撤销后簇还在
  await clusters.nth(2).getByRole('button', { name: '无需处理' }).click();
  await expect(page.getByText('已标记无需处理 · 墨西哥站亚马逊退货退款到账时间')).toBeVisible();
  await expect(clusters).toHaveCount(2);
  const undoToast = page
    .locator('[data-sonner-toast]')
    .filter({ hasText: '已标记无需处理 · 墨西哥站亚马逊退货退款到账时间' });
  await expect(undoToast).toHaveAttribute('data-mounted', 'true');
  await settle(undoToast);
  await shot(page, testInfo, 'k29-4-undo');
  await page.getByRole('button', { name: '撤销' }).click();
  await expect(clusters).toHaveCount(3);

  // ② 超出每周上限：表头与「✦ AI 起草条目」
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await stubGaps(page, () => K13_OVER_LIMIT);
  await page.reload();
  await expect(
    page.getByText('09-14 09:30 聚类 · 新增 12 类 · 已自动起草前 10 类（每周最多 10 条）', {
      exact: true,
    }),
  ).toBeVisible();
  await expect(clusters.first().getByRole('button', { name: 'AI 起草条目' })).toBeVisible();
  await expect(clusters.first()).toContainText('最近 09-12');
  await shot(page, testInfo, 'k13-2');
});

test('K11 素材库与 K29 ⑥ 上传素材：图文版缺图时报错；按店铺的素材计入 P18「素材 N」，点了按店铺筛', async ({
  page,
  browser,
  baseURL,
}, testInfo) => {
  await loginAs(page, '赵倩');
  await page.goto('/knowledge?tab=assets');
  const cards = page.getByTestId('asset-card');
  await expect(cards).toHaveCount(4);
  await expect(cards.first()).toContainText('近 30 天引用');
  await expect(page.getByText('IMG-V2-014 · 4 步 · 已定稿', { exact: true })).toBeVisible();
  await shot(page, testInfo, 'k11');

  await page.getByRole('button', { name: '上传素材' }).click();
  const drawer = page.getByTestId('knowledge-asset-drawer');
  await drawer.getByLabel('名称').fill('拆下并清洗 HEPA 滤芯（forcome.com）');
  const image = path.resolve(
    testInfo.project.testDir,
    '../../../packages/fixtures/data/assets/IMG-V2-014.png',
  );
  const steps = [
    'Twist the dust cup counterclockwise and lift it off.',
    'Pull the HEPA filter straight out.',
    'Rinse it under cold water. No soap.',
  ];
  for (const [i, text] of steps.entries()) {
    if (i > 0) await drawer.getByRole('button', { name: '添加一步' }).click();
    await drawer.getByLabel(`逐步内容 ${i + 1}`).fill(text);
    if (i < 2) {
      await drawer.getByTestId(`asset-step-file-${i + 1}`).setInputFiles(image);
      await expect(drawer.getByText('已上传 IMG-V2-014.png').nth(i)).toBeVisible();
    }
  }
  await drawer.getByLabel('适用店铺').click();
  await page.getByRole('menuitemcheckbox', { name: 'forcome.com' }).click();
  await page.keyboard.press('Escape');
  await drawer.getByRole('button', { name: '保存' }).click();
  await expect(
    drawer.getByText('第 3 步还没有图片：图文版每一步都要有图，保存时报错', { exact: true }),
  ).toBeVisible();
  await shot(page, testInfo, 'k29-6');
  await drawer.getByTestId('asset-step-file-3').setInputFiles(image);
  await expect(drawer.getByText('已上传 IMG-V2-014.png')).toHaveCount(3);
  await drawer.getByRole('button', { name: '保存' }).click();
  await expect(
    page.getByText('已保存素材「拆下并清洗 HEPA 滤芯（forcome.com）」', { exact: true }),
  ).toBeVisible();
  await expect(cards).toHaveCount(5);

  // P18（管理员）：forcome.com 的覆盖项有「素材 1」，链到 P16 素材库按店铺筛
  const context = await browser.newContext({ baseURL });
  const admin = await context.newPage();
  await loginAs(admin, '刘洋');
  await admin.goto('/settings/channels');
  const row = admin
    .getByTestId('store-row')
    .filter({ has: admin.getByText('forcome.com', { exact: true }) });
  const link = row.getByTestId('store-overrides').getByRole('link', { name: '素材 1' });
  await expect(link).toBeVisible();
  const href = await link.getAttribute('href');
  await context.close();
  expect(href).toMatch(/^\/knowledge\?tab=assets&store=[0-9a-f-]{36}$/);

  await page.goto(href!);
  await expect(page.getByText('适用于 forcome.com 的素材', { exact: true })).toBeVisible();
  await expect(cards).toHaveCount(1);
  await page.getByRole('button', { name: '看全部素材' }).click();
  await expect(cards).toHaveCount(5);
});
