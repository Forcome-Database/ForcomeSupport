import {
  inboxTicketSchema,
  notificationListSchema,
  type InboxQueue,
  inboxQueueSchema,
  type InboxTicket,
} from '@forcome/contracts';
import { expect, test, type Page } from '@playwright/test';

/*
 * 重复联系的联调（合并期待办 14 与 16 对接后的验收项；PRD R-TK-03、7.4、AC-TK-01、AC-TK-05，原型 StatesInboxAI I29 ①）：
 * 坐席在回复框发结论性回复（真的经 Fake 店铺邮箱发出），客户再来信（经开发投信 POST /api/dev/fake-mail 投进 Fake 店铺邮箱，照示例来信带订单号，照常同步、
 * 按客户归并回原工单），走两遍：
 * - 第一遍：重复联系 1 次，工单优先级只升一级（普通 → 高），不因重复联系转人工（照真实流程起草，落待审草稿，合并期待办 21）、
 *   不提醒客服主管；
 * - 第二遍：重复联系 2 次，转人工（风险信号）并升为紧急，站内提醒客服主管「重复联系 2 次，已升为紧急」；中栏横幅
 *   「重复联系 2 次 · 已转人工」「同一问题第 3 次来信（上次结论性回复 MM-DD）」，右栏「重复联系 2 次」。
 * 用示例工单 Ethan Brooks（亚马逊 US，Forcome Direct 的 Gmail 进线邮箱，英语，等客户；别的用例不用它）。不用 163 企业邮箱的店铺：
 * 它的「已发送」每 5 分钟才同步一次（ADR 0015），我方回复要等几分钟才出现。计数在归并时写、流水线（Fake 模型）读，都不用接口桩。
 * 会改这张工单的状态：在 e2e 库里跑（每次 pnpm test:e2e 重建），不在共用开发库里重复执行。
 */

const CUSTOMER = 'Ethan Brooks';

async function loginAs(page: Page, name: string): Promise<void> {
  await page.goto('/dev-login');
  await page.getByRole('button', { name: new RegExp(name) }).click();
  await expect(page.getByRole('banner').getByText(name, { exact: true })).toBeVisible();
}

async function queueOf(page: Page): Promise<InboxQueue> {
  const res = await page.request.get('/api/inbox/queue?segment=all');
  expect(res.ok()).toBe(true);
  return inboxQueueSchema.parse(await res.json());
}

async function ticketOf(page: Page, number: string): Promise<InboxTicket> {
  const res = await page.request.get(`/api/inbox/tickets/${number}`);
  expect(res.ok()).toBe(true);
  return inboxTicketSchema.parse(await res.json());
}

const middle = (page: Page) => page.getByTestId('inbox-middle');

async function openTicket(page: Page, number: string): Promise<void> {
  await page.goto(`/inbox?segment=all&ticket=${number}`);
  await expect(middle(page).getByText(number, { exact: true })).toBeVisible();
}

/** 在回复框写好、选「结论性回复」后发出，等它真的发出并同步回来（回复卡带发送人） */
async function sendConclusive(page: Page, number: string, body: string): Promise<void> {
  const sent = async () =>
    (await ticketOf(page, number)).messages.filter(
      (m) =>
        m.direction === 'outbound' &&
        m.reply?.sender?.name === '李婷' &&
        m.reply.replyType === 'conclusive',
    ).length;
  const before = await sent();
  await openTicket(page, number);
  const composer = middle(page).getByTestId('reply-composer');
  await composer.getByTestId('reply-type').click();
  await page.getByRole('option', { name: /^结论性回复/ }).click();
  await composer.getByTestId('reply-body').fill(body);
  await composer.getByTestId('reply-send').click();
  await expect(page.getByText('回复已提交', { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect.poll(sent, { timeout: 90_000, intervals: [2_000] }).toBe(before + 1);
}

/** 亚马逊买家消息的正文（同示例来信：Begin / End message 之间是留言，末尾带订单号，按订单归并回原工单） */
const amazonText = (body: string, order: string | null) =>
  [
    '------------- Begin message -------------',
    '',
    body,
    '',
    '------------- End message -------------',
    ...(order ? ['', `Order ID: ${order}`] : []),
  ].join('\n');

/**
 * 客户再来信（开发投信进店铺邮箱的收件箱），等它归入原工单、流水线跑完（工单落到 expectedStatus：没有风险信号时起草、待审草稿，
 * 命中重复联系时转人工）且计了这一次
 */
async function customerWritesAgain(
  page: Page,
  ticket: InboxTicket,
  text: string,
  expectedCount: number,
  expectedStatus: 'draft_review' | 'handoff',
): Promise<InboxTicket> {
  const letter = ticket.messages.find((m) => m.direction === 'inbound')!;
  const res = await page.request.post('/api/dev/fake-mail', {
    data: {
      mailbox: ticket.mailbox,
      folder: 'inbox',
      from: { name: CUSTOMER, address: letter.from.address },
      to: [ticket.mailbox],
      subject: `Re: ${ticket.ticket.subject}`,
      text: amazonText(text, ticket.ticket.orderNumber),
      messageId: `<ethan.brooks.repeat-${expectedCount}-${Date.now()}@marketplace.amazon.com>`,
    },
  });
  expect(res.status(), await res.text()).toBe(202);
  let latest = ticket;
  await expect
    .poll(
      async () => {
        latest = await ticketOf(page, ticket.ticket.number);
        return [latest.head.repeatContactCount, latest.ticket.status];
      },
      { timeout: 120_000, intervals: [2_000] },
    )
    .toEqual([expectedCount, expectedStatus]);
  return latest;
}

/** 北京时间的「MM-DD」 */
const monthDay = (iso: string) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(iso));

test('结论性回复 → 客户再来信走两遍：第一遍只升一级；第二遍转人工、升为紧急、提醒客服主管，横幅带上次结论性回复的日期', async ({
  page,
}) => {
  test.setTimeout(420_000);
  await loginAs(page, '李婷');
  let number = '';
  await expect(async () => {
    const found = (await queueOf(page)).items.find((item) => item.customer.name === CUSTOMER);
    expect(found, `收件箱里还没有 ${CUSTOMER}`).toBeDefined();
    number = found!.number;
  }).toPass({ timeout: 120_000 });
  const start = await ticketOf(page, number);
  expect(start.head.repeatContactCount).toBe(0);
  expect(start.head.priority).toBe('normal');

  // 第一遍：结论性回复 → 客户再来信，重复联系 1 次：普通升到高，不因重复联系转人工（照常起草，落待审草稿）、不提醒客服主管
  await sendConclusive(
    page,
    number,
    'Hi Ethan,\n\nThe cable only charges with the adapter that came in the box. Plug it into that adapter and the vacuum will charge fully in about 4 hours.\n\nBest regards,\nForcome Support',
  );
  const once = await customerWritesAgain(
    page,
    start,
    'I used the adapter from the box and it still does not charge.',
    1,
    'draft_review',
  );
  expect(once.head.priority).toBe('high');
  expect(once.handoff?.reason).not.toBe('risk_signal');
  await openTicket(page, number);
  await expect(
    middle(page).getByTestId('handoff-banner').filter({ hasText: '重复联系' }),
  ).toHaveCount(0);
  await expect(page.getByTestId('inbox-repeat-contacts')).toHaveText(/^重复联系 1 次 · /);

  // 第二遍：再一封结论性回复 → 客户再来信，重复联系 2 次：转人工（风险信号）、升为紧急
  await sendConclusive(
    page,
    number,
    'Hi Ethan,\n\nPlease try a different wall outlet. With the original adapter the cable charges the vacuum normally.\n\nBest regards,\nForcome Support',
  );
  const twice = await customerWritesAgain(
    page,
    once,
    'Still not charging. This is the third time I am writing.',
    2,
    'handoff',
  );
  expect(twice.head.priority).toBe('urgent');
  expect(twice.handoff?.reason).toBe('risk_signal');
  expect(twice.handoff?.signals.map((hit) => hit.code)).toEqual(['repeat_contact']);
  const lastConclusive = twice.handoff?.lastConclusiveReplyAt;
  expect(lastConclusive).toBeDefined();

  await openTicket(page, number);
  const banner = middle(page).getByTestId('handoff-banner');
  await expect(banner).toHaveAttribute('data-tone', 'warning');
  await expect(banner).toContainText('重复联系 2 次 · 已转人工');
  await expect(banner).toContainText(
    `同一问题第 3 次来信（上次结论性回复 ${monthDay(lastConclusive!)}）`,
  );
  await expect(middle(page).getByTestId('inbox-meta')).toContainText('紧急');
  await expect(page.getByTestId('inbox-repeat-contacts')).toHaveText(/^重复联系 2 次 · /);

  // 客服主管周敏收到站内提醒（只这一次：第一遍没有）
  await loginAs(page, '周敏');
  const res = await page.request.get('/api/notifications');
  expect(res.ok()).toBe(true);
  const notices = notificationListSchema
    .parse(await res.json())
    .items.filter((n) => n.type === 'repeat_contact_urgent' && n.object?.label === number);
  expect(notices.map((n) => [n.title, n.body])).toEqual([
    ['重复联系 2 次，已升为紧急', `${CUSTOMER} · 结论性回复后第 2 次来信`],
  ]);
});
