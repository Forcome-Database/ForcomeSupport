import { Clock } from 'lucide-react';
import { cn } from '@/lib/utils';

/** 剩余时间的着色（原型 sla()）：normal 灰底、warning 黄、danger 红 */
export type TimeLeftTone = 'normal' | 'warning' | 'danger';

const TONE: Record<TimeLeftTone, string> = {
  danger: 'bg-destructive-soft text-destructive-text',
  warning: 'bg-warning-soft text-warning-text',
  normal: 'bg-secondary text-ink-2',
};

/**
 * 剩余时间胶囊（原型 sla()）：11 / 600、6 圆角、左右 7、行高 20，前面 11 的时钟。文字与着色由调用方按规则算好传进来：
 * 工单 SLA 用 contracts 的 slaRemainingWords（SlaBadge），人工操作清单等按工作时间计的时限用 @forcome/calendar 的
 * formatWorkingDeadline（服务端算好随列表下发，R-CL-02）
 */
export function TimeLeftBadge({
  text,
  tone,
  testId = 'time-left-badge',
}: {
  text: string;
  tone: TimeLeftTone;
  testId?: string;
}) {
  return (
    <span
      data-testid={testId}
      data-tone={tone}
      className={cn(
        'inline-flex items-center gap-1 rounded-sm px-1.75 text-11 leading-5 font-semibold whitespace-nowrap tabular-nums',
        TONE[tone],
      )}
    >
      <Clock className="size-2.75 shrink-0" strokeWidth={2} />
      {text}
    </span>
  );
}
