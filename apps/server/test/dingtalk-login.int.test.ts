import {
  currentMemberSchema,
  dingtalkInAppParamsSchema,
  dingtalkLoginStartSchema,
  ledgerSchema,
  loginDeniedSchema,
  loginFailedSchema,
} from '@forcome/contracts';
import { getDemoFixture } from '@forcome/fixtures';
import { desc } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dingtalkClient, factoryHeadUserId } from '../src/modules/integration';
import { session as sessionTable } from '../src/modules/org/schema';
import { dingtalkReconcileJob } from '../src/modules/org';
import { createApiClient } from './api-client';
import { startTestHarness, TEST_CLIENT_IP, type TestHarness } from './harness';

/*
 * 钉钉扫码登录（待办 05；G11、G12、AC-ST-06；ADR 0010）：开一次登录（state 记在 Cookie）→ 扫码确认（Fake 钉钉发授权码）
 * → 授权码与 state 换会话。扫码登录换出的是与开发登录同一种会话；被拒按 G12 的三种原因写明；失败（授权码失效、state 对不上、
 * 连不上钉钉）分别报出。
 */

let t: TestHarness;
const dingtalk = () => t.clients.fake(dingtalkClient);
const fixture = getDemoFixture();
const DIRECT = fixture.stores.find((s) => s.name === 'Forcome Direct')!.id;

beforeAll(async () => {
  t = await startTestHarness();
  await t.loadFixtures();
  dingtalk().replay(fixture);
  await t.enqueue(dingtalkReconcileJob, {});
  await t.runJobs();
});

afterAll(async () => {
  await t.close();
});

describe('扫码登录换出与开发登录同一种会话', () => {
  it('开一次登录：Fake 钉钉画示意二维码，给出这次的 state（Cookie 里也有一份）与钉钉带回的地址', async () => {
    const browser = createApiClient(
      { request: (input, init) => t.api.request(input, init) },
      { ip: TEST_CLIENT_IP },
    );
    const res = await browser.request('/api/auth/dingtalk/start', {
      method: 'POST',
      headers: { host: 'support-dev.forcome.internal:4510', 'x-forwarded-proto': 'https' },
    });
    expect(res.status).toBe(200);
    const start = dingtalkLoginStartSchema.parse(await res.json());
    expect(start).toEqual({
      mode: 'fake',
      clientId: null,
      redirectUri: 'https://support-dev.forcome.internal:4510/login/dingtalk',
      state: expect.any(String) as string,
    });
    expect(browser.cookie('forcome_login_state')).toBe(start.state);
    expect(res.headers.get('set-cookie')).toMatch(
      /Path=\/api\/auth\/dingtalk; HttpOnly; SameSite=Lax/,
    );
  });

  it('已分配角色与店铺的成员扫码后进入默认首页，只见授权店铺的数据（AC-ST-06）；审计「登录（钉钉扫码）」', async () => {
    // 新同事：先在钉钉通讯录里，管理员（P20，待办 06）给了坐席角色与 Forcome Direct 一个店铺
    const memberId = await t.addMember({
      dingtalkUserId: 'zhaolei',
      name: '赵磊',
      dept: 'FSH / 客服部',
      roles: ['agent'],
      allStores: false,
      storeIds: [DIRECT],
    });
    dingtalk().addUser({ userId: 'zhaolei', name: '赵磊', departmentIds: ['101'], email: null });
    await t.runJobs();

    const { client, response } = await t.scanLogin('zhaolei');
    expect(response.status).toBe(200);
    expect(currentMemberSchema.parse(await response.json())).toMatchObject({
      id: memberId,
      name: '赵磊',
      home: 'inbox',
      nav: ['inbox', 'tickets', 'aftersales', 'approvals', 'knowledge'],
      stores: { all: false, storeIds: [DIRECT] },
    });
    expect(client.cookie('forcome_session')).toBeDefined();
    // state 只用一次
    expect(client.cookie('forcome_login_state')).toBeUndefined();

    // 台账（坐席只读）只有 Forcome Direct 的单
    const ledger = await client.get('/api/aftersales/ledger?from=2026-09-01&to=2026-09-30');
    expect(ledger.status).toBe(200);
    const rows = ledgerSchema.parse(await ledger.json()).items;
    expect(rows.length).toBeGreaterThan(0);
    expect(new Set(rows.map((row) => row.store.id))).toEqual(new Set([DIRECT]));
    const all = await (
      await t.loginAs('售后负责人')
    ).get('/api/aftersales/ledger?from=2026-09-01&to=2026-09-30');
    expect(ledgerSchema.parse(await all.json()).items.length).toBeGreaterThan(rows.length);

    expect(await t.auditRecords({ action: 'auth.login' })).toContainEqual(
      expect.objectContaining({
        actorName: '赵磊',
        objectType: 'login',
        objectLabel: '钉钉扫码',
        after: { method: 'dingtalk' },
      }),
    );
  });

  it('示例成员（钉钉用户 ID 是夹具的 key）扫码登录：客服主管进入收件箱（PRD 4.1）', async () => {
    const { response } = await t.scanLogin('zhoumin');
    expect(currentMemberSchema.parse(await response.json())).toMatchObject({
      name: '周敏',
      home: 'inbox',
    });
  });
});

describe('登录被拒（G12）', () => {
  it('未分配角色的钉钉用户（生产厂负责人）：写出原因与在职管理员', async () => {
    const { client, response } = await t.scanLogin(factoryHeadUserId('FQD'));
    expect(response.status).toBe(403);
    expect(loginDeniedSchema.parse(await response.json())).toMatchObject({
      reason: 'no_role',
      message: '你的钉钉账号还没有在本系统分配角色，请联系管理员刘洋。',
      member: { name: '刘厂长', dept: 'FQD', roles: [] },
    });
    expect(client.cookie('forcome_session')).toBeUndefined();
  });

  it('刚加入钉钉、还没同步进来的人扫码：当场补进成员表，按未分配角色拒绝', async () => {
    dingtalk().addUser(
      { userId: 'newcomer', name: '新同事', departmentIds: ['101'], email: null },
      { silent: true },
    );
    const { response } = await t.scanLogin('newcomer');
    expect(loginDeniedSchema.parse(await response.json())).toMatchObject({
      reason: 'no_role',
      member: { name: '新同事', dept: 'FSH / 客服部', roles: [] },
    });
  });

  it('离职事件漏了、成员表里还是在职时扫码：钉钉认不出他在本组织，当场停用并拒绝「账号已停用」', async () => {
    await t.addMember({
      dingtalkUserId: 'leaver',
      name: '要离职的人',
      dept: 'FSH / 客服部',
      roles: ['agent'],
      allStores: true,
    });
    dingtalk().addUser({
      userId: 'leaver',
      name: '要离职的人',
      departmentIds: ['101'],
      email: null,
    });
    await t.runJobs();
    expect((await t.scanLogin('leaver')).response.status).toBe(200);

    dingtalk().removeUser('leaver', { silent: true });
    const { response } = await t.scanLogin('leaver');
    expect(response.status).toBe(403);
    expect(loginDeniedSchema.parse(await response.json())).toMatchObject({
      reason: 'disabled',
      message: '你的账号已停用（钉钉离职或管理员停用）。',
    });
    expect(await t.auditRecords({ action: 'member.dingtalk_left' })).toContainEqual(
      expect.objectContaining({ objectLabel: '要离职的人' }),
    );
  });

  it('用户 ID 给了另一个人、旧成员的离职还没同步到时扫码：不能顶替旧成员——旧成员停用，新人按未分配角色拒绝', async () => {
    await t.addMember({
      dingtalkUserId: 'shared-id',
      name: '原来的客服主管',
      dept: 'FSH / 客服部',
      roles: ['supervisor'],
      allStores: true,
    });
    dingtalk().addUser({
      userId: 'shared-id',
      unionId: 'union-original',
      name: '原来的客服主管',
      departmentIds: ['101'],
      email: null,
    });
    await t.runJobs();
    expect((await t.scanLogin('shared-id')).response.status).toBe(200);

    // 钉钉把这个用户 ID 给了新人，旧成员的离职与新人的入职都还没同步到
    dingtalk().removeUser('shared-id', { silent: true });
    dingtalk().addUser(
      {
        userId: 'shared-id',
        unionId: 'union-newcomer',
        name: '新来的人',
        departmentIds: ['101'],
        email: null,
      },
      { silent: true },
    );
    const { client, response } = await t.scanLogin('shared-id');
    expect(response.status).toBe(403);
    expect(loginDeniedSchema.parse(await response.json())).toMatchObject({
      reason: 'no_role',
      member: { name: '新来的人', roles: [] },
    });
    expect(client.cookie('forcome_session')).toBeUndefined();
    expect(await t.auditRecords({ action: 'member.dingtalk_left' })).toContainEqual(
      expect.objectContaining({ objectLabel: '原来的客服主管' }),
    );
  });

  // 复用 G12「未分配角色」的写法（协调者 2026-10-06 决定，用户口径：全面不考虑合规；PRD v2.23 G12）
  it('钉钉认得出、成员表里没有的人（不是本组织的，或通讯录权限范围没覆盖）：按未分配角色拒绝', async () => {
    const { response } = await t.scanLogin('stranger');
    expect(response.status).toBe(403);
    expect(loginDeniedSchema.parse(await response.json())).toEqual({
      error: 'login_denied',
      reason: 'no_role',
      message: '你的钉钉账号还没有在本系统分配角色，请联系管理员刘洋。',
    });
  });

  it('只有生产厂对接人角色（G12 第四种）：「请在钉钉手机端打开」，带上是谁（只记录与排查用）', async () => {
    const { response } = await t.scanLogin('chengong');
    expect(response.status).toBe(403);
    expect(loginDeniedSchema.parse(await response.json())).toEqual({
      error: 'login_denied',
      reason: 'factory_portal_only',
      message: '你的角色是生产厂对接人，请在钉钉手机端从「工作台」打开「工厂工作台」。',
      member: { name: '陈工', dept: 'FQD / 品质部', roles: ['factory_contact'] },
    });
  });

  it('会话过期：7 天无操作后受保护接口返回 session_expired（「7 天未操作，已退出登录」）', async () => {
    const { client } = await t.scanLogin('liuyang');
    t.clock.advance({ days: 7 });
    const res = await client.get('/api/me');
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({
      error: 'session_expired',
      message: '7 天未操作，已退出登录',
    });
  });
});

describe('扫码登录失败', () => {
  it('授权码只能用一次：再用同一个授权码报「扫码结果已失效」', async () => {
    const browser = createApiClient(
      { request: (input, init) => t.api.request(input, init) },
      { ip: TEST_CLIENT_IP },
    );
    const start = dingtalkLoginStartSchema.parse(
      await (await browser.post('/api/auth/dingtalk/start')).json(),
    );
    const authCode = dingtalk().issueAuthCode('liting');
    expect(
      (await browser.post('/api/auth/dingtalk/login', { authCode, state: start.state })).status,
    ).toBe(200);

    const again = await browser.post('/api/auth/dingtalk/start');
    const { state } = dingtalkLoginStartSchema.parse(await again.json());
    const reused = await browser.post('/api/auth/dingtalk/login', { authCode, state });
    expect(reused.status).toBe(400);
    expect(loginFailedSchema.parse(await reused.json())).toEqual({
      error: 'login_failed',
      reason: 'code_invalid',
      message: '扫码结果已失效',
    });
  });

  it('state 对不上（没开过登录、换了浏览器、或已经用过）：「登录已过期」，不调钉钉', async () => {
    const browser = createApiClient(
      { request: (input, init) => t.api.request(input, init) },
      { ip: TEST_CLIENT_IP },
    );
    const authCode = dingtalk().issueAuthCode('liting');
    const loginCalls = () => dingtalk().faults.calls.filter((call) => call === 'login').length;
    const callsBefore = loginCalls();
    const noStart = await browser.post('/api/auth/dingtalk/login', { authCode, state: 'forged' });
    expect(loginFailedSchema.parse(await noStart.json())).toMatchObject({
      reason: 'state_mismatch',
      message: '登录已过期',
    });
    expect(noStart.status).toBe(400);

    await browser.post('/api/auth/dingtalk/start');
    const wrong = await browser.post('/api/auth/dingtalk/login', { authCode, state: 'forged' });
    expect(loginFailedSchema.parse(await wrong.json()).reason).toBe('state_mismatch');
    // 没调钉钉，授权码也没被消耗
    expect(loginCalls()).toBe(callsBefore);
    await browser.post('/api/auth/dingtalk/start');
    const { state } = dingtalkLoginStartSchema.parse(
      await (await browser.post('/api/auth/dingtalk/start')).json(),
    );
    expect((await browser.post('/api/auth/dingtalk/login', { authCode, state })).status).toBe(200);
  });

  it('连不上钉钉：502「暂时连不上钉钉」', async () => {
    dingtalk().faults.failNext({ kind: 'timeout' }, { operation: 'login' });
    const { response } = await t.scanLogin('liting');
    expect(response.status).toBe(502);
    expect(loginFailedSchema.parse(await response.json())).toMatchObject({
      reason: 'dingtalk_unavailable',
      message: '暂时连不上钉钉',
    });
  });
});

describe('钉钉内免登（G11，合并期规格 3.3，待办 05）', () => {
  /** 在钉钉里打开主应用：取免登参数 → 钉钉客户端发免登码（Fake 钉钉替身）→ 免登码换会话 */
  async function inAppLogin(dingtalkUserId: string) {
    const browser = createApiClient(
      { request: (input, init) => t.api.request(input, init) },
      { ip: TEST_CLIENT_IP },
    );
    const params = dingtalkInAppParamsSchema.parse(
      await (await browser.get('/api/auth/dingtalk-inapp')).json(),
    );
    const code = dingtalk().issueAuthCode(dingtalkUserId);
    const response = await browser.post('/api/auth/dingtalk-inapp', { code });
    return { browser, params, code, response };
  }

  it('Fake 钉钉给出免登参数；免登码换出内网会话（origin = intranet），进入默认首页；审计「登录（钉钉内免登）」，来源内网', async () => {
    const { browser, params, response } = await inAppLogin('liting');
    expect(params).toEqual({ inApp: { corpId: 'dingfakecorp', clientId: 'dingfakeclient' } });
    expect(response.status).toBe(200);
    expect(currentMemberSchema.parse(await response.json())).toMatchObject({
      name: '李婷',
      home: 'inbox',
    });
    expect(browser.cookie('forcome_session')).toBeDefined();
    // 不经扫码，不发 state 的 Cookie
    expect(browser.cookie('forcome_login_state')).toBeUndefined();
    expect((await browser.get('/api/me')).status).toBe(200);

    const [session] = await t.runtime.db
      .select({ origin: sessionTable.origin })
      .from(sessionTable)
      .orderBy(desc(sessionTable.createdAt))
      .limit(1);
    expect(session?.origin).toBe('intranet');
    expect(await t.auditRecords({ action: 'auth.login' })).toContainEqual(
      expect.objectContaining({
        actorName: '李婷',
        objectLabel: '钉钉内免登',
        after: { method: 'dingtalk_inapp' },
        source: 'intranet',
      }),
    );
  });

  it('被拒同扫码登录（G12）：未分配角色、只有生产厂对接人角色', async () => {
    const { response } = await inAppLogin(factoryHeadUserId('FQD'));
    expect(response.status).toBe(403);
    expect(loginDeniedSchema.parse(await response.json()).reason).toBe('no_role');
  });

  it('免登失败回到扫码登录（G11 ④）：免登码只能用一次「扫码结果已失效」；连不上钉钉 502', async () => {
    const { code } = await inAppLogin('chenchen');
    const again = await t.api.post('/api/auth/dingtalk-inapp', { code });
    expect(again.status).toBe(400);
    expect(loginFailedSchema.parse(await again.json())).toMatchObject({
      reason: 'code_invalid',
      message: '扫码结果已失效',
    });

    dingtalk().faults.failNext({ kind: 'timeout' }, { operation: 'login' });
    const { response } = await inAppLogin('chenchen');
    expect(response.status).toBe(502);
    expect(loginFailedSchema.parse(await response.json()).reason).toBe('dingtalk_unavailable');
  });
});
