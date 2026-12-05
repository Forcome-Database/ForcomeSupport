import type { PortalLoginRequest, PortalLoginResponse, PortalSession } from '@forcome/contracts';
import { describe, expect, it } from 'vitest';
import { ApiRequestError, LoginDeniedError, LoginFailedError, NetworkError } from '@/lib/http';
import { openPortal, portalTargetOf, signInPortal, type PortalAuthDeps } from './portal-auth';

/*
 * 公网入口打开时（待办 36，规格 3.3；协调者 2026-12-05 问 2）：先问有没有公网会话，有且是这一组的直接进；
 * 没有（或是另一组的）在钉钉里免登——免登码失效时先静默重取一次，再失败才出失败卡；不在钉钉里出「请在钉钉里打开」；
 * 停用、没有角色回 G12，有角色但不对口回 G2。
 */

const PARAMS = { corpId: 'dingfakecorp', clientId: 'dingfakeclient' };
const CHENGONG = {
  id: '00000000-0000-4000-8000-000000000007',
  name: '陈工',
  dept: 'FQD / 品质部',
  roles: ['factory_contact' as const],
};
const factorySession: PortalSession = {
  origin: 'factory_portal',
  group: 'factory',
  member: CHENGONG,
};

function deps(overrides: Partial<PortalAuthDeps> = {}) {
  const calls = { codes: 0, logins: [] as PortalLoginRequest[] };
  const base: PortalAuthDeps = {
    inDingtalk: () => true,
    currentSession: () => Promise.resolve(null),
    inAppParams: () => Promise.resolve({ inApp: PARAMS }),
    requestAuthCode: () => {
      calls.codes += 1;
      return Promise.resolve(`code-${calls.codes}`);
    },
    login: (request) => {
      calls.logins.push(request);
      const response: PortalLoginResponse = {
        ...factorySession,
        landing: request.target === '/' ? '/factory' : request.target,
      };
      return Promise.resolve(response);
    },
  };
  return { deps: { ...base, ...overrides }, calls };
}

describe('打开公网入口的目标', () => {
  it('地址栏的路径与查询串；portal.html 本身当作根路径', () => {
    expect(portalTargetOf('/factory/tasks/S-1', '?tab=quote')).toBe('/factory/tasks/S-1?tab=quote');
    expect(portalTargetOf('/approve/AP-20260911-001', '')).toBe('/approve/AP-20260911-001');
    expect(portalTargetOf('/portal.html', '')).toBe('/');
    expect(portalTargetOf('/', '')).toBe('/');
  });
});

describe('已有公网会话', () => {
  it('是这一组的：直接进，落到原链接；不取免登码', async () => {
    const { deps: d, calls } = deps({ currentSession: () => Promise.resolve(factorySession) });
    await expect(openPortal(d, '/factory/tasks/S-1')).resolves.toEqual({
      kind: 'signed_in',
      session: factorySession,
      landing: '/factory/tasks/S-1',
    });
    expect(calls.codes).toBe(0);
  });

  it('打开根路径：落到会话那一组的首页', async () => {
    const { deps: d } = deps({ currentSession: () => Promise.resolve(factorySession) });
    await expect(openPortal(d, '/')).resolves.toMatchObject({
      kind: 'signed_in',
      landing: '/factory',
    });
  });

  it('是另一组的（点开了另一组的链接）：按新目标重新免登、换会话', async () => {
    const { deps: d, calls } = deps({ currentSession: () => Promise.resolve(factorySession) });
    await openPortal(d, '/approve/AP-20260911-001');
    expect(calls.logins).toEqual([{ code: 'code-1', target: '/approve/AP-20260911-001' }]);
  });
});

describe('没有公网会话：钉钉内免登', () => {
  it('免登码与目标换会话，落到服务端给的落点', async () => {
    const { deps: d, calls } = deps();
    await expect(openPortal(d, '/')).resolves.toEqual({
      kind: 'signed_in',
      session: factorySession,
      landing: '/factory',
    });
    expect(calls.logins).toEqual([{ code: 'code-1', target: '/' }]);
  });

  it('不在钉钉里打开：「请在钉钉里打开」，不取参数也不取免登码', async () => {
    const { deps: d, calls } = deps({ inDingtalk: () => false });
    await expect(openPortal(d, '/factory')).resolves.toEqual({ kind: 'not_in_dingtalk' });
    expect(calls.codes).toBe(0);
  });

  it('服务端没配 CorpId（inApp 为 null）：不是用户的问题，出失败卡', async () => {
    const { deps: d } = deps({ inAppParams: () => Promise.resolve({ inApp: null }) });
    await expect(openPortal(d, '/factory')).resolves.toEqual({ kind: 'failed' });
  });

  it('钉钉没给免登码、连不上服务器：失败卡', async () => {
    const noCode = deps({ requestAuthCode: () => Promise.reject(new Error('dd fail')) });
    await expect(openPortal(noCode.deps, '/factory')).resolves.toEqual({ kind: 'failed' });
    const offline = deps({
      currentSession: () => Promise.reject(new NetworkError(new Error('x'))),
    });
    await expect(openPortal(offline.deps, '/factory')).resolves.toEqual({ kind: 'failed' });
  });

  it('免登码失效：静默重新取一次免登码再换；成功就进', async () => {
    let attempt = 0;
    const { deps: d, calls } = deps({
      login: (request) => {
        attempt += 1;
        calls.logins.push(request);
        if (attempt === 1) {
          return Promise.reject(new LoginFailedError(400, 'code_invalid', '扫码结果已失效'));
        }
        return Promise.resolve({ ...factorySession, landing: '/factory' });
      },
    });
    await expect(openPortal(d, '/factory')).resolves.toMatchObject({ kind: 'signed_in' });
    expect(calls.logins.map((l) => l.code)).toEqual(['code-1', 'code-2']);
  });

  it('重取一次仍失效才出失败卡；连不上钉钉不重取，直接失败卡', async () => {
    const invalid = deps({
      login: (request) => {
        invalid.calls.logins.push(request);
        return Promise.reject(new LoginFailedError(400, 'code_invalid', '扫码结果已失效'));
      },
    });
    await expect(openPortal(invalid.deps, '/factory')).resolves.toEqual({ kind: 'failed' });
    expect(invalid.calls.logins).toHaveLength(2);

    const down = deps({
      login: (request) => {
        down.calls.logins.push(request);
        return Promise.reject(new LoginFailedError(502, 'dingtalk_unavailable', '暂时连不上钉钉'));
      },
    });
    await expect(openPortal(down.deps, '/factory')).resolves.toEqual({ kind: 'failed' });
    expect(down.calls.logins).toHaveLength(1);
  });

  it('停用、没有角色：G12（原因与后端给的说明）', async () => {
    const { deps: d } = deps({
      login: () =>
        Promise.reject(
          new LoginDeniedError('disabled', '你的账号已停用（钉钉离职或管理员停用）。'),
        ),
    });
    await expect(openPortal(d, '/approve')).resolves.toEqual({
      kind: 'denied',
      reason: 'disabled',
      message: '你的账号已停用（钉钉离职或管理员停用）。',
    });
  });

  it('有角色但不对口：G2（后端给的说明）', async () => {
    const message =
      '「手机审批」只对客服主管、售后负责人开放。你当前的角色是坐席，如需开通请联系管理员刘洋。';
    const { deps: d } = deps({
      login: () => Promise.reject(new ApiRequestError(403, 'forbidden', message)),
    });
    await expect(openPortal(d, '/approve/AP-20260911-001')).resolves.toEqual({
      kind: 'forbidden',
      message,
    });
  });

  it('其他意外（500 等）：失败卡', async () => {
    const { deps: d } = deps({
      login: () => Promise.reject(new ApiRequestError(500, 'internal', '服务器内部错误')),
    });
    await expect(signInPortal(d, '/factory')).resolves.toEqual({ kind: 'failed' });
  });
});
