import {
  messageSourceLabels,
  slaRemainingWords,
  ticketChannelLabels,
  ticketPriorityLabels,
  ticketStatusLabels,
  ticketWaitingOnLabels,
  type Site,
  type SlaTarget,
  type TicketChannel,
  type TicketPriority,
  type TicketSource,
  type TicketStatus,
  type TicketWaitingOn,
} from '@forcome/contracts';
import { CircleAlert, Factory, Truck } from 'lucide-react';
import { TimeLeftBadge } from '@/components/time-left-badge';
import { Badge, ChannelBadge, type BadgeTone } from '@/components/ui/badge';

/*
 * 工单的状态、渠道与来源徽标（原型 state()、channel() 与 source_badge()，P04、P05 共用）：状态一律带点，颜色由原型
 * STATE_TONE 的唯一映射决定（design/spec/ui.py：分诊中 灰、待审草稿 浅靛蓝、待审批 黄、转人工 红、等客户 / 等内部 / 等外部 描边、
 * 已解决 绿、已关闭 / 已合并 淡灰）；渠道徽标写「渠道 站点」，后面跟店铺名；来源只给非客户标徽标。
 */

const STATUS_TONE: Record<TicketStatus, BadgeTone> = {
  triage: 'neutral',
  draft_review: 'accent',
  approval: 'warning',
  handoff: 'danger',
  awaiting_customer: 'outline',
  awaiting_internal: 'outline',
  awaiting_external: 'outline',
  resolved: 'success',
  closed: 'muted',
  merged: 'muted',
};

const PRIORITY_TONE: Record<TicketPriority, BadgeTone> = {
  urgent: 'danger',
  high: 'warning',
  normal: 'muted',
};

/** 优先级徽标（原型 priority()：紧急 红、高 黄、普通 描边灰；收件箱标题区与 P19 风险信号页签共用） */
export function TicketPriorityBadge({ priority }: { priority: TicketPriority }) {
  return <Badge tone={PRIORITY_TONE[priority]}>{ticketPriorityLabels[priority]}</Badge>;
}

/**
 * 状态徽标。quietHandoff：收件箱 P01–P03 的转人工改用中性底 + 6px 红点（原型 Main 的队列行与标题区：风险由左侧红条表示，
 * 徽标不再整块标红；待办 06），其余状态照常。waitingOn：队列行与工单标题区的等外部写「等外部 · 承运商查件」（I24 ①，合并期待办 14）；
 * P04 状态列只写「等外部」，不传
 */
export function TicketStatusBadge({
  status,
  quietHandoff = false,
  waitingOn = null,
}: {
  status: TicketStatus;
  quietHandoff?: boolean;
  waitingOn?: TicketWaitingOn | null;
}) {
  if (status === 'awaiting_external' && waitingOn) {
    return (
      <Badge tone={STATUS_TONE[status]} dot>
        {`${ticketStatusLabels[status]} · ${ticketWaitingOnLabels[waitingOn]}`}
      </Badge>
    );
  }
  if (quietHandoff && status === 'handoff') {
    return (
      <Badge tone="neutral">
        <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-destructive" />
        {ticketStatusLabels[status]}
      </Badge>
    );
  }
  return (
    <Badge tone={STATUS_TONE[status]} dot>
      {ticketStatusLabels[status]}
    </Badge>
  );
}

/**
 * 「执行失败」标（原型 fail_tag()，I24 ①；E-05、A5）：审批通过但动作执行失败，工单保持原状态并带此标，危险色浅底带警示图标；
 * 队列行、工单标题区与 P04 状态列共用（合并期待办 14）
 */
export function ExecutionFailedBadge() {
  return (
    <Badge tone="danger" data-testid="execution-failed">
      <CircleAlert aria-hidden className="size-3" strokeWidth={2} />
      执行失败
    </Badge>
  );
}

const CHANNEL_TONE = { amazon: 'amazon', shopify: 'shopify', email: 'mail' } as const;

/** 渠道与站点徽标的文字：「亚马逊 US」「Shopify MX」「邮件 US」 */
export function channelLabel(channel: TicketChannel, site: Site): string {
  return `${ticketChannelLabels[channel]} ${site}`;
}

/** 只有渠道徽标「亚马逊 MX」（原型 channel(平台, 站点)，收件箱队列行的第一行，待办 06） */
export function TicketChannelBadge({ channel, site }: { channel: TicketChannel; site: Site }) {
  return <ChannelBadge channel={CHANNEL_TONE[channel]}>{channelLabel(channel, site)}</ChannelBadge>;
}

/** 渠道与店铺（原型 channel(平台, 站点, 店铺)）：渠道徽标 + 次要字号（舒适 12、紧凑 11）次要色店铺名 */
export function TicketChannelStore({
  channel,
  site,
  store,
}: {
  channel: TicketChannel;
  site: Site;
  store: string;
}) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <ChannelBadge channel={CHANNEL_TONE[channel]}>{channelLabel(channel, site)}</ChannelBadge>
      <span className="truncate text-minor text-muted-foreground" title={store}>
        {store}
      </span>
    </span>
  );
}

/**
 * 来源（原型 p1_row 与 source_badge()，P04「来源（非客户时显示徽标）」）：客户只写「客户」（最淡的次要色，
 * 随密度 12 / 11）；生产厂、其他供应商为紫色徽标（flow 色调，与时间线「工厂」执行者同色），带工厂、货车图标
 */
export function TicketSourceLabel({ source }: { source: TicketSource }) {
  if (source === 'customer') {
    return (
      <span className="text-minor whitespace-nowrap text-subtle-foreground">
        {messageSourceLabels.customer}
      </span>
    );
  }
  const Icon = source === 'producer' ? Factory : Truck;
  return (
    <Badge tone="flow">
      <Icon aria-hidden className="size-3" strokeWidth={2} />
      {messageSourceLabels[source]}
    </Badge>
  );
}

/**
 * SLA 剩余胶囊（原型 sla()，样式见 TimeLeftBadge）：写法与颜色按 contracts 的 slaRemainingWords（R-SL-03：≤ 2 小时与已超时红、
 * ≤ 6 小时黄，其余灰底；剩余「23h 42m」、已超时「已超时 2h 05m」，内部目标加「· 内部」）。未归属店铺队列（I17，待办 15）起用，
 * P04 的 SLA 列（18）、P05（17）同用。
 * 收件箱队列行只写剩余、不带「· 内部」（PRD P01 行内容；内部目标在第三行右侧另写，待办 06）：withTarget={false}
 */
export function SlaBadge({
  dueAt,
  now,
  target,
  withTarget = true,
}: {
  dueAt: string;
  now: Date;
  target: SlaTarget;
  withTarget?: boolean;
}) {
  const { text, tone } = slaRemainingWords({
    dueAt: new Date(dueAt),
    now,
    target: withTarget ? target : 'platform',
  });
  return <TimeLeftBadge text={text} tone={tone} testId="sla-badge" />;
}
