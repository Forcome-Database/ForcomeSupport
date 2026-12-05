import { loginDeniedSchema } from '@forcome/contracts';
import { expect, test, type Page } from '@playwright/test';

/*
 * 公网入口（工厂工作台、手机审批，portal.html，待办 36；合并期规格 3.3，口径 #8、#9；协调者 2026-12-05 问 1、问 2）：
 * 在钉钉里打开 /factory/*、/approve/* 时免登换公网会话（Cookie forcome_portal_session），按目标与角色进组；
 * 停用、没有角色出 G12，有角色但不对口出 G2；不在钉钉里、免登失败各出一张卡。两组的页面是开发占位页（待办 37、42 换掉）。
 * 本机开发与预览时 /factory/*、/approve/* 与主应用同一个端口，交给 portal.html（vite.config.ts）；上线后是公网子域名。
 * 钉钉 JSAPI 用替身：dd.requestAuthCode 向 Fake 钉钉要一次有效的码（开发工具 /api/dev/dingtalk/scan，Fake 发的码免登也认）。
 * 只有「账号已停用」与「没配 CorpId」用接口桩（Fake 通讯录在 api 与 worker 各一份，e2e 里不改通讯录与配置）。
 */

// 手机钉钉的内置浏览器，375 × 812（DesignSystem 手机端）
const DINGTALK_IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 AliApp(DingTalk/7.6.0) com.laiwang.DingTalk/1 Language/zh-Hans-CN';
test.use({ viewport: { width: 375, height: 812 }, userAgent: DINGTALK_IPHONE, hasTouch: true });

type AuthCodeOptions = {
  corpId: string;
  clientId: string;
  success: (result: { code: string }) => void;
  fail: (error: unknown) => void;
};

/** 替身每次取码的结果：某人的有效码、原样给出的码（失效的码）、null 为钉钉报错；按次序用，最后一项一直重复 */
type AuthCodeStep = { userId: string } | { code: string } | null;

async function stubJsapi(page: Page, ...steps: AuthCodeStep[]) {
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
        const step = given[Math.min(calls.length, given.length) - 1] ?? null;
        if (!step) {
          options.fail({ errorCode: '3', errorMessage: '模拟钉钉报错' });
          return;
        }
        if ('code' in step) {
          options.success({ code: step.code });
          return;
        }
        void fetch('/api/dev/dingtalk/scan', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ userId: step.userId }),
        })
          .then((res) => res.json() as Promise<{ authCode: string }>)
          .then((body) => options.success({ code: body.authCode }), options.fail);
      },
    };
  }, steps);
}

const ddCalls = (page: Page) =>
  page.evaluate(() => (window as unknown as { ddCalls: unknown[] }).ddCalls.length);

const card = (page: Page) => page.getByRole('main');

test.describe('免登进组', () => {
  test('生产厂对接人点开工厂任务的链接：免登后留在原链接（工厂工作台占位页）；公网 Cookie HttpOnly、SameSite=Lax，不发内网 Cookie；再打开不再免登', async ({
    page,
  }) => {
    await stubJsapi(page, { userId: 'chengong' });
    await page.goto('/factory/tasks/S-20260911-0019');
    await expect(page.getByText('本页由待办 37 实现', { exact: true })).toBeVisible();
    await expect(page).toHaveURL((url) => url.pathname === '/factory/tasks/S-20260911-0019');
    expect(await ddCalls(page)).toBe(1);

    const cookies = await page.context().cookies();
    const portal = cookies.find((c) => c.name === 'forcome_portal_session');
    expect(portal).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/' });
    expect(cookies.find((c) => c.name === 'forcome_session')).toBeUndefined();

    // 关掉再从工作台打开：会话还在，不再取免登码
    await page.goto('/factory');
    await expect(page.getByText('本页由待办 37 实现', { exact: true })).toBeVisible();
    expect(await ddCalls(page)).toBe(0);
  });

  test('审批人直接打开根路径：按角色落到手机审批（占位页）', async ({ page }) => {
    await stubJsapi(page, { userId: 'zhoumin' });
    await page.goto('/portal.html');
    await expect(page.getByText('本页由待办 42 实现', { exact: true })).toBeVisible();
    await expect(page).toHaveURL((url) => url.pathname === '/approve');
  });

  test('公网会话只能调自己的前缀：调内网与另一组的接口都 403', async ({ page }) => {
    await stubJsapi(page, { userId: 'chengong' });
    await page.goto('/factory');
    await expect(page.getByText('本页由待办 37 实现', { exact: true })).toBeVisible();
    for (const path of ['/api/me', '/api/tickets', '/api/mobile/approvals']) {
      const res = await page.request.get(path);
      expect(res.status(), path).toBe(403);
    }
    // 本组前缀下还没有接口（待办 37）：来源对上，404
    expect((await page.request.get('/api/factory/tasks')).status()).toBe(404);
  });
});

test.describe('进不去时的卡（G2、G12、不在钉钉里、免登失败）', () => {
  test('有角色但不对口（G2 公网越权）：坐席打开审批单——「没有访问权限」，写能用的角色、当前角色与管理员，没有按钮', async ({
    page,
  }) => {
    await stubJsapi(page, { userId: 'liting' });
    await page.goto('/approve/AP-20260911-001');
    await expect(card(page).getByText('没有访问权限', { exact: true })).toBeVisible();
    await expect(
      card(page).getByText(
        '「手机审批」只对客服主管、售后负责人开放。你当前的角色是坐席，如需开通请联系管理员刘洋。',
        { exact: true },
      ),
    ).toBeVisible();
    await expect(card(page).getByRole('button')).toHaveCount(0);
    const cookies = await page.context().cookies();
    expect(cookies.find((c) => c.name === 'forcome_portal_session')).toBeUndefined();
  });

  test('点开另一组的链接：按新目标重新免登——客服主管已在手机审批，点开工厂任务出 G2', async ({
    page,
  }) => {
    await stubJsapi(page, { userId: 'zhoumin' });
    await page.goto('/approve/AP-20260911-001');
    await expect(page.getByText('本页由待办 42 实现', { exact: true })).toBeVisible();
    await page.goto('/factory/tasks/S-20260911-0019');
    await expect(
      card(page).getByText(
        '「工厂工作台」只对生产厂对接人开放。你当前的角色是客服主管，如需开通请联系管理员刘洋。',
        { exact: true },
      ),
    ).toBeVisible();
  });

  test('没有角色（G12）：「还没有分配角色」，公网没有登录页，不放「返回登录页」', async ({
    page,
  }) => {
    await stubJsapi(page, { userId: 'factory-head-fqd' });
    await page.goto('/factory');
    await expect(card(page).getByText('还没有分配角色', { exact: true })).toBeVisible();
    await expect(
      card(page).getByText('你的钉钉账号还没有在本系统分配角色，请联系管理员刘洋。', {
        exact: true,
      }),
    ).toBeVisible();
    await expect(card(page).getByRole('button')).toHaveCount(0);
  });

  test('账号已停用（G12）', async ({ page }) => {
    await stubJsapi(page, { userId: 'chengong' });
    await page.route('**/api/portal/auth/dingtalk', (route) =>
      route.request().method() === 'POST'
        ? route.fulfill({
            status: 403,
            json: loginDeniedSchema.parse({
              error: 'login_denied',
              reason: 'disabled',
              message: '你的账号已停用（钉钉离职或管理员停用）。',
            }),
          })
        : route.fallback(),
    );
    await page.goto('/factory');
    await expect(card(page).getByText('账号已停用', { exact: true })).toBeVisible();
    await expect(
      card(page).getByText('你的账号已停用（钉钉离职或管理员停用）。', { exact: true }),
    ).toBeVisible();
  });

  test('不在钉钉里打开：「请在钉钉里打开」，手机图标，没有按钮；不取免登码', async ({
    browser,
  }) => {
    // 手机上的 Safari（newContext 会沿用上面 test.use 的钉钉标识，这里显式换掉）
    const context = await browser.newContext({
      viewport: { width: 375, height: 812 },
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
    });
    const page = await context.newPage();
    await stubJsapi(page, { userId: 'chengong' });
    await page.goto('/factory');
    await expect(card(page).getByText('请在钉钉里打开', { exact: true })).toBeVisible();
    await expect(
      card(page).getByText(
        '工厂工作台与手机审批只能在钉钉里打开：从钉钉工作台或钉钉通知卡片进入。',
        { exact: true },
      ),
    ).toBeVisible();
    await expect(card(page).locator('svg.lucide-smartphone')).toBeVisible();
    await expect(card(page).getByRole('button')).toHaveCount(0);
    expect(await ddCalls(page)).toBe(0);
    await context.close();
  });

  test('取不到免登码：失败卡「登录失败：暂时连不上钉钉」；「立即重试」再免登一次', async ({
    page,
  }) => {
    await stubJsapi(page, null, { userId: 'chengong' });
    await page.goto('/factory');
    await expect(card(page).getByText('登录失败：暂时连不上钉钉', { exact: true })).toBeVisible();
    await expect(
      card(page).getByText('请稍后重试；仍不行请联系管理员。', { exact: true }),
    ).toBeVisible();
    await card(page).getByRole('button', { name: '立即重试' }).click();
    await expect(page.getByText('本页由待办 37 实现', { exact: true })).toBeVisible();
  });

  test('免登码失效：先静默重取一次，成功就进，不出卡；重取仍失效才出失败卡', async ({ page }) => {
    await stubJsapi(page, { code: 'not-a-real-code' }, { userId: 'chengong' });
    await page.goto('/factory');
    await expect(page.getByText('本页由待办 37 实现', { exact: true })).toBeVisible();
    expect(await ddCalls(page)).toBe(2);

    await page.context().clearCookies();
    await stubJsapi(page, { code: 'not-a-real-code' });
    await page.goto('/factory');
    await expect(card(page).getByText('登录失败：暂时连不上钉钉', { exact: true })).toBeVisible();
    expect(await ddCalls(page)).toBe(2);
    // 不让用户看到「免登码」这种词
    await expect(page.getByText(/免登码|扫码/)).toHaveCount(0);
  });

  test('服务端没配 CorpId：不是用户的问题，出失败卡（不出「请在钉钉里打开」），不取免登码', async ({
    page,
  }) => {
    await stubJsapi(page, { userId: 'chengong' });
    await page.route('**/api/portal/auth/dingtalk', (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({ status: 200, json: { inApp: null } })
        : route.fallback(),
    );
    await page.goto('/factory');
    await expect(card(page).getByText('登录失败：暂时连不上钉钉', { exact: true })).toBeVisible();
    expect(await ddCalls(page)).toBe(0);
  });

  test('免登进行中：卡片里「正在登录…」', async ({ page }) => {
    await stubJsapi(page, { userId: 'chengong' });
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/api/portal/auth/dingtalk', async (route) => {
      if (route.request().method() === 'POST') await held;
      await route.fallback();
    });
    await page.goto('/factory');
    await expect(card(page).getByRole('status')).toHaveText('正在登录…');
    release();
    await expect(page.getByText('本页由待办 37 实现', { exact: true })).toBeVisible();
  });
});
