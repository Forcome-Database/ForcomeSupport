import { describe, expect, it } from 'vitest';
import { failureRemedy, sendFailureReason } from './outbound-status';

/*
 * 发送失败、结果不明的原因一句（待办 11；I5 ①「Gmail 返回错误（503）」、④「Gmail 接口超时」，原型之外的几种照同一写法，登记在
 * docs/agents/prototype.md）：按统一动作记下的错误消息归类，前面是服务商
 */
describe('sendFailureReason', () => {
  it('原型的两种：返回错误带状态码、接口超时', () => {
    expect(sendFailureReason('gmail', 'gmail users.messages.send：调用失败（503）')).toBe(
      'Gmail 返回错误（503）',
    );
    expect(sendFailureReason('gmail', 'gmail users.messages.send：调用超时')).toBe(
      'Gmail 接口超时',
    );
  });

  it('其余几种：提交后断开、登录失败、拒收、本地限速排队、对账没查成、别的错误；认不出服务商时写「邮箱」', () => {
    expect(sendFailureReason('gmail', 'gmail users.messages.send：连接已断开')).toBe(
      'Gmail 连接在提交后断开',
    );
    expect(sendFailureReason('qiye163', 'mailbox_access:auth_failed 授权码失效')).toBe(
      '163 企业邮箱 登录失败',
    );
    expect(sendFailureReason('qiye163', 'qiye163 smtp.send：服务器拒收（554）')).toBe(
      '163 企业邮箱 拒收（554）',
    );
    expect(sendFailureReason('gmail', 'gmail users.messages.send：本地限速排队超过调用时限')).toBe(
      'Gmail 发信排队超时',
    );
    expect(sendFailureReason('gmail', '对账失败：gmail users.messages.list：调用失败（500）')).toBe(
      'Gmail 返回错误（500）',
    );
    expect(sendFailureReason('qiye163', '结果不明')).toBe('163 企业邮箱 没有返回发送结果');
    expect(sendFailureReason(null, '调用失败')).toBe('邮箱 返回错误');
    expect(sendFailureReason('gmail', null)).toBe('Gmail 返回错误');
  });

  it('不可重试的（failed_permanent）不是服务商的错，不带服务商', () => {
    expect(
      sendFailureReason('gmail', '收件人不在发信白名单里，未发送：ava.bloom@customer.example'),
    ).toBe('收件人不在发信白名单里');
    expect(
      sendFailureReason(null, 'support@forcome.com 已不是这个店铺的进线邮箱，回复发不出去'),
    ).toBe('发件邮箱已不在这个店铺里');
    expect(
      sendFailureReason('qiye163', 'cs@forcome.cn 缺 IMAP 或 SMTP 的服务器配置，回复发不出去'),
    ).toBe('发件邮箱缺 IMAP 或 SMTP 的服务器配置');
  });
});

/*
 * 不可重试的失败怎么办（待办 11 验收：不给「立即重试」，原因后面写怎么办；登记 docs/agents/prototype.md）
 */
describe('failureRemedy', () => {
  it('白名单拦下、邮箱不在店铺、缺服务器配置各一句；认不出的写复制草稿重新发送', () => {
    expect(failureRemedy('收件人不在发信白名单里，未发送：ava.bloom@customer.example')).toBe(
      '开发测试环境只发往白名单里的地址；请管理员把收件人加进发信白名单后，复制草稿重新发送',
    );
    expect(failureRemedy('support@forcome.com 已不是这个店铺的进线邮箱，回复发不出去')).toBe(
      '请管理员在「设置 · 渠道与店铺」把这个邮箱加回店铺后，复制草稿重新发送',
    );
    expect(failureRemedy('cs@forcome.cn 缺 IMAP 或 SMTP 的服务器配置，回复发不出去')).toBe(
      '请管理员在「设置 · 渠道与店铺」补全这个邮箱的服务器配置后，复制草稿重新发送',
    );
    expect(failureRemedy(null)).toBe('这封不会再自动重试；复制草稿重新发送，仍发不出请联系管理员');
  });
});
