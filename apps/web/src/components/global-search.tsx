import { searchGroupLabels, type SearchGroup, type SearchResult } from '@forcome/contracts';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Command as CommandPrimitive } from 'cmdk';
import { Search } from 'lucide-react';
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { AftersalesStatusBadge } from '@/components/aftersales-badges';
import { TicketStatusBadge } from '@/components/ticket-badges';
import { Button } from '@/components/ui/button';
import {
  highlightParts,
  hitTarget,
  searchQuery,
  viewAllTarget,
  type SearchTarget,
} from '@/lib/search';
import { useTopbarScope } from '@/lib/topbar-store';
import { cn } from '@/lib/utils';
import { SEARCH_COPY } from './topbar-copy';

/*
 * 顶栏全局搜索（原型 search_box() 与 G10 ⑦ _search_pop，PRD 4.1、D-20 ②）：宽 240、高 32 的搜索框，没输入时浅灰底、
 * 右侧按键提示「Ctrl K」（Mac 为「⌘ K」）；Ctrl K / ⌘K 聚焦（全站只有这一个快捷键）。输入后下方 400 宽的面板按组列出命中
 * （工单号、订单号、客户、售后单号，每组最多 5 条，组头「组名 · 命中数」+「查看全部」，命中字样强调浅底），底部一行说明；
 * 没有命中的组不显示。上下键在命中之间移动、回车打开（cmdk），Esc 关闭。只搜本人数据范围内的店铺，再按顶栏店铺范围收窄。
 */

/** 输入停下多久再搜 */
const DEBOUNCE_MS = 200;

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="rounded-sm border bg-card px-1.25 font-sans text-11 leading-4 font-medium text-subtle-foreground">
      {children}
    </kbd>
  );
}

/** 命中的字样用强调浅底标出（原型 hl()） */
function Highlighted({ text, q }: { text: string; q: string }) {
  return (
    <>
      {highlightParts(text, q).map((part, index) =>
        part.hit ? (
          <mark key={index} className="rounded-[3px] bg-primary-soft text-primary-text">
            {part.text}
          </mark>
        ) : (
          <Fragment key={index}>{part.text}</Fragment>
        ),
      )}
    </>
  );
}

/** 一条命中的三段：编号或名称（13 / 600）· 客户或邮箱（12 次要色，过长省略）· 状态或工单数 */
function HitRow({ group, index, q }: { group: SearchGroup; index: number; q: string }) {
  switch (group.kind) {
    case 'tickets': {
      const hit = group.hits[index]!;
      return (
        <>
          <HitMain text={hit.number} q={q} />
          <HitSub text={hit.customer} />
          <TicketStatusBadge status={hit.status} />
        </>
      );
    }
    case 'orders': {
      const hit = group.hits[index]!;
      return (
        <>
          <HitMain text={hit.orderNumber} q={q} />
          <HitSub text={hit.customer} />
          <HitCount count={hit.tickets} />
        </>
      );
    }
    case 'customers': {
      const hit = group.hits[index]!;
      return (
        <>
          <HitMain text={hit.name} q={q} />
          <HitSub text={hit.address} q={q} />
          <HitCount count={hit.tickets} />
        </>
      );
    }
    case 'aftersales': {
      const hit = group.hits[index]!;
      return (
        <>
          <HitMain text={hit.number} q={q} />
          <HitSub text={hit.customer ?? ''} />
          <AftersalesStatusBadge status={hit.status} />
        </>
      );
    }
  }
}

function HitMain({ text, q }: { text: string; q: string }) {
  return (
    <span className="shrink-0 text-13 font-semibold whitespace-nowrap text-foreground">
      <Highlighted text={text} q={q} />
    </span>
  );
}

function HitSub({ text, q }: { text: string; q?: string }) {
  return (
    <span className="min-w-0 flex-1 truncate text-12 text-muted-foreground" title={text}>
      {q ? <Highlighted text={text} q={q} /> : text}
    </span>
  );
}

function HitCount({ count }: { count: number }) {
  return (
    <span className="shrink-0 text-12 whitespace-nowrap text-subtle-foreground">
      {SEARCH_COPY.ticketCount(count)}
    </span>
  );
}

/** 面板：有命中的组（组间一条细线）与底部说明；出错时一行「搜索失败」与重试 */
function SearchPanel({
  result,
  failed,
  onRetry,
  onGo,
}: {
  result: SearchResult | undefined;
  failed: boolean;
  onRetry: () => void;
  onGo: (target: SearchTarget) => void;
}) {
  return (
    <div
      className="absolute top-full left-0 z-50 mt-1.5 flex w-100 flex-col gap-0.5 rounded-xl border bg-popover p-1.5 shadow-md"
      data-testid="global-search-panel"
    >
      <CommandPrimitive.List className="flex max-h-[min(560px,calc(100vh-80px))] flex-col overflow-y-auto">
        {failed ? (
          <div className="flex items-center justify-between gap-2 px-2 py-1.5 text-12 text-muted-foreground">
            {SEARCH_COPY.failed}
            <Button variant="text-link" size="text" onClick={onRetry}>
              {SEARCH_COPY.retry}
            </Button>
          </div>
        ) : (
          result?.groups.map((group, groupIndex) => (
            <Fragment key={group.kind}>
              {groupIndex > 0 && <div aria-hidden className="my-1 h-px bg-border-soft" />}
              {/* 组头不用 cmdk 的 heading（它整段 aria-hidden，「查看全部」读屏够不到），自己放在组前面 */}
              <div role="group" aria-label={searchGroupLabels[group.kind]}>
                <div className="flex items-center justify-between px-2 pt-1 pb-0.5">
                  <span className="text-11 font-semibold whitespace-nowrap text-subtle-foreground">
                    {SEARCH_COPY.groupHead(searchGroupLabels[group.kind], group.total)}
                  </span>
                  <Button
                    variant="text-link"
                    size="text"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => onGo(viewAllTarget(group, result.q, result.today))}
                  >
                    {SEARCH_COPY.viewAll}
                  </Button>
                </div>
                <CommandPrimitive.Group>
                  {group.hits.map((_, index) => (
                    <CommandPrimitive.Item
                      key={index}
                      value={`${group.kind}:${index}`}
                      onSelect={() => onGo(hitTarget(group, group.hits[index]!, result.today))}
                      className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 outline-none data-[selected=true]:bg-muted"
                    >
                      <HitRow group={group} index={index} q={result.q} />
                    </CommandPrimitive.Item>
                  ))}
                </CommandPrimitive.Group>
              </div>
            </Fragment>
          ))
        )}
      </CommandPrimitive.List>
      <div className="px-2 pt-1.5 pb-0.5 text-11 text-subtle-foreground">{SEARCH_COPY.footer}</div>
    </div>
  );
}

export function GlobalSearch() {
  const navigate = useNavigate();
  const { store } = useTopbarScope();
  const input = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [text, setText] = useState('');
  const [term, setTerm] = useState('');
  const [open, setOpen] = useState(false);
  const q = term.trim();
  const search = useQuery({ ...searchQuery(q, store), enabled: q.length > 0 });

  // 输入停下 200 毫秒再搜
  useEffect(() => {
    const timer = setTimeout(() => setTerm(text), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [text]);

  // Ctrl K / ⌘K：聚焦搜索框（全站只有这一个快捷键，D-20 ②）
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        input.current?.focus();
        input.current?.select();
        setOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // 点面板外关闭
  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open]);

  const go = (target: SearchTarget) => {
    setOpen(false);
    input.current?.blur();
    void navigate({ to: target.to, params: target.params, search: target.search });
  };

  const showPanel = open && q.length > 0 && (search.data !== undefined || search.isError);

  return (
    <CommandPrimitive
      ref={box}
      shouldFilter={false}
      loop
      label={SEARCH_COPY.label}
      className="relative"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          setOpen(false);
          input.current?.blur();
        }
      }}
    >
      <div
        className={cn(
          'flex h-8 w-60 items-center justify-between gap-2 rounded-md border pr-2 pl-2.5',
          text ? 'bg-card' : 'bg-muted',
        )}
      >
        {/* 照原型 search_box：文字与键帽之间留 8px（gap-2），占位文字与输入的文字不换行、超出省略号截断，不压到键帽 */}
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <Search className="size-3.75 shrink-0 text-subtle-foreground" />
          <CommandPrimitive.Input
            ref={input}
            value={text}
            onValueChange={(value) => {
              setText(value);
              setOpen(true);
            }}
            onFocus={() => setOpen(true)}
            placeholder={SEARCH_COPY.placeholder}
            className="h-full min-w-0 flex-1 truncate bg-transparent text-13 text-foreground outline-none placeholder:truncate placeholder:text-placeholder"
          />
        </div>
        <span
          className="flex shrink-0 items-center gap-0.75"
          aria-hidden
          data-testid="global-search-keycap"
        >
          <Kbd>{isMac ? '⌘' : 'Ctrl'}</Kbd>
          <Kbd>K</Kbd>
        </span>
      </div>
      {showPanel && (
        <SearchPanel
          result={search.data}
          failed={search.isError}
          onRetry={() => void search.refetch()}
          onGo={go}
        />
      )}
    </CommandPrimitive>
  );
}
