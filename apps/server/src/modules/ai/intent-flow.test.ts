import { describe, expect, it } from 'vitest';
import {
  allowedActionsOf,
  needsOf,
  preconditionFailure,
  type ActionPreconditionFacts,
} from './intent-flow';

/*
 * 意图的流转（规格 4.2 左列「意图需要的信息」「允许的动作」「前置条件」，PRD R-IN；合并期待办 21）：都由代码判，模型只能从允许的动作里选，
 * 前置条件不成立的动作声明记「事实有来源」的硬伤。
 */

const SHIPPED: ActionPreconditionFacts = {
  platform: 'amazon',
  orderKnown: true,
  orderTotal: 49.99,
  trackingNumbers: ['1Z4R28830358229017'],
  shipped: true,
  delivered: false,
  stalledOrLate: true,
};

describe('需要的信息与允许的动作', () => {
  it('需要的信息取主次意图的并集，按订单、物流、知识的顺序', () => {
    expect(needsOf('not_received', null)).toEqual(['order', 'tracking']);
    expect(needsOf('product_inquiry', 'not_received')).toEqual(['order', 'tracking', 'knowledge']);
    expect(needsOf(null, null)).toEqual([]);
  });

  it('允许的动作只取主意图的', () => {
    expect(allowedActionsOf('not_received')).toContain('reship');
    expect(allowedActionsOf('review_feedback')).not.toContain('reship');
    expect(allowedActionsOf(null)).toEqual([]);
  });
});

describe('动作的前置条件（preconditionFailure）', () => {
  it('依赖订单的动作：没关联订单不能承诺', () => {
    expect(
      preconditionFailure(
        'reship',
        'not_received',
        { ...SHIPPED, orderKnown: false, trackingNumbers: [] },
        null,
      ),
    ).toBe('未关联订单，不能承诺依赖订单的事');
  });

  it('查件要有承运商单号', () => {
    expect(preconditionFailure('trace_request', 'not_received', SHIPPED, null)).toBeNull();
    expect(
      preconditionFailure(
        'trace_request',
        'not_received',
        { ...SHIPPED, trackingNumbers: [] },
        null,
      ),
    ).toBe('订单上没有承运商单号，不能查件');
  });

  it('未收到货的补发：轨迹停滞满 5 天或超过预计送达才行；轨迹取不到判不了（E-33）', () => {
    expect(preconditionFailure('reship', 'not_received', SHIPPED, null)).toBeNull();
    expect(
      preconditionFailure('reship', 'not_received', { ...SHIPPED, stalledOrLate: false }, null),
    ).toBe('轨迹没有停滞满 5 天、也没超过预计送达，不能补发');
    expect(
      preconditionFailure('reship', 'not_received', { ...SHIPPED, stalledOrLate: null }, null),
    ).toBe('物流轨迹暂不可用，判不了停滞，不能承诺补发');
  });

  it('改地址只有 Shopify 未发货的订单能改；已发货的不能取消', () => {
    expect(preconditionFailure('change_address', 'order_change', SHIPPED, null)).toBe(
      '亚马逊订单平台不允许改地址',
    );
    expect(
      preconditionFailure(
        'change_address',
        'order_change',
        { ...SHIPPED, platform: 'shopify', shipped: false },
        null,
      ),
    ).toBeNull();
    expect(
      preconditionFailure(
        'change_address',
        'order_change',
        { ...SHIPPED, platform: 'shopify' },
        null,
      ),
    ).toBe('订单已发货，不能改地址');
    expect(preconditionFailure('cancel', 'order_change', SHIPPED, null)).toBe(
      '订单已发货，不能取消',
    );
  });

  it('退款与补偿的金额不能超过订单金额', () => {
    expect(preconditionFailure('partial_refund', 'not_received', SHIPPED, 20)).toBeNull();
    expect(preconditionFailure('partial_refund', 'not_received', SHIPPED, 64.99)).toBe(
      '金额超过订单金额',
    );
  });
});
