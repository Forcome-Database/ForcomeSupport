import {
  apiErrorSchema,
  devDingtalkScanResponseSchema,
  dingtalkInAppParamsSchema,
  dingtalkLoginStartSchema,
  loginDeniedSchema,
  loginFailedSchema,
} from '@forcome/contracts';
import { expect, test, type Page } from '@playwright/test';

/*
 * 钉钉扫码登录（待办 05；全局状态 G11、G12）：登录页的二维码（Fake 钉钉画示意二维码）与 2 分钟过期刷新、扫码确认后钉钉把浏览器
 * 带到 /login/dingtalk 换会话（进入默认首页）、三种被拒、会话过期、扫码失败的浮层（G5）。
 * 「手机扫码并确认」用开发工具模拟（POST /api/dev/dingtalk/scan，只在开启开发登录、钉钉用 Fake 时存在），之后照钉钉的做法
 * 把浏览器带到回调地址。只有「账号已停用」用接口桩（Fake 通讯录在 api 与 worker 各一份，e2e 里不改通讯录），按 contracts 严格解析。
 * 示例成员的钉钉用户 ID 是夹具的 key；两家生产厂负责人（没有角色）是 factory-head-<厂代码>。用例可在开发测试环境重复执行。
 */

/** 打开登录页，等二维码出来，返回这次登录的 state（在只发给扫码登录接口的 Cookie 里） */
async function openLogin(page: Page): Promise<string> {
  await page.goto('/login');
  await expect(page.getByTestId('login-qr')).toHaveAttribute('data-mode', 'fake');
  await expect(page.getByRole('img', { name: '钉钉登录二维码' })).toBeVisible();
  const cookie = (await page.context().cookies()).find((c) => c.name === 'forcome_login_state');
  if (!cookie) throw new Error('没有扫码登录的 state');
  return cookie.value;
}

/** 模拟某人在手机上扫码并确认，像钉钉一样把浏览器带到回调地址 */
async function scan(page: Page, userId: string): Promise<void> {
  const state = await openLogin(page);
  const body = await page.evaluate(async (id) => {
    const res = await fetch('/api/dev/dingtalk/scan', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userId: id }),
    });
    return (await res.json()) as unknown;
  }, userId);
  const { authCode } = devDingtalkScanResponseSchema.parse(body);
  await page.goto(`/login/dingtalk?authCode=${encodeURIComponent(authCode)}&state=${state}`);
}

const card = (page: Page) => page.getByRole('main');

/** 钉钉扫码登录框的脚本（真实接口时才加载；e2e 不连外网，用接口桩代替） */
const DINGTALK_SCRIPT = 'https://g.alicdn.com/dingding/**';

test('登录页（G11）：二维码与说明，2 分钟后过期加蒙层，「刷新」换一个新的二维码', async ({
  page,
}) => {
  await page.clock.install();
  const first = await openLogin(page);
  await expect(card(page).getByRole('heading', { name: '用钉钉扫码登录' })).toBeVisible();
  await expect(card(page).getByText('打开钉钉，扫一扫下方二维码', { exact: true })).toBeVisible();
  await expect(card(page).getByText('二维码 2 分钟内有效', { exact: true })).toBeVisible();
  await expect(
    card(page).getByText('成员与部门来自钉钉通讯录，由管理员在本系统分配角色后才能进入', {
      exact: true,
    }),
  ).toBeVisible();
  await expect(card(page).getByText('二维码已过期')).toHaveCount(0);

  await page.clock.fastForward('01:59');
  await expect(card(page).getByText('二维码已过期')).toHaveCount(0);
  await page.clock.fastForward('00:02');
  await expect(card(page).getByText('二维码已过期', { exact: true })).toBeVisible();

  await card(page).getByRole('button', { name: '刷新' }).click();
  await expect(card(page).getByText('二维码已过期')).toHaveCount(0);
  await expect(page.getByRole('img', { name: '钉钉登录二维码' })).toBeVisible();
  const second = (await page.context().cookies()).find((c) => c.name === 'forcome_login_state');
  expect(second?.value).toBeTruthy();
  expect(second?.value).not.toBe(first);
});

test('扫码确认后进入该角色的默认首页（坐席 → 收件箱 P01），会话与开发登录相同', async ({
  page,
  baseURL,
}) => {
  await scan(page, 'liting');
  await expect(page).toHaveURL((url) => url.pathname === '/inbox');
  await expect(page.getByRole('heading', { name: '待处理', exact: true })).toBeVisible();
  const topbar = page.getByRole('banner');
  await expect(topbar.getByText('李婷', { exact: true })).toBeVisible();
  await expect(topbar.getByText('坐席', { exact: true })).toBeVisible();
  const cookies = await page.context().cookies();
  expect(cookies.find((c) => c.name === 'forcome_session')).toMatchObject({
    httpOnly: true,
    sameSite: 'Lax',
    secure: baseURL?.startsWith('https:') ?? false,
  });
  // state 只用一次
  expect(cookies.find((c) => c.name === 'forcome_login_state')).toBeUndefined();

  // 已登录时打开登录页回到默认首页
  await page.goto('/login');
  await expect(page).toHaveURL((url) => url.pathname === '/inbox');
});

test('未分配角色（G12）：写明原因与管理员，「返回登录页」回到二维码', async ({ page }) => {
  await scan(page, 'factory-head-fqd');
  await expect(card(page).getByText('还没有分配角色', { exact: true })).toBeVisible();
  await expect(
    card(page).getByText('你的钉钉账号还没有在本系统分配角色，请联系管理员刘洋。', {
      exact: true,
    }),
  ).toBeVisible();
  await card(page).getByRole('button', { name: '返回登录页' }).click();
  await expect(page).toHaveURL((url) => url.pathname === '/login');
  await expect(card(page).getByRole('heading', { name: '用钉钉扫码登录' })).toBeVisible();
});

test('只有生产厂对接人角色（G12 第四种）：「请在钉钉手机端打开」，不写是谁，「返回登录页」', async ({
  page,
}) => {
  await scan(page, 'chengong');
  await expect(card(page).getByText('请在钉钉手机端打开', { exact: true })).toBeVisible();
  await expect(
    card(page).getByText('你的角色是生产厂对接人，请在钉钉手机端从「工作台」打开「工厂工作台」。', {
      exact: true,
    }),
  ).toBeVisible();
  await expect(card(page).getByText('陈工 · FQD / 品质部 · 生产厂对接人')).toHaveCount(0);
  await card(page).getByRole('button', { name: '返回登录页' }).click();
  await expect(page).toHaveURL((url) => url.pathname === '/login');
});

test('账号已停用（G12）：钉钉离职或管理员停用，「返回登录页」', async ({ page }) => {
  // 接口桩：按 contracts 严格解析（Fake 通讯录在 e2e 里不改，停用的场景由集成测试覆盖）
  const denied = loginDeniedSchema.parse({
    error: 'login_denied',
    reason: 'disabled',
    message: '你的账号已停用（钉钉离职或管理员停用）。',
    member: { name: '陈晨', dept: 'FSH / 客服部', roles: ['agent'] },
  });
  await page.route('**/api/auth/dingtalk/login', (route) =>
    route.fulfill({ status: 403, json: denied }),
  );
  await scan(page, 'chenchen');
  await expect(card(page).getByText('账号已停用', { exact: true })).toBeVisible();
  await expect(
    card(page).getByText('你的账号已停用（钉钉离职或管理员停用）。', { exact: true }),
  ).toBeVisible();
  await expect(card(page).getByRole('button', { name: '返回登录页' })).toBeVisible();
});

test('扫码结果已失效：弹失败浮层（G5）并回到二维码', async ({ page }) => {
  const state = await openLogin(page);
  await page.goto(`/login/dingtalk?authCode=not-a-real-code&state=${state}`);
  await expect(page).toHaveURL((url) => url.pathname === '/login');
  await expect(page.getByText('登录失败：扫码结果已失效', { exact: true })).toBeVisible();
  await expect(page.getByText('请重新扫码。', { exact: true })).toBeVisible();
  await expect(page.getByRole('img', { name: '钉钉登录二维码' })).toBeVisible();
});

test('会话 7 天未操作过期（G12）：「已退出登录」，「重新扫码登录」换成二维码', async ({ page }) => {
  await page.goto('/login?expired=true');
  await expect(card(page).getByText('已退出登录', { exact: true })).toBeVisible();
  await expect(card(page).getByText('7 天未操作，已退出登录。', { exact: true })).toBeVisible();
  await card(page).getByRole('button', { name: '重新扫码登录' }).click();
  await expect(card(page).getByRole('heading', { name: '用钉钉扫码登录' })).toBeVisible();
  await expect(page).toHaveURL((url) => url.pathname === '/login' && url.search === '');
});

test('取二维码失败：失败浮层「加载二维码失败：原因」+「立即重试」，重试后出二维码（G5）', async ({
  page,
}) => {
  const failure = apiErrorSchema.parse({ error: 'internal', message: '服务器内部错误' });
  await page.route('**/api/auth/dingtalk/start', (route) =>
    route.fulfill({ status: 500, json: failure }),
  );
  await page.goto('/login');
  await expect(page.getByText('加载二维码失败：服务器内部错误', { exact: true })).toBeVisible();
  await expect(page.getByRole('img', { name: '钉钉登录二维码' })).toHaveCount(0);
  // 格子保留骨架（G11 · G12 补充小样①）
  await expect(qrSkeleton(page)).toBeVisible();
  await page.unroute('**/api/auth/dingtalk/start');
  await page.getByRole('button', { name: '立即重试' }).click();
  await expect(page.getByRole('img', { name: '钉钉登录二维码' })).toBeVisible();
  await expect(page.getByText('加载二维码失败：服务器内部错误')).toHaveCount(0);
});

test('登录已过期（这次登录的 state 对不上）：失败浮层并回到二维码', async ({ page }) => {
  await openLogin(page);
  const body = await page.evaluate(async () => {
    const res = await fetch('/api/dev/dingtalk/scan', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userId: 'liting' }),
    });
    return (await res.json()) as unknown;
  });
  const { authCode } = devDingtalkScanResponseSchema.parse(body);
  await page.goto(`/login/dingtalk?authCode=${encodeURIComponent(authCode)}&state=not-this-one`);
  await expect(page).toHaveURL((url) => url.pathname === '/login');
  await expect(page.getByText('登录失败：登录已过期', { exact: true })).toBeVisible();
  await expect(page.getByText('请重新扫码。', { exact: true })).toBeVisible();
});

test('连不上钉钉：失败浮层写下一步，回到二维码', async ({ page }) => {
  const unavailable = loginFailedSchema.parse({
    error: 'login_failed',
    reason: 'dingtalk_unavailable',
    message: '暂时连不上钉钉',
  });
  await page.route('**/api/auth/dingtalk/login', (route) =>
    route.fulfill({ status: 502, json: unavailable }),
  );
  await scan(page, 'liting');
  await expect(page).toHaveURL((url) => url.pathname === '/login');
  await expect(page.getByText('登录失败：暂时连不上钉钉', { exact: true })).toBeVisible();
  await expect(
    page.getByText('请稍后重新扫码；仍不行请联系管理员。', { exact: true }),
  ).toBeVisible();
});

test('回调地址缺授权码或 state：直接回到二维码', async ({ page }) => {
  await page.goto('/login/dingtalk');
  await expect(page).toHaveURL((url) => url.pathname === '/login');
  await expect(page.getByRole('img', { name: '钉钉登录二维码' })).toBeVisible();
});

/** 二维码格子里的骨架（还没取到二维码、或钉钉的扫码框还没放进来） */
const qrSkeleton = (page: Page) => page.getByTestId('login-qr').locator('[data-slot="skeleton"]');

test.describe('真实钉钉的扫码登录框（DTFrameLogin，接口桩）', () => {
  /** 开登录的接口桩：钉钉用真实接口时的参数 */
  async function realStart(page: Page, baseURL: string | undefined) {
    const start = dingtalkLoginStartSchema.parse({
      mode: 'real',
      clientId: 'dingclientid',
      redirectUri: new URL('/login/dingtalk', baseURL).toString(),
      state: 'real-state',
    });
    await page.route('**/api/auth/dingtalk/start', (route) =>
      route.fulfill({ status: 200, json: start }),
    );
    return start;
  }

  test('钉钉的登录框加载不出来：失败浮层「登录失败：暂时连不上钉钉」+「立即重试」', async ({
    page,
    baseURL,
  }) => {
    await realStart(page, baseURL);
    await page.route(DINGTALK_SCRIPT, (route) => route.abort());
    await page.goto('/login');
    await expect(page.getByTestId('login-qr')).toHaveAttribute('data-mode', 'real');
    await expect(page.getByText('登录失败：暂时连不上钉钉', { exact: true })).toBeVisible();
    await expect(
      page.getByText('请稍后重新扫码；仍不行请联系管理员。', { exact: true }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: '立即重试' })).toBeVisible();
    // 格子保留骨架（G11 · G12 补充小样②）
    await expect(qrSkeleton(page)).toBeVisible();
  });

  test('把授权参数交给钉钉的登录框；扫码确认后照它给的地址带到回调页换会话', async ({
    page,
    baseURL,
  }) => {
    const start = await realStart(page, baseURL);
    // 钉钉登录框的替身：记下参数，测试里再模拟「扫码确认」
    await page.route(DINGTALK_SCRIPT, (route) =>
      route.fulfill({
        contentType: 'application/javascript',
        body: `window.DTFrameLogin = function (frame, params, onSuccess) {
          var el = document.getElementById(frame.id);
          el.setAttribute('data-params', JSON.stringify(params));
          el.setAttribute('data-size', frame.width + 'x' + frame.height);
          window.__confirmScan = onSuccess;
        };`,
      }),
    );
    await page.goto('/login');
    const frame = page.getByTestId('login-qr').locator('[data-params]');
    await expect(frame).toHaveAttribute('data-size', '168x168');
    await expect(qrSkeleton(page)).toHaveCount(0);
    expect(JSON.parse((await frame.getAttribute('data-params')) ?? '{}')).toEqual({
      redirect_uri: encodeURIComponent(start.redirectUri),
      client_id: 'dingclientid',
      scope: 'openid',
      response_type: 'code',
      state: 'real-state',
      prompt: 'consent',
    });
    // 扫码确认：钉钉交回带授权码的地址，浏览器被带到回调页；这次的 state 是接口桩给的，服务端那边对不上
    await page.evaluate(
      (redirectUri) =>
        (
          window as unknown as {
            __confirmScan: (result: {
              redirectUrl: string;
              authCode: string;
              state: string;
            }) => void;
          }
        ).__confirmScan({
          redirectUrl: `${redirectUri}?authCode=real-code&state=real-state`,
          authCode: 'real-code',
          state: 'real-state',
        }),
      start.redirectUri,
    );
    await expect(page.getByText('登录失败：登录已过期', { exact: true })).toBeVisible();
    await expect(page).toHaveURL((url) => url.pathname === '/login');
  });
});

test.describe('钉钉内免登（G11，合并期待办 05）', () => {
  // 钉钉桌面端的内置浏览器（工作通知卡片的「打开」在桌面端工作台里打开；主应用只支持桌面）
  test.use({
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 dingtalk-win/1.0.0 nw(0.14.7) DingTalk(7.6.0) Mojo/1.0.0 Native AppType(release) Channel/201200',
  });

  type AuthCodeOptions = {
    corpId: string;
    clientId: string;
    success: (result: { code: string }) => void;
    fail: (error: unknown) => void;
  };

  /**
   * 替身钉钉 JSAPI（e2e 不连外网）：dd.requestAuthCode 向 Fake 钉钉要一个一次有效的码（开发工具 /api/dev/dingtalk/scan，Fake 发的码
   * 免登也认），记下页面交给它的 corpId 与 clientId。code 直接给出时原样交回（失效的码）；userId 为 null 时模拟钉钉报错
   */
  async function stubJsapi(page: Page, who: { userId: string } | { code: string } | null) {
    await page.addInitScript((given) => {
      const calls: { corpId: string; clientId: string }[] = [];
      const target = window as unknown as {
        dd: { requestAuthCode: (options: AuthCodeOptions) => void };
        ddCalls: typeof calls;
      };
      target.ddCalls = calls;
      target.dd = {
        requestAuthCode: (options) => {
          calls.push({ corpId: options.corpId, clientId: options.clientId });
          if (!given) {
            options.fail({ errorCode: '3', errorMessage: '模拟钉钉报错' });
            return;
          }
          if ('code' in given) {
            options.success({ code: given.code });
            return;
          }
          void fetch('/api/dev/dingtalk/scan', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ userId: given.userId }),
          })
            .then((res) => res.json() as Promise<{ authCode: string }>)
            .then((body) => options.success({ code: body.authCode }), options.fail);
        },
      };
    }, who);
  }

  /** 记下有没有去取二维码（免登时不出二维码） */
  function watchQr(page: Page): { started: number } {
    const seen = { started: 0 };
    page.on('request', (request) => {
      if (request.url().includes('/api/auth/dingtalk/start')) seen.started += 1;
    });
    return seen;
  }

  test('在钉钉里打开：不出二维码，免登后进入默认首页（开了开发登录也不去开发登录页）', async ({
    page,
  }) => {
    await stubJsapi(page, { userId: 'liting' });
    const qr = watchQr(page);
    await page.goto('/');
    await expect(page).toHaveURL((url) => url.pathname === '/inbox');
    await expect(page.getByRole('banner').getByText('李婷', { exact: true })).toBeVisible();
    expect(qr.started).toBe(0);
    // 交给钉钉的是服务端给的免登参数（Fake 钉钉的示意值）；登录后在页面里跳转，替身记着的就是免登那一次
    const calls = await page.evaluate(() => (window as unknown as { ddCalls: unknown[] }).ddCalls);
    expect(calls).toEqual([{ corpId: 'dingfakecorp', clientId: 'dingfakeclient' }]);
  });

  test('取不到免登码（钉钉报错）：回到二维码并弹「登录失败：暂时连不上钉钉」（G11 ④）', async ({
    page,
  }) => {
    await stubJsapi(page, null);
    await page.goto('/login');
    await expect(page.getByText('登录失败：暂时连不上钉钉', { exact: true })).toBeVisible();
    await expect(
      page.getByText('请稍后重新扫码；仍不行请联系管理员。', { exact: true }),
    ).toBeVisible();
    await expect(page.getByRole('img', { name: '钉钉登录二维码' })).toBeVisible();
    // 不给重试，下一步是重新扫码
    await expect(page.getByRole('button', { name: '立即重试' })).toHaveCount(0);
  });

  test('免登码失效：回到二维码并弹「登录失败：扫码结果已失效」（G11 ④）', async ({ page }) => {
    await stubJsapi(page, { code: 'not-a-real-code' });
    await page.goto('/login');
    await expect(page.getByText('登录失败：扫码结果已失效', { exact: true })).toBeVisible();
    await expect(page.getByText('请重新扫码。', { exact: true })).toBeVisible();
    await expect(page.getByRole('img', { name: '钉钉登录二维码' })).toBeVisible();
  });

  test('没配 CorpId：照常扫码，不弹浮层', async ({ page }) => {
    await stubJsapi(page, { userId: 'liting' });
    await page.route('**/api/auth/dingtalk-inapp', (route) =>
      route.fulfill({ status: 200, json: dingtalkInAppParamsSchema.parse({ inApp: null }) }),
    );
    await page.goto('/login');
    await expect(page.getByRole('img', { name: '钉钉登录二维码' })).toBeVisible();
    await expect(page.getByText(/登录失败/)).toHaveCount(0);
  });

  test('被拒（未分配角色）：显示 G12，「返回登录页」出二维码', async ({ page }) => {
    await stubJsapi(page, { userId: 'factory-head-fqd' });
    await page.goto('/login');
    await expect(card(page).getByText('还没有分配角色', { exact: true })).toBeVisible();
    await card(page).getByRole('button', { name: '返回登录页' }).click();
    await expect(page.getByRole('img', { name: '钉钉登录二维码' })).toBeVisible();
  });

  test('点钉钉卡片的「打开」（只有一条）：免登后进入该对象', async ({ page }) => {
    await stubJsapi(page, { userId: 'zhoumin' });
    await page.goto('/open?type=unassigned_mail&objectType=message&objectId=e2e-open');
    await expect(page).toHaveURL(
      (url) => url.pathname === '/tickets' && url.searchParams.get('view') === 'unassigned',
    );
    await expect(page.getByRole('banner').getByText('周敏', { exact: true })).toBeVisible();
  });

  test('点几条合成的一条的「打开」：免登后进默认首页并展开铃铛面板（G10 ⑩）', async ({ page }) => {
    await stubJsapi(page, { userId: 'zhoumin' });
    await page.goto('/open?panel=notifications');
    await expect(page).toHaveURL((url) => url.pathname === '/inbox');
    await expect(page.getByRole('dialog', { name: '通知' })).toBeVisible();
  });
});
