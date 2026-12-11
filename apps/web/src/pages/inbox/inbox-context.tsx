import { slaTargetOf, type InboxTicket } from '@forcome/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, ExternalLink } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { channelLabel } from '@/components/ticket-badges';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { AiBadge, Badge } from '@/components/ui/badge';
import { api } from '@/lib/api';
import { inboxTicketQuery } from '@/lib/inbox';
import { cn } from '@/lib/utils';
import { EMPTY_VALUE, INFO, ORDER } from '@/pages/tickets/p05-copy';
import { orderWords } from '@/pages/tickets/p05-words';
import { KeyValue } from '@/pages/tickets/ticket-side';
import { initialsOf } from '@/pages/tickets/ticket-timeline';
import {
  infoSummary,
  orderLogisticsWords,
  orderSummary,
  type OrderLogisticsValue,
} from './inbox-words';
import { A11Y, CONTEXT, HEAD } from './p01-copy';
import { REPEAT } from './ops-copy';

/*
 * 收件箱右栏 · 工单上下文（宽 332；原型 Main、TicketEmail、TicketEscalated 的右栏；PRD P01「右栏 · 上下文」，待办 06）：
 * 三页统一顺序 客户 → 订单 → 关联售后 / 审批 → 工单信息 → 本页特有（✦ AI 分析等）。本张画客户、订单、工单信息三张卡（协调者 2026-12-05）：
 * - 客户：头像、名字、渠道身份（首封客户来信的发件地址）。✦ 历史摘要随待办 18、「客户档案」链接随待办 57（P06）加。
 * - 订单：订单号与平台状态、商品 · 金额、承运商（订单镜像，同 P05）；标题右侧「卖家后台」「Shopify 后台」外链（新标签页）。
 *   P03（转人工）默认折叠，标题行写「金额 · 平台状态」，17TRACK 已签收的写「MX$889.00 · 08-27 签收」（PRD P03）。
 *   物流（待办 17，原型 Main）：承运商之后「最后扫描」「预计送达」两行，超了的状态旁加「超预计送达」、预计送达标黄；已签收的状态写
 *   「已签收」；17TRACK 还没取回写「轨迹查询中」，连接异常写「轨迹暂不可用」（inbox-words.ts orderLogisticsWords）。订单卡显示时
 *   即时查一次轨迹（协调者 Q1 ②：没注册的注册，15 分钟内查过的不再查），查到了重新取工单。
 * - 工单信息：默认折叠，标题行摘要「SLA 口径 · 负责人」；展开为店铺、渠道、负责人、进线邮箱。客户重复联系过（R-TK-03，待办 14）时
 *   标题行摘要换成警示色「重复联系 1 次 · 陈晨」（原型 TicketEscalated），展开多一行「重复联系 N 次」。
 * 「关联售后 / 审批」（待办 24、29）只留位置、不画空卡（slots）；「✦ AI 分析」（待办 18）由 analysis-card.tsx 经 slots.analysis 接上。标题右侧的面板图标行为未定义，
 * 不画（prototype.md「原型画了、行为未定义」）。
 */

/** 由后续待办接上的位置 */
export interface ContextSlots {
  /** 订单之后：关联售后 / 审批（待办 24、29） */
  readonly related?: ReactNode;
  /** 最后：✦ AI 分析（待办 18） */
  readonly analysis?: ReactNode;
}

/** 右栏的一张卡（原型 ui.ctx_card()）：标题 + 右侧补充 + 折叠箭头（展开向下、折叠向右）；ai 时标题前加 ✦ 标识（原型 rsec(ai=True)） */
export function ContextCard({
  title,
  ai = false,
  extra,
  collapsedExtra,
  defaultOpen = true,
  testId,
  children,
}: {
  title: string;
  ai?: boolean;
  /** 展开时标题右侧（外链） */
  extra?: ReactNode;
  /** 折叠时标题右侧（摘要） */
  collapsedExtra?: ReactNode;
  defaultOpen?: boolean;
  testId: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <div className="shrink-0 rounded-lg border bg-card" data-testid={testId}>
      <div className="flex items-center justify-between gap-2 px-3 py-2.5">
        <h3 className="flex shrink-0 items-center gap-1.5 text-13 leading-normal font-semibold text-foreground">
          {ai && <AiBadge />}
          {title}
        </h3>
        <div className="flex min-w-0 items-center gap-2">
          {open ? extra : collapsedExtra}
          <button
            type="button"
            aria-expanded={open}
            aria-label={open ? A11Y.collapse(title) : A11Y.expand(title)}
            onClick={() => setOpen(!open)}
            className="rounded-sm text-subtle-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <Chevron aria-hidden className="size-3.5" strokeWidth={1.75} />
          </button>
        </div>
      </div>
      {open && <div className="flex flex-col gap-2.5 px-3 pb-3">{children}</div>}
    </div>
  );
}

function CustomerCard({ detail }: { detail: InboxTicket }) {
  const name = detail.ticket.customer.name;
  // 渠道身份：首封客户来信的发件地址（亚马逊为买家消息中转地址，Shopify 联系表单为表单里的回复邮箱）
  const letter = detail.messages.find(
    (m) => m.direction === 'inbound' && (m.source ?? 'customer') === 'customer',
  );
  return (
    <ContextCard title={CONTEXT.customer} testId="inbox-customer">
      <div className="flex items-center gap-2.5">
        <Avatar size="lg" tone="customer">
          <AvatarFallback>{initialsOf(name)}</AvatarFallback>
        </Avatar>
        <div className="flex min-w-0 flex-col">
          <span className="text-13 leading-normal font-bold text-foreground">{name}</span>
          {letter && (
            <span className="truncate text-12 text-muted-foreground" title={letter.from.address}>
              {letter.from.address}
            </span>
          )}
        </div>
      </div>
    </ContextCard>
  );
}

function AdminLink({ detail }: { detail: InboxTicket }) {
  if (!detail.orderAdminUrl || !detail.order) return null;
  return (
    <a
      href={detail.orderAdminUrl}
      target="_blank"
      rel="noopener noreferrer"
      data-testid="inbox-order-admin"
      className="inline-flex items-center gap-1 text-12 font-medium whitespace-nowrap text-primary underline-offset-3 hover:underline"
    >
      {CONTEXT.adminLink[detail.order.platform]}
      <ExternalLink aria-hidden className="size-3.5" strokeWidth={1.75} />
      <span className="sr-only">{A11Y.external}</span>
    </a>
  );
}

/**
 * 订单卡显示时即时查一次物流轨迹（待办 17）：订单上有单号才查；查到了重新取这张工单。失败不打扰（订单卡照显示已有的轨迹，
 * 17TRACK 连接异常另有横幅）
 */
function useTrackingRefresh(detail: InboxTicket) {
  const queryClient = useQueryClient();
  const number = detail.ticket.number;
  const tracked = (detail.order?.tracking.length ?? 0) > 0;
  useEffect(() => {
    if (!tracked) return;
    api
      .refreshTracking(number)
      .then((result) => {
        if (result.refreshed) {
          void queryClient.invalidateQueries({ queryKey: inboxTicketQuery(number).queryKey });
        }
      })
      .catch(() => undefined);
  }, [number, tracked, queryClient]);
}

/** 物流行的值：标黄的（超预计送达、轨迹暂不可用）用警示色 */
function LogisticsValue({ value }: { value: OrderLogisticsValue }) {
  return <span className={cn(value.warning && 'text-warning-text')}>{value.text}</span>;
}

function OrderCard({ detail }: { detail: InboxTicket }) {
  useTrackingRefresh(detail);
  const order = detail.order;
  if (!order) {
    return (
      <ContextCard title={CONTEXT.order} testId="inbox-order">
        <span className="text-12 text-muted-foreground">{ORDER.none}</span>
      </ContextCard>
    );
  }
  const words = orderWords(order, new Date(detail.now));
  const logistics = orderLogisticsWords(order);
  return (
    <ContextCard
      title={CONTEXT.order}
      extra={<AdminLink detail={detail} />}
      // P03（转人工）默认折叠，标题行写摘要（PRD P03 右栏）；P01、P02 默认展开
      defaultOpen={detail.ticket.status !== 'handoff'}
      collapsedExtra={
        <span className="truncate text-11 whitespace-nowrap text-subtle-foreground">
          {orderSummary(order)}
        </span>
      }
      testId="inbox-order"
    >
      <div className="flex flex-col gap-2">
        <div className="flex flex-col gap-1">
          <span className="text-13 font-bold whitespace-nowrap text-foreground">
            {order.number}
          </span>
          <span className="flex items-center gap-1">
            <Badge
              tone={order.cancelled ? 'muted' : logistics.state.delivered ? 'success' : 'neutral'}
              dot
            >
              {logistics.state.text}
            </Badge>
            {logistics.overdue && <Badge tone="warning">{CONTEXT.logistics.overdue}</Badge>}
          </span>
        </div>
        <div className="flex flex-col gap-1">
          <KeyValue
            label={ORDER.items}
            value={
              words.amount === EMPTY_VALUE ? (
                words.items
              ) : (
                // 金额与括号里的约合美元整体不断开：放不下时整段换到下一行（「MX$889.00（≈ $49.39）」不在括号中间折行）
                <>
                  {words.items} · <span className="whitespace-nowrap">{words.amount}</span>
                </>
              )
            }
          />
          {order.tracking.length > 0 && <KeyValue label={ORDER.carrier} value={words.carrier} />}
          {logistics.lastScan && (
            <KeyValue
              label={CONTEXT.logistics.lastScan}
              value={<LogisticsValue value={logistics.lastScan} />}
            />
          )}
          {logistics.expected && (
            <KeyValue
              label={CONTEXT.logistics.expected}
              value={<LogisticsValue value={logistics.expected} />}
            />
          )}
        </div>
      </div>
    </ContextCard>
  );
}

function InfoCard({ detail }: { detail: InboxTicket }) {
  const { ticket, head } = detail;
  return (
    <ContextCard
      title={CONTEXT.info}
      defaultOpen={false}
      collapsedExtra={
        head.repeatContactCount > 0 ? (
          <span
            className="truncate text-11 whitespace-nowrap text-warning-text"
            data-testid="inbox-repeat-contacts"
          >
            {REPEAT.summary(head.repeatContactCount, head.owner?.name ?? HEAD.unassigned)}
          </span>
        ) : (
          <span className="truncate text-11 whitespace-nowrap text-subtle-foreground">
            {infoSummary(slaTargetOf(ticket.channel), head.owner?.name ?? null)}
          </span>
        )
      }
      testId="inbox-info"
    >
      <div className="flex flex-col gap-1">
        <KeyValue label={INFO.store} value={ticket.store.name} />
        <KeyValue label={INFO.channel} value={channelLabel(ticket.channel, ticket.site)} />
        <KeyValue label={CONTEXT.owner} value={head.owner?.name ?? HEAD.unassigned} />
        <KeyValue label={INFO.mailbox} value={detail.mailbox} />
        <KeyValue label={REPEAT.label} value={REPEAT.count(head.repeatContactCount)} />
      </div>
    </ContextCard>
  );
}

/** 右栏的外框：标题「工单上下文」+ 卡片区（卡片内滚动） */
export function ContextFrame({ children }: { children: ReactNode }) {
  return (
    <aside
      className="flex min-h-0 w-83 shrink-0 flex-col overflow-hidden rounded-xl border bg-card shadow-xs"
      data-testid="inbox-context"
    >
      <div className="flex shrink-0 items-center justify-between border-b border-border-soft px-3.5 pt-3 pb-2.5">
        <h2 className="text-14 leading-normal font-semibold text-foreground">{CONTEXT.title}</h2>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto p-3">{children}</div>
    </aside>
  );
}

export function InboxContextPanel({
  detail,
  slots = {},
}: {
  detail: InboxTicket;
  slots?: ContextSlots;
}) {
  return (
    <ContextFrame>
      <CustomerCard detail={detail} />
      <OrderCard detail={detail} />
      {slots.related}
      <InfoCard detail={detail} />
      {slots.analysis}
    </ContextFrame>
  );
}
