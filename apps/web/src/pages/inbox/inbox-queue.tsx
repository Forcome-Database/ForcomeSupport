import {
  inboxSegmentLabels,
  inboxSegments,
  intentLabels,
  slaTargetOf,
  type InboxQueue,
  type InboxQueueItem,
  type InboxSegment,
} from '@forcome/contracts';
import { CircleCheck, Inbox, ListFilter, LoaderCircle, TriangleAlert } from 'lucide-react';
import { EmptyState } from '@/components/empty-state';
import { LoadError } from '@/components/load-error';
import {
  ExecutionFailedBadge,
  SlaBadge,
  TicketChannelBadge,
  TicketStatusBadge,
} from '@/components/ticket-badges';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import { clockOf } from '@/pages/tickets/p05-words';
import { ROW } from './analysis-copy';
import { clearedExits, queueFooter } from './inbox-words';
import { A11Y, CLEARED, QUEUE, SEGMENT_EMPTY } from './p01-copy';

/*
 * 收件箱左栏 · 工单队列（宽 308；原型 Main 左栏、I1、I2、I9；PRD P01「左栏 · 工单队列」，待办 06）：
 * 标题「待处理」与「只看我的」开关；六个分段（计数随「只看我的」）；分段下方「N 张 · 按 SLA 剩余升序」；行（渠道 · 客户 · SLA 胶囊 /
 * 主题 / 状态 + 内部目标；转人工左侧红条；选中行浅靛蓝底 + 描边）；底部「…已全部列出」。需处理为空时 I2 空状态与出口。
 * 第三行：意图（最近一封客户来信的）· 状态 ·「AI 未处理」（黄色带警示图标）· 红字「负面」（待办 18，原型 Main、I4 ①）；分诊中、在排队等
 * 模型重试的，状态的位置写转圈与「分诊中 · 16:25 重试」。
 */

export interface QueueProps {
  readonly segment: InboxSegment;
  readonly mine: boolean;
  /** 队列；还没取到为空。换了条件、新的还没返回时是上一次的（stale） */
  readonly queue: InboxQueue | undefined;
  /** queue 是上一次条件的：分段计数照旧显示，列表按加载中处理 */
  readonly stale: boolean;
  /** 取数超过 300ms（I1 骨架） */
  readonly slow: boolean;
  /** 取数失败或超过 10 秒（I1 转加载失败） */
  readonly failed: boolean;
  readonly now: Date;
  readonly selected: string | undefined;
  readonly onRetry: () => void;
  readonly onSegment: (segment: InboxSegment) => void;
  readonly onMine: (mine: boolean) => void;
  readonly onSelect: (number: string) => void;
}

function Segments({
  segment,
  queue,
  failed,
  onSegment,
}: Pick<QueueProps, 'segment' | 'queue' | 'failed' | 'onSegment'>) {
  // 加载中用骨架占位；失败且没有上一次的计数时不占位（失败只给原因 + 重试，设计规范第 9 节）
  if (!queue) return failed ? null : <Skeleton className="h-10.5 w-full rounded-md" />;
  return (
    <div
      role="group"
      aria-label={A11Y.segments}
      className="grid grid-cols-6 gap-px rounded-md bg-secondary p-0.75"
    >
      {inboxSegments.map((key) => {
        const active = key === segment;
        const count = queue.counts[key];
        return (
          <button
            key={key}
            type="button"
            aria-pressed={active}
            data-testid={`inbox-segment-${key}`}
            onClick={() => onSegment(key)}
            className={cn(
              'flex min-w-0 flex-col items-center rounded-md border py-0.75 outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
              active ? 'border-border bg-card shadow-xs' : 'border-transparent',
            )}
          >
            <span
              className={cn(
                'text-13 leading-4.5 font-semibold tabular-nums',
                active
                  ? 'text-primary-text'
                  : key === 'handoff' && count > 0
                    ? 'text-destructive-text'
                    : 'text-foreground',
              )}
            >
              {count}
            </span>
            <span
              className={cn(
                'text-11 leading-3.75 whitespace-nowrap',
                active ? 'font-semibold text-primary-text' : 'font-medium text-muted-foreground',
              )}
            >
              {inboxSegmentLabels[key]}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function QueueRow({
  item,
  now,
  selected,
  onSelect,
}: {
  item: InboxQueueItem;
  now: Date;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={selected ? 'true' : undefined}
      data-testid="inbox-row"
      data-number={item.number}
      className={cn(
        'relative flex w-full shrink-0 flex-col gap-queue rounded-lg border py-queue-row pr-2.75 pl-3 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
        selected
          ? 'border-primary-line bg-primary-soft'
          : 'border-transparent bg-card hover:bg-accent',
      )}
    >
      {/* 左侧色条只表示风险：转人工红条（选中行不用色条，用浅靛蓝底 + 描边） */}
      {item.status === 'handoff' && (
        <span
          aria-hidden
          className="absolute top-2.5 bottom-2.5 left-0 w-0.75 rounded-r-full bg-destructive"
        />
      )}
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-1.75">
          <TicketChannelBadge channel={item.channel} site={item.site} />
          <span
            className="truncate text-body font-semibold text-foreground"
            title={item.customer.name}
          >
            {item.customer.name}
          </span>
        </div>
        {item.sla ? (
          <SlaBadge dueAt={item.sla.dueAt} now={now} target={item.sla.target} withTarget={false} />
        ) : (
          // 等外部的行没有 SLA 计时时写「已回复」（I24 ①，待办 14）
          item.status === 'awaiting_external' && (
            <span className="text-11 whitespace-nowrap text-subtle-foreground">
              {QUEUE.replied}
            </span>
          )
        )}
      </div>
      <div className="truncate text-body text-ink-2" title={item.subject}>
        {item.subject}
      </div>
      <div className="flex items-center justify-between gap-3">
        {/* 第三行左侧：意图 · 状态 ·「AI 未处理」· 负面（待办 18；原型 Main、I4 ①）；在排队等模型重试的写「分诊中 · 16:25 重试」 */}
        <div className="flex min-w-0 items-center gap-1.5" data-testid="inbox-row-meta">
          {item.intent && (
            <span className="truncate text-12 whitespace-nowrap text-muted-foreground">
              {intentLabels[item.intent]}
            </span>
          )}
          {item.status === 'triage' && item.aiRetryAt ? (
            <span className="flex shrink-0 items-center gap-1" data-testid="inbox-row-retry">
              <LoaderCircle
                aria-hidden
                className="size-3 animate-spin text-primary"
                strokeWidth={2.2}
              />
              <span className="text-11 whitespace-nowrap text-muted-foreground">
                {ROW.retrying(clockOf(item.aiRetryAt))}
              </span>
            </span>
          ) : (
            <span className="flex min-w-0 shrink-0 items-center gap-1">
              <TicketStatusBadge status={item.status} quietHandoff waitingOn={item.waitingOn} />
              {item.aiUnprocessed && (
                <Badge tone="warning" data-testid="inbox-row-ai-unprocessed">
                  <TriangleAlert aria-hidden className="size-3" strokeWidth={2} />
                  {ROW.aiUnprocessed}
                </Badge>
              )}
              {item.executionFailed && <ExecutionFailedBadge />}
            </span>
          )}
          {item.sentiment === 'negative' && (
            <span className="shrink-0 text-11 whitespace-nowrap text-destructive-text">
              {ROW.negative}
            </span>
          )}
        </div>
        {slaTargetOf(item.channel) === 'internal' && (
          <span className="text-11 whitespace-nowrap text-subtle-foreground">
            {QUEUE.internalTarget}
          </span>
        )}
      </div>
    </button>
  );
}

/** I1：队列的骨架（原型 I1 左栏：两行一组，宽度交替） */
function RowsSkeleton() {
  const widths = [
    ['70%', '45%'],
    ['58%', '65%'],
    ['46%', '45%'],
  ] as const;
  return (
    <div aria-busy className="flex flex-col">
      {Array.from({ length: 8 }, (_, i) => {
        const [first, second] = widths[i % widths.length]!;
        return (
          <div key={i} className="flex flex-col gap-1.75 border-b border-border-soft px-4 py-3">
            <Skeleton className="h-2.5" style={{ width: first }} />
            <Skeleton className="h-2" style={{ width: second }} />
          </div>
        );
      })}
    </div>
  );
}

/** I2：需处理为空——空状态与跳到其他分段的出口（计数为 0 的不出） */
function Cleared({ queue, onSegment }: { queue: InboxQueue; onSegment: QueueProps['onSegment'] }) {
  const exits = clearedExits(queue.counts);
  return (
    <div className="pt-15" data-testid="inbox-cleared">
      <EmptyState
        compact
        icon={CircleCheck}
        title={CLEARED.title}
        description={CLEARED.description}
        action={
          exits.length > 0 && (
            <div className="flex items-center gap-1.5">
              {exits.map((exit, i) => (
                <Button
                  key={exit.segment}
                  size="sm"
                  variant={i === 0 ? 'outline' : 'ghost'}
                  onClick={() => onSegment(exit.segment)}
                >
                  {exit.label}
                </Button>
              ))}
            </div>
          )
        }
      />
    </div>
  );
}

function QueueList(props: QueueProps) {
  const { segment, queue, stale, slow, failed, now, selected, onRetry, onSegment, onSelect } =
    props;
  if (failed) {
    return (
      <div className="pt-10">
        <LoadError onRetry={onRetry} />
      </div>
    );
  }
  if (!queue || stale) return slow ? <RowsSkeleton /> : null;
  if (queue.items.length === 0) {
    if (segment === 'needs_action') return <Cleared queue={queue} onSegment={onSegment} />;
    return (
      <div className="pt-15">
        <EmptyState compact icon={Inbox} title={SEGMENT_EMPTY(inboxSegmentLabels[segment])} />
      </div>
    );
  }
  const footer = queueFooter(segment, queue.counts);
  return (
    <>
      <div className="flex items-center gap-1 px-1.5 pt-0.5 pb-1">
        <ListFilter aria-hidden className="size-3.25 text-subtle-foreground" strokeWidth={1.75} />
        <span className="text-11 whitespace-nowrap text-subtle-foreground">
          {QUEUE.summary(queue.items.length)}
        </span>
      </div>
      {queue.items.map((item) => (
        <QueueRow
          key={item.id}
          item={item}
          now={now}
          selected={item.number === selected}
          onSelect={() => onSelect(item.number)}
        />
      ))}
      <div
        className="shrink-0 px-2 pt-3 text-center text-11 leading-[1.6] text-subtle-foreground"
        data-testid="inbox-footer"
      >
        {footer.listed}
        {footer.elsewhere && (
          <>
            <br />
            {footer.elsewhere}
          </>
        )}
      </div>
    </>
  );
}

export function InboxQueuePanel(props: QueueProps) {
  const { mine, queue, failed, onMine } = props;
  return (
    <section
      aria-label={A11Y.queue}
      className="flex min-h-0 w-77 shrink-0 flex-col overflow-hidden rounded-xl border bg-card shadow-xs"
      data-testid="inbox-queue"
    >
      <div className="flex shrink-0 flex-col gap-2.5 border-b border-border-soft px-3.5 pt-3.25 pb-2.75">
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-14 leading-normal font-semibold text-foreground">{QUEUE.title}</h1>
          {queue ? (
            <label className="inline-flex shrink-0 cursor-pointer items-center gap-2">
              <Switch checked={mine} onCheckedChange={onMine} data-testid="inbox-mine" />
              <span className="text-13 whitespace-nowrap text-foreground">{QUEUE.mine}</span>
            </label>
          ) : (
            !failed && <Skeleton className="h-5 w-21 rounded-full" />
          )}
        </div>
        <Segments {...props} />
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-0.75 overflow-y-auto px-2 pt-1.5 pb-2.5">
        <QueueList {...props} />
      </div>
    </section>
  );
}
