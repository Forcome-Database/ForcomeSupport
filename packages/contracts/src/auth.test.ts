import { describe, expect, it } from 'vitest';
import { contactAdmins, loginDenialMessage, loginDenialReasons, loginDenialTitles } from './auth';

describe('登录被拒的画面文案（G12，原型 deny()）', () => {
  it('三种原因：未分配角色、账号已停用、生产厂对接人在内网扫码（第四种，合并期规格 2.1）', () => {
    expect(loginDenialReasons).toEqual(['no_role', 'disabled', 'factory_portal_only']);
  });

  it('标题照原型', () => {
    expect(loginDenialTitles).toEqual({
      no_role: '还没有分配角色',
      disabled: '账号已停用',
      factory_portal_only: '请在钉钉手机端打开',
    });
  });

  it('说明照原型，未分配角色时写出在职管理员', () => {
    expect(loginDenialMessage('no_role', ['刘洋'])).toBe(
      '你的钉钉账号还没有在本系统分配角色，请联系管理员刘洋。',
    );
    expect(loginDenialMessage('disabled', ['刘洋'])).toBe(
      '你的账号已停用（钉钉离职或管理员停用）。',
    );
    expect(loginDenialMessage('factory_portal_only', ['刘洋'])).toBe(
      '你的角色是生产厂对接人，请在钉钉手机端从「工作台」打开「工厂工作台」。',
    );
  });

  it('联系管理员：多位用「、」连接，没有在职管理员时只写「联系管理员」', () => {
    expect(contactAdmins(['刘洋', '孙杰'])).toBe('联系管理员刘洋、孙杰');
    expect(contactAdmins([])).toBe('联系管理员');
    expect(loginDenialMessage('no_role', [])).toBe(
      '你的钉钉账号还没有在本系统分配角色，请联系管理员。',
    );
  });
});
