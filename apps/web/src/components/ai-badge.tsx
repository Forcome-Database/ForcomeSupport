import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/**
 * AI 标识（设计规范「靛蓝→青色渐变只用于 AI 标识、品牌标与内部成员头像」，原型 ui.py 的 ai_badge）：渐变底、白字的小徽标
 * 「✦ 文字」。全站 AI 产出的标识用它，不用于别的含义（合并期待办 20 起用：P05「✦ 问答起草」、K13「✦ 已自动起草」）。
 */
export function AiBadge({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-md bg-brand-gradient px-1.75 text-11 leading-4.5 font-semibold whitespace-nowrap text-white',
        className,
      )}
    >
      <span aria-hidden>✦</span>
      {children}
    </span>
  );
}
