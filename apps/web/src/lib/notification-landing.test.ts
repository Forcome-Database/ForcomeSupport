import {
  notificationObjectTypes,
  notificationTypeDefinitions,
  notificationTypes,
  type CurrentMember,
  type NotificationObjectType,
  type Role,
} from '@forcome/contracts';
import { describe, expect, it } from 'vitest';
import { memberLanding, notificationLanding, type LandingInput } from './notification-landing';
import { pages, ticketDetailPath, type PageDefinition } from './pages';

/*
 * 点一条通知跳到哪里（G10，第 59 张）：对象类型 → 落点页逐类核对（下表照 PRD 11.4 各类型的写法、G10 与协调者 2026-12-05 的决定
 * 手写，是独立的出处），通知类型补的参数、查看者打不开与店铺不在范围内的、对象已删除或越权（落点页自己显示 G3、G7）。
 */

const NOW = new Date('2026-09-11T05:20:00Z'); // 北京时间 09-11 13:20
const STORE = '6f0d3c1e-1b4e-5d6a-9f00-000000000001';

function member(...memberRoles: Role[]): Pick<CurrentMember, 'roles'> {
  return { roles: memberRoles };
}

/** 一种对象（通知类型取一个用这种对象的；不影响落点的写法） */
function input(type: NotificationObjectType, id: string): LandingInput {
  const notificationType =
    notificationTypes.find((t) => notificationTypeDefinitions[t].objects.includes(type)) ??
    'channel_disconnected';
  return { type: notificationType, object: { type, id }, createdAt: '2026-09-11T02:05:00Z' };
}

interface Expected {
  readonly id: string;
  readonly page: PageDefinition;
  readonly to: string;
  readonly params?: Record<string, string>;
  readonly search: Record<string, string>;
}

/** 对象类型 → 落点（null 为主应用里没有落点） */
const EXPECTED: Record<NotificationObjectType, Expected | null> = {
  // P18 · Gmail：进 P18
  channel: { id: 'gmail', page: pages.settingsChannels, to: '/settings/channels', search: {} },
  // P04 · 未归属店铺：直接打开未归属店铺队列（PRD 11.4 v2.30）
  message: {
    id: 'm-1',
    page: pages.tickets,
    to: '/tickets',
    search: { view: 'unassigned' },
  },
  // 工单号：进该工单的 P05（G10 ⑧）
  ticket: {
    id: 'T-20260902-0071',
    page: pages.tickets,
    to: ticketDetailPath,
    params: { number: 'T-20260902-0071' },
    search: {},
  },
  // 售后单号：进售后单详情（协调者定的默认）
  aftersales: {
    id: 'S-20260911-0018',
    page: pages.aftersalesDetail,
    to: '/aftersales/$number',
    params: { number: 'S-20260911-0018' },
    search: {},
  },
  // 协商类：售后单详情直接打开协商（协调者 2026-12-05 定）
  negotiation: {
    id: 'S-20260911-0020',
    page: pages.aftersalesDetail,
    to: '/aftersales/$number',
    params: { number: 'S-20260911-0020' },
    search: { view: 'negotiation' },
  },
  // 审批单号：P15 展开这张
  approval: {
    id: 'AP-20260911-004',
    page: pages.approvals,
    to: '/approvals',
    search: { approval: 'AP-20260911-004' },
  },
  // 第一期改派队列的旧通知：P13「负责人：待分配」
  member: {
    id: 'm-2',
    page: pages.aftersalesLedger,
    to: '/aftersales/ledger',
    search: { owner: 'pending' },
  },
  // P04 · 未分配：「未分配」视图并带该店铺筛选（PRD 11.4「工单待改派」）
  unassigned_tickets: {
    id: STORE,
    page: pages.tickets,
    to: '/tickets',
    search: { view: 'unowned', store: STORE },
  },
  // P13 · 待分配：P13「负责人：待分配」（PRD 11.4 v2.33）
  unassigned_aftersales: {
    id: STORE,
    page: pages.aftersalesLedger,
    to: '/aftersales/ledger',
    search: { owner: 'pending' },
  },
  // 结算批次：P14 选中这个批次
  settlement_batch: {
    id: 'FQD-2026-09',
    page: pages.settlement,
    to: '/aftersales/settlement',
    search: { batch: 'FQD-2026-09' },
  },
  // 生产厂任务：只发生产厂对接人的钉钉，进工厂工作台（第 37 张），主应用里没有落点
  factory_task: null,
  // 人工操作清单：P15「人工操作清单」选中这一项
  manual_task: {
    id: 'MT-1',
    page: pages.approvals,
    to: '/approvals',
    search: { tab: 'manual_tasks', task: 'MT-1' },
  },
  // P04 · 待抽检
  sampling: { id: '2026-09-11', page: pages.tickets, to: '/tickets', search: { view: 'sampling' } },
  // P15 · 已处理，打开即选中「一步确认」（PRD 11.4「今日待抽检」）
  one_step_sampling: {
    id: '2026-09-11',
    page: pages.approvals,
    to: '/approvals',
    search: { tab: 'processed', kind: 'one_step' },
  },
  // P19 · 订单查询：P19 选中这个意图
  intent: {
    id: 'order_status',
    page: pages.settingsRules,
    to: '/settings/rules',
    search: { intent: 'order_status' },
  },
  // P19 · 动作分级
  action_tiers: {
    id: 'modify_order:address',
    page: pages.settingsRules,
    to: '/settings/rules',
    search: { tab: 'action_tiers' },
  },
  // P16 · Q3 促销运费政策：P16 选中这个条目
  knowledge_entry: { id: 'k-1', page: pages.knowledge, to: '/knowledge', search: { entry: 'k-1' } },
  // P16 · 待审核
  knowledge_review: {
    id: '2026-09-11',
    page: pages.knowledge,
    to: '/knowledge',
    search: { tab: 'review' },
  },
  // P16 · 知识缺口
  knowledge_gap: {
    id: '2026-09-07',
    page: pages.knowledge,
    to: '/knowledge',
    search: { tab: 'gaps' },
  },
  // P26 · 模型调用（设置页对象，id 为页面，同待办 07）
  setting: {
    id: 'health',
    page: pages.settingsHealth,
    to: '/settings/health',
    search: {},
  },
  // 发件地址：P27 按「对象类型：来信 + 动作：疑似提示注入 + 时间」筛（协调者 2026-12-05 定）；
  // 通知 09-11 10:05（北京时间），前 24 小时那天 09-10 起，到今天 09-11
  sender: {
    id: 'attacker@example.com',
    page: pages.audit,
    to: '/audit',
    search: {
      type: 'message',
      action: 'message.injection_suspected',
      period: 'custom',
      from: '2026-09-10',
      to: '2026-09-11',
    },
  },
};

describe('对象类型 → 落点页', () => {
  it('表里列全了 contracts 的对象类型', () => {
    expect(Object.keys(EXPECTED).sort()).toEqual([...notificationObjectTypes].sort());
  });

  it.each(notificationObjectTypes)('%s', (type) => {
    const expected = EXPECTED[type];
    const landing = notificationLanding(input(type, expected?.id ?? 'x'), NOW);
    if (!expected) {
      expect(landing).toBeNull();
      return;
    }
    const { id: _id, ...rest } = expected;
    expect(landing).toEqual(rest);
  });

  it('站内通知的每一种类型用的对象都有落点（只发钉钉的生产厂任务除外）', () => {
    for (const type of notificationTypes) {
      const definition = notificationTypeDefinitions[type];
      if (!definition.inApp) continue;
      for (const object of definition.objects) {
        expect(
          notificationLanding(
            { type, object: { type: object, id: EXPECTED[object]?.id ?? 'x' } },
            NOW,
          ),
          `${type} · ${object}`,
        ).not.toBeNull();
      }
    }
  });
});

describe('通知类型补的参数（只在落点要额外筛选时）', () => {
  it('定向抽检、回归连续 2 晚没过：点进 P19 直接打开该意图的「处理说明」', () => {
    for (const type of ['targeted_sampling_alert', 'regression_failed_twice'] as const) {
      expect(
        notificationLanding({ type, object: { type: 'intent', id: 'order_status' } }, NOW)?.search,
      ).toEqual({ intent: 'order_status', tab: 'instructions' });
    }
    // 同一意图的熔断、满足放开条件不补
    expect(
      notificationLanding(
        { type: 'auto_send_breaker', object: { type: 'intent', id: 'order_status' } },
        NOW,
      )?.search,
    ).toEqual({ intent: 'order_status' });
  });

  it('补的参数按对象类型分：回归连续 2 晚没过的是动作分级的格时仍进「动作分级」', () => {
    expect(
      notificationLanding(
        { type: 'regression_failed_twice', object: { type: 'action_tiers', id: 'c' } },
        NOW,
      )?.search,
    ).toEqual({ tab: 'action_tiers' });
  });

  it('生产厂的比例答复用协商对象，报价、单号、留言用售后单对象：同一通知类型分别落到协商与售后单详情', () => {
    const at = (type: 'negotiation' | 'aftersales') =>
      notificationLanding(
        { type: 'factory_submission', object: { type, id: 'S-20260911-0020' } },
        NOW,
      )?.search;
    expect(at('negotiation')).toEqual({ view: 'negotiation' });
    expect(at('aftersales')).toEqual({});
  });

  it('疑似提示注入：钉钉卡片的「打开」没有通知时间，按现在往前 24 小时算起始日', () => {
    expect(
      notificationLanding(
        { type: 'injection_suspected', object: { type: 'sender', id: 'a@b.com' } },
        NOW,
      )?.search,
    ).toMatchObject({ from: '2026-09-10', to: '2026-09-11' });
  });
});

describe('查看者能不能点进去（G10、PRD 11.4 v2.58）', () => {
  it('打不开落点页的为 null（点了只标为已读、对象灰字）：P26 · 模型调用只对管理员可点（G10 ⑭）', () => {
    const outage = input('setting', 'health');
    expect(memberLanding(outage, member('admin'), NOW)?.page).toBe(pages.settingsHealth);
    expect(memberLanding(outage, member('supervisor'), NOW)).toBeNull();
  });

  it('模型实际型号变了（v2.60，待办 07）：对象「P25 · 模型」进 P25，只对管理员可点', () => {
    const drift: LandingInput = {
      type: 'model_drift',
      object: { type: 'setting', id: 'models' },
      createdAt: '2026-09-11T02:05:00Z',
    };
    expect(memberLanding(drift, member('admin'), NOW)).toMatchObject({
      page: pages.settingsModels,
      to: '/settings/models',
    });
    expect(memberLanding(drift, member('supervisor'), NOW)).toBeNull();
  });

  it('疑似提示注入发给管理员：管理员能看 P27 全部记录（10.2）', () => {
    expect(memberLanding(input('sender', 'a@b.com'), member('admin'), NOW)?.page).toBe(pages.audit);
  });

  it('售后类：售后负责人、客服主管能打开售后单详情，管理员不能', () => {
    const item = input('aftersales', 'S-20260911-0018');
    expect(memberLanding(item, member('aftersales_owner'), NOW)).not.toBeNull();
    expect(memberLanding(item, member('supervisor'), NOW)).not.toBeNull();
    expect(memberLanding(item, member('admin'), NOW)).toBeNull();
  });

  it('对象的店铺不在当前范围内（inScope 为 false）：照常显示，但不是链接', () => {
    const item = { ...input('approval', 'AP-20260911-004'), inScope: false };
    expect(memberLanding(item, member('supervisor'), NOW)).toBeNull();
    expect(memberLanding({ ...item, inScope: true }, member('supervisor'), NOW)).not.toBeNull();
  });

  it('对象已删除或已越权：落点不看对象在不在，照样跳到落点页，由它显示 G3（不存在）或 G7（越权）', () => {
    // 落点只由对象类型与 id 算出，不查对象；P05 对不存在的工单显示 G3、对范围外店铺的工单显示 G7（待办 17）
    expect(memberLanding(input('ticket', 'T-已删除'), member('supervisor'), NOW)).toMatchObject({
      to: ticketDetailPath,
      params: { number: 'T-已删除' },
    });
  });
});
