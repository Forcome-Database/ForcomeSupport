import {
  BACKGROUND_REQUEST_HEADER,
  noReplyMessages,
  ticketDetailSchema,
  ticketListSchema,
  type TicketDetail,
  type TicketListItem,
} from '@forcome/contracts';
import { expect, test, type Page } from '@playwright/test';

/*
 * P05 工单详情与标记无需回复（待办 17；PRD P05「第一阶段」、I18 与补充小样③–⑧）：
 * worker 启动时 Fake Gmail 回放示例来信与我方回复，Oliver Grant 的致谢来信、Valeria Ríos 的来信归并后由李婷按示例时刻
 * 标记无需回复（示例回放，非生产环境）。P04 点击行进 P05 随待办 18，这里按工单号直接打开。
 * 开发测试环境长期运行，用例要能重复执行：真的「标记无需回复」只做在转人工的 James Walker 上，并在 5 秒内撤销，状态回到转人工
 * （事件行是历史，每跑一次多两行）；失败浮层、G7 数据范围横幅用接口桩（按 contracts 的模式解析真实响应）。
 * 示例邮件按整天平移到回放当天（时分不变），平移天数从接口读；不重放来信时数据一天天变旧，状态按时限比出来。
 * 待办 02 起新建与新来信进分诊中、流水线桩转人工；worker 回放时来信与「已发送」几乎同时到，同一封来信可能先转人工再识别到回复，
 * 也可能在分诊中就识别到回复（6.1 分诊中 · 回复发出），全程的前几步不固定，只核对确定的几步。
 */

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

const DAY = 86_400_000;
/** 夹具里 James Walker 的最近来信（演示数据的 09-10 08:15） */
const JAMES_FIXTURE_LAST_IN = Date.parse('2026-09-10T08:15:00+08:00');
/** Oliver Grant 的致谢来信（被标记无需回复、工单已解决，7 天无来信自动关闭） */
const OLIVER_FIXTURE_LAST_IN = Date.parse('2026-09-10T09:00:00+08:00');
/** 李婷标记无需回复、Oliver 的工单进入已解决的时刻（7 天从这时起算，R-TK-05） */
const OLIVER_FIXTURE_RESOLVED = Date.parse('2026-09-10T09:05:00+08:00');

async function loginAs(page: Page, name: string): Promise<void> {
  await page.goto('/dev-login');
  await page.getByRole('button', { name: new RegExp(name) }).click();
  await expect(page.getByRole('banner').getByText(name, { exact: true })).toBeVisible();
}

/**
 * 某位客户的工单；worker 刚启动时可能还没回放、归并完（几天的邮件在几秒内处理，标记在第三封归并之后），
 * 等到它出现并满足 ready
 */
async function ticketOf(
  page: Page,
  customer: string,
  ready: (ticket: TicketListItem) => boolean = () => true,
): Promise<TicketListItem> {
  let found: TicketListItem | undefined;
  await expect(async () => {
    const res = await page.request.get('/api/tickets');
    expect(res.ok()).toBe(true);
    const { tickets } = ticketListSchema.parse(await res.json());
    found = tickets.find((ticket) => ticket.customer.name === customer);
    expect(found && ready(found)).toBe(true);
  }).toPass({ timeout: 60_000 });
  return found!;
}

/** 示例数据平移的天数：James Walker 的最近来信与夹具之差 */
async function replayShiftDays(page: Page): Promise<number> {
  const james = await ticketOf(page, 'James Walker');
  return Math.round((Date.parse(james.lastInboundAt) - JAMES_FIXTURE_LAST_IN) / DAY);
}

const timeline = (page: Page) => page.getByTestId('timeline');
const inboundCards = (page: Page) => timeline(page).getByTestId('timeline-inbound');
const eventRows = (page: Page) => timeline(page).getByTestId('timeline-event');
const head = (page: Page) => page.getByTestId('ticket-meta');
const markButton = (page: Page) => page.getByRole('button', { name: '标记无需回复' });

async function openDetail(page: Page, number: string): Promise<void> {
  await page.goto(`/tickets/${number}`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
}

test('坐席打开 Oliver Grant 的工单：全程记录、工单信息、订单、SLA 结果与状态流转（I18 ①）', async ({
  page,
}) => {
  await loginAs(page, '李婷');
  const days = await replayShiftDays(page);
  // 第三封（致谢）归并、标记之后：最近来信是它，状态已解决（数据变旧时已关闭）
  const oliver = await ticketOf(
    page,
    'Oliver Grant',
    (ticket) =>
      Date.parse(ticket.lastInboundAt) === OLIVER_FIXTURE_LAST_IN + days * DAY &&
      (ticket.status === 'resolved' || ticket.status === 'closed'),
  );
  await openDetail(page, oliver.number);

  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Charger cable not working');
  // 已解决 7 天无来信自动关闭（从进入已解决起算）；数据变旧时已按时关闭
  const resolvedUntil = OLIVER_FIXTURE_RESOLVED + (days + 7) * DAY;
  const closed = Date.now() >= resolvedUntil;
  await expect(head(page)).toContainText(oliver.number);
  await expect(head(page)).toContainText('客户 Oliver Grant');
  await expect(head(page)).toContainText('订单 204-5566778-9900112');
  if (Date.now() < resolvedUntil - 2 * 60_000) {
    await expect(head(page)).toContainText(
      /\d{2}-\d{2} 09:05 已解决，7 天无来信将于 \d{2}-\d{2} 自动关闭/,
    );
  }
  // 客户名不是链接，标题区没有第一期不存在的按钮
  await expect(page.getByRole('link', { name: 'Oliver Grant' })).toHaveCount(0);
  for (const name of ['重新打开', '合并', '内部备注', '导出记录']) {
    await expect(page.getByRole('button', { name })).toHaveCount(0);
  }
  // 可回复（合并期待办 10，第一期的只读随之删掉）：未关闭的工单在全程记录卡下方出回复框，已解决照出，已关闭的不出
  await expect(page.getByTestId('reply-composer')).toHaveCount(oliver.status === 'closed' ? 0 : 1);

  // 全程记录：三封来信（亚马逊买家消息）、两封我方回复；第三封被李婷标记。示例的我方回复是回放「已发送」识别到的、没有发信记录，
  // 我方回复卡（合并期待办 14，I24 ③）写邮箱地址与灰色「系统外回复」，不再写「我方 · 经亚马逊买家消息」
  await expect(inboundCards(page)).toHaveCount(3);
  await expect(inboundCards(page).first()).toContainText(/亚马逊买家消息 · 10:12/);
  await expect(inboundCards(page).first()).toContainText("Hi, the charger cable doesn't work.");
  await expect(inboundCards(page).first()).not.toContainText('Order');
  const outbound = timeline(page).getByTestId('timeline-outbound');
  await expect(outbound).toHaveCount(2);
  await expect(outbound.first()).toContainText('amz-direct@forcome.com10:40系统外回复');
  await expect(inboundCards(page).nth(2)).toContainText('Thanks, the new cable works!');
  await expect(inboundCards(page).nth(2).getByTestId('no-reply-mark')).toHaveText(
    '无需回复 · 李婷 · 09:05',
  );
  // 已解决的工单没有未回复来信，没有「标记无需回复」
  await expect(markButton(page)).toHaveCount(0);
  await expect(timeline(page).getByTestId('day-separator').first()).toHaveText(
    /^\d{2}-\d{2} 周[一二三四五六日]$/,
  );
  await expect(eventRows(page).first()).toContainText('系统新建工单，状态「分诊中」');
  await expect(eventRows(page)).toContainText([
    '识别到我方回复，转「等客户」',
    '新来信，回到「分诊中」',
    '工单转「转人工」',
    '李婷标记无需回复，转「已解决」',
  ]);

  // 分段筛选：仅消息没有事件行，仅事件没有消息卡
  await page.getByRole('radio', { name: '仅消息' }).click();
  await expect(eventRows(page)).toHaveCount(0);
  await expect(inboundCards(page)).toHaveCount(3);
  await page.getByRole('radio', { name: '仅事件' }).click();
  await expect(inboundCards(page)).toHaveCount(0);
  await expect(eventRows(page).first()).toBeVisible();
  await page.getByRole('radio', { name: '全部' }).click();
  await expect(inboundCards(page)).toHaveCount(3);

  const info = page.getByTestId('ticket-info');
  for (const text of [
    '店铺Forcome Direct',
    '站点CA',
    '渠道亚马逊',
    '来源客户',
    '进线邮箱amz-direct@forcome.com',
    '订单号204-5566778-9900112',
  ]) {
    await expect(info).toContainText(text);
  }

  const order = page.getByTestId('ticket-order-card');
  await expect(order).toContainText(/平台镜像 · 最近同步 /);
  for (const text of [
    '已发货',
    '更新于 08-26',
    '车载吸尘器 V2 黑色 ×1',
    'CA$67.99（≈ $49.99）',
    '履约方式MFN（自发货）',
    '承诺送达08-27',
    'Toronto, ON, CA',
    'Canada Post 7316204855219087',
  ]) {
    await expect(order).toContainText(text);
  }

  const sla = page.getByTestId('ticket-sla');
  await expect(sla).toContainText('亚马逊 24 小时');
  await expect(sla.getByTestId('sla-line')).toHaveText([
    /10:12 来信首次回复 28m达标$/,
    /08:58 来信首次回复 6h 32m达标$/,
    /09:00 来信无需回复 · 李婷不计$/,
  ]);

  // 状态流转（D-32 ③④）：默认只显示最后 3 步，正常分诊不单列、触发记到下一步的旁注上；展开后看全程，最后是预计的关闭
  const flowCard = page.getByTestId('ticket-flow');
  const flow = flowCard.getByTestId('flow-step');
  if (closed) {
    await expect(flow).toHaveText([
      /^转人工新来信\d{2}-\d{2} 09:00$/,
      /^已解决标记无需回复\d{2}-\d{2} 09:05$/,
      /^已关闭7 天无来信 · 已解决后无来信\d{2}-\d{2} 09:05$/,
    ]);
  } else {
    await expect(flowCard).toContainText(/预计 \d{2}-\d{2} 自动关闭/);
    await expect(flow).toHaveText([
      /^等客户识别到我方回复\d{2}-\d{2} 15:30$/,
      /^转人工新来信\d{2}-\d{2} 09:00$/,
      /^已解决标记无需回复\d{2}-\d{2} 09:05$/,
    ]);
  }
  await flowCard.getByRole('button', { name: /^展开全程 · 共 \d+ 步$/ }).click();
  await expect(flow.first()).toHaveText(/^(转人工|分诊中)新建\d{2}-\d{2} 10:12$/);
  if (!closed) await expect(flow.last()).toHaveText(/^已关闭预计 \d{2}-\d{2} 自动$/);
});

test('坐席标记无需回复 → 工单转已解决 → 5 秒内撤销，回到转人工（AC-P1-01）', async ({ page }) => {
  await loginAs(page, '李婷');
  // 流水线桩转人工（待办 02）；worker 刚启动时可能还在分诊中，等它转人工
  const james = await ticketOf(page, 'James Walker', (ticket) => ticket.status !== 'triage');
  test.skip(james.status !== 'handoff', '示例工单已不在转人工，先重放来信再跑');
  await openDetail(page, james.number);
  const card = inboundCards(page).filter({ hasText: 'James Walker' }).last();
  // 转人工不按时关闭：元信息没有自动关闭
  await expect(head(page)).not.toContainText('自动关闭');
  await expect(page.getByRole('heading', { level: 1 }).locator('..')).toContainText('转人工');

  await card.getByRole('button', { name: '标记无需回复' }).click();
  await expect(page.getByText('已标记无需回复 · 工单转已解决')).toBeVisible();
  // 撤销窗口只有 5 秒：中间的核对用 soft，失败了也照样撤销（开发测试环境长期运行，不能留下被标记的 James）。
  // 标记与来信不在同一天时写日期（「无需回复 · 李婷 · 09-10 09:05」）
  const soft = { timeout: 1_500 };
  await expect
    .soft(card.getByTestId('no-reply-mark'), '卡上写标记人与时刻')
    .toHaveText(/^无需回复 · 李婷 · (\d{2}-\d{2} )?\d{2}:\d{2}$/, soft);
  await expect
    .soft(page.getByRole('heading', { level: 1 }).locator('..'), '工单转已解决')
    .toContainText('已解决', soft);
  await expect
    .soft(eventRows(page).last(), '事件行')
    .toContainText('李婷标记无需回复，转「已解决」', soft);
  await expect
    .soft(page.getByTestId('ticket-sla').getByTestId('sla-line').last(), 'SLA 不计')
    .toContainText('无需回复 · 李婷不计', soft);

  await page.getByRole('button', { name: '撤销' }).click();
  await expect(card.getByRole('button', { name: '标记无需回复' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 }).locator('..')).toContainText('转人工');
  // 撤销不删原来那行，再追加一行
  await expect(eventRows(page).last()).toContainText('李婷撤销标记无需回复，回到「转人工」');
  await expect(eventRows(page).nth(-2)).toContainText('李婷标记无需回复，转「已解决」');
  await expect(page.getByTestId('ticket-flow').getByTestId('flow-step').last()).toContainText(
    '转人工撤销标记无需回复',
  );
  // 真实接口：回到转人工
  const res = await page.request.get(`/api/tickets/${james.number}`);
  expect(ticketDetailSchema.parse(await res.json()).ticket.status).toBe('handoff');
});

test('标记失败：断网可立即重试（这封来信仍未标记）；已被别人标记（409）不重试、刷新为最新', async ({
  page,
}) => {
  await loginAs(page, '李婷');
  const james = await ticketOf(page, 'James Walker');
  test.skip(james.status !== 'handoff', '示例工单已不在转人工，先重放来信再跑');
  await openDetail(page, james.number);

  await page.route('**/api/tickets/*/messages/*/no-reply', (route) =>
    route.abort('internetdisconnected'),
  );
  await markButton(page).first().click();
  await expect(page.getByText('标记无需回复失败：网络不可用')).toBeVisible();
  await expect(page.getByText('这封来信仍未标记')).toBeVisible();
  await expect(page.getByRole('button', { name: '立即重试' })).toBeVisible();
  await expect(markButton(page).first()).toBeVisible();

  await page.unroute('**/api/tickets/*/messages/*/no-reply');
  await page.route('**/api/tickets/*/messages/*/no-reply', (route) =>
    route.fulfill({
      status: 409,
      json: { error: 'conflict', message: noReplyMessages.marked('陈晨') },
    }),
  );
  let refetched = 0;
  page.on('request', (request) => {
    if (request.method() === 'GET' && request.url().endsWith(`/api/tickets/${james.number}`)) {
      refetched += 1;
    }
  });
  await page.getByRole('button', { name: '立即重试' }).click();
  await expect(page.getByText('标记无需回复失败：这封来信已被陈晨标记无需回复')).toBeVisible();
  await expect(page.getByText('已刷新为最新内容。')).toBeVisible();
  await expect(page.getByRole('button', { name: '立即重试' })).toHaveCount(0);
  await expect.poll(() => refetched).toBeGreaterThan(0);
});

test('撤销超时被拒：不重试，保持无需回复并刷新为最新（I18 补充小样⑦）', async ({ page }) => {
  await loginAs(page, '李婷');
  const james = await ticketOf(page, 'James Walker');
  test.skip(james.status !== 'handoff', '示例工单已不在转人工，先重放来信再跑');
  // 都用接口桩，不改开发测试环境的数据：标记取真实详情改成「李婷刚标记、工单已解决」，撤销返回 400 已超过时限
  await page.route('**/api/tickets/*/messages/*/no-reply', async (route) => {
    const real = ticketDetailSchema.parse(
      await (await page.request.get(`/api/tickets/${james.number}`)).json(),
    );
    const messageId = /messages\/([^/]+)\/no-reply/.exec(route.request().url())![1]!;
    const at = new Date().toISOString();
    const marked: TicketDetail = {
      ...real,
      ticket: { ...real.ticket, status: 'resolved' },
      messages: real.messages.map((m) =>
        m.id === messageId
          ? {
              ...m,
              noReply: { by: '李婷', at },
              sla: m.sla && { ...m.sla, result: 'not_required' },
            }
          : m,
      ),
      events: [
        ...real.events,
        { kind: 'no_reply', at, action: 'mark', actorName: '李婷', messageId, to: 'resolved' },
      ],
    };
    await route.fulfill({ json: ticketDetailSchema.parse(marked) });
  });
  await page.route('**/api/tickets/*/messages/*/undo-no-reply', (route) =>
    route.fulfill({
      status: 400,
      json: { error: 'invalid_request', message: noReplyMessages.undoExpired },
    }),
  );
  await openDetail(page, james.number);
  await markButton(page).first().click();
  await expect(page.getByText('已标记无需回复 · 工单转已解决')).toBeVisible();
  await page.getByRole('button', { name: '撤销' }).click();
  await expect(page.getByText('撤销失败：已超过撤销时限，这封来信保持无需回复')).toBeVisible();
  await expect(page.getByText('已刷新为最新内容。')).toBeVisible();
  await expect(page.getByRole('button', { name: '立即重试' })).toHaveCount(0);
});

test('知识库负责人看得到详情，没有「标记无需回复」', async ({ page }) => {
  await loginAs(page, '赵倩');
  const james = await ticketOf(page, 'James Walker');
  await openDetail(page, james.number);
  await expect(inboundCards(page).first()).toBeVisible();
  await expect(markButton(page)).toHaveCount(0);
});

/** 详情接口返回范围外的 403（真实的越权、审计与店铺名由集成测试 ticket-detail.int.test.ts 覆盖） */
async function outOfScope(page: Page, number: string, store: string): Promise<void> {
  await page.route(`**/api/tickets/${number}`, (route) =>
    route.fulfill({
      status: 403,
      json: { error: 'forbidden', message: '这条数据不在你的店铺范围内', store: { name: store } },
    }),
  );
}

test('其他店铺的工单：G7 数据范围横幅写工单所属店铺与找谁开通，不出工单内容、不是错误页；「联系管理员」出浮层写管理员与钉钉部门（合并期待办 05）', async ({
  page,
}) => {
  await loginAs(page, '李婷');
  const james = await ticketOf(page, 'James Walker');
  // 李婷是全部店铺：用接口桩让详情返回范围外的 403
  // 管理员晚一点回来：等的时候页面外壳（顶栏）照常显示，内容区是骨架
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let waiting = () => {};
  const reached = new Promise<void>((resolve) => (waiting = resolve));
  await page.route('**/api/org/admin-contacts', async (route) => {
    const real = await route.fetch();
    waiting();
    await held;
    await route.fulfill({ response: real });
  });
  await outOfScope(page, james.number, 'forcome.mx');
  await page.goto(`/tickets/${james.number}`);
  await reached;
  await page.waitForTimeout(300);
  await expect(page.getByRole('banner').getByText('李婷', { exact: true })).toBeVisible();
  await expect(page.locator('[aria-busy]').first()).toBeVisible();
  release();

  const banner = page.getByTestId('ticket-out-of-scope');
  await expect(banner.getByText('这张工单不在你的店铺范围内', { exact: true })).toBeVisible();
  await expect(
    banner.getByText(
      '工单属于店铺 forcome.mx。你的数据范围不含该店铺，需要查看请联系管理员刘洋开通。',
      { exact: true },
    ),
  ).toBeVisible();
  // 不是错误页（G2 卡片、返回首页都没有），导航与顶栏照常，也不出工单的任何内容
  await expect(page.getByText('没有访问权限')).toHaveCount(0);
  await expect(page.getByRole('link', { name: '返回首页' })).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: '导航' })).toBeVisible();
  await expect(page.getByTestId('ticket-meta')).toHaveCount(0);
  await expect(page.getByText(james.number)).toHaveCount(0);

  await banner.getByRole('button', { name: '联系管理员' }).click();
  await expect(page.getByRole('dialog')).toHaveText('请在钉钉里联系管理员刘洋（FSH / 信息部）');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('G7「联系管理员」：取不到管理员时置灰，悬停写原因（合并期待办 05）', async ({ page }) => {
  await loginAs(page, '李婷');
  const james = await ticketOf(page, 'James Walker');
  await page.route('**/api/org/admin-contacts', (route) => route.fulfill({ json: { admins: [] } }));
  await outOfScope(page, james.number, 'Forcome Direct');
  await page.goto(`/tickets/${james.number}`);
  const banner = page.getByTestId('ticket-out-of-scope');
  await expect(
    banner.getByText(
      '工单属于店铺 Forcome Direct。你的数据范围不含该店铺，需要查看请联系管理员开通。',
      {
        exact: true,
      },
    ),
  ).toBeVisible();
  const contact = banner.getByRole('button', { name: '联系管理员' });
  await expect(contact).toBeDisabled();
  await contact.locator('..').hover();
  await expect(
    page.getByRole('tooltip', { name: '暂时取不到管理员，请稍后刷新页面再试' }),
  ).toBeVisible();
});

for (const { admins, name } of [
  { admins: true, name: '点开的浮层' },
  { admins: false, name: '置灰按钮的悬停提示' },
]) {
  test(`G7「联系管理员」：实时推送到了不闪回骨架，${name}还在`, async ({ page }) => {
    // 先扣住实时推送的连接：浮层打开之后才连上（连上就让正在显示的数据全部在后台重取一遍），同机器慢时连得晚、正巧来了新信
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route('**/api/live', async (route) => {
      await held;
      await route.continue();
    });
    await loginAs(page, '李婷');
    const james = await ticketOf(page, 'James Walker');
    if (!admins) {
      await page.route('**/api/org/admin-contacts', (route) =>
        route.fulfill({ json: { admins: [] } }),
      );
    }
    await outOfScope(page, james.number, 'Forcome Direct');
    await page.goto(`/tickets/${james.number}`);
    const contact = page
      .getByTestId('ticket-out-of-scope')
      .getByRole('button', { name: '联系管理员' });
    if (admins) await contact.click();
    else await contact.locator('..').hover();
    const popup = page.getByRole(admins ? 'dialog' : 'tooltip');
    await expect(popup).toBeVisible();

    // 之后出现过骨架就记下来（一闪而过的，事后看不到）
    await page.evaluate(() => {
      const seen = { skeleton: false };
      Object.assign(window, { __seen: seen });
      new MutationObserver(() => {
        if (document.querySelector('[aria-busy]')) seen.skeleton = true;
      }).observe(document.body, { childList: true, subtree: true });
    });
    const refetched = page.waitForRequest(
      (request) =>
        new URL(request.url()).pathname.startsWith('/api/notifications') &&
        BACKGROUND_REQUEST_HEADER.toLowerCase() in request.headers(),
    );
    release();
    // 推送已经处理过：同一次推送让通知也在后台重取了（工单详情的失效排在它前面）
    await refetched;
    await expect(page.getByTestId('ticket-out-of-scope')).toBeVisible();
    await expect(popup).toBeVisible();
    expect(
      await page.evaluate(() => (window as unknown as { __seen: object }).__seen),
      '推送之后页面闪过骨架',
    ).toEqual({ skeleton: false });
  });
}

test('不存在的工单显示 G3，只有「返回工单列表」', async ({ page }) => {
  await loginAs(page, '李婷');
  await page.goto('/tickets/T-20000101-0001');
  await expect(page.getByText('找不到这张工单')).toBeVisible();
  await expect(
    page.getByText('工单 T-20000101-0001 不存在，请检查编号或链接是否完整。'),
  ).toBeVisible();
  await page.getByRole('link', { name: '返回工单列表' }).click();
  await expect(page).toHaveURL((url) => url.pathname === '/tickets');
});
