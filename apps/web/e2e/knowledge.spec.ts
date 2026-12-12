import {
  gapReasonLabels,
  KNOWLEDGE_GAP_DRAFTS_PER_WEEK,
  knowledgeEntriesSchema,
  knowledgeEntrySchema,
  knowledgeOverviewSchema,
  ticketDetailSchema,
  ticketListSchema,
  type GapReason,
  type KnowledgeGap,
  type KnowledgeGapCluster,
  type KnowledgeGaps,
  type KnowledgeOverview,
  type KnowledgeReview,
  type TicketDetail,
  type TicketListItem,
} from '@forcome/contracts';
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import path from 'node:path';

/*
 * P16 知识库（合并期待办 20；原型 KnowledgeBase、StatesAdmin K2、K11–K13、StatesAdminAI K29；PRD P16、R-KB-01～04、AC-AI-38）。
 * 示例数据：9 条有效条目、4 个素材（夹具）；待审核由真实流程产生——李婷在 Priya Raman 已关闭的 #1049 工单「更多 → 标记为
 * FAQ 候选」（只有已解决、已关闭的工单有这一项；示例来信照真实流程起草，示例里「已解决」的 Oliver Grant 落待审草稿、标记无需回复
 * 不迁移，合并期待办 21，已解决、已关闭的示例工单只剩客户未回复关闭的这张）。
 * e2e 按真实时刻跑、示例条目的到期日是原型的绝对日期：先由客服主管周敏把「Q3 促销运费政策」续期到 4 天后、「延误补偿规则」
 * 续期一年（真实的续期接口），造出原型的「1 条即将过期、0 条已过期」。
 * 接口桩只用在 e2e 造不出来的两处：
 * - 知识缺口（K2、P16 摘要卡、K13、K29 ④）：e2e 里造不出原型的缺口。转人工只有三种原因记缺口：无法识别意图（第 18 张已接上，但
 *   Fake 模型的分诊认不出的按「产品咨询、不确定」给，示例来信判不成它）、检查不通过且置信度极低（第 21 张）、坐席选「AI 知识不足」
 *   （第 22 张）；示例来信照真实流程起草（第 21 张），多半落待审草稿，转人工的是生产厂来信，不计；置信度低于 60% 的草稿会记缺口，
 *   其余来源在第 22、50 张。缺口的时刻是记录时刻（此刻），每周任务只聚本周一 00:00 之前的，造不出「上周的缺口、本周一聚类」。桩按运行时刻推：聚类时刻是最近
 *   一个已过的周一 09:30，缺口取 e2e 库里来信落在上周的真实工单（问题是来信原文，记录时刻在来信之后几分钟），簇的 ×N、
 *   页签与摘要卡的数都从同一份数据算（见 GAP_SOURCES）；
 * - K12 ②「建议修改」：要相近的 AI 起草（按原型给一条，起草时刻按运行时刻、版本取真实条目的）。
 * FAQ 候选的 ✦ 起草先用 Fake 模型真走一遍，截图那次把起草结果换成原型的中文问答（真模型「用中文写」，Fake 只回原信）。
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
    // 同一客户可能有几张（Priya Raman 的 #1057、#1049）：取满足 ready 的那张
    found = tickets.find((ticket) => ticket.customer.name === customer && ready(ticket));
    expect(found).toBeTruthy();
  }).toPass({ timeout: 60_000 });
  return found!;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const SHANGHAI = 8 * HOUR;
const iso = (ms: number) => new Date(ms).toISOString();

/** 北京时间的「MM-DD」与「MM-DD HH:mm」（缺口行的日期、聚类与起草的时刻） */
function shanghai(at: number | string): { day: string; clock: string } {
  const wall = new Date((typeof at === 'string' ? Date.parse(at) : at) + SHANGHAI).toISOString();
  const day = `${wall.slice(5, 7)}-${wall.slice(8, 10)}`;
  return { day, clock: `${day} ${wall.slice(11, 16)}` };
}

/**
 * 缺口桩的那一周，按运行时刻推：每周一 09:30 聚类，聚的是那个周一 00:00 之前的缺口——聚类时刻取最近一个已过的周一 09:30
 * （北京时间），缺口在它前一周（上周一 00:00 到本周一 00:00）
 */
function gapWeek(now = Date.now()): { clusteredAt: number; from: number; to: number } {
  const wall = new Date(now + SHANGHAI);
  const sinceMonday = (wall.getUTCDay() + 6) % 7;
  let monday =
    Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate() - sinceMonday) - SHANGHAI;
  if (now < monday + 9.5 * HOUR) monday -= 7 * DAY;
  return { clusteredAt: monday + 9.5 * HOUR, from: monday - 7 * DAY, to: monday };
}

type GapTopic = 'cable' | 'late' | 'broken' | 'refund';

/**
 * 缺口簇的写法：簇名、✦ 草稿（都归政策规则，限定来信的店铺与语言——由客服主管审，不进知识库负责人赵倩的待审核，页签上「待审核」
 * 的数照真的）、草稿依据里提到的已有条目，以及 K29 ④ 关联选择器搜什么、选哪条
 */
const GAP_TOPICS: Record<
  GapTopic,
  { name: string; body: string; related: string | null; link: { search: string; title: string } }
> = {
  cable: {
    name: '原装充电线故障的换线',
    body: '换插座仍不充电、换用其他 USB-C 线能充的，判定原装线故障：按保修直接寄新线，旧线不用寄回；加拿大站走标准快递。',
    related: '充电线不充电排查',
    link: { search: '充电线', title: '充电线不充电排查' },
  },
  late: {
    name: '免运费订单延误的补偿',
    body: 'forcome.com 免运费的订单超过预计送达 7 天仍未送达：运费为 0，改为补偿 $10 店铺抵扣券；不满 7 天致歉并说明进度，不补偿。',
    related: '延误补偿规则',
    link: { search: '延误', title: '延误补偿规则' },
  },
  broken: {
    name: '墨西哥站新机一周内故障',
    body: '签收 30 天内主机不工作：按排查树确认后直接补发新机，不要求先退回；亚马逊 FBM 订单按「FBM 补发标准」选承运方式。',
    related: 'FBM 补发标准',
    link: { search: 'FBM', title: 'FBM 补发标准' },
  },
  refund: {
    name: '墨西哥站亚马逊退货退款到账时间',
    body: '亚马逊墨西哥站退货签收后 3–5 个工作日退款到原支付方式，银行入账另需 3–7 个工作日。',
    related: null,
    link: { search: '运费', title: 'Q3 促销运费政策' },
  },
};

/**
 * 哪些示例来信记成了缺口（按客户与来信正文认）、原因，记录时刻在来信之后多久（流水线判置信度低是几分钟内，坐席转人工、改了事实再发、
 * 拒绝草稿要晚一些）。来信与记录时刻都落在上周的才算：示例来信按整天平移到「现在」之前，哪几封落在上周看运行那天是星期几——
 * Oliver Grant 的总有一封在（周六运行是 Priya Raman 与 Oliver Grant，周一、周二运行另有 Mateo Rivas、Sofía Márquez）
 */
const GAP_SOURCES: readonly {
  customer: string;
  letter: RegExp;
  reason: GapReason;
  after: number;
  topic: GapTopic;
}[] = [
  {
    customer: 'Oliver Grant',
    letter: /^Hi, the charger cable doesn't work\./,
    reason: 'low_confidence',
    after: 2 * MINUTE,
    topic: 'cable',
  },
  {
    customer: 'Oliver Grant',
    letter: /^Tried another socket, still nothing\./,
    reason: 'edited_facts',
    after: 41 * MINUTE,
    topic: 'cable',
  },
  {
    customer: 'Priya Raman',
    letter: /^My package is 9 days late$/,
    reason: 'knowledge_gap',
    after: 26 * MINUTE,
    topic: 'late',
  },
  {
    customer: 'Mateo Rivas',
    letter: /^El aspirador dejó de funcionar en menos de una semana$/,
    reason: 'low_confidence',
    after: 2 * MINUTE,
    topic: 'broken',
  },
  {
    customer: 'Sofía Márquez',
    letter: /^Reembolso de mi devolución$/,
    reason: 'rejected_knowledge_error',
    after: 44 * MINUTE,
    topic: 'refund',
  },
];

/** 缺口的「问题」：同服务端 gapExcerpt——第一个问句，没有就取整段（示例来信都短，用不着截断） */
function excerpt(text: string): string {
  const plain = text.replace(/\s+/g, ' ').trim();
  const question = /[¿]?[^.!?。！？]*[?？]/u.exec(plain)?.[0]?.trim();
  return question && question.length > 8 ? question : plain;
}

const stubId = (kind: 'c' | 'g', n: number) =>
  `5d0c1c0e-0b1f-4c2a-9a51-${kind === 'c' ? '0c' : '0a'}${String(n).padStart(10, '0')}`;

async function ticketDetailOf(page: Page, number: string): Promise<TicketDetail> {
  const res = await page.request.get(`/api/tickets/${number}`);
  expect(res.ok()).toBe(true);
  return ticketDetailSchema.parse(await res.json());
}

interface WeekGap {
  readonly topic: GapTopic;
  readonly ticket: TicketListItem;
  readonly gap: KnowledgeGap;
}

/** 上周的缺口：按 GAP_SOURCES 从 e2e 库的真实工单与来信取，示例来信回放完（最晚一封是 Ethan Brooks 的）再取 */
async function weekGaps(page: Page): Promise<WeekGap[]> {
  await ticketOf(page, 'Ethan Brooks', () => true);
  const week = gapWeek();
  const found: WeekGap[] = [];
  for (const customer of new Set(GAP_SOURCES.map((s) => s.customer))) {
    const res = await page.request.get(`/api/tickets?q=${encodeURIComponent(customer)}`);
    expect(res.ok()).toBe(true);
    const { tickets } = ticketListSchema.parse(await res.json());
    for (const ticket of tickets.filter((t) => t.customer.name === customer)) {
      for (const message of (await ticketDetailOf(page, ticket.number)).messages) {
        const body = message.body.trim();
        const source = GAP_SOURCES.find((s) => s.customer === customer && s.letter.test(body));
        if (message.direction !== 'inbound' || !source) continue;
        const arrived = Date.parse(message.arrivedAt);
        const at = arrived + source.after;
        if (arrived < week.from || at >= week.to) continue;
        found.push({
          topic: source.topic,
          ticket,
          gap: {
            id: stubId('g', found.length + 1),
            question: excerpt(body),
            ticketNumber: ticket.number,
            reason: source.reason,
            at: iso(at),
          },
        });
      }
    }
  }
  expect(found.length, '上周没有能记成缺口的示例来信').toBeGreaterThan(0);
  return found;
}

const languageOf = (ticket: TicketListItem) => (ticket.site === 'MX' ? 'es' : 'en');

/** 按话题聚成簇，簇内最近的在前；簇按服务端的排法：来信多的在前，一样多的最近来信的在前 */
function clustersOf(
  found: readonly WeekGap[],
  drafted: (
    topic: GapTopic,
    members: readonly WeekGap[],
  ) => Pick<KnowledgeGapCluster, 'draftState' | 'draft'>,
): KnowledgeGapCluster[] {
  return [...new Set(found.map((f) => f.topic))]
    .map((topic, i): KnowledgeGapCluster => {
      const members = found.filter((f) => f.topic === topic);
      const ticket = members[0]!.ticket;
      return {
        id: stubId('c', i + 1),
        version: 1,
        name: GAP_TOPICS[topic].name,
        site: ticket.site,
        language: languageOf(ticket),
        gaps: members.map((m) => m.gap).sort((a, b) => b.at.localeCompare(a.at)),
        ...drafted(topic, members),
      };
    })
    .sort((a, b) => b.gaps.length - a.gaps.length || b.gaps[0]!.at.localeCompare(a.gaps[0]!.at));
}

const topicOf = (cluster: KnowledgeGapCluster) =>
  Object.values(GAP_TOPICS).find((t) => t.name === cluster.name)!;
const gapCount = (data: KnowledgeGaps) => data.clusters.reduce((n, c) => n + c.gaps.length, 0);

/** K13 ①：本周一 09:30 把上周的缺口聚成簇，都已 ✦ 自动起草（政策规则，待客服主管审核） */
function draftedWeek(found: readonly WeekGap[]): KnowledgeGaps {
  const at = iso(gapWeek().clusteredAt);
  const clusters = clustersOf(found, (topic, members) => {
    const related = GAP_TOPICS[topic].related;
    return {
      draftState: 'pending',
      draft: {
        automatic: true,
        at,
        basis: `${members.length} 条缺口来信${related ? `与「${related}」` : ''}`,
        layer: 'policy',
        body: GAP_TOPICS[topic].body,
        storeIds: [members[0]!.ticket.store.id],
        languages: [languageOf(members[0]!.ticket)],
      },
    };
  });
  const n = clusters.length;
  return {
    week: { at, gaps: found.length, clusters: n, newClusters: n, drafted: n },
    waiting: 0,
    clusters,
  };
}

/**
 * K13 ②：本周一聚类新增的簇超过每周上限——按来信数从多到少自动起草了前 10 类（每类来信不少于没起草的），那 10 类的草稿已审核通过、
 * 簇已关闭不再列出，列出的是超出上限、还没有草稿的。说明与表头写这一周的总数，页签与摘要卡是开着的簇里的缺口数
 */
function overLimitWeek(found: readonly WeekGap[]): KnowledgeGaps {
  const clusters = clustersOf(found, () => ({ draftState: 'none', draft: null }));
  const most = Math.max(...clusters.map((c) => c.gaps.length));
  const total = KNOWLEDGE_GAP_DRAFTS_PER_WEEK + clusters.length;
  return {
    week: {
      at: iso(gapWeek().clusteredAt),
      gaps: found.length + KNOWLEDGE_GAP_DRAFTS_PER_WEEK * most,
      clusters: total,
      newClusters: total,
      drafted: KNOWLEDGE_GAP_DRAFTS_PER_WEEK,
    },
    waiting: 0,
    clusters,
  };
}

/** 知识缺口接口换成给定的，总览里的缺口数随之改成开着的簇里的缺口数（其余照真的返回） */
async function stubGaps(page: Page, data: KnowledgeGaps) {
  await page.route('**/api/knowledge/gaps', (route) => route.fulfill({ json: data }));
  await page.route('**/api/knowledge/overview', async (route) => {
    const res = await route.fetch();
    const overview = knowledgeOverviewSchema.parse(await res.json());
    await route.fulfill({ response: res, json: { ...overview, gaps: gapCount(data) } });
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
  const week = draftedWeek(await weekGaps(page));
  await stubGaps(page, week);
  await page.goto('/knowledge?tab=review');
  await expect(page.getByText('没有分给你的待审核条目', { exact: true })).toBeVisible();
  await expect(
    page.getByRole('button', { name: `查看知识缺口 ${gapCount(week)}`, exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: '查看已入库沉淀' })).toBeVisible();
  await shot(page, testInfo, 'k2');
});

test('P05 已关闭工单「更多 → 标记为 FAQ 候选」：✦ 起草问答，改后提交进待审核（K29 ⑤、AC-AI-38）', async ({
  page,
}, testInfo) => {
  await loginAs(page, '李婷');
  const priya = await ticketOf(page, 'Priya Raman', (t) =>
    ['resolved', 'closed'].includes(t.status),
  );
  await page.goto(`/tickets/${priya.number}`);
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
  await page.route(`**/api/ai/tickets/${priya.number}/faq-draft`, (route) =>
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
  await drawer.getByLabel('问题').fill('Priya Raman 的充电线插上没反应怎么办？');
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
  const week = draftedWeek(await weekGaps(page));
  await stubGaps(page, week);
  await page.goto('/knowledge');
  await expect(tabs(page)).toHaveText(['条目', '素材库', '待审核1', `知识缺口${gapCount(week)}`]);
  await expect(page.getByText('1 条知识将在 7 天内过期', { exact: true })).toBeVisible();
  await expect(
    page.getByText(
      `Q3 促销运费政策 ${businessDay(4)} 到期，已提醒负责人周敏。过期后不参与 AI 检索。`,
      { exact: true },
    ),
  ).toBeVisible();
  await expect(page.getByTestId('review-card')).toContainText('充电线插上没反应怎么办？');
  const gapCard = page.getByTestId('gap-card');
  await expect(gapCard).toContainText(`按问题聚成 ${week.clusters.length} 类`);
  for (const cluster of week.clusters.slice(0, 3)) {
    await expect(gapCard).toContainText(`${cluster.name}×${cluster.gaps.length}`);
  }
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
  const v2Row = await entryByTitle(page, 'V2 规格与兼容车型');
  const v2Res = await page.request.get(`/api/knowledge/entries/${v2Row.id}`);
  expect(v2Res.ok()).toBe(true);
  const v2 = knowledgeEntrySchema.parse(await v2Res.json());
  // 北京时间昨天 16:05 ✦ 起草：FAQ 候选与已有条目相近，合并为对它的修改建议；现有一栏是真实条目的正文与版本
  const today = Date.parse(`${businessDay()}T00:00:00+08:00`);
  const proposedAt = iso(today - DAY + 16 * HOUR + 5 * MINUTE);
  const suggestion: KnowledgeReview = {
    id: '8f2e3e2a-2d3b-4e4c-9c73-2b5e8c3a4d01',
    version: 1,
    source: 'suggestion',
    systemProposed: false,
    draft: {
      layer: v2.layer,
      title: v2.title,
      body: v2.body.replace(
        '不适用于 24V 货车插座以外的情况请咨询客服。',
        '不适用于 24V 货车与房车插座：接入会烧保险丝，请改用 12V 转接头。',
      ),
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
    submittedAt: proposedAt,
    ai: { at: proposedAt, basis: 'FAQ 候选「V2 能不能接 24V 货车插座？」' },
    existing: {
      id: v2.id,
      title: v2.title,
      body: v2.body,
      version: v2.version,
      ownerName: v2.owner?.name ?? null,
    },
    gapTickets: [],
  };
  expect(suggestion.draft.body).not.toBe(v2.body);
  await page.route('**/api/knowledge/reviews', (route) =>
    route.fulfill({ json: { reviews: [suggestion] } }),
  );
  // 页签上「待审核」的数随之是 1
  await page.route('**/api/knowledge/overview', async (route) => {
    const res = await route.fetch();
    const overview = knowledgeOverviewSchema.parse(await res.json());
    await route.fulfill({ response: res, json: { ...overview, reviews: 1 } });
  });
  await page.goto('/knowledge?tab=review');
  const panel = page.getByTestId('knowledge-review-panel');
  await expect(tabs(page).nth(2)).toHaveText('待审核1');
  await expect(panel.getByText('现有', { exact: true })).toBeVisible();
  await expect(panel.getByText('建议', { exact: true })).toBeVisible();
  await expect(
    panel.getByText(
      `通过后改的是原条目「V2 规格与兼容车型」，版本 v${v2.version} → v${v2.version + 1}。`,
    ),
  ).toBeVisible();
  await expect(panel).toContainText(`${shanghai(proposedAt).clock} · 依据 FAQ 候选`);
  await shot(page, testInfo, 'k12-2');
});

test('K13 知识缺口与 K29 ④ 关联选择器、无需处理的撤销（接口桩）', async ({ page }, testInfo) => {
  await loginAs(page, '赵倩');
  const found = await weekGaps(page);
  const week = draftedWeek(found);
  const clusteredAt = shanghai(gapWeek().clusteredAt).clock;
  await stubGaps(page, week);
  await page.goto('/knowledge?tab=gaps');
  await expect(tabs(page).nth(3)).toHaveText(`知识缺口${found.length}`);
  await expect(
    page.getByText(
      `上周 ${found.length} 个缺口按问题聚成 ${week.clusters.length} 类，${clusteredAt} 聚类后都已 ✦ 自动起草。`,
      { exact: false },
    ),
  ).toBeVisible();
  const clusters = page.getByTestId('gap-cluster');
  await expect(clusters).toHaveCount(week.clusters.length);
  // 第一簇展开：每条缺口的问题、来源工单、原因、日期，与 ✦ 草稿
  const first = week.clusters[0]!;
  const firstCard = clusters.first();
  await expect(firstCard).toContainText(`${first.name}×${first.gaps.length}`);
  await expect(firstCard).toContainText('政策规则 · 待客服主管审核');
  for (const gap of first.gaps) {
    const row = firstCard.getByRole('listitem').filter({ hasText: gap.question });
    await expect(row).toContainText(gap.ticketNumber);
    await expect(row).toContainText(gapReasonLabels[gap.reason]);
    await expect(row).toContainText(shanghai(gap.at).day);
  }
  const store = found.find((f) => f.gap.ticketNumber === first.gaps[0]!.ticketNumber)!.ticket.store;
  await expect(firstCard).toContainText('已自动起草');
  await expect(firstCard).toContainText(`${clusteredAt} · 依据 ${first.draft!.basis}`);
  await expect(firstCard).toContainText(
    `政策规则 · ${store.name}（${first.site}）· ${first.language === 'es' ? '西语' : '英语'} · 待客服主管审核后生效`,
  );
  // 其余收起：只出簇头
  for (const [i, cluster] of week.clusters.entries()) {
    if (i === 0) continue;
    await expect(clusters.nth(i)).toContainText(`${cluster.name}×${cluster.gaps.length}`);
    await expect(clusters.nth(i).getByRole('link')).toHaveCount(0);
  }
  await shot(page, testInfo, 'k13-1');

  // ④ 关联已有条目：搜真实的条目
  const link = topicOf(first).link;
  await firstCard.getByRole('button', { name: '关联已有条目' }).click();
  await page.getByPlaceholder('搜索条目').fill(link.search);
  await page.getByRole('button', { name: new RegExp(link.title) }).click();
  await expect(page.getByRole('button', { name: '关联', exact: true })).toBeEnabled();
  await settle(page.locator('[data-slot="popover-content"]'));
  await shot(page, testInfo, 'k29-4');
  await page.getByRole('button', { name: '取消' }).click();

  // 无需处理（最后一簇）：5 秒撤销，撤销后簇还在
  const last = week.clusters.at(-1)!;
  const dismissed = `已标记无需处理 · ${last.name}`;
  await clusters.last().getByRole('button', { name: '无需处理' }).click();
  await expect(page.getByText(dismissed)).toBeVisible();
  await expect(clusters).toHaveCount(week.clusters.length - 1);
  const undoToast = page.locator('[data-sonner-toast]').filter({ hasText: dismissed });
  await expect(undoToast).toHaveAttribute('data-mounted', 'true');
  await settle(undoToast);
  await shot(page, testInfo, 'k29-4-undo');
  await page.getByRole('button', { name: '撤销' }).click();
  await expect(clusters).toHaveCount(week.clusters.length);

  // 来源工单点得开（e2e 库里真有）
  const number = first.gaps[0]!.ticketNumber;
  await firstCard.getByRole('link', { name: number }).first().click();
  await expect(page).toHaveURL(new RegExp(`/tickets/${number}(\\?|$)`));
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

  // ② 超出每周上限：表头与「✦ AI 起草条目」，「最近」的日期在聚类之前
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  const over = overLimitWeek(found);
  await stubGaps(page, over);
  await page.goto('/knowledge?tab=gaps');
  await expect(tabs(page).nth(3)).toHaveText(`知识缺口${found.length}`);
  await expect(
    page.getByText(
      `上周 ${over.week!.gaps} 个缺口按问题聚成 ${over.week!.clusters} 类，${clusteredAt} 聚类后已自动起草前 ${KNOWLEDGE_GAP_DRAFTS_PER_WEEK} 类（每周最多 ${KNOWLEDGE_GAP_DRAFTS_PER_WEEK} 条）。`,
      { exact: false },
    ),
  ).toBeVisible();
  await expect(
    page.getByText(
      `${clusteredAt} 聚类 · 新增 ${over.week!.newClusters} 类 · 已自动起草前 ${KNOWLEDGE_GAP_DRAFTS_PER_WEEK} 类（每周最多 ${KNOWLEDGE_GAP_DRAFTS_PER_WEEK} 条）`,
      { exact: true },
    ),
  ).toBeVisible();
  await expect(clusters).toHaveCount(over.clusters.length);
  for (const [i, cluster] of over.clusters.entries()) {
    await expect(clusters.nth(i).getByRole('button', { name: 'AI 起草条目' })).toBeVisible();
    await expect(clusters.nth(i)).toContainText(`最近 ${shanghai(cluster.gaps[0]!.at).day}`);
    expect(Date.parse(cluster.gaps[0]!.at)).toBeLessThan(gapWeek().to);
  }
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
