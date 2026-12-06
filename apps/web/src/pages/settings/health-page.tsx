import {
  callRecordFiltersOf,
  callRecordsSearch,
  modelUseLabels,
  type CallRecordsSearch,
  type ModelBreakerCard,
  type ModelBreakerRow,
} from '@forcome/contracts';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ChevronRight, Clock, RefreshCw } from 'lucide-react';
import type { ReactNode } from 'react';
import { LoadError } from '@/components/load-error';
import { SectionLabel } from '@/components/section-label';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { formatClock } from '@/lib/channel';
import { modelBreakersQuery } from '@/lib/models';
import { pages } from '@/lib/pages';
import { cn } from '@/lib/utils';
import {
  MODEL_CARD,
  PAGE_DESCRIPTION,
  PAGE_TITLE,
  PENDING_CARDS,
  PENDING_TEXT,
  REFRESH,
} from './p26-copy';
import { SettingsHeader, SettingsLayout } from './settings-layout';

/*
 * P26 设置 · 系统状态（PRD P26；原型画板 SettingsHealth，合并期待办 07 搭骨架）：页头、2 × 2 四块卡与页底一行照原型排；
 * 本张做完整的是模型熔断卡（11 个用途 × 主模型的当前状态、近 24 小时切换次数、排队等 AI 的来信），卡头「去模型设置」到 P25。
 * 数据源同步、后台任务队列、外部调用三块卡与页底一行只有卡头标题和一行「本卡由待办 60 实现」，页头「最近自检」也随自检由第 60 张接上；
 * K26 外部调用记录抽屉同样归第 60 张：地址栏的 calls=1 与筛选参数（contracts 的 callRecordsSearch）在这里先收下、不丢。
 * 某块取不到时该卡显示加载失败与重试，其余照常（PRD P26「状态」）。
 */

/** P26 地址栏：打开 K26 的参数（calls=1 与 callRecordQuerySchema 同名的筛选）；写错的丢掉，没有 calls=1 时为空 */
export function healthSearchOf(raw: Record<string, unknown>): Partial<CallRecordsSearch> {
  const filters = callRecordFiltersOf(raw);
  return filters ? callRecordsSearch(filters) : {};
}

/** 卡头（原型 block()）：小标题 + 灰色注，右侧操作；下面是卡的内容 */
function Block({
  title,
  sub,
  extra,
  children,
}: {
  title: string;
  sub?: string;
  extra?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <SectionLabel>{title}</SectionLabel>
          {sub && <span className="text-12 whitespace-nowrap text-muted-foreground">{sub}</span>}
        </div>
        {extra}
      </div>
      {children}
    </section>
  );
}

function PendingBlock({ title }: { title: string }) {
  return (
    <Block title={title}>
      <p>{PENDING_TEXT}</p>
    </Block>
  );
}

function BreakerState({ row }: { row: ModelBreakerRow }) {
  if (row.state === 'closed' || !row.openedAt) {
    return (
      <Badge tone="success" dot>
        {MODEL_CARD.normal}
      </Badge>
    );
  }
  const to =
    row.fallbackUsable && row.fallbackModel
      ? MODEL_CARD.toFallback(row.fallbackModel)
      : row.fallbackModel === null
        ? MODEL_CARD.noFallback
        : MODEL_CARD.fallbackUnusable;
  const line = row.probeAt ? MODEL_CARD.probe(to, formatClock(row.probeAt)) : to;
  return (
    <div className="flex min-w-0 flex-col items-start gap-0.5">
      <Badge tone="danger" dot>
        {MODEL_CARD.open(formatClock(row.openedAt))}
      </Badge>
      {/* 原型这一行不换行、越过本栏写进「近 24h 切换」栏的空白（该栏数字靠右）：最多越过 5rem，再长截断、悬停看全文 */}
      <span title={line} className="max-w-[calc(100%+5rem)] truncate text-11 text-muted-foreground">
        {line}
      </span>
    </div>
  );
}

function ModelBreakerTable({ card }: { card: ModelBreakerCard | undefined }) {
  const columns = MODEL_CARD.columns;
  return (
    <Table>
      <colgroup>
        <col className="w-43" />
        <col className="w-38" />
        <col />
        <col className="w-25.5" />
      </colgroup>
      <TableHeader>
        <TableRow>
          <TableHead>{columns.use}</TableHead>
          <TableHead>{columns.primary}</TableHead>
          <TableHead>{columns.current}</TableHead>
          <TableHead className="text-right">{columns.switches}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody className="tabular-nums">
        {card === undefined
          ? Array.from({ length: 11 }, (_, i) => (
              <TableRow key={i} aria-busy>
                {Array.from({ length: 4 }, (_, j) => (
                  <TableCell key={j} className="py-2">
                    <Skeleton className="h-3.5 rounded-sm" />
                  </TableCell>
                ))}
              </TableRow>
            ))
          : card.rows.map((row) => {
              const open = row.state !== 'closed';
              return (
                <TableRow key={row.use} data-testid="breaker-row" data-use={row.use}>
                  <TableCell
                    className={cn('py-2', open && 'shadow-[inset_3px_0_0_var(--warning)]')}
                  >
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="text-13 font-semibold whitespace-nowrap text-foreground">
                        {modelUseLabels[row.use]}
                      </span>
                      <span className="truncate text-12 text-subtle-foreground">{row.use}</span>
                    </div>
                  </TableCell>
                  <TableCell className="py-2">
                    <span title={row.primaryModel} className="block truncate text-13 text-ink-2">
                      {row.primaryModel}
                    </span>
                  </TableCell>
                  <TableCell className="py-2">
                    <BreakerState row={row} />
                  </TableCell>
                  <TableCell
                    className={cn(
                      'py-2 text-right text-13',
                      row.switches24h > 0
                        ? 'font-semibold text-foreground'
                        : 'text-subtle-foreground',
                    )}
                  >
                    {row.switches24h}
                  </TableCell>
                </TableRow>
              );
            })}
      </TableBody>
      {card?.backlog && (
        <tfoot>
          <tr>
            <td colSpan={4} className="bg-muted px-4 py-2.25">
              <Tooltip>
                <TooltipTrigger asChild>
                  <span
                    tabIndex={0}
                    className="flex w-fit items-center gap-1.5 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <Clock aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="text-12 font-semibold text-ink-2">
                      {MODEL_CARD.backlog(card.backlog.count, formatClock(card.backlog.earliest))}
                    </span>
                  </span>
                </TooltipTrigger>
                <TooltipContent>{MODEL_CARD.backlogTip}</TooltipContent>
              </Tooltip>
            </td>
          </tr>
        </tfoot>
      )}
    </Table>
  );
}

export function HealthPage() {
  const breakers = useQuery(modelBreakersQuery);
  return (
    <SettingsLayout>
      <SettingsHeader
        title={PAGE_TITLE}
        description={PAGE_DESCRIPTION}
        actions={
          <Button
            variant="outline"
            loading={breakers.isFetching}
            onClick={() => void breakers.refetch()}
          >
            <RefreshCw />
            {REFRESH}
          </Button>
        }
      />
      <div className="grid grid-cols-2 items-start gap-x-4 gap-y-5">
        <PendingBlock title={PENDING_CARDS.sources} />
        <PendingBlock title={PENDING_CARDS.queues} />
        <PendingBlock title={PENDING_CARDS.calls} />
        <Block
          title={MODEL_CARD.title}
          sub={MODEL_CARD.sub}
          extra={
            <Button variant="text-link" size="text" className="gap-1" asChild>
              <Link to={pages.settingsModels.path}>
                {MODEL_CARD.toSettings}
                <ChevronRight className="size-3.5" />
              </Link>
            </Button>
          }
        >
          {breakers.isError ? (
            <LoadError onRetry={() => void breakers.refetch()} />
          ) : (
            <ModelBreakerTable card={breakers.data} />
          )}
        </Block>
      </div>
      <div className="mt-auto rounded-md border bg-card px-3.5 py-2.25">
        <p>{PENDING_TEXT}</p>
      </div>
    </SettingsLayout>
  );
}
