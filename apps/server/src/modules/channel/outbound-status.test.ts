import { describe, expect, it } from 'vitest';
import { sendFailureReason } from './outbound-status';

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

  it('其余几种：提交后断开、登录失败、拒收、本地限速排队、对账没查成、别的错误；邮箱已不在店铺里时写「邮箱」', () => {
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
    expect(sendFailureReason(null, '发件邮箱已不在店铺里')).toBe('邮箱 返回错误');
    expect(sendFailureReason('gmail', null)).toBe('Gmail 返回错误');
  });
});
