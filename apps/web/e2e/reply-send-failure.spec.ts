import {
  currentMemberSchema,
  inboxQueueSchema,
  replyComposerSchema,
  ticketDetailSchema,
  ticketStatusLabels,
  type ChannelAlerts,
  type ComposerOutbound,
  type CurrentMember,
  type InboxQueue,
  type InboxQueueItem,
  type MyOutbound,
  type MyOutbounds,
  type ReplyComposer,
  type TicketDetail,
  type TicketMessage,
} from '@forcome/contracts';
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

/*
 * 回复框 I5 发送失败（待办 11；StatesInbox I5 ①–⑤，PRD I5、E-04、E-02、E-35、6.1 补充说明 8）。
 * 发信失败、结果不明、客户又来信在 e2e 里造不出来（Fake 邮箱当场发出），这里用接口桩把回复框接口的 lastOutbound 换成各种情形，
 * 其余照真的返回；「立即重试」「已发出」「重新发送」拦下请求核对请求体再给结果，不真的改示例数据。「重新发送」不带 confirmedResend
 * 的 400 打真的接口。离开页面后的浮层：在 P05 发一封（检查是真的，发送接口打桩给一个发信记录 id），再把「我的发信状态」接口打桩成
 * 失败——停在这张工单上不弹，点顶栏离开后弹。
 * 演示的工单照原型放（待办 11 第三轮）：①③④⑤、不可重试的失败与离开页面的浮层用 Sarah Mitchell 的查件工单（亚马逊，英语），
 * 正文是原型的 B 版、⑤ 的新来信是原型那句；② 用 Olivia Turner 的邮件工单（Shopify，support@forcome.com），正文是原型的 A 版。
 * 设 E2E_SHOTS=1 时把 1440 × 900 截图存到 .scratch/phase2-launch/shots/（与原型 I5 逐块核对，见待办 11 Comments）。
 */

const SARAH = 'Sarah Mitchell';
const OLIVIA = 'Olivia Turner';
/** 原型 Sarah 的 B 版（design/spec/data.py 的 sarah_B） */
const SARAH_BODY =
  "Hi Sarah,\n\nI'm sorry the tracking has been stuck. We're opening a trace with UPS on order 113-4567890-1234567 and we'll get back to you with the next step.\n\nBest regards,\nForcome Support";
/** 原型 Olivia 的 A 版正文（data.py 的 olivia_A、olivia_steps、olivia_end；图片与链接卡片纯文本回复里没有） */
const OLIVIA_BODY = [
  "Hi Olivia,\n\nThanks for the details. A drop in suction after a few weeks is almost always a clogged filter rather than a fault, so let's try this first:",
  '1. Twist the dust cup off and pull the HEPA filter straight out.\n2. Tap out the dust, rinse under cold water, and let it dry for 24 hours.\n3. Check that the rubber seal on the cup sits flat, then reassemble.',
  "If suction is still weak after the filter is fully dry, just reply to this email and we'll look at the next step together.\n\nBest regards,\nForcome Support",
].join('\n\n');

async function loginAs(page: Page, name: string): Promise<CurrentMember> {
  await page.goto('/dev-login');
  await page.getByRole('button', { name: new RegExp(name) }).click();
  await expect(page.getByRole('banner').getByText(name, { exact: true })).toBeVisible();
  const res = await page.request.get('/api/me');
  expect(res.ok()).toBe(true);
  return currentMemberSchema.parse(await res.json());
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

/** 北京时间的时刻，同回复框的写法：当天的只写「时:分」，不是当天的带「月-日」（零点前后跑也对得上） */
function hhmm(ms: number, now: number = Date.now()): string {
  const parts = (at: number) =>
    Object.fromEntries(
      new Intl.DateTimeFormat('zh-CN', {
        timeZone: 'Asia/Shanghai',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      })
        .formatToParts(new Date(at))
        .map((part) => [part.type, part.value]),
    ) as Record<'month' | 'day' | 'hour' | 'minute', string>;
  const at = parts(ms);
  const today = parts(now);
  const clock = `${at.hour}:${at.minute}`;
  return at.month === today.month && at.day === today.day
    ? clock
    : `${at.month}-${at.day} ${clock}`;
}

const iso = (ms: number) => new Date(ms).toISOString();

async function shot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  if (process.env.E2E_SHOTS !== '1') return;
  const dir = path.resolve(testInfo.project.testDir, '../../../.scratch/phase2-launch/shots');
  await page.screenshot({ path: path.join(dir, `${name}.png`) });
}

/** 原型里那位客户的需处理工单（Sarah 的查件、Olivia 的邮件工单），以及它此刻的回复框 */
async function pickTicket(
  page: Page,
  customer: string,
): Promise<{ item: InboxQueueItem; real: ReplyComposer }> {
  const queue = await queueOf(page);
  const item = queue.items.find((i) => i.customer.name === customer);
  test.skip(!item, `需处理里没有 ${customer} 的工单`);
  const real = await composerOf(page, item!.number);
  expect(real.open).toBe(true);
  expect(real.mailbox).not.toBeNull();
  return { item: item!, real };
}

/** 回复框接口打桩：lastOutbound（与可选的工单状态）换成给定的，其余照真的返回 */
async function stubComposer(
  page: Page,
  number: string,
  patch: (real: ReplyComposer) => Partial<ReplyComposer>,
): Promise<void> {
  await page.route(`**/api/inbox/tickets/${number}/reply`, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const real = replyComposerSchema.parse(await response.json());
    await route.fulfill({ response, json: { ...real, ...patch(real) } });
  });
}

function outbound(
  real: ReplyComposer,
  sender: { id: string; name: string } | null,
  patch: Partial<ComposerOutbound>,
): ComposerOutbound {
  const now = Date.parse(real.now);
  return {
    id: randomUUID(),
    status: 'queued',
    submittedAt: iso(now - 60_000),
    outbox: false,
    bounced: false,
    mailbox: real.mailbox ?? '',
    sender,
    customer: SARAH,
    body: SARAH_BODY,
    attempts: 1,
    attemptTimes: [iso(now - 60_000)],
    nextAttemptAt: null,
    reason: null,
    permanent: false,
    remedy: null,
    changedAt: iso(now - 60_000),
    resultUnknownAt: null,
    queuePosition: null,
    mailboxDownSince: null,
    heldBy: null,
    ...patch,
  };
}

/**
 * 状态框整段可见（待办 11 验收：失败原因与「SLA 继续计时」不靠悬停才看得全）：文字没有省略号、没有溢出，框也没有伸出底栏。
 * 中栏放不下时底栏把它换到按钮上方独占一行
 */
async function expectWhole(status: Locator): Promise<void> {
  const clipped = await status.evaluate((box) => {
    const footer = box.closest('[data-testid="reply-footer"]')!.getBoundingClientRect();
    const rect = box.getBoundingClientRect();
    const overflow = [box, ...box.querySelectorAll('div')].some(
      (el) =>
        el.scrollWidth > el.clientWidth + 1 || getComputedStyle(el).textOverflow === 'ellipsis',
    );
    return overflow || rect.left < footer.left - 1 || rect.right > footer.right + 1;
  });
  expect(clipped, '状态框被截断或伸出底栏').toBe(false);
}

/** 悬停置灰按钮（DisabledReason 外面那层），读浮出的说明 */
async function hoverReason(page: Page, button: Locator): Promise<Locator> {
  await button.locator('xpath=..').hover();
  return page.getByRole('tooltip');
}

let me: CurrentMember;

test.beforeEach(async ({ page }, testInfo) => {
  testInfo.setTimeout(testInfo.timeout + 90_000);
  me = await loginAs(page, '李婷');
  await waitForReplay(page);
});

// 回复框接口桩里取真实响应（route.fetch）时，排队或发送中的回复框每 5 秒在后台重取：用例结束时撤掉桩并忽略还在途中的，
// 否则这次重取被中断会报「route.fetch: Test ended」（与被测行为无关，同 channel-status.spec.ts）
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test('① 发送失败、等自动重试：状态框写原因与第几次，倒计时置灰并悬停说明，「立即重试」带 request_id，正文保留只读', async ({
  page,
}, testInfo) => {
  const { item, real } = await pickTicket(page, SARAH);
  const now = Date.parse(real.now);
  const last = outbound(real, me, {
    attempts: 1,
    attemptTimes: [iso(now - 60_000)],
    nextAttemptAt: iso(now + 48_000),
    reason: 'Gmail 返回错误（503）',
  });
  await stubComposer(page, item.number, () => ({ lastOutbound: last }));
  let retried: unknown = null;
  await page.route(`**/api/inbox/tickets/${item.number}/outbounds/${last.id}/retry`, (route) => {
    retried = route.request().postDataJSON();
    return route.fulfill({ json: { outboundId: last.id } });
  });

  await page.goto(`/inbox?ticket=${item.number}`);
  const composer = page.getByTestId('reply-composer');
  const status = composer.getByTestId('reply-send-status');
  await expect(status).toContainText(
    `${hhmm(now - 60_000)} 发送失败：Gmail 返回错误（503）· 草稿已保留`,
  );
  await expect(status).toContainText(
    `第 1 / 3 次自动重试 · 工单仍为「${ticketStatusLabels[real.ticketStatus]}」，SLA 继续计时`,
  );
  const countdown = composer.getByTestId('reply-countdown');
  await expect(countdown).toBeDisabled();
  await expect(countdown).toHaveText(/^\d{1,2} 秒后自动重试$/);
  await expect(composer.getByTestId('reply-body')).toHaveValue(SARAH_BODY);
  await expect(composer.getByTestId('reply-body')).toHaveAttribute('readonly', '');
  await expect(composer.getByRole('button', { name: '复制草稿' })).toBeVisible();
  await expect(composer.getByTestId('reply-send')).toHaveCount(0);
  await expectWhole(status);
  await shot(page, testInfo, '11-i5-1-retrying');
  const tooltip = await hoverReason(page, countdown);
  await expect(tooltip).toHaveText(
    /^正在倒计时，\d{1,2} 秒后自动重试；想马上发送请点「立即重试」$/,
  );
  await shot(page, testInfo, '11-i5-1-retrying-hover');

  await composer.getByRole('button', { name: '立即重试' }).click();
  await expect.poll(() => retried).toMatchObject({ memberId: me.id });
  expect((retried as { requestId: string }).requestId).toMatch(/^[0-9a-f-]{36}$/);
});

test('② 待发队列：置灰「邮箱恢复后自动发出」悬停写中断的邮箱与时刻，状态框写排第几；全站同时显示 G4 横幅', async ({
  page,
}, testInfo) => {
  const { item, real } = await pickTicket(page, OLIVIA);
  const now = Date.parse(real.now);
  const last = outbound(real, me, {
    customer: OLIVIA,
    body: OLIVIA_BODY,
    outbox: true,
    attempts: 0,
    attemptTimes: [],
    submittedAt: iso(now - 30_000),
    queuePosition: 2,
    mailboxDownSince: iso(now - 7 * 60_000),
  });
  await stubComposer(page, item.number, () => ({ lastOutbound: last }));
  // 原型 ②「全站顶部同时显示 G4 红色横幅」：那个邮箱的连接中断告警也打桩（同 channel-status.spec.ts）
  const alerts: ChannelAlerts = {
    alerts: [{ kind: 'gmail', targets: [real.mailbox!], since: iso(now - 7 * 60_000) }],
  };
  await page.route('**/api/channel/alerts', (route) => route.fulfill({ json: alerts }));
  await page.goto(`/inbox?ticket=${item.number}`);
  await expect(
    page.getByRole('alert').filter({ hasText: 'Gmail 连接中断，来信暂存队列' }),
  ).toContainText(`${hhmm(now - 7 * 60_000)} 起未收取`);
  const composer = page.getByTestId('reply-composer');
  const status = composer.getByTestId('reply-send-status');
  await expect(status).toContainText(
    `${hhmm(now - 30_000)} 已进待发队列：${real.mailbox} 连接中断 · 草稿已保留`,
  );
  await expect(status).toContainText(
    `恢复后按提交顺序自动发出，本封排第 2 · 工单仍为「${ticketStatusLabels[real.ticketStatus]}」，SLA 继续计时`,
  );
  await expect(composer.getByTestId('reply-body')).toHaveValue(OLIVIA_BODY);
  const button = composer.getByRole('button', { name: '邮箱恢复后自动发出' });
  await expect(button).toBeDisabled();
  await expectWhole(status);
  await shot(page, testInfo, '11-i5-2-outbox');
  await expect(await hoverReason(page, button)).toHaveText(
    `${real.mailbox} 连接中断（${hhmm(now - 7 * 60_000)} 起），邮箱恢复后按提交顺序自动发出`,
  );
  await shot(page, testInfo, '11-i5-2-outbox-hover');
});

test('③ 3 次自动重试均失败：主按钮「立即重试」，状态框写各次重试时刻与已通知发送人', async ({
  page,
}, testInfo) => {
  const { item, real } = await pickTicket(page, SARAH);
  const now = Date.parse(real.now);
  const times = [21, 20, 15, 0].map((m) => now - m * 60_000 - 30_000);
  const last = outbound(real, me, {
    status: 'failed',
    submittedAt: iso(times[0]!),
    attempts: 4,
    attemptTimes: times.map(iso),
    reason: 'Gmail 返回错误（503）',
  });
  await stubComposer(page, item.number, () => ({ lastOutbound: last }));
  await page.goto(`/inbox?ticket=${item.number}`);
  const composer = page.getByTestId('reply-composer');
  const status = composer.getByTestId('reply-send-status');
  await expect(status).toContainText(
    `${hhmm(times[3]!)} 发送失败：3 次自动重试均失败 · 草稿已保留`,
  );
  await expect(status).toContainText(
    `${times
      .slice(1)
      .map((at) => hhmm(at))
      .join('、')} 各重试一次 · 已站内通知发送人 · SLA 继续计时`,
  );
  await expect(composer.getByRole('button', { name: '立即重试' })).toBeEnabled();
  await expect(composer.getByRole('button', { name: '复制草稿' })).toBeVisible();
  await expectWhole(status);
  await shot(page, testInfo, '11-i5-3-exhausted');
});

test('③ 不可重试的失败（failed_permanent）：不给「立即重试」，状态框写原因与怎么办；草稿留在回复框里可以改，「发送」照常、「复制草稿」', async ({
  page,
}, testInfo) => {
  const { item, real } = await pickTicket(page, SARAH);
  const now = Date.parse(real.now);
  const remedy = '请管理员在「设置 · 渠道与店铺」把这个邮箱加回店铺后，再点「发送」';
  const last = outbound(real, me, {
    status: 'failed',
    reason: '发件邮箱已不在这个店铺里',
    permanent: true,
    remedy,
  });
  await stubComposer(page, item.number, () => ({ lastOutbound: last }));
  await page.goto(`/inbox?ticket=${item.number}`);
  const composer = page.getByTestId('reply-composer');
  const status = composer.getByTestId('reply-send-status');
  await expect(status).toContainText(
    `${hhmm(now - 60_000)} 发送失败：发件邮箱已不在这个店铺里 · 草稿已保留`,
  );
  await expect(status).toContainText(remedy);
  await expectWhole(status);
  await expect(composer.getByRole('button', { name: '立即重试' })).toHaveCount(0);
  await expect(composer.getByRole('button', { name: '复制草稿' })).toBeVisible();
  // 草稿原样保留（I5）：那封正文填在回复框里、可以改，「发送」照常可用；只是显示，不加编辑锁
  const body = composer.getByTestId('reply-body');
  await expect(body).toHaveValue(SARAH_BODY);
  await expect(body).not.toHaveAttribute('readonly', '');
  await expect(composer.getByTestId('reply-send')).toBeEnabled();
  await expect(composer.getByTestId('reply-outbound-status')).toHaveCount(0);
  expect((await composerOf(page, item.number)).editLock).toBeNull();
  await shot(page, testInfo, '11-i5-3-permanent');

  // 本机存着别的草稿时不覆盖（同恢复本机草稿，reply-draft.ts 的键）
  const draft = 'Hi Sarah,\n\nQuick update: UPS has opened the trace.';
  await page.evaluate(
    ([key, text]) =>
      localStorage.setItem(key!, JSON.stringify({ body: text, savedAt: Date.now() })),
    [`forcome.reply-draft.v1:${me.id}:${item.number}`, draft],
  );
  await page.reload();
  await expect(body).toHaveValue(draft);
});

test('④ 结果不明：「已发出」「重新发送」，重新发送先二次确认（默认焦点在取消），确认后带 confirmedResend；不带的真接口 400', async ({
  page,
}, testInfo) => {
  const { item, real } = await pickTicket(page, SARAH);
  const now = Date.parse(real.now);
  const last = outbound(real, me, {
    status: 'unknown',
    submittedAt: iso(now - 3 * 60_000),
    attemptTimes: [iso(now - 3 * 60_000)],
    resultUnknownAt: iso(now - 3 * 60_000),
    changedAt: iso(now - 60_000),
    reason: 'Gmail 接口超时',
  });
  await stubComposer(page, item.number, () => ({ lastOutbound: last }));
  let resent: unknown = null;
  let confirmed: unknown = null;
  await page.route(`**/api/ai/tickets/${item.number}/outbounds/${last.id}/resend`, (route) => {
    resent = route.request().postDataJSON();
    return route.fulfill({
      json: { outboundId: randomUUID(), mailbox: real.mailbox, outbox: false },
    });
  });
  await page.route(
    `**/api/inbox/tickets/${item.number}/outbounds/${last.id}/confirm-sent`,
    (route) => {
      confirmed = route.request().postDataJSON();
      return route.fulfill({ json: { outboundId: last.id } });
    },
  );

  await page.goto(`/inbox?ticket=${item.number}`);
  const composer = page.getByTestId('reply-composer');
  const status = composer.getByTestId('reply-send-status');
  await expect(status).toContainText(
    `${hhmm(now - 3 * 60_000)} 发送结果不明：可能已经发出，系统无法确认`,
  );
  await expect(status).toContainText(
    `Gmail 接口超时 · ${hhmm(now - 60_000)} 在「已发送」里没有查到这封 · 不会自动重发 · 已站内通知发送人`,
  );
  await expect(composer).toContainText(
    `请到 ${real.mailbox} 的「已发送」按收件人与时间核对。「已发出」：按回复已发出处理，结束 SLA，工单转等客户；「重新发送」用新的邮件编号再发一次。选之前工单保持「${ticketStatusLabels[real.ticketStatus]}」，SLA 继续计时。`,
  );
  await expectWhole(status);
  await shot(page, testInfo, '11-i5-4-unknown');

  await composer.getByRole('button', { name: '重新发送' }).click();
  const dialog = page.getByTestId('reply-resend-dialog');
  await expect(dialog).toContainText('重新发送这封回复？');
  await expect(dialog).toContainText(
    `Sarah Mitchell · ${hhmm(now - 3 * 60_000)} 第一次发送，结果不明`,
  );
  await expect(dialog).toContainText(
    `这封回复可能已经发出。重新发送后，Sarah Mitchell 可能收到两封内容相同的邮件；原来那封如果其实已经发出，不会撤回。建议先到 ${real.mailbox} 的「已发送」里按收件人与时间核对。`,
  );
  await expect(dialog.getByRole('button', { name: '取消' })).toBeFocused();
  await shot(page, testInfo, '11-i5-4-resend-confirm');
  await dialog.getByRole('button', { name: '重新发送' }).click();
  await expect.poll(() => resent).toMatchObject({ memberId: me.id, confirmedResend: true });
  await expect(page.getByText('回复已提交', { exact: true })).toBeVisible();

  await composer.getByRole('button', { name: '已发出' }).click();
  await expect.poll(() => confirmed).toMatchObject({ memberId: me.id });

  // 真接口：不带 confirmedResend 400（E-35）
  const refused = await page.request.post(
    `/api/ai/tickets/${item.number}/outbounds/${last.id}/resend`,
    { data: { requestId: randomUUID(), memberId: me.id } },
  );
  expect(refused.status()).toBe(400);
});

/** 原型 ⑤ 那封新来信的原文 */
const NEW_MAIL = "Actually, could you just refund me instead? I'd rather not wait for a trace.";

/**
 * ⑤ 的演示：李婷 2 分钟前提交的回复，1 分钟前客户又来了一封信（拦下它）。回复框与工单详情（P01 的收件箱工单、P05 的工单详情）都打桩：
 * 详情里补上这封新来信；triage 时工单按新来信回到分诊中（工单头、全程记录与状态流转补上这一步），否则工单状态不变
 */
async function stubHeld(page: Page, item: InboxQueueItem, real: ReplyComposer, triage: boolean) {
  const res = await page.request.get(`/api/tickets/${item.number}`);
  expect(res.ok()).toBe(true);
  const detail = ticketDetailSchema.parse(await res.json());
  const previous = detail.messages.filter((m) => m.direction === 'inbound').at(-1)!;
  const now = Date.parse(real.now);
  const arrivedAt = iso(now - 60_000);
  const letter: TicketMessage = {
    ...previous,
    id: randomUUID(),
    arrivedAt,
    body: NEW_MAIL,
    firstReplyAt: null,
    noReply: null,
    sla: previous.sla && {
      ...previous.sla,
      dueAt: iso(now - 60_000 + 24 * 3_600_000),
      result: 'pending',
    },
  };
  const last = outbound(real, me, {
    status: 'held_new_inbound',
    customer: previous.from.name || SARAH,
    heldBy: { messageId: letter.id, receivedAt: arrivedAt },
    submittedAt: iso(now - 2 * 60_000),
  });
  await stubComposer(page, item.number, () => ({
    lastOutbound: last,
    ...(triage ? { ticketStatus: 'triage' as const } : {}),
  }));
  const step = {
    at: arrivedAt,
    event: 'inbound' as const,
    from: detail.ticket.status,
    to: 'triage' as const,
    trigger: 'system' as const,
    actorName: '系统',
    closeReason: null,
  };
  const patch = (real: TicketDetail): TicketDetail => ({
    ...real,
    messages: [...real.messages, letter],
    ...(triage
      ? {
          ticket: { ...real.ticket, status: 'triage' },
          events: [...real.events, { kind: 'status', ...step }],
          statusFlow: [...real.statusFlow, step],
        }
      : {}),
  });
  for (const pathname of [`/api/tickets/${item.number}`, `/api/inbox/tickets/${item.number}`]) {
    await page.route(
      (url) => url.pathname === pathname,
      async (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        const response = await route.fetch();
        const real = ticketDetailSchema.loose().parse(await response.json());
        await route.fulfill({ response, json: patch(real) });
      },
    );
  }
  return { letter, last, sentAt: hhmm(now - 2 * 60_000), arrivedAt: hhmm(now - 60_000) };
}

test('⑤ 未发出 · 客户又来信，工单已回到分诊中（从通知点开到 P05）：卡片照原型原文写「工单已回到「分诊中」，AI 正在按新来信重新起草」，工单头同为分诊中', async ({
  page,
}, testInfo) => {
  const { item, real } = await pickTicket(page, SARAH);
  const { letter, sentAt, arrivedAt } = await stubHeld(page, item, real, true);
  await page.goto(`/tickets/${item.number}`);
  await expect(page.getByRole('main').getByText(ticketStatusLabels.triage).first()).toBeVisible();
  const card = page.getByTestId('reply-held-card');
  await expect(card).toContainText(`你 ${sentAt} 发送的回复没有发出`);
  await expect(card).toContainText('未发出 · 客户又来信');
  await expect(card).toContainText(`李婷 ${sentAt} 点发送`);
  await expect(card).toContainText(
    `${arrivedAt} 又来了一封信。系统在发出前核对到新来信，这封回复没有发出。工单已回到「分诊中」，AI 正在按新来信重新起草；你写的正文保留在这里。`,
  );
  await expect(card).toContainText('填回后照常编辑、检查再发送；不需要时不用处理');
  await expect(page.getByTestId('reply-outbound-status')).toHaveCount(0);
  await shot(page, testInfo, '11-i5-5-held-in-triage');

  await page.evaluate(() => window.scrollTo({ top: 0 }));
  await card.getByRole('button', { name: '查看新来信' }).click();
  await expect(page.locator(`[data-message-id="${letter.id}"]`)).toBeInViewport();
});

test('⑤ 未发出 · 客户又来信，工单不在分诊中（P01）：原因不写回到分诊中；「填回回复框」填回正文，「查看新来信」定位那封；别人只在底栏看到状态', async ({
  page,
  browser,
  baseURL,
}, testInfo) => {
  const { item, real } = await pickTicket(page, SARAH);
  expect(real.ticketStatus).not.toBe('triage');
  const { letter, last, sentAt, arrivedAt } = await stubHeld(page, item, real, false);
  await page.goto(`/inbox?ticket=${item.number}`);
  const card = page.getByTestId('reply-held-card');
  await expect(card).toContainText(`你 ${sentAt} 发送的回复没有发出`);
  await expect(card).toContainText(
    `${arrivedAt} 又来了一封信。系统在发出前核对到新来信，这封回复没有发出。你写的正文保留在这里。`,
  );
  await expect(card).not.toContainText('分诊中');
  await expect(page.getByTestId('reply-outbound-status')).toHaveCount(0);
  await shot(page, testInfo, '11-i5-5-held-not-triage');

  const thread = page.getByTestId('inbox-thread');
  await thread.evaluate((el) => el.scrollTo({ top: 0 }));
  await card.getByRole('button', { name: '查看新来信' }).click();
  await expect(page.locator(`[data-message-id="${letter.id}"]`)).toBeInViewport();
  await card.getByRole('button', { name: '填回回复框' }).click();
  await expect(page.getByTestId('reply-body')).toHaveValue(SARAH_BODY);
  await expect(page.getByTestId('reply-send')).toBeEnabled();
  await shot(page, testInfo, '11-i5-5-held-filled');
  // 填回即开始编辑：加锁、存草稿；清掉免得留给后面的用例
  await page.getByTestId('reply-body').fill('');
  await page.request.delete(`/api/inbox/tickets/${item.number}/edit-lock`);

  // 别人（陈晨）：没有卡片、拿不到正文，底栏写「未发出 · 客户又来信」
  const context = await browser.newContext({ baseURL });
  const other = await context.newPage();
  await loginAs(other, '陈晨');
  await stubComposer(other, item.number, () => ({ lastOutbound: { ...last, body: null } }));
  await other.goto(`/inbox?ticket=${item.number}`);
  await expect(other.getByTestId('reply-outbound-status')).toHaveText(
    `${sentAt} 发送 · 未发出 · 客户又来信`,
  );
  await expect(other.getByTestId('reply-held-card')).toHaveCount(0);
  // 回复框每 5 秒的后台重取可能正走在桩的 route.fetch 上：先撤桩再关（同 afterEach）
  await other.unrouteAll({ behavior: 'ignoreErrors' });
  await context.close();
});

/**
 * 离开页面后的浮层：在 P05 发一封（发送与轮询接口打桩，轮询返回 outbound 这个结果），停在这张工单上不弹，点顶栏「收件箱」离开后弹。
 * 返回浮层标题（离开前已核对不在）
 */
async function leaveAfterOutcome(
  page: Page,
  item: InboxQueueItem,
  outcome: Omit<MyOutbound, 'id' | 'ticketNumber' | 'customer'>,
  title: string,
) {
  const outboundId = randomUUID();
  await page.route(`**/api/ai/tickets/${item.number}/replies`, async (route) => {
    const real = await composerOf(page, item.number);
    return route.fulfill({ json: { outboundId, mailbox: real.mailbox, outbox: false } });
  });
  let polled = 0;
  await page.route(
    (url) => url.pathname === '/api/inbox/outbounds',
    (route) => {
      polled += 1;
      const url = new URL(route.request().url());
      expect(url.searchParams.get('ids')).toBe(outboundId);
      const body: MyOutbounds = {
        outbounds: [
          { id: outboundId, ticketNumber: item.number, customer: item.customer.name, ...outcome },
        ],
      };
      return route.fulfill({ json: body });
    },
  );

  // P05 发送后不自动打开下一张：停在这张工单上
  await page.goto(`/tickets/${item.number}`);
  const composer = page.getByTestId('reply-composer');
  await composer.getByTestId('reply-body').fill(SARAH_BODY);
  await composer.getByTestId('reply-send').click();
  const submitted = page.getByText('回复已提交', { exact: true });
  await expect(submitted).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => polled).toBeGreaterThan(0);
  // 结果已经取到，还停在这张工单上：不弹
  await page.waitForTimeout(1_000);
  await expect(page.getByText(title, { exact: true })).toHaveCount(0);
  // 发送接口打了桩，服务端没有发出后释放编辑锁：自己释放
  await page.request.delete(`/api/inbox/tickets/${item.number}/edit-lock`);
  // 失败是提交之后一阵子的事（自动重试用完要 21 分钟）：等「回复已提交」自己消失再离开，截图里不同时出现
  await expect(submitted).toHaveCount(0, { timeout: 15_000 });

  // 点顶栏离开（同一个页面会话）：弹浮层，不自动消失
  await page
    .getByRole('banner')
    .getByRole('link', { name: /^收件箱/ })
    .click();
  const toast = page.getByText(title, { exact: true });
  await expect(toast).toBeVisible();
  // 收件箱自动打开的那张工单回复框加载完再截图
  await expect(page.getByTestId('reply-composer')).toBeVisible();
  return toast;
}

test('离开页面后的浮层：停在这张工单上只在底栏写，离开后弹「发送失败」，带「立即重试」「回到工单」', async ({
  page,
}, testInfo) => {
  const { item } = await pickTicket(page, SARAH);
  const toast = await leaveAfterOutcome(
    page,
    item,
    {
      status: 'failed',
      outbox: false,
      attempts: 4,
      nextAttemptAt: null,
      reason: 'Gmail 返回错误（503）',
      permanent: false,
      remedy: null,
    },
    '发送失败：3 次自动重试均失败',
  );
  await expect(
    page.getByText(`${item.customer.name} · ${item.number} · 草稿已保留`, { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: '立即重试' })).toBeVisible();
  await shot(page, testInfo, '11-i5-leave-page-toast');
  await page.getByRole('button', { name: '回到工单' }).click();
  await expect(page).toHaveURL(new RegExp(`/tickets/${item.number}$`));
  await expect(toast).toHaveCount(0);
});

test('离开页面后的浮层 · 不可重试的失败：标题写原因，说明写怎么办，只带「回到工单」，不给「立即重试」', async ({
  page,
}, testInfo) => {
  const { item } = await pickTicket(page, SARAH);
  const remedy = '请管理员在「设置 · 渠道与店铺」把这个邮箱加回店铺后，再点「发送」';
  const toast = await leaveAfterOutcome(
    page,
    item,
    {
      status: 'failed',
      outbox: false,
      attempts: 1,
      nextAttemptAt: null,
      reason: '发件邮箱已不在这个店铺里',
      permanent: true,
      remedy,
    },
    '发送失败：发件邮箱已不在这个店铺里',
  );
  await expect(
    page.getByText(`${item.customer.name} · ${item.number} · ${remedy}`, { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: '立即重试' })).toHaveCount(0);
  await shot(page, testInfo, '11-i5-leave-page-toast-permanent');
  await page.getByRole('button', { name: '回到工单' }).click();
  await expect(page).toHaveURL(new RegExp(`/tickets/${item.number}$`));
  await expect(toast).toHaveCount(0);
});
