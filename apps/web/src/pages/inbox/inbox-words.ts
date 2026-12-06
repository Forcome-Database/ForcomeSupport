import {
  formatMoney,
  inboxSegmentLabels,
  mailProviderLabels,
  orderStatusLabel,
  SLA_HOURS,
  slaRemainingWords,
  type InboxSegment,
  type InboxSegmentCounts,
  type MailProvider,
  type OrderCard,
  type SlaTarget,
  type SlaTone,
  type TicketMessage,
} from '@forcome/contracts';
import { dayClockOf, dayOf } from '@/pages/tickets/p05-words';
import { CLEARED, CONTEXT, HEAD, HISTORY, QUEUE, VIA } from './p01-copy';

/*
 * 收件箱 P01–P03 的写法（纯函数，inbox-words.test.ts 覆盖；待办 06）。
 */

/** 标题区 SLA 胶囊（原型 ui.sla_meter()）：口径、剩余或已超时、颜色与进度条（剩余比例，最少 6%） */
export interface SlaMeterWords {
  readonly label: string;
  readonly text: string;
  readonly tone: SlaTone;
  /** 进度条宽度（%）：剩余 / 24 小时，6–100 */
  readonly percent: number;
}

const SLA_MS = SLA_HOURS * 60 * 60_000;

export function slaMeterWords(sla: { target: SlaTarget; dueAt: string }, now: Date): SlaMeterWords {
  const dueAt = new Date(sla.dueAt);
  // 剩余只写时长，口径在前面另写：按平台口径取写法，不带「· 内部」
  const { text, tone } = slaRemainingWords({ dueAt, now, target: 'platform' });
  const left = dueAt.getTime() - now.getTime();
  const overdue = left < 0;
  return {
    label: overdue ? HEAD.slaOverdue : HEAD.slaTarget[sla.target],
    text: overdue ? text : HEAD.left(text),
    tone,
    percent: Math.max(6, Math.min(100, Math.floor((Math.max(left, 0) / SLA_MS) * 100))),
  };
}

/**
 * 来信卡头的说明（PRD P01–P03）：亚马逊「亚马逊买家消息 · 09-10 16:00」；其余「Gmail · support@forcome.com · 09-11 09:12」
 * （进线邮箱的服务商与地址；服务商取不到时只写地址）
 */
export function letterMeta(
  message: Pick<TicketMessage, 'channel' | 'mailbox' | 'arrivedAt'>,
  providers: Readonly<Record<string, MailProvider>>,
  /** 这封是本工单第几封客户来信；第 2 封起末尾写「第 n 封来信」（P03） */
  ordinal?: number,
): string {
  const at = dayClockOf(message.arrivedAt);
  const suffix = ordinal !== undefined && ordinal >= 2 ? [VIA.ordinal(ordinal)] : [];
  if (message.channel === 'amazon') return [VIA.amazon, at, ...suffix].join(' · ');
  const provider = providers[message.mailbox];
  return [...(provider ? [mailProviderLabels[provider]] : []), message.mailbox, at, ...suffix].join(
    ' · ',
  );
}

/** 客户来信（生产厂、承运商的来信不算） */
const isCustomerLetter = (message: Pick<TicketMessage, 'direction' | 'source'>) =>
  message.direction === 'inbound' && (message.source ?? 'customer') === 'customer';

/** 会话按历史折叠分成的两段（threadParts） */
export interface ThreadParts {
  /** 折起来的往来：最新一封客户来信之前的全部；客户来信只有一封时为空 */
  readonly history: readonly TicketMessage[];
  /** 一直显示的：最新一封客户来信与它之后的往来（客户来信只有一封时是全部） */
  readonly recent: readonly TicketMessage[];
  /** 折叠条的说明「本工单 09-02 首次来信」；没有折叠时为空 */
  readonly summary: string | null;
  /** 客户来信是本工单的第几封（消息 id → 序号） */
  readonly ordinals: ReadonlyMap<string, number>;
}

/**
 * 历史折叠（PRD P03「历史折叠条」；协调者 2026-12-05 定 P01–P03 统一：Main、TicketEmail 都只有一封来信，没有展开画的多封往来）：
 * 客户来信不止一封时，最新一封客户来信之前的往来折成一条「本工单 MM-DD 首次来信」；只有一封时不折
 */
export function threadParts(messages: readonly TicketMessage[]): ThreadParts {
  const letters = messages.filter(isCustomerLetter);
  const ordinals = new Map(letters.map((letter, i) => [letter.id, i + 1]));
  const latest = letters.at(-1);
  if (letters.length < 2 || !latest) {
    return { history: [], recent: messages, summary: null, ordinals };
  }
  const split = messages.indexOf(latest);
  return {
    history: messages.slice(0, split),
    recent: messages.slice(split),
    summary: HISTORY.summary(dayOf(letters[0]!.arrivedAt)),
    ordinals,
  };
}

/**
 * 列表底部的说明（PRD P01）：「需处理的 4 张已全部列出」；需处理分段另起一行写不在需处理里的分段「待审批 2 · 等待中 4 在对应分段查看」
 * （计数为 0 的不写，都为 0 时没有这一行）
 */
export function queueFooter(
  segment: InboxSegment,
  counts: InboxSegmentCounts,
): { readonly listed: string; readonly elsewhere: string | null } {
  const listed = QUEUE.allListed(inboxSegmentLabels[segment], counts[segment]);
  if (segment !== 'needs_action') return { listed, elsewhere: null };
  const parts = (['approval', 'waiting'] as const)
    .filter((other) => counts[other] > 0)
    .map((other) => QUEUE.elsewherePart(inboxSegmentLabels[other], counts[other]));
  return { listed, elsewhere: parts.length > 0 ? QUEUE.elsewhere(parts) : null };
}

/** I2 的出口：「查看全部 N 张」「看待审批 N 张」，计数为 0 的不出（协调者 2026-12-05） */
export function clearedExits(
  counts: InboxSegmentCounts,
): { readonly segment: InboxSegment; readonly label: string }[] {
  return [
    ...(counts.all > 0 ? [{ segment: 'all' as const, label: CLEARED.viewAll(counts.all) }] : []),
    ...(counts.approval > 0
      ? [{ segment: 'approval' as const, label: CLEARED.viewApproval(counts.approval) }]
      : []),
  ];
}

/**
 * 订单卡折叠时标题行的摘要（P03「订单卡默认折叠，标题行显示『MX$889.00 · 08-27 签收』」）：17TRACK 轨迹已签收的写「金额 · 月-日 签收」
 * （业务时区的日期，待办 17），没签收的写「金额 · 平台状态」；没有金额（亚马逊待付款）只写后半
 */
export function orderSummary(order: OrderCard): string {
  // 已取消的照写平台状态（同 orderLogisticsWords 的状态徽标）
  const deliveredAt = order.cancelled ? null : order.logistics.deliveredAt;
  const state = deliveredAt ? CONTEXT.delivered(dayOf(deliveredAt)) : orderStatusLabel(order);
  return order.total
    ? CONTEXT.orderSummary(formatMoney(order.total.amount, order.total.currency), state)
    : state;
}

/** 订单卡物流行的一格：文字与要不要标黄 */
export interface OrderLogisticsValue {
  readonly text: string;
  readonly warning: boolean;
}

/** 订单卡上与物流有关的写法（待办 17） */
export interface OrderLogisticsWords {
  /** 状态徽标：17TRACK 已签收写「已签收」（成功色），否则平台状态 */
  readonly state: { readonly text: string; readonly delivered: boolean };
  /** 「超预计送达」标签（黄） */
  readonly overdue: boolean;
  /** 「最后扫描」一行：没有单号或没注册（不跟踪）时不显示 */
  readonly lastScan: OrderLogisticsValue | null;
  /** 「预计送达」一行：没有预计送达或已签收时不显示 */
  readonly expected: OrderLogisticsValue | null;
}

/**
 * 订单卡的物流（原型 Main 的订单卡，PRD P01；待办 17）：
 * - 最后扫描：轨迹可用写「09-05 Louisville, KY」（最后一条事件，业务时区的日期）；17TRACK 还没取回写「轨迹查询中」；17TRACK 连接异常写
 *   「轨迹暂不可用」（标黄，E-33）；没有单号或没注册不显示这一行；
 * - 预计送达：平台承诺优先、没有再取承运商预计送达（协调者 Q2，服务端已选好），写「09-09」，超了的写「09-09（已超 2 天）」标黄并在状态旁
 *   加「超预计送达」；已签收不显示这一行
 */
export function orderLogisticsWords(order: OrderCard): OrderLogisticsWords {
  const { logistics } = order;
  const words = CONTEXT.logistics;
  const delivered = !order.cancelled && logistics.deliveredAt !== null;
  const lastScan: OrderLogisticsValue | null = (() => {
    switch (logistics.tracking) {
      case null:
        return null;
      case 'querying':
        return { text: words.querying, warning: false };
      case 'unavailable':
        return { text: words.unavailable, warning: true };
      case 'available':
        return logistics.lastScan
          ? {
              text: words.scan(dayOf(logistics.lastScan.at), logistics.lastScan.location),
              warning: false,
            }
          : null;
    }
  })();
  const expected = logistics.expectedDelivery;
  const overdueDays = logistics.overdueDays;
  return {
    state: { text: delivered ? words.deliveredState : orderStatusLabel(order), delivered },
    overdue: overdueDays !== null,
    lastScan,
    expected:
      expected && !delivered
        ? overdueDays !== null
          ? { text: words.expectedOverdue(dayOf(expected.at), overdueDays), warning: true }
          : { text: dayOf(expected.at), warning: false }
        : null,
  };
}

/** 工单信息卡折叠时标题行的摘要「亚马逊 24h SLA · 李婷」：SLA 口径（按工单渠道）· 负责人（空时「未分配」） */
export function infoSummary(target: SlaTarget, owner: string | null): string {
  return CONTEXT.infoSummary(HEAD.slaTarget[target], owner ?? HEAD.unassigned);
}
