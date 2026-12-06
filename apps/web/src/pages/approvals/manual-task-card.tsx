import {
  manualTaskStatusLabels,
  ticketChannelLabels,
  type ManualTaskItem,
} from '@forcome/contracts';
import { TriangleAlert, UserRoundArrowLeft } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { SectionLabel } from '@/components/section-label';
import { TimeLeftBadge } from '@/components/time-left-badge';
import { Alert } from '@/components/ui/alert';
import { Badge, ChannelBadge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { businessDayClock } from '@/lib/tickets';
import { cn } from '@/lib/utils';
import { MANUAL_CARD } from './p15-copy';

/*
 * 人工操作清单卡（原型 StatesApproval A6 的 manual_head() 与 manual_steps()；「核对后确认」照补充小样 a6_reconcile()）：
 * - 卡头：转交图标 + 动作与金额（14 / 700）+ 状态（待操作、差异待确认都是黄点）；右侧剩余胶囊（着色由服务端按工作小时算好）
 *   + 「4 个工作小时 · 10:45 生成 · 14:45 截止」；
 * - 第二行：来源单号（主色）、客户、渠道与店铺、订单号；
 * - 「操作步骤」逐步勾选（只在本页记，不提交；回填表单、「回填完成」「暂存」与「不需要了」在第 28 张）；
 * - 「核对后确认」另有「结果不明 · 请核对」、警示横幅、动作 / 金额 / 提交时刻 / 对账四格与「核对步骤」（「已生效」「确认未生效，重试」在第 28 张）；
 * - 通知落点选中的这一张（地址带 task，第 59 张）：主色浅描边（同原型 Actions 展开的审批单卡的描边 accent_line）并滚到可见处。
 */

const CHANNEL_TONE = { amazon: 'amazon', shopify: 'shopify' } as const;

export function ManualTaskCard({ item, selected }: { item: ManualTaskItem; selected: boolean }) {
  const reconcile = item.reconcile;
  const ref = useRef<HTMLDivElement>(null);
  // 通知落点选中的这一张：滚到可见处（同 P20 选中的成员行）
  useEffect(() => {
    if (selected) ref.current?.scrollIntoView({ block: 'center' });
  }, [selected]);
  return (
    <Card
      ref={ref}
      aria-current={selected || undefined}
      className={cn('gap-3 px-4.5 py-3.5', selected && 'border-primary-line')}
      data-testid="manual-task-card"
    >
      <div className="flex flex-col gap-2.5">
        <div className="flex items-center justify-between gap-4">
          <div className="flex min-w-0 items-center gap-2">
            <UserRoundArrowLeft
              aria-hidden
              className="size-4 shrink-0 text-ink-2"
              strokeWidth={2}
            />
            <h3 className="truncate text-14 font-bold text-foreground">{item.title}</h3>
            <Badge tone="warning" dot>
              {manualTaskStatusLabels[item.status]}
            </Badge>
            {reconcile && (
              <Badge tone="warning">
                <TriangleAlert aria-hidden className="size-3" strokeWidth={2} />
                {MANUAL_CARD.reconcile.chip}
              </Badge>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <TimeLeftBadge text={item.timing.remaining} tone={item.timing.tone} />
            <span className="text-12 whitespace-nowrap text-muted-foreground">
              {MANUAL_CARD.timing(item.timing)}
            </span>
          </div>
        </div>
        <div className="flex min-w-0 items-center gap-2 text-12">
          {item.sourceNo && (
            <span className="font-semibold whitespace-nowrap text-primary">{item.sourceNo}</span>
          )}
          {item.customer && <span className="truncate text-ink-2">{item.customer}</span>}
          <span className="inline-flex shrink-0 items-center gap-1.5">
            <ChannelBadge channel={CHANNEL_TONE[item.platform]}>
              {[ticketChannelLabels[item.platform], item.site].filter(Boolean).join(' ')}
            </ChannelBadge>
            <span className="whitespace-nowrap text-muted-foreground">{item.storeName}</span>
          </span>
          {item.orderId && (
            <span className="whitespace-nowrap text-muted-foreground">
              {MANUAL_CARD.order(item.orderId)}
            </span>
          )}
        </div>
      </div>
      {reconcile && <ReconcileFacts item={item} reconcile={reconcile} />}
      <div className="flex flex-col gap-2.5">
        <SectionLabel as="div">
          {reconcile ? MANUAL_CARD.reconcile.steps : MANUAL_CARD.steps}
        </SectionLabel>
        <Steps steps={item.steps} />
      </div>
    </Card>
  );
}

/** 「核对后确认」的横幅与四格（原型 a6_reconcile() 的 bn 与 nums） */
function ReconcileFacts({
  item,
  reconcile,
}: {
  item: ManualTaskItem;
  reconcile: NonNullable<ManualTaskItem['reconcile']>;
}) {
  const submitted = businessDayClock(new Date(reconcile.submittedAt));
  const copy = MANUAL_CARD.reconcile;
  return (
    <>
      <Alert tone="warning" title={copy.title(item.action)} description={reconcile.detail} />
      <div className="grid grid-cols-4 gap-3">
        <Fact label={copy.action} value={reconcile.actionLabel} />
        <Fact label={copy.amount} value={reconcile.amount ?? '—'} />
        <Fact label={copy.submittedAt} value={`${submitted.day} ${submitted.clock}`} />
        <Fact
          label={copy.checked}
          value={
            reconcile.checkedAt
              ? copy.checkedValue(businessDayClock(new Date(reconcile.checkedAt)).clock)
              : copy.notChecked
          }
          warning
        />
      </div>
    </>
  );
}

/** 纵向键值（原型 stat()）：11 淡色标签在上，13 / 600 的值在下 */
function Fact({ label, value, warning }: { label: string; value: string; warning?: boolean }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <div className="text-11 text-subtle-foreground">{label}</div>
      <div
        className={cn(
          'truncate text-13 font-semibold tabular-nums',
          warning ? 'text-warning' : 'text-foreground',
        )}
        title={value}
      >
        {value}
      </div>
    </div>
  );
}

/** 逐步勾选（原型 manual_steps()）：「1. …」，勾过的变次要色；只在本页记 */
function Steps({ steps }: { steps: readonly string[] }) {
  const [done, setDone] = useState<ReadonlySet<number>>(() => new Set());
  const id = useId();
  return (
    <ol className="flex flex-col gap-2.5">
      {steps.map((step, index) => {
        const checked = done.has(index);
        const inputId = `${id}-${index}`;
        return (
          <li key={index} className="flex items-center gap-2 text-13">
            <Checkbox
              id={inputId}
              checked={checked}
              onCheckedChange={(next) =>
                setDone((current) => {
                  const updated = new Set(current);
                  if (next === true) updated.add(index);
                  else updated.delete(index);
                  return updated;
                })
              }
            />
            <label
              htmlFor={inputId}
              className={checked ? 'text-muted-foreground' : 'text-foreground'}
            >
              {`${index + 1}. ${step}`}
            </label>
          </li>
        );
      })}
    </ol>
  );
}
