import {
  canMarkNoReply,
  intentLabels,
  messageSourceLabels,
  type InboxTicket,
  type MessageTranslation,
  type SlaTone,
  type TicketMessage,
} from '@forcome/contracts';
import { Check, ChevronDown, ChevronUp, Factory, History, Send, Truck } from 'lucide-react';
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import { SystemTagChips } from '@/components/system-tag';
import {
  ExecutionFailedBadge,
  TicketChannelStore,
  TicketPriorityBadge,
  TicketSourceLabel,
  TicketStatusBadge,
} from '@/components/ticket-badges';
import { AiUnavailableBanner, HandoffBanner } from '@/components/handoff-banner';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { avatarText } from '@/lib/avatar';
import { cn } from '@/lib/utils';
import { AttachmentStrip, OurReplyCard } from '@/pages/tickets/message-parts';
import { LETTER, OUTBOUND } from '@/pages/tickets/p05-copy';
import { dayClockOf } from '@/pages/tickets/p05-words';
import {
  bubbleClass,
  initialsOf,
  MailHeader,
  MessageAvatar,
  MessageCard,
} from '@/pages/tickets/ticket-timeline';
import { letterMeta, slaMeterWords, threadParts, type ThreadParts } from './inbox-words';
import {
  defaultLetterView,
  LetterViewToggle,
  TranslatedBody,
  usableTranslation,
  type LetterView,
} from './letter-translation';
import { HEAD, HISTORY } from './p01-copy';

/*
 * 收件箱中栏 · 会话（原型 Main、TicketEmail、TicketEscalated 的中栏；PRD P01「中栏 · 会话与草稿」，待办 06）：
 * - 标题区：主题；元信息「工单号 · 渠道与店铺 | 负责人 | 状态 · 优先级」，右侧 SLA 胶囊（口径 · 剩余 · 进度条）。
 *   右侧的「更多」与负责人为空时的「未分配 · 认领」由待办 14 接上（slots.headActions、claim），「内部备注」随待办 55；
 *   状态写「等外部 · 在等谁」、执行失败另加红色「执行失败」标（I24 ①，待办 14）；第三行：意图（待办 18：最近一封客户来信的主意图，
 *   中性徽标）、竖分隔线、标签（系统标签「安全事故」待办 16 在最前，坐席带锁、客服主管带 ×，components/system-tag.tsx；手工标签随
 *   待办 55，slots.headTags）。
 * - 我方回复卡与来信附件条与 P05 共用（message-parts.tsx，待办 14）；未回复来信卡右上「标记无需回复」（待办 14，同 P05）。
 * - 会话：来信与我方回复按到达先后（卡头「亚马逊买家消息 · 09-10 16:00」「Gmail · support@forcome.com · 09-11 09:12」，
 *   第 2 封起的客户来信末尾「第 n 封来信」）。客户来信不止一封时，最新一封之前的往来折成历史折叠条「本工单 09-02 首次来信」+
 *   「展开历史」，就地展开、最新一封留在原处（PRD P03；协调者 2026-12-05 定三页统一）；折叠条上售后单那半句随待办 29。
 *   ✦ 对话摘要卡（待办 22）在消息之前、草稿区（待办 22）在消息之后、回复框（待办 10）在会话下方，各留一个位置（slots）。
 *   转人工的工单在会话最前放转人工原因横幅（原型 TicketEscalated、I29 ①；共用组件 HandoffBanner，待办 15，风险信号的写法待办 16）；
 *   有风险工单参考草稿的，横幅右侧「查看参考草稿」，点开在横幅下方就地展开（I29 ②，待办 21，slots.handoffAction、referenceDraft）。
 *   来信卡右上的「并排 / 原文 / 译文」切换随来信译文由待办 07 加（协调者 2026-12-05），见 letter-translation.tsx。
 * 打开（含自动选中）只读取，没有副作用，见 inbox-page.tsx。
 */

/** 由后续待办接上的位置 */
export interface TicketSlots {
  /** 标题区右侧：内部备注、更多（待办 14、55） */
  readonly headActions?: ReactNode;
  /** 负责人为空时「未分配」后面的「认领」（待办 14） */
  readonly claim?: ReactNode;
  /** 标题区第三行：手工标签（待办 55；意图由本组件按 detail.analysis 画） */
  readonly headTags?: ReactNode;
  /** 转人工原因横幅右侧：查看参考草稿（I29 ②，待办 21） */
  readonly handoffAction?: ReactNode;
  /** 转人工原因横幅下方：就地展开的风险工单参考草稿（I29 ②，待办 21） */
  readonly referenceDraft?: ReactNode;
  /** 会话最前：✦ 对话摘要卡（待办 22） */
  readonly summary?: ReactNode;
  /** 会话最后：✦ AI 回复草稿（待办 22） */
  readonly draft?: ReactNode;
  /** 会话下方：回复框（待办 10） */
  readonly composer?: ReactNode;
}

const METER_TEXT: Record<SlaTone, string> = {
  danger: 'text-destructive-text',
  warning: 'text-warning-text',
  normal: 'text-ink-2',
};

const METER_BAR: Record<SlaTone, string> = {
  danger: 'bg-destructive',
  warning: 'bg-warning-text',
  normal: 'bg-success-text',
};

function MetaDivider() {
  return <span aria-hidden className="h-3 w-px shrink-0 bg-border" />;
}

/** SLA 胶囊（原型 ui.sla_meter()）：口径 · 剩余（或已超时）· 52 × 4 的进度条（剩余比例） */
function SlaMeter({ sla, now }: { sla: NonNullable<InboxTicket['ticket']['sla']>; now: Date }) {
  const words = slaMeterWords(sla, now);
  return (
    <div
      className="inline-flex items-center gap-2 rounded-md bg-secondary px-2.25 py-1 whitespace-nowrap"
      data-testid="inbox-sla"
      data-tone={words.tone}
    >
      <span className="text-11 font-medium text-subtle-foreground">{words.label}</span>
      <span className={cn('text-12 font-semibold tabular-nums', METER_TEXT[words.tone])}>
        {words.text}
      </span>
      <span aria-hidden className="h-1 w-13 overflow-hidden rounded-full bg-foreground/9">
        <span
          className={cn('block h-full rounded-full', METER_BAR[words.tone])}
          style={{ width: `${words.percent}%` }}
        />
      </span>
    </div>
  );
}

function Owner({ owner, claim }: { owner: InboxTicket['head']['owner']; claim?: ReactNode }) {
  if (!owner) {
    return (
      <span className="flex items-center gap-1.5" data-testid="inbox-owner-empty">
        <span className="text-12 whitespace-nowrap text-subtle-foreground">{HEAD.unassigned}</span>
        {claim}
      </span>
    );
  }
  return (
    <span className="flex items-center gap-1.25" data-testid="inbox-owner">
      <Avatar size="2xs">
        <AvatarFallback>{avatarText(owner.name)}</AvatarFallback>
      </Avatar>
      <span className="text-12 whitespace-nowrap text-ink-2">{owner.name}</span>
    </span>
  );
}

function TicketHead({
  detail,
  now,
  slots,
  canSupervise,
}: {
  detail: InboxTicket;
  now: Date;
  slots: TicketSlots;
  canSupervise: boolean;
}) {
  const { ticket, head } = detail;
  const intent = detail.analysis?.intent ?? null;
  const hasLabels = detail.systemTags.length > 0 || Boolean(slots.headTags);
  const hasTags = intent !== null || hasLabels;
  return (
    <div className="flex shrink-0 flex-col gap-1.5 border-b border-border-soft bg-card px-4.5 pt-2.75 pb-2.5">
      <div className="flex items-center justify-between gap-3">
        <h2
          className="min-w-0 flex-1 truncate text-16 font-semibold text-foreground"
          title={ticket.subject}
        >
          {ticket.subject}
        </h2>
        {slots.headActions}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2" data-testid="inbox-meta">
          <span className="text-12 whitespace-nowrap text-subtle-foreground">{ticket.number}</span>
          <TicketChannelStore
            channel={ticket.channel}
            site={ticket.site}
            store={ticket.store.name}
          />
          <MetaDivider />
          <Owner owner={head.owner} claim={slots.claim} />
          <MetaDivider />
          <span className="flex items-center gap-1">
            <TicketStatusBadge
              status={ticket.status}
              quietHandoff
              waitingOn={ticket.waiting?.on ?? null}
            />
            {ticket.executionFailed && <ExecutionFailedBadge />}
            <TicketPriorityBadge priority={head.priority} />
          </span>
        </div>
        {ticket.sla && <SlaMeter sla={ticket.sla} now={now} />}
      </div>
      {hasTags && (
        <div className="flex flex-wrap items-center gap-1.5" data-testid="inbox-tags">
          {/* 意图（最近一封客户来信的，坐席改过的是改后的；待办 18）与标签之间一条竖分隔线（原型 Main） */}
          {intent && (
            <Badge tone="neutral" data-testid="inbox-intent">
              {intentLabels[intent]}
            </Badge>
          )}
          {intent && hasLabels && <MetaDivider />}
          <SystemTagChips
            number={ticket.number}
            tags={detail.systemTags}
            canRemove={canSupervise}
          />
          {slots.headTags}
        </div>
      )}
    </div>
  );
}

/** 收件箱来信卡上的「标记无需回复」（待办 14；只给有这项能力的成员，同 P05） */
export interface NoReplyControl {
  readonly marking: ReadonlySet<string>;
  readonly onMark: (message: TicketMessage) => void;
}

function Letter({
  number,
  status,
  message,
  providers,
  ordinal,
  translation,
  noReply,
}: {
  number: string;
  status: InboxTicket['ticket']['status'];
  noReply: NoReplyControl | undefined;
  message: TicketMessage;
  providers: InboxTicket['mailboxProviders'];
  /** 第几封客户来信（生产厂、承运商的来信没有） */
  ordinal: number | undefined;
  /** 这封来信的中文译文（待办 07）：有译文正文时卡头右侧出「并排 / 原文 / 译文」切换 */
  translation: MessageTranslation | undefined;
}) {
  const zh = usableTranslation(translation);
  /** 坐席切过的显示方式；没切过按原文语言给默认（译文后到时也按它的语言） */
  const [chosen, setChosen] = useState<LetterView | null>(null);
  const view = chosen ?? defaultLetterView(zh?.sourceLanguage ?? null);
  const source = message.source ?? 'customer';
  const name = message.from.name || message.from.address;
  const markable = noReply !== undefined && canMarkNoReply(status, message);
  const marking = noReply?.marking.has(message.id) ?? false;
  const avatar =
    source === 'customer' ? (
      <MessageAvatar tone="customer">{initialsOf(name)}</MessageAvatar>
    ) : (
      <MessageAvatar tone="violet">
        {source === 'producer' ? (
          <Factory className="size-3.5" strokeWidth={2} />
        ) : (
          <Truck className="size-3.5" strokeWidth={2} />
        )}
      </MessageAvatar>
    );
  return (
    <MessageCard
      testId="inbox-letter"
      messageId={message.id}
      avatar={avatar}
      name={<span className="text-13 font-semibold text-foreground">{name}</span>}
      meta={letterMeta(message, providers, ordinal)}
      extra={
        <>
          {source !== 'customer' && (
            <>
              <TicketSourceLabel source={source} />
              <Badge tone="muted">{LETTER.notCounted(messageSourceLabels[source])}</Badge>
            </>
          )}
          {message.noReply ? (
            <Badge tone="muted" className="ml-auto">
              <Check aria-hidden className="size-3" strokeWidth={2} />
              {LETTER.marked(message.noReply.by, dayClockOf(message.noReply.at))}
            </Badge>
          ) : (
            markable && (
              <Button
                variant="outline"
                size="sm"
                className="ml-auto"
                loading={marking}
                onClick={() => noReply?.onMark(message)}
              >
                {!marking && <Check />}
                {LETTER.mark}
              </Button>
            )
          )}
          {zh && (
            <div className={cn(!message.noReply && !markable && 'ml-auto')}>
              <LetterViewToggle value={view} onChange={setChosen} />
            </div>
          )}
        </>
      }
      bubble={
        <div className={cn(bubbleClass, 'border-border bg-card py-2.25 text-foreground shadow-xs')}>
          {zh ? (
            <TranslatedBody original={message.body} translation={zh} view={view} />
          ) : (
            message.body
          )}
          <AttachmentStrip number={number} message={message} />
        </div>
      }
    />
  );
}

function Reply({ message, viaAmazon }: { message: TicketMessage; viaAmazon: boolean }) {
  const at = dayClockOf(message.arrivedAt);
  if (message.autoReply) {
    return (
      <MessageCard
        testId="inbox-auto-reply"
        avatar={
          <MessageAvatar tone="grey">
            <Send className="size-3.25 text-subtle-foreground" strokeWidth={2} />
          </MessageAvatar>
        }
        name={
          <span className="text-13 font-semibold text-muted-foreground">{OUTBOUND.sender}</span>
        }
        meta={`${message.from.address} · ${at}`}
        extra={<Badge tone="muted">{OUTBOUND.autoReply}</Badge>}
        bubble={
          <div
            className={cn(
              bubbleClass,
              'border-dashed border-input bg-muted pt-1.75 pb-2.25 text-muted-foreground',
            )}
          >
            {message.autoReplyHeader && <MailHeader>{message.autoReplyHeader}</MailHeader>}
            {message.body}
          </div>
        }
      />
    );
  }
  return <OurReplyCard message={message} at={at} viaAmazon={viaAmazon} testId="inbox-reply" />;
}

/** 历史折叠条（原型 TicketEscalated）：时钟图标 · 「本工单 09-02 首次来信」· 右侧「展开历史」 */
function HistoryStrip({
  summary,
  expanded,
  onToggle,
}: {
  summary: string;
  expanded: boolean;
  onToggle?: () => void;
}) {
  const Chevron = expanded ? ChevronUp : ChevronDown;
  return (
    <div className="flex items-center gap-2 px-0.5" data-testid="inbox-history">
      <History
        aria-hidden
        className="size-3.75 shrink-0 text-muted-foreground"
        strokeWidth={1.75}
      />
      <span className="min-w-0 flex-1 text-12 text-ink-2">{summary}</span>
      <button
        type="button"
        aria-expanded={expanded}
        onClick={onToggle}
        className="inline-flex items-center gap-1 rounded-sm text-12 font-medium whitespace-nowrap text-primary underline-offset-3 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        {expanded ? HISTORY.collapse : HISTORY.expand}
        <Chevron aria-hidden className="size-3.5" strokeWidth={1.75} />
      </button>
    </div>
  );
}

function ThreadMessage({
  message,
  detail,
  ordinals,
  noReply,
}: {
  message: TicketMessage;
  detail: InboxTicket;
  ordinals: ThreadParts['ordinals'];
  noReply: NoReplyControl | undefined;
}) {
  return message.direction === 'inbound' ? (
    <Letter
      number={detail.ticket.number}
      status={detail.ticket.status}
      noReply={noReply}
      message={message}
      providers={detail.mailboxProviders}
      ordinal={ordinals.get(message.id)}
      translation={detail.translations.find((t) => t.messageId === message.id)}
    />
  ) : (
    <Reply message={message} viaAmazon={detail.ticket.channel === 'amazon'} />
  );
}

/**
 * 会话（受控）：AI 暂不可用横幅（I4 ①，待办 18）→ 转人工原因横幅（I29 ①，转人工时，待办 15）→ 参考草稿（展开时，I29 ②，slot）→ ✦ 对话摘要（slot）→ 历史折叠条 → 折起来的往来（展开时）→ 最新一封客户来信与其后的往来 → 草稿（slot）。
 * 组件测试直接渲染折叠与展开两种样子；展开状态与滚动锚点在 InboxTicketPanel
 */
export function ThreadView({
  detail,
  parts,
  expanded,
  onToggle,
  slots = {},
  noReply,
  aiUnavailable = false,
  scrollRef,
  recentRef,
}: {
  detail: InboxTicket;
  parts: ThreadParts;
  expanded: boolean;
  onToggle?: () => void;
  slots?: TicketSlots;
  /** AI 暂不可用（AC-AI-15）：会话最前出黄色横幅 */
  aiUnavailable?: boolean;
  /** 「标记无需回复」（待办 14）：不给时来信卡不出按钮 */
  noReply?: NoReplyControl;
  scrollRef?: Ref<HTMLDivElement>;
  recentRef?: Ref<HTMLDivElement>;
}) {
  return (
    <div
      ref={scrollRef}
      className="flex min-h-0 flex-1 flex-col gap-1.75 overflow-y-auto bg-muted px-5 py-1.5"
      data-testid="inbox-thread"
    >
      {aiUnavailable && <AiUnavailableBanner handoff={detail.handoff} />}
      <HandoffBanner
        handoff={detail.handoff}
        repeatContactCount={detail.head.repeatContactCount}
        action={slots.handoffAction}
        aiUnavailable={aiUnavailable}
      />
      {slots.referenceDraft}
      {slots.summary}
      {parts.summary && (
        <HistoryStrip summary={parts.summary} expanded={expanded} onToggle={onToggle} />
      )}
      {expanded &&
        parts.history.map((message) => (
          <ThreadMessage
            key={message.id}
            message={message}
            detail={detail}
            ordinals={parts.ordinals}
            noReply={noReply}
          />
        ))}
      <div ref={recentRef} className="flex flex-col gap-1.75">
        {parts.recent.map((message) => (
          <ThreadMessage
            key={message.id}
            message={message}
            detail={detail}
            ordinals={parts.ordinals}
            noReply={noReply}
          />
        ))}
      </div>
      {slots.draft}
    </div>
  );
}

export function InboxTicketPanel({
  detail,
  now,
  slots = {},
  noReply,
  canSupervise = false,
  aiUnavailable = false,
}: {
  detail: InboxTicket;
  now: Date;
  slots?: TicketSlots;
  noReply?: NoReplyControl;
  /** AI 暂不可用（AC-AI-15，队列接口给）：会话最前出黄色横幅 */
  aiUnavailable?: boolean;
  /** 客服主管（改派、强制接手能力）：能去掉系统标签 */
  canSupervise?: boolean;
}) {
  const parts = useMemo(() => threadParts(detail.messages), [detail.messages]);
  const [expanded, setExpanded] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const recentRef = useRef<HTMLDivElement>(null);
  /** 展开或收起前，最新一封客户来信在视口里的位置 */
  const anchorTop = useRef<number | null>(null);
  const toggle = () => {
    anchorTop.current = recentRef.current?.getBoundingClientRect().top ?? null;
    setExpanded((open) => !open);
  };
  // 就地展开（协调者 2026-12-05）：以最新一封客户来信为锚，展开或收起后补回它在视口里的位置，历史长到放不下时往上滚着看。
  // 它下面的内容不够滚时（滚到底了）停在视野底部，仍在视野里。按展开后的实际位置补差，浏览器自己做过滚动锚定时差为 0
  useLayoutEffect(() => {
    const before = anchorTop.current;
    anchorTop.current = null;
    const scroller = scrollRef.current;
    const recent = recentRef.current;
    if (before === null || !scroller || !recent) return;
    scroller.scrollTop += recent.getBoundingClientRect().top - before;
  }, [expanded]);
  return (
    <>
      <TicketHead detail={detail} now={now} slots={slots} canSupervise={canSupervise} />
      <ThreadView
        detail={detail}
        parts={parts}
        expanded={expanded}
        onToggle={toggle}
        slots={slots}
        noReply={noReply}
        aiUnavailable={aiUnavailable}
        scrollRef={scrollRef}
        recentRef={recentRef}
      />
      {slots.composer}
    </>
  );
}
