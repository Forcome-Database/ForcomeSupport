import {
  dingtalkInAppParamsSchema,
  loginDeniedSchema,
  loginFailedSchema,
  portalLoginResponseSchema,
  portalSessionSchema,
} from '@forcome/contracts';
import { getDemoFixture } from '@forcome/fixtures';
import { OpenAPIHono } from '@hono/zod-openapi';
import { and, eq, ne } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ServerDeps } from '../src/deps';
import { dingtalkClient, factoryHeadUserId } from '../src/modules/integration';
import { dingtalkReconcileJob, type AccessVariables } from '../src/modules/org';
import { member as memberTable, session as sessionTable } from '../src/modules/org/schema';
import { createApiClient, type ApiClient } from './api-client';
import { startTestHarness, TEST_CLIENT_IP, type TestHarness } from './harness';

/*
 * 公网入口与会话（合并期待办 36；规格 3.3、5.5，口径 #8、#9；E-24；ADR 0003、0007、0010）：
 * - 公网会话只能经钉钉内免登建立（/api/portal/auth/dingtalk），按通知链接的目标与角色定来源：工厂工作台（factory_portal）、
 *   手机审批（mobile_approval）；停用、没有角色回 G12，有角色但不对口回 G2（协调者 2026-12-05）。
 * - Cookie forcome_portal_session：HttpOnly、SameSite=Lax、整站、24 小时无操作过期；与内网的 forcome_session 并存。
 * - 中间件按来源比对路由前缀：factory_portal 只能调 /api/factory/*，mobile_approval 只能调 /api/mobile/*，内网会话调这两组也 403；
 *   不符的记越权审计（E-24，原因「会话来源与接口不符」）。
 * 两组的业务接口随待办 37、42；这里在两个前缀下各挂一个示范接口当第一个使用者（同 access-tools.int.test.ts 的写法），
 * 前缀的把关是 app.ts 挂在前缀上的中间件，示范接口自己不挂会话。
 */

let t: TestHarness;
const dingtalk = () => t.clients.fake(dingtalkClient);
const fixture = getDemoFixture();
const memberIdOf = (key: string) => fixture.members.find((m) => m.key === key)!.id;

/** 两组前缀下的示范接口：回答这次请求的会话是谁、来源是什么、能用哪些能力 */
function portalDemoRoutes(_deps: ServerDeps) {
  const routes = new OpenAPIHono<{ Variables: AccessVariables }>();
  for (const prefix of ['/api/factory', '/api/mobile']) {
    routes.get(`${prefix}/demo/whoami`, (c) => {
      const access = c.get('access');
      return c.json({
        name: access.member.name,
        source: access.actor.source,
        financeVisible: access.financeVisible,
        can: {
          'factory.portal': access.can('factory.portal'),
          'approval.approve_filing': access.can('approval.approve_filing'),
          'approval.approve_actions': access.can('approval.approve_actions'),
          'ticket.view': access.can('ticket.view'),
          'settings.supervisor': access.can('settings.supervisor'),
        },
      });
    });
  }
  return routes;
}

beforeAll(async () => {
  t = await startTestHarness({ routes: portalDemoRoutes });
  await t.loadFixtures();
  dingtalk().replay(fixture);
  await t.enqueue(dingtalkReconcileJob, {});
  await t.runJobs();
});

afterAll(async () => {
  await t.close();
});

/**
 * 手机上的钉钉（公网来的 IP）。经 t.api 发请求，但总是显式带 Cookie 头（可以为空）：t.api 自己也存 Cookie，
 * 不带时它会补上别的浏览器留下的会话，「没有会话」就测不出来
 */
function newBrowser(): ApiClient {
  return createApiClient(
    {
      request: (input, init) => {
        const headers = new Headers(init?.headers);
        if (!headers.has('cookie')) headers.set('cookie', '');
        return t.api.request(input, { ...init, headers });
      },
    },
    { ip: '58.211.20.6' },
  );
}

/** 在钉钉里打开公网入口的某个页面：取免登参数 → 钉钉客户端发免登码（Fake 钉钉替身）→ 免登码与目标换公网会话 */
async function portalLogin(dingtalkUserId: string, target: string, browser = newBrowser()) {
  const params = dingtalkInAppParamsSchema.parse(
    await (await browser.get('/api/portal/auth/dingtalk')).json(),
  );
  const code = dingtalk().issueAuthCode(dingtalkUserId);
  const response = await browser.post('/api/portal/auth/dingtalk', { code, target });
  return { browser, params, code, response };
}

async function signedIn(dingtalkUserId: string, target: string, browser?: ApiClient) {
  const { response, browser: b } = await portalLogin(dingtalkUserId, target, browser);
  expect(response.status).toBe(200);
  return b;
}

/** 测试里新建的成员，同时放进 Fake 钉钉的通讯录（免登码换得出他） */
async function addDingtalkMember(
  userId: string,
  input: { name: string; roles: Parameters<TestHarness['addMember']>[0]['roles'] } & Partial<
    Parameters<TestHarness['addMember']>[0]
  >,
): Promise<string> {
  dingtalk().addUser(
    { userId, name: input.name, departmentIds: [], email: null },
    { silent: true },
  );
  return t.addMember({ dept: 'FSH / 测试', allStores: true, dingtalkUserId: userId, ...input });
}

/** 这位成员的公网会话（手动时钟不走，同一时刻开出的会话按时间分不出先后，所以按成员取） */
async function portalSessionsOf(memberId: string) {
  return t.runtime.db
    .select({ origin: sessionTable.origin, memberId: sessionTable.memberId })
    .from(sessionTable)
    .where(and(eq(sessionTable.memberId, memberId), ne(sessionTable.origin, 'intranet')));
}

describe('公网钉钉内免登（规格 3.3）', () => {
  it('免登参数：同主应用的 corpId 与 clientId（Fake 钉钉给示意值）', async () => {
    const res = await newBrowser().get('/api/portal/auth/dingtalk');
    expect(res.status).toBe(200);
    expect(dingtalkInAppParamsSchema.parse(await res.json())).toEqual({
      inApp: { corpId: 'dingfakecorp', clientId: 'dingfakeclient' },
    });
  });

  it('生产厂对接人打开工厂任务的链接：建工厂工作台会话，落到原链接；公网 Cookie HttpOnly、SameSite=Lax、24 小时，不发内网 Cookie', async () => {
    const { browser, response } = await portalLogin('chengong', '/factory/tasks/S-20260911-0019');
    expect(response.status).toBe(200);
    expect(portalLoginResponseSchema.parse(await response.json())).toEqual({
      origin: 'factory_portal',
      group: 'factory',
      member: {
        id: memberIdOf('chengong'),
        name: '陈工',
        dept: 'FQD / 品质部',
        roles: ['factory_contact'],
      },
      landing: '/factory/tasks/S-20260911-0019',
    });
    const cookie = response.headers.get('set-cookie') ?? '';
    expect(cookie).toMatch(/^forcome_portal_session=[^;]+;/);
    expect(cookie).toMatch(/Max-Age=86400/);
    expect(cookie).toMatch(/Path=\//);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
    // 只发在公网子域名：不带 Domain，只认发它的主机
    expect(cookie).not.toMatch(/Domain=/i);
    expect(browser.cookie('forcome_portal_session')).toBeDefined();
    expect(browser.cookie('forcome_session')).toBeUndefined();

    expect(await portalSessionsOf(memberIdOf('chengong'))).toContainEqual({
      origin: 'factory_portal',
      memberId: memberIdOf('chengong'),
    });
    expect(await t.auditRecords({ action: 'auth.login' })).toContainEqual(
      expect.objectContaining({
        actorName: '陈工',
        objectLabel: '钉钉内免登',
        after: { method: 'dingtalk_inapp', origin: 'factory_portal' },
        source: 'factory_portal',
        ip: '58.211.20.6',
      }),
    );
  });

  it('审批人打开审批单的链接：建手机审批会话（客服主管、售后负责人都可以）', async () => {
    for (const key of ['zhoumin', 'wanglei']) {
      const { response } = await portalLogin(key, '/approve/AP-20260911-001');
      expect(response.status).toBe(200);
      expect(portalLoginResponseSchema.parse(await response.json())).toMatchObject({
        origin: 'mobile_approval',
        group: 'approve',
        landing: '/approve/AP-20260911-001',
      });
      expect(await portalSessionsOf(memberIdOf(key))).toContainEqual({
        origin: 'mobile_approval',
        memberId: memberIdOf(key),
      });
    }
  });

  it('直接打开根路径按角色落组：生产厂对接人进 /factory，否则有审批权限进 /approve', async () => {
    const factory = await portalLogin('chengong', '/');
    expect(portalLoginResponseSchema.parse(await factory.response.json())).toMatchObject({
      group: 'factory',
      landing: '/factory',
    });
    const approve = await portalLogin('zhoumin', '/');
    expect(portalLoginResponseSchema.parse(await approve.response.json())).toMatchObject({
      group: 'approve',
      landing: '/approve',
    });
  });

  it('有角色但不对口（G2 公网越权）：403，照 G2 的写法写能用的角色、当前角色与管理员；不建会话、不发 Cookie', async () => {
    const before = (await t.auditRecords({ action: 'auth.login' })).length;
    const agent = await portalLogin('liting', '/approve/AP-20260911-001');
    expect(agent.response.status).toBe(403);
    expect(await agent.response.json()).toEqual({
      error: 'forbidden',
      message:
        '「手机审批」只对客服主管、售后负责人开放。你当前的角色是坐席，如需开通请联系管理员刘洋。',
    });
    expect(agent.browser.cookie('forcome_portal_session')).toBeUndefined();

    const supervisor = await portalLogin('zhoumin', '/factory/tasks/S-20260911-0019');
    expect(supervisor.response.status).toBe(403);
    expect(await supervisor.response.json()).toMatchObject({
      error: 'forbidden',
      message:
        '「工厂工作台」只对生产厂对接人开放。你当前的角色是客服主管，如需开通请联系管理员刘洋。',
    });

    const root = await portalLogin('zhaoqian', '/');
    expect(root.response.status).toBe(403);
    expect(await root.response.json()).toMatchObject({
      message:
        '「工厂工作台」「手机审批」只对客服主管、售后负责人、生产厂对接人开放。你当前的角色是知识库负责人，如需开通请联系管理员刘洋。',
    });
    expect((await t.auditRecords({ action: 'auth.login' })).length).toBe(before);
  });

  it('停用、没有角色回 G12（同主应用）：账号已停用、还没有分配角色', async () => {
    await addDingtalkMember('portal-disabled', {
      name: '孙停',
      roles: ['supervisor'],
      status: 'disabled',
    });
    const disabled = await portalLogin('portal-disabled', '/approve/AP-20260911-001');
    expect(disabled.response.status).toBe(403);
    expect(loginDeniedSchema.parse(await disabled.response.json())).toMatchObject({
      reason: 'disabled',
      message: '你的账号已停用（钉钉离职或管理员停用）。',
    });

    // 生产厂负责人在钉钉通讯录里、成员表里没有角色
    const noRole = await portalLogin(factoryHeadUserId('FQD'), '/factory');
    expect(noRole.response.status).toBe(403);
    expect(loginDeniedSchema.parse(await noRole.response.json())).toMatchObject({
      reason: 'no_role',
      message: '你的钉钉账号还没有在本系统分配角色，请联系管理员刘洋。',
    });
    expect(noRole.browser.cookie('forcome_portal_session')).toBeUndefined();
  });

  it('免登失败：免登码只能用一次（400 code_invalid）；连不上钉钉 502', async () => {
    const { code } = await portalLogin('chengong', '/factory');
    const again = await newBrowser().post('/api/portal/auth/dingtalk', {
      code,
      target: '/factory',
    });
    expect(again.status).toBe(400);
    expect(loginFailedSchema.parse(await again.json()).reason).toBe('code_invalid');

    dingtalk().faults.failNext({ kind: 'timeout' }, { operation: 'login' });
    const { response } = await portalLogin('chengong', '/factory');
    expect(response.status).toBe(502);
    expect(loginFailedSchema.parse(await response.json()).reason).toBe('dingtalk_unavailable');
  });

  it('目标不是站内路径的拒收（400），不建会话', async () => {
    const browser = newBrowser();
    const code = dingtalk().issueAuthCode('chengong');
    const res = await browser.post('/api/portal/auth/dingtalk', {
      code,
      target: '//evil.example/factory',
    });
    expect(res.status).toBe(400);
    expect(browser.cookie('forcome_portal_session')).toBeUndefined();
  });

  it('当前的公网会话：GET /api/portal/auth/session 只认公网 Cookie；没有时 401', async () => {
    const browser = await signedIn('zhoumin', '/approve');
    const res = await browser.get('/api/portal/auth/session');
    expect(res.status).toBe(200);
    expect(portalSessionSchema.parse(await res.json())).toEqual({
      origin: 'mobile_approval',
      group: 'approve',
      member: {
        id: memberIdOf('zhoumin'),
        name: '周敏',
        dept: 'FSH / 客服部',
        roles: ['supervisor'],
      },
    });
    expect((await newBrowser().get('/api/portal/auth/session')).status).toBe(401);
    // 内网会话不算公网会话
    const intranet = await t.loginAs('客服主管');
    expect((await intranet.get('/api/portal/auth/session')).status).toBe(401);
  });
});

describe('按会话来源比对路由前缀（规格 3.3、Testing「隔离」，E-24）', () => {
  async function deniedRecords() {
    return (await t.auditRecords({ action: 'access.denied' })).filter(
      (r) => (r.after as { reason?: string } | null)?.reason === 'session_origin',
    );
  }

  it('工厂工作台会话只能调 /api/factory/*：调手机审批与内网的接口 403 并记越权审计', async () => {
    const browser = await signedIn('chengong', '/factory');
    const own = await browser.get('/api/factory/demo/whoami');
    expect(own.status).toBe(200);
    expect(await own.json()).toEqual({
      name: '陈工',
      source: 'factory_portal',
      financeVisible: false,
      can: {
        'factory.portal': true,
        'approval.approve_filing': false,
        'approval.approve_actions': false,
        'ticket.view': false,
        'settings.supervisor': false,
      },
    });

    const before = (await deniedRecords()).length;
    for (const path of ['/api/mobile/demo/whoami', '/api/me', '/api/tickets', '/api/logout']) {
      const res = path === '/api/logout' ? await browser.post(path) : await browser.get(path);
      expect(res.status, path).toBe(403);
      expect(((await res.json()) as { error: string }).error).toBe('forbidden');
    }
    const records = (await deniedRecords()).slice(before);
    expect(records).toHaveLength(4);
    expect(records).toContainEqual(
      expect.objectContaining({
        actorName: '陈工',
        source: 'factory_portal',
        ip: '58.211.20.6',
        objectType: 'login',
        objectLabel: '工厂工作台会话',
        storeId: null,
        after: {
          reason: 'session_origin',
          origin: 'factory_portal',
          method: 'GET',
          path: '/api/mobile/demo/whoami',
        },
      }),
    );
    expect(records.map((r) => (r.after as { path: string }).path).sort()).toEqual(
      ['/api/logout', '/api/me', '/api/mobile/demo/whoami', '/api/tickets'].sort(),
    );
    // 被拒不退出：会话还在，照常调自己的前缀
    expect((await browser.get('/api/factory/demo/whoami')).status).toBe(200);
  });

  it('手机审批会话只能调 /api/mobile/*，会话里只有审批的能力（内网的其他能力不带进来）', async () => {
    const browser = await signedIn('zhoumin', '/approve');
    const own = await browser.get('/api/mobile/demo/whoami');
    expect(own.status).toBe(200);
    expect(await own.json()).toEqual({
      name: '周敏',
      source: 'mobile_approval',
      financeVisible: true,
      can: {
        'factory.portal': false,
        'approval.approve_filing': true,
        'approval.approve_actions': true,
        'ticket.view': false,
        'settings.supervisor': false,
      },
    });
    const before = (await deniedRecords()).length;
    for (const path of ['/api/factory/demo/whoami', '/api/tickets', '/api/nav/badges']) {
      expect((await browser.get(path)).status, path).toBe(403);
    }
    expect((await deniedRecords()).slice(before)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          actorName: '周敏',
          source: 'mobile_approval',
          objectLabel: '手机审批会话',
          after: expect.objectContaining({
            reason: 'session_origin',
            origin: 'mobile_approval',
            path: '/api/factory/demo/whoami',
          }) as unknown,
        }),
      ]),
    );
  });

  it('内网会话调公网两组的前缀同样 403 并记越权审计（界面不同，不混用）；内网接口照常', async () => {
    const intranet = await t.loginAs('客服主管');
    const before = (await deniedRecords()).length;
    expect((await intranet.get('/api/mobile/demo/whoami')).status).toBe(403);
    expect((await intranet.get('/api/factory/demo/whoami')).status).toBe(403);
    // 两组前缀下还没有的接口也先按来源把关，不是 404
    expect((await intranet.get('/api/mobile/approvals')).status).toBe(403);
    expect((await intranet.get('/api/me')).status).toBe(200);
    const records = (await deniedRecords()).slice(before);
    expect(records).toHaveLength(3);
    expect(records[0]).toMatchObject({
      actorName: '周敏',
      source: 'intranet',
      ip: TEST_CLIENT_IP,
      objectLabel: '内网会话',
      after: { reason: 'session_origin', origin: 'intranet', method: 'GET' },
    });
  });

  it('来源对上的会话调本组前缀下还没有的接口是 404；没有会话 401', async () => {
    const browser = await signedIn('chengong', '/factory');
    expect((await browser.get('/api/factory/no-such-endpoint')).status).toBe(404);
    expect((await newBrowser().get('/api/factory/demo/whoami')).status).toBe(401);
    expect((await newBrowser().get('/api/mobile/demo/whoami')).status).toBe(401);
  });

  it('改写路径绕不过：/api/factory/../me 落到内网接口，照样按来源 403', async () => {
    const browser = await signedIn('chengong', '/factory');
    const before = (await deniedRecords()).length;
    expect((await browser.get('/api/factory/../me')).status).toBe(403);
    expect((await browser.get('/api/factory/%2e%2e/tickets')).status).toBe(403);
    expect((await deniedRecords()).length).toBe(before + 2);
  });
});

describe('公网会话与内网会话并存，各自过期（口径 #9）', () => {
  it('同一个浏览器里两个 Cookie 互不影响：内网调内网、公网调公网；退出内网不影响公网', async () => {
    const browser = await t.loginAs('客服主管');
    await signedIn('zhoumin', '/approve', browser);
    expect(browser.cookie('forcome_session')).toBeDefined();
    expect(browser.cookie('forcome_portal_session')).toBeDefined();
    expect((await browser.get('/api/me')).status).toBe(200);
    expect((await browser.get('/api/mobile/demo/whoami')).status).toBe(200);
    expect((await browser.post('/api/logout')).status).toBe(204);
    expect((await browser.get('/api/mobile/demo/whoami')).status).toBe(200);
  });

  it('公网会话 24 小时无操作过期（401 session_expired，清 Cookie、删会话）；内网会话同时还在', async () => {
    const browser = await t.loginAs('客服主管');
    await signedIn('zhoumin', '/approve', browser);
    t.clock.advance({ hours: 23 });
    // 23 小时内有操作：续期
    expect((await browser.get('/api/mobile/demo/whoami')).status).toBe(200);
    t.clock.advance({ hours: 23 });
    expect((await browser.get('/api/mobile/demo/whoami')).status).toBe(200);
    expect((await browser.get('/api/me')).status).toBe(200);
    t.clock.advance({ hours: 24 });
    const expired = await browser.get('/api/mobile/demo/whoami');
    expect(expired.status).toBe(401);
    expect(((await expired.json()) as { error: string }).error).toBe('session_expired');
    expect(browser.cookie('forcome_portal_session')).toBeUndefined();
    expect((await browser.get('/api/portal/auth/session')).status).toBe(401);
    // 内网 7 天：24 小时还在
    expect((await browser.get('/api/me')).status).toBe(200);
  });

  it('角色改了下一次请求即作废（401），重新免登按新角色回 G2', async () => {
    const userId = 'portal-role-change';
    const id = await addDingtalkMember(userId, { name: '吴改', roles: ['aftersales_owner'] });
    const browser = await signedIn(userId, '/approve');
    expect((await browser.get('/api/mobile/demo/whoami')).status).toBe(200);
    await t.runtime.db
      .update(memberTable)
      .set({ roles: ['agent'] })
      .where(eq(memberTable.id, id));
    expect((await browser.get('/api/mobile/demo/whoami')).status).toBe(401);
    expect(browser.cookie('forcome_portal_session')).toBeUndefined();
    const again = await portalLogin(userId, '/approve', browser);
    expect(again.response.status).toBe(403);
  });

  it('换组：已有工厂工作台会话的人点开审批单的链接，按新目标重新免登，换成手机审批会话，旧会话作废', async () => {
    const userId = 'portal-both';
    const id = await addDingtalkMember(userId, {
      name: '郑兼',
      roles: ['aftersales_owner', 'factory_contact'],
      factoryCode: 'FQD',
    });
    const browser = await signedIn(userId, '/');
    expect(await portalSessionsOf(id)).toEqual([{ origin: 'factory_portal', memberId: id }]);
    const old = browser.cookie('forcome_portal_session');
    await signedIn(userId, '/approve/AP-20260911-001', browser);
    expect(browser.cookie('forcome_portal_session')).not.toBe(old);
    const sessions = await t.runtime.db
      .select({ origin: sessionTable.origin })
      .from(sessionTable)
      .where(eq(sessionTable.memberId, id));
    expect(sessions).toEqual([{ origin: 'mobile_approval' }]);
    expect((await browser.get('/api/mobile/demo/whoami')).status).toBe(200);
    expect((await browser.get('/api/factory/demo/whoami')).status).toBe(403);
  });
});
