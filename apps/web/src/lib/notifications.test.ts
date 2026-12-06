import {
  notificationTypeDefinitions,
  notificationTypes,
  type CurrentMember,
  type Notification,
  type Role,
} from '@forcome/contracts';
import { describe, expect, it } from 'vitest';
import { CircleCheck, Clock, Eye, Shield, SquareCheck, TriangleAlert } from 'lucide-react';
import {
  notificationLook,
  notificationOpenTarget,
  notificationTarget,
  unreadBadge,
} from './notifications';
import { pages, ticketDetailPath } from './pages';

/*
 * 铃铛角标的写法、类型图标与点一条的去向（G10；打不开目标页的只标为已读，同 P27 v2.20 的可点规则）。
 * 落点按对象类型逐类的核对在 notification-landing.test.ts（第 59 张）
 */

const NOW = new Date('2026-09-11T05:20:00Z');

function member(...memberRoles: Role[]): CurrentMember {
  return {
    id: 'm',
    name: '某人',
    dept: 'FSH',
    roles: memberRoles,
    stores: { all: true },
    density: 'comfortable',
    nav: [],
    home: 'tickets',
  };
}

function notification(
  type: Notification['type'],
  object: Notification['object'] = { type: 'channel', id: 'gmail', label: 'P18 · Gmail' },
): Notification {
  return {
    id: 'n',
    type,
    title: '标题',
    body: '说明',
    object,
    createdAt: '2026-09-11T02:14:00.000Z',
    read: false,
    inScope: true,
  };
}

describe('铃铛角标', () => {
  it('没有未读不显示，超过 99 写「99+」', () => {
    expect(unreadBadge(0)).toBeNull();
    expect(unreadBadge(3)).toBe('3');
    expect(unreadBadge(99)).toBe('99');
    expect(unreadBadge(100)).toBe('99+');
  });
});

describe('点一条跳到哪里', () => {
  it('渠道与钉钉的通知进 P18：管理员能打开，客服主管打不开（只标为已读）', () => {
    for (const type of [
      'channel_disconnected',
      'channel_recovered',
      'dingtalk_sync_failed',
    ] as const) {
      expect(notificationTarget(notification(type), member('admin'), NOW)?.page).toBe(
        pages.settingsChannels,
      );
      expect(notificationTarget(notification(type), member('supervisor'), NOW)).toBeNull();
    }
    // 163 企业邮箱的连接异常与恢复（对象 id 为 qiye163，D-28）同样进 P18
    const qiye = notification('channel_disconnected', {
      type: 'channel',
      id: 'qiye163',
      label: 'P18 · 163 企业邮箱',
    });
    expect(notificationTarget(qiye, member('admin'), NOW)?.page).toBe(pages.settingsChannels);
    // 兼管理员的客服主管能打开
    expect(
      notificationTarget(notification('channel_disconnected'), member('supervisor', 'admin'), NOW)
        ?.page,
    ).toBe(pages.settingsChannels);
  });

  it('对象的店铺不在查看者当前的范围内（备用审批人、P20 指定的人收到的）：照常显示，但不是链接（PRD 11.4 v2.58）', () => {
    const outside = { ...notification('channel_disconnected'), inScope: false };
    expect(notificationTarget(outside, member('admin'), NOW)).toBeNull();
  });

  it('自动归位的通知点进归并成的工单的 P05（待办 17）', () => {
    const placed = notification('unassigned_mail_placed', {
      type: 'ticket',
      id: 'T-20260911-0042',
      label: 'T-20260911-0042',
    });
    expect(notificationTarget(placed, member('supervisor'), NOW)).toEqual({
      page: pages.tickets,
      to: ticketDetailPath,
      params: { number: 'T-20260911-0042' },
      search: {},
    });
  });

  it('未归属店铺来信进 P04 的未归属店铺队列，改派队列进 P13「负责人：待分配」：接收人客服主管都能打开', () => {
    const supervisor = member('supervisor');
    expect(
      notificationTarget(
        notification('unassigned_mail', { type: 'message', id: 'm1', label: 'P04 · 未归属店铺' }),
        supervisor,
        NOW,
      ),
    ).toMatchObject({ page: pages.tickets, search: { view: 'unassigned' } });
    const reassign = notification('reassign_queue', {
      type: 'unassigned_aftersales',
      id: '6f0d3c1e-1b4e-5d6a-9f00-000000000001',
      label: 'P13 · 待分配',
    });
    expect(notificationTarget(reassign, supervisor, NOW)).toMatchObject({
      page: pages.aftersalesLedger,
      search: { owner: 'pending' },
    });
  });
});

describe('类型图标与色调（G10 ① ⑧–⑭）', () => {
  it('原型画了的照原型：新审批单主色审批、SLA 超时危险时钟、熔断危险盾牌、待抽检主色眼睛、AI 已恢复成功绿勾', () => {
    expect(notificationLook('approval_new')).toEqual({ icon: SquareCheck, tone: 'primary' });
    expect(notificationLook('sla_breached')).toEqual({ icon: Clock, tone: 'danger' });
    expect(notificationLook('auto_send_breaker')).toEqual({ icon: Shield, tone: 'danger' });
    expect(notificationLook('sampling_daily')).toEqual({ icon: Eye, tone: 'primary' });
    expect(notificationLook('ai_recovered')).toEqual({ icon: CircleCheck, tone: 'success' });
    // 实际型号变了（v2.60，待办 07）：原型没画，同 P25「实际 xxx」的黄色标
    expect(notificationLook('model_drift')).toEqual({ icon: TriangleAlert, tone: 'warning' });
  });

  it('进铃铛面板的类型都有自己的图标，不用兜底的灰色', () => {
    for (const type of notificationTypes) {
      if (!notificationTypeDefinitions[type].inApp) continue;
      expect(notificationLook(type).tone, type).not.toBe('muted');
    }
  });
});

describe('钉钉卡片「打开」的落点（/open，G10 ⑩）', () => {
  it('只有一条：进该对象（同面板里点这一条，同一张落点表）', () => {
    expect(
      notificationOpenTarget(
        { type: 'channel_disconnected', objectType: 'channel', objectId: 'gmail' },
        member('admin'),
        NOW,
      ),
    ).toEqual({ page: pages.settingsChannels, to: pages.settingsChannels.path, search: {} });
    expect(
      notificationOpenTarget(
        { type: 'unassigned_mail', objectType: 'message', objectId: 'm1' },
        member('supervisor'),
        NOW,
      ),
    ).toMatchObject({ to: pages.tickets.path, search: { view: 'unassigned' } });
    expect(
      notificationOpenTarget(
        { type: 'unassigned_mail_placed', objectType: 'ticket', objectId: 'T-20260911-0001' },
        member('supervisor'),
        NOW,
      ),
    ).toMatchObject({ to: ticketDetailPath, params: { number: 'T-20260911-0001' }, search: {} });
    // 新类型：审批单进 P15 展开这张，协商类进售后单详情并打开协商
    expect(
      notificationOpenTarget(
        { type: 'approval_new', objectType: 'approval', objectId: 'AP-20260911-004' },
        member('supervisor'),
        NOW,
      ),
    ).toMatchObject({ to: '/approvals', search: { approval: 'AP-20260911-004' } });
    expect(
      notificationOpenTarget(
        {
          type: 'negotiation_escalation',
          objectType: 'negotiation',
          objectId: 'S-20260911-0020',
        },
        member('aftersales_owner'),
        NOW,
      ),
    ).toMatchObject({
      to: '/aftersales/$number',
      params: { number: 'S-20260911-0020' },
      search: { view: 'negotiation' },
    });
  });

  it('几条合成一条、打不开目标页、主应用里没有落点或参数不全：进首页并展开铃铛面板（null）', () => {
    expect(notificationOpenTarget({ panel: 'notifications' }, member('admin'), NOW)).toBeNull();
    expect(notificationOpenTarget({}, member('admin'), NOW)).toBeNull();
    expect(
      notificationOpenTarget(
        { type: 'channel_disconnected', objectType: 'channel', objectId: 'gmail' },
        member('supervisor'),
        NOW,
      ),
    ).toBeNull();
    expect(
      notificationOpenTarget(
        { type: 'factory_task', objectType: 'factory_task', objectId: 'FT-1' },
        member('aftersales_owner'),
        NOW,
      ),
    ).toBeNull();
    expect(
      notificationOpenTarget(
        { type: 'unassigned_mail_placed', objectType: 'ticket' },
        member('supervisor'),
        NOW,
      ),
    ).toBeNull();
  });
});
