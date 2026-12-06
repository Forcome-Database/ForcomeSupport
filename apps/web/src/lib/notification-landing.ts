import { businessDate } from '@forcome/calendar';
import {
  PENDING_OWNER,
  type AuditActionFilterKey,
  type CurrentMember,
  type NotificationObjectType,
  type NotificationType,
} from '@forcome/contracts';
import type { AftersalesDetailSearch } from '@/pages/aftersales/aftersales-detail-search';
import type { LedgerSearch } from '@/pages/aftersales/ledger-search';
import type { SettlementSearch } from '@/pages/aftersales/settlement-search';
import type { ApprovalsSearch } from '@/pages/approvals/approvals-search';
import type { AuditSearch } from '@/pages/audit/audit-search';
import type { KnowledgeSearch } from '@/pages/knowledge/knowledge-search';
import type { RulesSearch } from '@/pages/settings/rules-search';
import type { TicketsSearch } from '@/pages/tickets/tickets-search';
import { canOpenPage, pages, ticketDetailPath, type PageDefinition } from './pages';

/*
 * 点一条通知跳到哪里（G10「点一条即跳到对象」，第 59 张；ADR 0010 修订「第 44 片落地」）：按关联对象的类型查一张表
 * 「对象类型 → 落点页」，通知类型只在落点要额外筛选时补参数。铃铛面板里点一条与钉钉卡片的「打开」（/open）共用这张表。
 * 落点页的地址参数各在该页的地址栏 schema 里定义一次（pages/…/…-search.ts），这里按它们的类型写。
 * 还没做出来的落点页照样跳到它的路由（路由与页面由各自的待办注册，见 lib/pages.ts）。
 */

/** 一条通知的落点：要打开的页面（按它的能力把关）、路由、路径参数与地址参数 */
export interface NotificationLanding {
  readonly page: PageDefinition;
  readonly to: string;
  readonly params?: Readonly<Record<string, string>>;
  readonly search: Readonly<Record<string, string>>;
}

type Landing = Omit<NotificationLanding, 'to' | 'search'> & {
  readonly to?: string;
  readonly search?: Readonly<Record<string, string>>;
};

/** 算落点时要的时刻：通知的时间（没有时为现在）与现在 */
interface LandingClock {
  readonly at: Date;
  readonly now: Date;
}

/** 疑似提示注入在 P27 的动作筛选键（contracts 审计动作，第 16 张写入） */
const INJECTION_ACTION = 'message.injection_suspected' satisfies AuditActionFilterKey;
/** 疑似提示注入的计数窗口：同一发件人 24 小时内命中 ≥ 3 次（PRD 11.4） */
const INJECTION_WINDOW_MS = 24 * 60 * 60_000;

/** 设置页对象的 id → 页面（待办 07 的写法：health 为 P26，models 为 P25） */
const settingPages: Readonly<Record<string, PageDefinition>> = {
  health: pages.settingsHealth,
  models: pages.settingsModels,
};

/** P13「负责人：待分配」 */
const pendingOwner = { owner: PENDING_OWNER } satisfies LedgerSearch;

/**
 * 对象类型 → 落点页（对象 id 的写法见 contracts 的 notificationObjectTypes）。null 为主应用里没有落点（点了只标为已读）
 */
const objectLandings: {
  readonly [T in NotificationObjectType]: (id: string, clock: LandingClock) => Landing | null;
} = {
  // P18 渠道与店铺（只对管理员开放）
  channel: () => ({ page: pages.settingsChannels }),
  // 未归属店铺的来信只在 P04 的未归属店铺队列里（I17）
  message: () => ({
    page: pages.tickets,
    search: { view: 'unassigned' } satisfies TicketsSearch,
  }),
  // P05 工单详情
  ticket: (id) => ({ page: pages.tickets, to: ticketDetailPath, params: { number: id } }),
  // 售后单详情
  aftersales: (id) => ({ page: pages.aftersalesDetail, params: { number: id } }),
  // 售后单详情直接打开比例协商
  negotiation: (id) => ({
    page: pages.aftersalesDetail,
    params: { number: id },
    search: { view: 'negotiation' } satisfies AftersalesDetailSearch,
  }),
  // P15 展开这张审批单
  approval: (id) => ({ page: pages.approvals, search: { approval: id } satisfies ApprovalsSearch }),
  // 第一期改派队列的旧通知：同 unassigned_aftersales（没有店铺）
  member: () => ({ page: pages.aftersalesLedger, search: pendingOwner }),
  // P04「未分配」带该店铺筛选（PRD 11.4「工单待改派」）
  unassigned_tickets: (id) => ({
    page: pages.tickets,
    search: { view: 'unowned', store: id } satisfies TicketsSearch,
  }),
  // P13「负责人：待分配」（PRD 11.4 v2.33；不带店铺，没给日期时从最早的待分配单起）
  unassigned_aftersales: () => ({ page: pages.aftersalesLedger, search: pendingOwner }),
  // P14 选中这个批次
  settlement_batch: (id) => ({
    page: pages.settlement,
    search: { batch: id } satisfies SettlementSearch,
  }),
  // 只发生产厂对接人的钉钉，进工厂工作台（第 37 张）；主应用里没有落点
  factory_task: () => null,
  // P15「人工操作清单」选中这一项
  manual_task: (id) => ({
    page: pages.approvals,
    search: { tab: 'manual_tasks', task: id } satisfies ApprovalsSearch,
  }),
  // P04「待抽检」
  sampling: () => ({ page: pages.tickets, search: { view: 'sampling' } satisfies TicketsSearch }),
  // P15「已处理」选中「一步确认」（PRD 11.4「今日待抽检」）
  one_step_sampling: () => ({
    page: pages.approvals,
    search: { tab: 'processed', kind: 'one_step' } satisfies ApprovalsSearch,
  }),
  // P19 选中这个意图
  intent: (id) => ({ page: pages.settingsRules, search: { intent: id } satisfies RulesSearch }),
  // P19「动作分级」
  action_tiers: () => ({
    page: pages.settingsRules,
    search: { tab: 'action_tiers' } satisfies RulesSearch,
  }),
  // P16 选中这个条目
  knowledge_entry: (id) => ({
    page: pages.knowledge,
    search: { entry: id } satisfies KnowledgeSearch,
  }),
  // P16「待审核」
  knowledge_review: () => ({
    page: pages.knowledge,
    search: { tab: 'review' } satisfies KnowledgeSearch,
  }),
  // P16「知识缺口」
  knowledge_gap: () => ({
    page: pages.knowledge,
    search: { tab: 'gaps' } satisfies KnowledgeSearch,
  }),
  // 设置页：P26 系统状态（「P26 · 模型调用」，只对管理员开放，客服主管收到的是灰字，G10 ⑭）
  setting: (id) => {
    const page = settingPages[id];
    return page ? { page } : null;
  },
  // P27 按「对象类型：来信 + 动作：疑似提示注入 + 时间」筛（协调者 2026-12-05 定）：时间从第一次命中那天到今天，
  // 第一次命中在第 3 次（通知的时间）之前 24 小时内，从通知时间前 24 小时那天起就盖住了；不按对象编号搜（发件地址不是对象编号）
  sender: (_id, { at, now }) => ({
    page: pages.audit,
    search: {
      type: 'message',
      action: INJECTION_ACTION,
      period: 'custom',
      from: businessDate(new Date(at.getTime() - INJECTION_WINDOW_MS)),
      to: businessDate(now),
    } satisfies AuditSearch,
  }),
};

/**
 * 通知类型在落点上补的参数（只在落点要额外筛选时；按对象类型分，别的对象不补）：定向抽检与回归连续 2 晚没过的说明写
 * 「请看该意图的处理说明」，点进 P19 直接打开「处理说明」
 */
const typeSearch: {
  readonly [T in NotificationType]?: Partial<
    Record<NotificationObjectType, Readonly<Record<string, string>>>
  >;
} = {
  targeted_sampling_alert: { intent: { tab: 'instructions' } satisfies RulesSearch },
  regression_failed_twice: { intent: { tab: 'instructions' } satisfies RulesSearch },
};

/** 算落点要的：通知类型、关联对象与通知的时间（ISO；钉钉卡片的「打开」没有时间） */
export interface LandingInput {
  readonly type: NotificationType;
  readonly object: { readonly type: NotificationObjectType; readonly id: string };
  readonly createdAt?: string;
}

/** 这条通知的落点（不看查看者）；主应用里没有落点的为 null */
export function notificationLanding(input: LandingInput, now: Date): NotificationLanding | null {
  const at = input.createdAt ? new Date(input.createdAt) : now;
  const landing = objectLandings[input.object.type](input.object.id, { at, now });
  if (!landing) return null;
  return {
    ...landing,
    to: landing.to ?? landing.page.path,
    search: { ...landing.search, ...typeSearch[input.type]?.[input.object.type] },
  };
}

/**
 * 这位成员点这一条能进的落点（同 P27 v2.20「对象按查看者能否打开目标页决定可不可点」）：打不开落点页的（如客服主管收到
 * 渠道连接异常，P18 只对管理员开放）、对象的店铺不在当前店铺范围内的（inScope 为 false，PRD 11.4 v2.58）为 null——
 * 点了只标为已读、不跳转，对象编号为灰字。对象已删除或已不在范围内的，落点页自己按 G3、G7 显示
 */
export function memberLanding(
  input: LandingInput & { readonly inScope?: boolean },
  member: Pick<CurrentMember, 'roles'>,
  now: Date,
): NotificationLanding | null {
  if (input.inScope === false) return null;
  const landing = notificationLanding(input, now);
  return landing && canOpenPage(member, landing.page) ? landing : null;
}
