import {
  inboxQueueSchema,
  inboxTicketSchema,
  riskSignalSettingsSchema,
  type InboxTicket,
  type RiskSignalCode,
  type RiskSignalSettings,
  type RiskSignalSettingsUpdate,
} from '@forcome/contracts';
import { expect, test, type Page } from '@playwright/test';

/*
 * P03 转人工原因横幅与系统标签「安全事故」的端到端（合并期待办 16；PRD 7.4、R-RS，原型 TicketEscalated、I29 ①；AC-AI-35）。
 * 示例来信的留言是主题、不含风险关键词，所以经开发接口（POST /api/dev/risk-samples）给三张转人工的示例工单各投一封客户的跟进来信：
 * worker 照常收信、按订单归并进原工单、进分诊中，流水线（Fake 模型）计算 ① 的代码风险信号命中后转人工。横幅、优先级、系统标签都是
 * 真实处理的结果，不用接口桩：
 * - 平台风险（Mateo Rivas，原型 TicketEscalated）：横幅「命中风险信号：平台风险 · 差评威胁 · 已转人工」，原因行引这封来信的原文
 *   片段（命中的「reseña negativa」）与来源「关键词规则」；优先级紧急；会话里的这封来信含这段原文；
 * - 安全事故（Olivia Turner）：横幅「安全事故 · 已转人工，已通知客服主管与售后负责人」，标签行有系统标签「安全事故」，坐席看到的带锁；
 *   优先级紧急；
 * - 高价值（Marcus Lee）：示例订单都不到 $300，客服主管先把 K15 的阈值改到 $50 再投（用完改回原值），横幅「高价值 · 已转人工」
 *   「累计消费 $59.99，超过阈值 $50」，优先级高。
 * 模型一侧的判定第 18 张已接上：Fake 分诊只报关键词清单里没有的说法（ai/fake-triage.ts），这三封的来源仍只有「关键词规则」。重复联系是真实计数（第 14 张接上）：「另：重复联系 N 次」按工单头的次数断言——
 * 全量跑时前面的用例可能已在这张工单上发过结论性回复（重复联系两遍的联调见 repeat-contact.spec.ts）。
 * 可在开发测试环境重复执行：样例来信按种类去重，处理过的直接比对；阈值与开关取当时的值，用完改回。
 */

async function loginAs(page: Page, name: string): Promise<void> {
  await page.goto('/dev-login');
  await page.getByRole('button', { name: new RegExp(name) }).click();
  await expect(page.getByRole('banner').getByText(name, { exact: true })).toBeVisible();
}

type Sample = 'platform_risk' | 'safety_incident' | 'high_value';

/** 示例工单（客户与主题）在收件箱「全部」里的工单号；还没回放出来为空 */
async function numberOf(page: Page, customer: string): Promise<string | null> {
  const res = await page.request.get('/api/inbox/queue?segment=all');
  expect(res.ok()).toBe(true);
  const queue = inboxQueueSchema.parse(await res.json());
  return queue.items.find((item) => item.customer.name === customer)?.number ?? null;
}

async function inboxTicket(page: Page, number: string): Promise<InboxTicket> {
  const res = await page.request.get(`/api/inbox/tickets/${number}`);
  expect(res.ok()).toBe(true);
  return inboxTicketSchema.parse(await res.json());
}

/**
 * 投一封风险样例来信，等它归并进原工单、流水线处理完：工单转人工、横幅的命中是这一类。
 * 原工单要先回放出来（否则样例来信先建了工单，示例来信后到又走一遍流水线）
 */
async function deliverSample(page: Page, kind: Sample, code: RiskSignalCode): Promise<InboxTicket> {
  test.setTimeout(240_000);
  const customer = (
    {
      platform_risk: 'Mateo Rivas',
      safety_incident: 'Olivia Turner',
      high_value: 'Marcus Lee',
    } satisfies Record<Sample, string>
  )[kind];
  let number: string | null = null;
  await expect(async () => {
    number = await numberOf(page, customer);
    expect(number, `${customer} 的示例工单还没回放出来`).not.toBeNull();
  }).toPass({ intervals: [3_000], timeout: 90_000 });
  const res = await page.request.post('/api/dev/risk-samples', { data: { kind } });
  expect(res.status()).toBe(202);
  expect(await res.json()).toEqual({ customer });
  let ticket: InboxTicket | null = null;
  await expect(async () => {
    ticket = await inboxTicket(page, number!);
    expect(ticket.ticket.status).toBe('handoff');
    expect(ticket.handoff?.signals.map((hit) => hit.code)).toEqual([code]);
  }).toPass({ intervals: [3_000], timeout: 120_000 });
  return ticket!;
}

const banner = (page: Page) => page.getByTestId('handoff-banner');
const meta = (page: Page) => page.getByTestId('inbox-meta');

async function openInInbox(page: Page, number: string): Promise<void> {
  await page.goto(`/inbox?segment=all&ticket=${number}`);
  await expect(meta(page)).toContainText(number);
}

test('平台风险：Mateo Rivas 的跟进来信含「reseña negativa」→ 转人工、紧急，横幅引这封来信的原文与来源「关键词规则」', async ({
  page,
}) => {
  await loginAs(page, '李婷');
  const ticket = await deliverSample(page, 'platform_risk', 'platform_risk');
  const hit = ticket.handoff!.signals[0]!;
  expect(hit).toMatchObject({ source: 'keyword', topic: '差评威胁' });
  expect(hit.excerpt).toContain('reseña negativa');
  expect(ticket.head.priority).toBe('urgent');

  await openInInbox(page, ticket.ticket.number);
  await expect(banner(page)).toHaveAttribute('data-tone', 'danger');
  await expect(banner(page)).toContainText('命中风险信号：平台风险 · 差评威胁 · 已转人工');
  await expect(banner(page)).toContainText(`原文「${hit.excerpt}」· 关键词规则 · `);
  // 重复联系是真实计数：前面的用例（全量跑时如 approvals.spec.ts）在这张工单上发过结论性回复，这封就计一次，横幅末尾写
  // 「；另：重复联系 N 次」；没回过（单独跑）为 0，不写「另：」
  const repeat = ticket.head.repeatContactCount;
  await expect(banner(page)).toHaveText(
    repeat > 0 ? new RegExp(`；另：重复联系 ${repeat} 次$`) : /^(?![\s\S]*另：)/,
  );
  await expect(meta(page)).toContainText('转人工');
  await expect(meta(page)).toContainText('紧急');
  // 横幅引的原文就在会话里那封来信中（片段两头的「…」是省略号）
  await expect(page.getByTestId('inbox-thread')).toContainText(hit.excerpt.replace(/^…|…$/g, ''));
});

test('安全事故：Olivia Turner 的跟进来信含「it started to smoke」→ 转人工、紧急，打系统标签「安全事故」，坐席看到的带锁', async ({
  page,
}) => {
  await loginAs(page, '李婷');
  const ticket = await deliverSample(page, 'safety_incident', 'safety_incident');
  const hit = ticket.handoff!.signals[0]!;
  expect(hit.excerpt).toContain('it started to smoke');
  expect(ticket.head.priority).toBe('urgent');
  expect(ticket.systemTags).toEqual(['safety_incident']);

  await openInInbox(page, ticket.ticket.number);
  await expect(banner(page)).toHaveAttribute('data-tone', 'danger');
  await expect(banner(page)).toContainText('安全事故 · 已转人工，已通知客服主管与售后负责人');
  await expect(banner(page)).toContainText(
    `原文「${hit.excerpt}」· 关键词规则 · 已打系统标签「安全事故」，坐席不能去掉；不起草`,
  );
  await expect(meta(page)).toContainText('紧急');
  const tag = page.getByTestId('system-tag');
  await expect(tag).toHaveText('安全事故');
  await expect(tag.getByRole('img', { name: '系统标签，坐席不能去掉' })).toBeVisible();
  await expect(tag.getByRole('button')).toHaveCount(0);
});

const RISK_SETTINGS = '/api/settings/rules/risk-signals';

async function riskSettings(page: Page): Promise<RiskSignalSettings> {
  const res = await page.request.get(RISK_SETTINGS);
  expect(res.ok()).toBe(true);
  return riskSignalSettingsSchema.parse(await res.json());
}

/** K15 的可改项：按当时的设置改其中几项，整份提交 */
async function saveRiskSettings(
  page: Page,
  change: Pick<RiskSignalSettingsUpdate, 'highValueEnabled' | 'highValueThresholdUsd'>,
): Promise<void> {
  const current = await riskSettings(page);
  const row = (code: RiskSignalCode) => current.signals.find((s) => s.code === code)!;
  const update: RiskSignalSettingsUpdate = {
    version: current.version,
    repeatContactEnabled: row('repeat_contact').enabled,
    predraft: {
      platform_risk: row('platform_risk').predraft ?? true,
      repeat_contact: row('repeat_contact').predraft ?? true,
      high_value: row('high_value').predraft ?? true,
      human_requested: row('human_requested').predraft ?? true,
    },
    ...change,
  };
  const res = await page.request.put(RISK_SETTINGS, { data: update });
  expect(res.ok()).toBe(true);
}

test('高价值：客服主管把阈值改到 $50，Marcus Lee（累计消费 $59.99）的跟进来信 → 转人工、优先级高，横幅写累计消费与阈值', async ({
  page,
}) => {
  await loginAs(page, '周敏');
  const before = await riskSettings(page);
  const original = {
    highValueEnabled: before.signals.find((s) => s.code === 'high_value')!.enabled,
    highValueThresholdUsd: before.highValueThresholdUsd,
  };
  await saveRiskSettings(page, { highValueEnabled: true, highValueThresholdUsd: 50 });
  let ticket: InboxTicket;
  try {
    ticket = await deliverSample(page, 'high_value', 'high_value');
  } finally {
    await saveRiskSettings(page, original);
  }
  expect(ticket.handoff!.signals[0]!.highValue).toEqual({
    basis: 'lifetime',
    amountUsd: '59.99',
    thresholdUsd: 50,
  });
  expect(ticket.head.priority).toBe('high');

  await openInInbox(page, ticket.ticket.number);
  await expect(banner(page)).toHaveAttribute('data-tone', 'warning');
  await expect(banner(page)).toContainText('高价值 · 已转人工');
  await expect(banner(page)).toContainText('累计消费 $59.99，超过阈值 $50');
  await expect(meta(page)).toContainText('转人工');
});
