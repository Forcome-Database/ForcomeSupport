import {
  isIntentBoundModelUse,
  modelKindOf,
  modelUseLabels,
  uiThinkingOffModelUses,
  type ModelDrift,
  type ModelUse,
  type ModelUseRow,
} from '@forcome/contracts';
import { CircleCheck, CircleX } from 'lucide-react';
import type { ReactNode } from 'react';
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
import { formatClock, formatClockOrDay, formatMonthDay } from '@/lib/channel';
import { cn } from '@/lib/utils';
import { displayRow, type ModelEdits } from './model-edits';
import { A11Y, TABLE, thinkingWords } from './p25-copy';
import { EDITED } from './p20-copy';

/*
 * P25 用途表（原型 p25_table()）：11 行，列为 用途 · 主模型 · 备用模型 · 思考 · 时限 · 提示词 · 状态 · 近 24h 调用 · 失败率 · 成本 · 编辑。
 * 主模型熔断的行黄底、行首警示色条，主模型名转次要色并接红色「熔断」，已切到备用时备用模型加粗、失败率警示色加粗。
 * 实际型号与配置名不一致时模型名下标黄色「实际 xxx」，triage、draft、check 的备用名下写硬规则层的结果，两者悬停写说明（原型用 title）。
 * K28「确定」后改过的行显示改后的值：照 P20 的写法，行首警示色条，用途名下标「已修改」（原型没画这一态；列窄，不逐格标）。
 * 列宽照原型的 grid-template-columns：单元格左右各 6、首尾列外侧 16，所以列宽 = 原型列宽 + 12（首尾列 + 22）。
 */

const SKELETON_ROWS = 11;

function Hint({ tip, children }: { tip: string; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          tabIndex={0}
          className="flex max-w-full min-w-0 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {children}
        </span>
      </TooltipTrigger>
      <TooltipContent>{tip}</TooltipContent>
    </Tooltip>
  );
}

/** 「实际 xxx」（原型 drift_line()）：主模型变了的意图相关用途暂停自动发送，备用变了重跑硬规则层，其余只记录并通知 */
function DriftLine({
  use,
  which,
  drift,
  now,
}: {
  use: ModelUse;
  which: 'primary' | 'fallback';
  drift: ModelDrift | null;
  now: string;
}) {
  if (!drift) return null;
  const effect = !isIntentBoundModelUse(use)
    ? TABLE.driftEffect.other
    : which === 'primary'
      ? TABLE.driftEffect.primaryIntent
      : TABLE.driftEffect.fallbackIntent;
  return (
    <Hint tip={TABLE.driftTip(formatClockOrDay(drift.firstSeenAt, now), drift.actualModel, effect)}>
      <Badge tone="warning" className="max-w-full min-w-0">
        <span className="truncate">{TABLE.actual(drift.actualModel)}</span>
      </Badge>
    </Hint>
  );
}

/** 备用的硬规则层（原型 backup_check_line()，只有 triage、draft、check 配了备用时） */
function HardRuleLine({ result }: { result: ModelUseRow['fallbackHardRule'] }) {
  if (!result) return null;
  return (
    <Hint tip={TABLE.hardRuleTip}>
      {result.result === 'passed' && result.at ? (
        <span className="flex min-w-0 items-center gap-1">
          <CircleCheck aria-hidden className="size-3 shrink-0 text-success" />
          <span className="truncate text-11 text-muted-foreground">
            {TABLE.hardRulePassed(formatMonthDay(result.at))}
          </span>
        </span>
      ) : (
        <span className="flex min-w-0 items-center gap-1">
          <CircleX aria-hidden className="size-3 shrink-0 text-destructive" />
          <span className="truncate text-11 font-semibold text-destructive-text">
            {TABLE.hardRuleFailed}
          </span>
        </span>
      )}
    </Hint>
  );
}

function ModelName({ name, className }: { name: string; className?: string }) {
  return (
    <span title={name} className={cn('min-w-0 truncate text-13', className)}>
      {name}
    </span>
  );
}

function StatusBadge({ status }: { status: ModelUseRow['status'] }) {
  if (status.kind === 'normal') {
    return (
      <Badge tone="success" dot>
        {TABLE.status.normal}
      </Badge>
    );
  }
  const at = formatClock(status.since);
  return (
    <Badge tone="warning" dot>
      {status.kind === 'fallback' ? TABLE.status.fallback(at) : TABLE.status.open(at)}
    </Badge>
  );
}

function ModelUseTableRow({
  row,
  edited,
  now,
  onEdit,
}: {
  row: ModelUseRow;
  edited: boolean;
  now: string;
  onEdit: () => void;
}) {
  const broken = row.status.kind !== 'normal';
  const onFallback = row.status.kind === 'fallback';
  const chat = modelKindOf(row.use) === 'chat';
  const value = 'text-13 text-ink-2';
  return (
    <TableRow
      data-testid="model-row"
      data-use={row.use}
      data-edited={edited || undefined}
      className={cn(broken && 'bg-warning-soft')}
    >
      <TableCell
        className={cn('py-1.75', (broken || edited) && 'shadow-[inset_3px_0_0_var(--warning)]')}
      >
        <div className="flex min-w-0 flex-col items-start gap-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="text-13 font-semibold whitespace-nowrap text-foreground">
              {modelUseLabels[row.use]}
            </span>
            <span className="truncate text-12 text-subtle-foreground">{row.use}</span>
          </div>
          {edited && (
            <Badge tone="warning" dot>
              {EDITED}
            </Badge>
          )}
        </div>
      </TableCell>
      <TableCell className="py-1.75">
        <div className="flex min-w-0 flex-col items-start gap-0.75">
          {broken ? (
            <div className="flex max-w-full min-w-0 items-center gap-1.5">
              <ModelName name={row.primaryModel} className="text-muted-foreground" />
              <Badge tone="danger">{TABLE.breaker}</Badge>
            </div>
          ) : (
            <ModelName name={row.primaryModel} className="max-w-full text-foreground" />
          )}
          <DriftLine use={row.use} which="primary" drift={row.drift.primary} now={now} />
        </div>
      </TableCell>
      <TableCell className="py-1.75">
        <div className="flex min-w-0 flex-col items-start gap-0.75">
          {row.fallbackModel === null ? (
            <span className="text-13 text-subtle-foreground">
              {chat ? TABLE.noFallback : TABLE.none}
            </span>
          ) : (
            <ModelName
              name={row.fallbackModel}
              className={cn(
                'max-w-full',
                onFallback ? 'font-semibold text-foreground' : 'text-ink-2',
              )}
            />
          )}
          <DriftLine use={row.use} which="fallback" drift={row.drift.fallback} now={now} />
          <HardRuleLine result={row.fallbackHardRule} />
        </div>
      </TableCell>
      <TableCell className="py-1.75">
        <div className="flex flex-col">
          <span className={cn(value, 'whitespace-nowrap')}>{thinkingWords(row.thinking)}</span>
          {(uiThinkingOffModelUses as readonly ModelUse[]).includes(row.use) && (
            <span className="text-11 whitespace-nowrap text-subtle-foreground">
              {TABLE.uiFixedOff}
            </span>
          )}
        </div>
      </TableCell>
      <TableCell className={cn('py-1.75 text-right whitespace-nowrap', value)}>
        {TABLE.seconds(row.timeoutSeconds)}
      </TableCell>
      <TableCell className={cn('py-1.75 whitespace-nowrap', value)}>
        {row.promptVersion ?? TABLE.none}
      </TableCell>
      <TableCell className="py-1.75">
        <div className="flex">
          <StatusBadge status={row.status} />
        </div>
      </TableCell>
      <TableCell className={cn('py-1.75 text-right whitespace-nowrap', value)}>
        {row.last24h.calls.toLocaleString('en-US')}
      </TableCell>
      <TableCell
        className={cn(
          'py-1.75 text-right text-13 whitespace-nowrap',
          broken ? 'font-semibold text-warning-text' : 'text-ink-2',
        )}
      >
        {TABLE.percent(row.last24h.failureRate)}
      </TableCell>
      <TableCell className={cn('py-1.75 text-right whitespace-nowrap', value)}>
        {TABLE.cost(row.last24h.costUsd)}
      </TableCell>
      <TableCell className="py-1.75 text-right">
        <Button variant="text-link" size="text" aria-label={A11Y.edit(row.use)} onClick={onEdit}>
          {TABLE.edit}
        </Button>
      </TableCell>
    </TableRow>
  );
}

export function ModelsTable({
  rows,
  edits,
  now,
  onEdit,
}: {
  /** 加载中为 null（骨架行） */
  rows: readonly ModelUseRow[] | null;
  /** 待保存的修改（表格显示改后的值） */
  edits: ModelEdits;
  /** 服务端此刻（实际型号的首次看到时刻同一天只写时分） */
  now: string;
  onEdit: (row: ModelUseRow) => void;
}) {
  const columns = TABLE.columns;
  return (
    <Table>
      <colgroup>
        <col className="w-39.5" />
        <col />
        <col />
        <col className="w-24" />
        <col className="w-14" />
        <col className="w-14" />
        <col className="w-33" />
        <col className="w-21" />
        <col className="w-16" />
        <col className="w-16" />
        <col className="w-12.5" />
      </colgroup>
      <TableHeader>
        <TableRow>
          <TableHead>{columns.use}</TableHead>
          <TableHead>{columns.primary}</TableHead>
          <TableHead>{columns.fallback}</TableHead>
          <TableHead>{columns.thinking}</TableHead>
          <TableHead className="text-right">{columns.timeout}</TableHead>
          <TableHead>{columns.prompt}</TableHead>
          <TableHead>{columns.status}</TableHead>
          <TableHead className="text-right">{columns.calls}</TableHead>
          <TableHead className="text-right">{columns.failureRate}</TableHead>
          <TableHead className="text-right">{columns.cost}</TableHead>
          <TableHead>
            <span className="sr-only">{TABLE.edit}</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody className="tabular-nums">
        {rows === null
          ? Array.from({ length: SKELETON_ROWS }, (_, i) => (
              <TableRow key={i} aria-busy>
                {Array.from({ length: 11 }, (_, j) => (
                  <TableCell key={j} className="py-2.5">
                    <Skeleton className="h-3.5 rounded-sm" />
                  </TableCell>
                ))}
              </TableRow>
            ))
          : rows.map((row) => (
              <ModelUseTableRow
                key={row.use}
                row={displayRow(row, edits)}
                edited={edits.has(row.use)}
                now={now}
                onEdit={() => onEdit(row)}
              />
            ))}
      </TableBody>
    </Table>
  );
}
