import { useQuery } from '@tanstack/react-query';
import { Check, ChevronDown, Store } from 'lucide-react';
import { useState } from 'react';
import { Command, CommandItem, CommandList } from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { storeOptionsQuery } from '@/lib/channel';
import { useTopbarScope } from '@/lib/topbar-store';
import { SCOPE_COPY } from './topbar-copy';

/**
 * 顶栏店铺范围（原型 _topbar() 的 scope 与 G10 ⑥ option_list()，PRD 4.1、R-ST-06）：高 32、描边白底，店铺图标 ·
 * 「店铺：<当前>」（12 次要色，值 600 深色）· 下拉箭头。点开 200 宽的命令列表：「全部店铺」与本人数据范围内的店铺，当前项打勾。
 * 选中后工单、售后、审批、报表都只看该店铺，刷新后保持（lib/topbar-store.ts）。
 */
export function StoreScopeSwitcher() {
  const [open, setOpen] = useState(false);
  const stores = useQuery(storeOptionsQuery).data ?? [];
  const { store, setStore } = useTopbarScope();
  const current = stores.find((option) => option.id === store);
  const pick = (id: string | undefined) => {
    setOpen(false);
    setStore(id);
  };
  const item = (id: string | undefined, label: string) => {
    const chosen = id === current?.id;
    return (
      <CommandItem
        key={id ?? ''}
        value={id ?? ''}
        aria-current={chosen || undefined}
        onSelect={() => pick(id)}
      >
        {label}
        {chosen && <Check className="text-primary" />}
      </CommandItem>
    );
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="store-scope"
          className="flex h-8 shrink-0 items-center gap-1.5 rounded-md border bg-card px-2.5 whitespace-nowrap outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Store className="size-3.5 text-subtle-foreground" />
          <span className="text-12 text-muted-foreground">
            {SCOPE_COPY.label}：
            <span className="font-semibold text-foreground">{current?.name ?? SCOPE_COPY.all}</span>
          </span>
          <ChevronDown className="size-3 text-subtle-foreground" />
        </button>
      </PopoverTrigger>
      {/* 原型 G10 ⑥：下拉宽 200，顶边在顶栏下方 6px */}
      <PopoverContent
        className="w-50 p-0"
        align="start"
        sideOffset={18}
        aria-label={SCOPE_COPY.label}
      >
        <Command>
          <CommandList>
            {item(undefined, SCOPE_COPY.all)}
            {stores.map((option) => item(option.id, option.name))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
