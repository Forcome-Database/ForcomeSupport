import type { PortalSession } from '@forcome/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ApiRequestError } from '@/lib/http';
import type { PortalAuthDeps } from './portal-auth';
import { createPortalClient, SessionLostError, SessionRenewedError } from './portal-client';
import { PortalGateStore } from './portal-gate-store';

/*
 * 公网页面遇到 401（会话 24 小时无操作过期、被换掉）：静默重新免登（协调者 2026-12-05 问 2 d）。成功后——
 * - GET 自动重发一次；带 request_id 的写请求（04 的 runClientRequest，幂等）也自动重发一次；
 * - 其余写请求不自动重发：页面与已填的内容原样保留，弹 G5 失败浮层「<动作>失败：登录已续期」「请再提交一次」；
 * 重新免登失败时门换成相应的卡（失败卡 b；停用、没有角色 G12；不对口 G2），请求抛 SessionLostError。
 */

const MEMBER = {
  id: '00000000-0000-4000-8000-000000000003',
  name: '周敏',
  dept: 'FSH / 客服部',
  roles: ['supervisor' as const],
};
const approveSession: PortalSession = {
  origin: 'mobile_approval',
  group: 'approve',
  member: MEMBER,
};
const okSchema = z.object({ ok: z.boolean() });

/** 假的服务端：responses 依次给出各次请求的状态码；记下每次请求 */
function fakeServer(statuses: number[]) {
  const seen: { path: string; method: string; body: unknown }[] = [];
  const send = (path: string, init?: RequestInit): Promise<Response> => {
    seen.push({
      path,
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
    });
    const status = statuses.shift() ?? 200;
    if (status === 401) {
      return Promise.reject(
        new ApiRequestError(401, 'session_expired', '24 小时未操作，已退出登录'),
      );
    }
    return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status }));
  };
  return { send, seen };
}

/** 门：免登替身给出的结果；relogins 记下静默重新免登了几次 */
function gate(loginResult: 'ok' | 'failed' | 'denied' = 'ok') {
  let relogins = 0;
  const deps: PortalAuthDeps = {
    inDingtalk: () => true,
    currentSession: () => Promise.resolve(approveSession),
    inAppParams: () => Promise.resolve({ inApp: { corpId: 'c', clientId: 'k' } }),
    requestAuthCode: () => Promise.resolve('code'),
    login: () => {
      relogins += 1;
      if (loginResult === 'failed') {
        return Promise.reject(new ApiRequestError(502, 'login_failed', '暂时连不上钉钉'));
      }
      if (loginResult === 'denied') {
        return Promise.reject(new ApiRequestError(403, 'forbidden', '「手机审批」只对……开放'));
      }
      return Promise.resolve({ ...approveSession, landing: '/approve/AP-20260911-001' });
    },
  };
  const store = new PortalGateStore(deps, () => '/approve/AP-20260911-001');
  return { store, relogins: () => relogins };
}

async function readyGate(loginResult: 'ok' | 'failed' | 'denied' = 'ok') {
  const g = gate(loginResult);
  await g.store.open();
  expect(g.store.getState().phase).toBe('ready');
  return g;
}

describe('页面里遇到 401：静默重新免登', () => {
  it('GET：重新免登后自动重发一次，页面不换成登录卡', async () => {
    const g = await readyGate();
    const server = fakeServer([401, 200]);
    const toasts: string[] = [];
    const client = createPortalClient({
      send: server.send,
      relogin: () => g.store.relogin(),
      showRenewed: (action) => toasts.push(action),
    });
    await expect(client.request('/api/mobile/approvals', okSchema)).resolves.toEqual({ ok: true });
    expect(server.seen.map((r) => r.path)).toEqual([
      '/api/mobile/approvals',
      '/api/mobile/approvals',
    ]);
    expect(g.relogins()).toBe(1);
    expect(g.store.getState().phase).toBe('ready');
    expect(toasts).toEqual([]);
  });

  it('带 request_id 的写请求（幂等）：同样自动重发一次，带同一个 request_id', async () => {
    const g = await readyGate();
    const server = fakeServer([401, 200]);
    const client = createPortalClient({
      send: server.send,
      relogin: () => g.store.relogin(),
      showRenewed: () => undefined,
    });
    const body = {
      requestId: '7b0b7c7e-3c4e-4a39-9a0a-5f3f0f6f0b11',
      memberId: MEMBER.id,
      decision: 'approve',
    };
    await client.request('/api/mobile/approvals/AP-1/decision', okSchema, {
      method: 'POST',
      body,
      action: '批准',
    });
    expect(server.seen).toEqual([
      { path: '/api/mobile/approvals/AP-1/decision', method: 'POST', body },
      { path: '/api/mobile/approvals/AP-1/decision', method: 'POST', body },
    ]);
  });

  it('填了一半的表单遇到 401：不重发、页面不换、已填的内容还在，弹「驳回失败：登录已续期」「请再提交一次」', async () => {
    const g = await readyGate();
    const server = fakeServer([401]);
    const toasts: { action: string; error: SessionRenewedError }[] = [];
    const client = createPortalClient({
      send: server.send,
      relogin: () => g.store.relogin(),
      showRenewed: (action, error) => toasts.push({ action, error }),
    });
    // 页面上的表单（驳回原因填了一半）：提交出错时表单自己的状态不动
    const form = {
      reason: '颜色寄错了，请发起人先联系',
      submitting: false,
      error: null as unknown,
    };
    form.submitting = true;
    try {
      await client.request('/api/mobile/approvals/AP-1/reject', okSchema, {
        method: 'POST',
        body: { reason: form.reason },
        action: '驳回',
      });
    } catch (error) {
      form.error = error;
    } finally {
      form.submitting = false;
    }

    expect(server.seen).toHaveLength(1);
    expect(g.relogins()).toBe(1);
    expect(form.error).toBeInstanceOf(SessionRenewedError);
    expect(form.reason).toBe('颜色寄错了，请发起人先联系');
    // 门仍是 ready：页面（含这个表单）不被登录卡换掉
    expect(g.store.getState().phase).toBe('ready');
    expect(toasts).toHaveLength(1);
    expect(toasts[0]?.action).toBe('驳回');
    expect(toasts[0]?.error.message).toBe('登录已续期');
  });

  it('同时几个请求遇到 401：只重新免登一次', async () => {
    const g = await readyGate();
    const server = fakeServer([401, 401, 200, 200]);
    const client = createPortalClient({
      send: server.send,
      relogin: () => g.store.relogin(),
      showRenewed: () => undefined,
    });
    await Promise.all([
      client.request('/api/mobile/approvals', okSchema),
      client.request('/api/mobile/approvals/AP-1', okSchema),
    ]);
    expect(g.relogins()).toBe(1);
  });

  it('重新免登失败：门换成失败卡，请求抛 SessionLostError，不重发', async () => {
    const g = await readyGate('failed');
    // 打开时已有会话，没有免登；这次 401 后才免登，免登失败
    const server = fakeServer([401]);
    const client = createPortalClient({
      send: server.send,
      relogin: () => g.store.relogin(),
      showRenewed: () => undefined,
    });
    await expect(client.request('/api/mobile/approvals', okSchema)).rejects.toBeInstanceOf(
      SessionLostError,
    );
    expect(server.seen).toHaveLength(1);
    expect(g.store.getState()).toEqual({ phase: 'failed' });
  });

  it('重新免登时角色已不对口：门换成 G2', async () => {
    const g = await readyGate('denied');
    const client = createPortalClient({
      send: fakeServer([401]).send,
      relogin: () => g.store.relogin(),
      showRenewed: () => undefined,
    });
    await expect(client.request('/api/mobile/approvals', okSchema)).rejects.toBeInstanceOf(
      SessionLostError,
    );
    expect(g.store.getState()).toEqual({ phase: 'forbidden', message: '「手机审批」只对……开放' });
  });

  it('不是 401 的错误照原样抛出，不重新免登', async () => {
    const g = await readyGate();
    const client = createPortalClient({
      send: () => Promise.reject(new ApiRequestError(409, 'optimistic_lock', '数据已被他人修改')),
      relogin: () => g.store.relogin(),
      showRenewed: () => undefined,
    });
    await expect(client.request('/api/mobile/approvals', okSchema)).rejects.toMatchObject({
      status: 409,
    });
    expect(g.relogins()).toBe(0);
  });
});

describe('门（PortalGateStore）', () => {
  it('打开：先是「正在登录…」，进了之后是 ready，带落点', async () => {
    const g = gate();
    expect(g.store.getState()).toEqual({ phase: 'opening' });
    const phases: string[] = [];
    g.store.subscribe(() => phases.push(g.store.getState().phase));
    await g.store.open();
    expect(g.store.getState()).toEqual({
      phase: 'ready',
      session: approveSession,
      landing: '/approve/AP-20260911-001',
    });
    expect(phases).toEqual(['ready']);
  });

  it('失败卡上的「立即重试」：重新打开一次', async () => {
    let fail = true;
    const store = new PortalGateStore(
      {
        inDingtalk: () => true,
        currentSession: () =>
          fail ? Promise.reject(new Error('offline')) : Promise.resolve(approveSession),
        inAppParams: () => Promise.resolve({ inApp: null }),
        requestAuthCode: () => Promise.resolve('code'),
        login: () => Promise.reject(new Error('unused')),
      },
      () => '/approve',
    );
    await store.open();
    expect(store.getState()).toEqual({ phase: 'failed' });
    fail = false;
    const retried = store.open();
    expect(store.getState()).toEqual({ phase: 'opening' });
    await retried;
    expect(store.getState()).toMatchObject({ phase: 'ready', landing: '/approve' });
  });
});
