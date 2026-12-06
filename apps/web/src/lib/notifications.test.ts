import type { CurrentMember, Notification, Role } from '@forcome/contracts';
import { describe, expect, it } from 'vitest';
import { Bell, CircleCheck, TriangleAlert } from 'lucide-react';
import {
  notificationLook,
  notificationOpenTarget,
  notificationTarget,
  notificationTicket,
  unreadBadge,
} from './notifications';
import { pages, ticketDetailPath } from './pages';

/* 铃铛角标的写法与点一条的去向（G10；打不开目标页的只标为已读，同 P27 v2.20 的可点规则） */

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

function notification(type: Notification['type']): Notification {
  return {
    id: 'n',
    type,
    title: '标题',
    body: '说明',
    object: { type: 'channel', id: 'gmail', label: 'P18 · Gmail' },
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
      expect(notificationTarget(notification(type), member('admin'))).toBe(pages.settingsChannels);
      expect(notificationTarget(notification(type), member('supervisor'))).toBeNull();
    }
    // 163 企业邮箱的连接异常与恢复（对象 id 为 qiye163，D-28）同样进 P18
    const qiye = {
      ...notification('channel_disconnected'),
      object: { type: 'channel' as const, id: 'qiye163', label: 'P18 · 163 企业邮箱' },
    };
    expect(notificationTarget(qiye, member('admin'))).toBe(pages.settingsChannels);
    // 兼管理员的客服主管能打开
    expect(
      notificationTarget(notification('channel_disconnected'), member('supervisor', 'admin')),
    ).toBe(pages.settingsChannels);
  });

  it('对象的店铺不在查看者当前的范围内（备用审批人、P20 指定的人收到的）：照常显示，但不是链接（PRD 11.4 v2.58）', () => {
    const outside = { ...notification('channel_disconnected'), inScope: false };
    expect(notificationTarget(outside, member('admin'))).toBeNull();
  });

  it('自动归位的通知点进归并成的工单的 P05（待办 17）；其余通知没有工单号', () => {
    const placed = {
      ...notification('unassigned_mail_placed'),
      object: { type: 'ticket' as const, id: 'T-20260911-0042', label: 'T-20260911-0042' },
    };
    expect(notificationTicket(placed)).toBe('T-20260911-0042');
    expect(notificationTicket(notification('unassigned_mail'))).toBeNull();
    expect(notificationTicket(notification('channel_disconnected'))).toBeNull();
  });

  it('未归属店铺来信与自动归位要「查看工单」（P04 / P05），改派队列进 P13：接收人客服主管都能打开', () => {
    const supervisor = member('supervisor');
    expect(notificationTarget(notification('unassigned_mail'), supervisor)).toBe(pages.tickets);
    expect(notificationTarget(notification('unassigned_mail_placed'), supervisor)).toBe(
      pages.tickets,
    );
    expect(notificationTarget(notification('reassign_queue'), supervisor)).toBe(
      pages.aftersalesLedger,
    );
  });
});

describe('模型接入层的三种通知（合并期待办 07）', () => {
  it('AI 起草暂不可用与已恢复进 P26，实际型号变了进 P25：管理员能打开，客服主管只标为已读', () => {
    for (const [type, page] of [
      ['ai_unavailable', pages.settingsHealth],
      ['ai_recovered', pages.settingsHealth],
      ['model_drift', pages.settingsModels],
    ] as const) {
      expect(notificationTarget(notification(type), member('admin'))).toBe(page);
      expect(notificationTarget(notification(type), member('supervisor'))).toBeNull();
    }
  });

  it('图标：暂不可用与型号变了为警示三角，已恢复为绿勾（G10 ⑭）', () => {
    expect(notificationLook('ai_unavailable')).toEqual({ icon: TriangleAlert, tone: 'warning' });
    expect(notificationLook('ai_recovered')).toEqual({ icon: CircleCheck, tone: 'success' });
    expect(notificationLook('model_drift')).toEqual({ icon: TriangleAlert, tone: 'warning' });
  });
});

describe('11.4 里目标页还没做的通知类型（待办 01 补齐了类型常量）', () => {
  it('没定跳转的类型点了只标为已读，图标用铃铛、灰色；已有的类型照旧', () => {
    expect(notificationTarget(notification('sla_breached'), member('supervisor'))).toBeNull();
    expect(notificationLook('sla_breached')).toEqual({ icon: Bell, tone: 'muted' });
    expect(notificationLook('channel_recovered')).toEqual({ icon: CircleCheck, tone: 'success' });
  });
});

describe('钉钉卡片「打开」的落点（/open，G10 ⑩）', () => {
  it('只有一条：进该对象（同面板里点这一条）；带的地址参数同面板', () => {
    expect(
      notificationOpenTarget(
        { type: 'channel_disconnected', objectType: 'channel', objectId: 'gmail' },
        member('admin'),
      ),
    ).toEqual({ to: pages.settingsChannels.path, search: {} });
    expect(
      notificationOpenTarget(
        { type: 'unassigned_mail', objectType: 'message', objectId: 'm1' },
        member('supervisor'),
      ),
    ).toEqual({ to: pages.tickets.path, search: { view: 'unassigned' } });
    expect(
      notificationOpenTarget(
        { type: 'unassigned_mail_placed', objectType: 'ticket', objectId: 'T-20260911-0001' },
        member('supervisor'),
      ),
    ).toEqual({ to: ticketDetailPath, params: { number: 'T-20260911-0001' }, search: {} });
  });

  it('几条合成一条、打不开目标页、目标页还没做或参数不全：进首页并展开铃铛面板（null）', () => {
    expect(notificationOpenTarget({ panel: 'notifications' }, member('admin'))).toBeNull();
    expect(notificationOpenTarget({}, member('admin'))).toBeNull();
    expect(
      notificationOpenTarget(
        { type: 'channel_disconnected', objectType: 'channel', objectId: 'gmail' },
        member('supervisor'),
      ),
    ).toBeNull();
    expect(
      notificationOpenTarget(
        { type: 'approval_new', objectType: 'approval', objectId: 'A-1' },
        member('supervisor'),
      ),
    ).toBeNull();
    expect(
      notificationOpenTarget(
        { type: 'unassigned_mail_placed', objectType: 'ticket' },
        member('supervisor'),
      ),
    ).toBeNull();
  });
});
