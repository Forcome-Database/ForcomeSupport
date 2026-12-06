import type * as React from 'react';
import { useRef } from 'react';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';

/** 一段要上色的文字：[start, end) 按 className 上色 */
export interface TextHighlight {
  readonly start: number;
  readonly end: number;
  readonly className: string;
}

/*
 * 带标注的多行输入（合并期待办 12，K24 正文：变量浅主色、报错片段红色波浪线）：输入框本身字透明、只留光标，背后一层同字号、
 * 同内边距、同边框宽度的镜像按标注上色，选中、输入、输入法都还是原生 textarea 的。
 * 标注只改颜色、底色、圆角与下划线，不改字号、字重和内边距（原型的小标带 0 5px 内边距、12 / 600 字，会让镜像与光标错位，
 * 这一点按组件库的细微差异处理，写在待办 Comments）。框随内容长高（field-sizing），不出自己的滚动条；不支持 field-sizing 的
 * 浏览器框内滚动时镜像跟着滚。
 */
export function HighlightTextarea({
  text,
  highlights,
  className,
  onScroll,
  ...props
}: Omit<React.ComponentProps<typeof Textarea>, 'counter'> & {
  /** 框里当前的文字（受控时同 value；交给 react-hook-form 时用 useWatch 取） */
  text: string;
  highlights: readonly TextHighlight[];
}) {
  const mirrorRef = useRef<HTMLDivElement>(null);
  const parts: React.ReactNode[] = [];
  let at = 0;
  for (const mark of highlights) {
    if (mark.start < at || mark.end <= mark.start) continue;
    if (mark.start > at) parts.push(text.slice(at, mark.start));
    parts.push(
      <mark key={mark.start} className={cn('rounded-sm', mark.className)}>
        {text.slice(mark.start, mark.end)}
      </mark>,
    );
    at = mark.end;
  }
  parts.push(text.slice(at));

  return (
    <div className="relative rounded-md bg-card">
      <div
        ref={mirrorRef}
        aria-hidden
        className="pointer-events-none absolute inset-0 overflow-hidden rounded-md border border-transparent px-2.5 pt-2 pb-5 text-body leading-[1.55] break-words whitespace-pre-wrap text-foreground"
      >
        {parts}
        {/* 末尾是换行时镜像也要多出这一行 */}
        {'​'}
      </div>
      <Textarea
        className={cn(
          'relative bg-transparent text-transparent caret-foreground field-sizing-content',
          className,
        )}
        onScroll={(event) => {
          if (mirrorRef.current) mirrorRef.current.scrollTop = event.currentTarget.scrollTop;
          onScroll?.(event);
        }}
        {...props}
      />
    </div>
  );
}
