import { describe, expect, it } from 'vitest';
import {
  PORTAL_GROUPS,
  PORTAL_SESSION_COOKIE,
  PORTAL_SESSION_IDLE_TIMEOUT_MS,
  apiGroupOfPath,
  portalCan,
  portalEligible,
  portalForbiddenMessage,
  portalGroupFor,
  portalGroupOfOrigin,
  portalGroupOfPath,
  portalLanding,
  portalLoginRequestSchema,
  portalRolesFor,
  sessionIdleTimeoutMs,
} from './portal';

describe('公网入口的两组（合并期规格 3.3、5.5，口径 #8、#9）', () => {
  it('两组的会话来源、叫法、前端路由组与接口前缀', () => {
    expect(PORTAL_GROUPS.factory).toMatchObject({
      origin: 'factory_portal',
      label: '工厂工作台',
      path: '/factory',
      apiPrefix: '/api/factory',
    });
    expect(PORTAL_GROUPS.approve).toMatchObject({
      origin: 'mobile_approval',
      label: '手机审批',
      path: '/approve',
      apiPrefix: '/api/mobile',
    });
    expect(portalGroupOfOrigin('factory_portal')).toBe('factory');
    expect(portalGroupOfOrigin('mobile_approval')).toBe('approve');
    expect(portalGroupOfOrigin('intranet')).toBeNull();
  });

  it('Cookie 名与无操作过期：公网 24 小时，内网沿用 7 天', () => {
    expect(PORTAL_SESSION_COOKIE).toBe('forcome_portal_session');
    expect(PORTAL_SESSION_IDLE_TIMEOUT_MS).toBe(24 * 60 * 60 * 1000);
    expect(sessionIdleTimeoutMs('factory_portal')).toBe(24 * 60 * 60 * 1000);
    expect(sessionIdleTimeoutMs('mobile_approval')).toBe(24 * 60 * 60 * 1000);
    expect(sessionIdleTimeoutMs('intranet')).toBe(7 * 24 * 60 * 60 * 1000);
  });

  it('前端路径属于哪一组：/factory、/approve 及其下级；根路径与其他不属于任何一组', () => {
    expect(portalGroupOfPath('/factory')).toBe('factory');
    expect(portalGroupOfPath('/factory/tasks/S-20260911-0019')).toBe('factory');
    expect(portalGroupOfPath('/factory?tab=done')).toBe('factory');
    expect(portalGroupOfPath('/approve/AP-20260911-001')).toBe('approve');
    expect(portalGroupOfPath('/')).toBeNull();
    expect(portalGroupOfPath('/portal.html')).toBeNull();
    expect(portalGroupOfPath('/factoryx')).toBeNull();
    expect(portalGroupOfPath('/approvex/1')).toBeNull();
  });

  it('接口路径属于哪一组：/api/factory/*、/api/mobile/*；其余（含 /api/portal/auth/*）是内网的或免登的', () => {
    expect(apiGroupOfPath('/api/factory')).toBe('factory');
    expect(apiGroupOfPath('/api/factory/tasks')).toBe('factory');
    expect(apiGroupOfPath('/api/mobile/approvals/1/approve')).toBe('approve');
    expect(apiGroupOfPath('/api/factoryx')).toBeNull();
    expect(apiGroupOfPath('/api/tickets')).toBeNull();
    expect(apiGroupOfPath('/api/portal/auth/dingtalk')).toBeNull();
  });

  it('谁能进哪一组：工厂工作台看「工厂工作台」能力，手机审批看两项审批能力（能力矩阵 10.1）', () => {
    expect(portalEligible(['factory_contact'], 'factory')).toBe(true);
    expect(portalEligible(['supervisor'], 'factory')).toBe(false);
    expect(portalEligible(['supervisor'], 'approve')).toBe(true);
    expect(portalEligible(['aftersales_owner'], 'approve')).toBe(true);
    expect(portalEligible(['agent'], 'approve')).toBe(false);
    expect(portalEligible(['factory_contact'], 'approve')).toBe(false);
    expect(portalRolesFor('factory')).toEqual(['factory_contact']);
    expect(portalRolesFor('approve')).toEqual(['supervisor', 'aftersales_owner']);
  });

  it('免登后按目标与角色定组：目标在哪一组就看能不能进那一组；根路径有生产厂对接人角色进工厂工作台，否则有审批权限进手机审批', () => {
    expect(portalGroupFor(['factory_contact'], '/factory/tasks/1')).toBe('factory');
    expect(portalGroupFor(['supervisor'], '/approve/AP-1')).toBe('approve');
    expect(portalGroupFor(['supervisor'], '/factory/tasks/1')).toBeNull();
    expect(portalGroupFor(['agent'], '/approve/AP-1')).toBeNull();
    expect(portalGroupFor(['factory_contact'], '/')).toBe('factory');
    expect(portalGroupFor(['factory_contact', 'aftersales_owner'], '/')).toBe('factory');
    expect(portalGroupFor(['factory_contact', 'aftersales_owner'], '/approve/AP-1')).toBe(
      'approve',
    );
    expect(portalGroupFor(['aftersales_owner'], '/')).toBe('approve');
    expect(portalGroupFor(['agent', 'knowledge_owner'], '/')).toBeNull();
  });

  it('进组后的落点：目标在这一组照原样，否则落到这一组的首页', () => {
    expect(portalLanding('factory', '/factory/tasks/1?x=1')).toBe('/factory/tasks/1?x=1');
    expect(portalLanding('factory', '/')).toBe('/factory');
    expect(portalLanding('approve', '/portal.html')).toBe('/approve');
  });

  it('有角色但不对口：G2 的写法，能用的角色从能力矩阵算，写出当前角色与管理员（协调者 2026-12-05）', () => {
    expect(portalForbiddenMessage('approve', ['agent'], ['刘洋'])).toBe(
      '「手机审批」只对客服主管、售后负责人开放。你当前的角色是坐席，如需开通请联系管理员刘洋。',
    );
    expect(portalForbiddenMessage('factory', ['supervisor'], ['刘洋'])).toBe(
      '「工厂工作台」只对生产厂对接人开放。你当前的角色是客服主管，如需开通请联系管理员刘洋。',
    );
    // 根路径：两组都进不了
    expect(portalForbiddenMessage(null, ['agent', 'knowledge_owner'], ['刘洋', '王芳'])).toBe(
      '「工厂工作台」「手机审批」只对客服主管、售后负责人、生产厂对接人开放。你当前的角色是坐席、知识库负责人，如需开通请联系管理员刘洋、王芳。',
    );
  });

  it('公网会话里只有这一组的能力：同一成员在内网的其他能力不带进来', () => {
    expect(portalCan('mobile_approval', ['supervisor'], 'approval.approve_filing')).toBe(true);
    expect(portalCan('mobile_approval', ['supervisor'], 'approval.approve_actions')).toBe(true);
    expect(portalCan('mobile_approval', ['supervisor'], 'finance.view')).toBe(true);
    expect(portalCan('mobile_approval', ['supervisor'], 'ticket.view')).toBe(false);
    expect(portalCan('mobile_approval', ['supervisor'], 'settings.supervisor')).toBe(false);
    expect(portalCan('mobile_approval', ['aftersales_owner'], 'approval.approve_filing')).toBe(
      false,
    );
    expect(portalCan('factory_portal', ['factory_contact'], 'factory.portal')).toBe(true);
    expect(portalCan('factory_portal', ['factory_contact'], 'finance.view')).toBe(false);
    expect(portalCan('factory_portal', ['factory_contact', 'supervisor'], 'ticket.view')).toBe(
      false,
    );
  });

  it('免登请求的目标只收站内路径（不收 //、协议与过长的）', () => {
    const ok = (target: string) =>
      portalLoginRequestSchema.safeParse({ code: 'c', target }).success;
    expect(ok('/')).toBe(true);
    expect(ok('/approve/AP-20260911-001?from=dingtalk')).toBe(true);
    expect(ok('//evil.example/x')).toBe(false);
    expect(ok('/\\evil.example')).toBe(false);
    expect(ok('https://evil.example/')).toBe(false);
    expect(ok('approve/1')).toBe(false);
    expect(ok(`/${'a'.repeat(2048)}`)).toBe(false);
  });
});
