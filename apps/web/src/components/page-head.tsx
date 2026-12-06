import type { ReactNode } from 'react';

/*
 * 列表页的页头（原型 page_head()，直接落在浅灰底上）：20 / 700 标题、13 次要色说明，右侧是操作按钮（底边对齐，间距 8）；
 * 内边距 16 / 24 / 2。P04、P13、P17 共用。带页签条的（P15，原型 page_head(..., tabs_html)）：标题行与页签条上下排、间距 8，
 * 页签条上方再空 2，底部不留内边距（页签条的边线就是页头的下沿）。
 */
export function PageHead({
  title,
  description,
  actions,
  tabs,
}: {
  title: string;
  /** 一行说明（字符串）或几行（P17 的数据来源与两条注） */
  description?: ReactNode;
  actions?: ReactNode;
  /** 页签条（P15） */
  tabs?: ReactNode;
}) {
  const heading = (
    <>
      <div className="flex min-w-0 flex-col gap-1">
        <h1 className="text-20 font-bold tracking-[-0.015em] text-foreground">{title}</h1>
        {typeof description === 'string' ? (
          <p className="text-13 text-muted-foreground">{description}</p>
        ) : (
          description
        )}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </>
  );
  if (!tabs) {
    return (
      <div className="flex shrink-0 items-end justify-between gap-4 px-6 pt-4 pb-0.5">
        {heading}
      </div>
    );
  }
  return (
    <div className="flex shrink-0 flex-col gap-2 px-6 pt-4">
      <div className="flex items-end justify-between gap-4">{heading}</div>
      <div className="mt-0.5">{tabs}</div>
    </div>
  );
}
