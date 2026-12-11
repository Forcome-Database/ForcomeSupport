import { linkMessages, type AssetCard } from '@forcome/contracts';
import { useQuery } from '@tanstack/react-query';
import { ImageIcon, ImageOff, Lock, Search } from 'lucide-react';
import { useRef, useState } from 'react';
import { EmptyState } from '@/components/empty-state';
import { LoadError } from '@/components/load-error';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { DisabledReason } from '@/components/disabled-reason';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { imageTooLarge } from './reply-assist-state';
import { PICKER } from './reply-copy';

/*
 * K14 素材库选择器（原型 StatesAdmin K14，宽 520；PRD R-CC、E-22；合并期待办 12）：邮件工单点「插入图片」弹出。
 * 搜索框（Ctrl K 聚焦这里，不去顶栏的全站搜索）、「按本工单推荐」后写推荐依据（意图、排查主题），下面四列素材卡：图、标题单行
 * 省略（悬停看全名）、编号；只能单选，打开时预选第一张推荐的。下方带锁的一行说明只能插入素材库图片。「插入 IMG-V2-014」插入选中的。
 * 插进来以后一封信的图片合计会超过 15 MB 的，按钮置灰、悬停写原因（待办 20：每一步的图都会发出去）。
 * 列表只有范围盖得住本工单店铺的图片素材（服务端 GET /api/inbox/tickets/{number}/assets，推荐的排前）。本机文件不能直接插入：
 * 选择器里没有上传入口。
 */

export const assetPickerQuery = (number: string) => ({
  queryKey: ['inbox', 'tickets', number, 'assets'] as const,
  queryFn: () => api.ticketAssets(number),
});

/** 搜索：标题、编号、排查主题里含关键词（不分大小写） */
export function filterAssets(assets: readonly AssetCard[], term: string): AssetCard[] {
  const value = term.trim().toLowerCase();
  if (!value) return [...assets];
  return assets.filter((asset) =>
    [asset.title, asset.code, asset.topic ?? ''].some((text) => text.toLowerCase().includes(value)),
  );
}

function Kbd({ children }: { children: string }) {
  return (
    <kbd className="rounded-sm border bg-card px-1.25 font-sans text-11 leading-4 font-medium text-muted-foreground">
      {children}
    </kbd>
  );
}

function AssetTile({
  asset,
  selected,
  onSelect,
  onConfirm,
}: {
  asset: AssetCard;
  selected: boolean;
  onSelect: () => void;
  onConfirm: () => void;
}) {
  return (
    <button
      type="button"
      title={asset.title}
      aria-pressed={selected}
      data-testid="asset-tile"
      onClick={onSelect}
      onDoubleClick={onConfirm}
      className={cn(
        'flex min-w-0 flex-col gap-1.25 rounded-lg border-[1.5px] p-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring',
        selected ? 'border-primary bg-primary-soft' : 'border-border bg-card hover:bg-accent',
      )}
    >
      <span className="flex h-15.5 w-full shrink-0 items-center justify-center overflow-hidden rounded-md border bg-muted">
        {asset.imageUrl ? (
          <img src={asset.imageUrl} alt="" className="max-h-full max-w-full object-contain" />
        ) : (
          <ImageOff className="size-5 text-subtle-foreground" />
        )}
      </span>
      <span className="min-w-0 truncate text-12 font-semibold text-foreground">{asset.title}</span>
      <span className="text-11 whitespace-nowrap text-muted-foreground">{asset.code}</span>
    </button>
  );
}

function PickerContent({
  number,
  inserted,
  onInsert,
}: {
  number: string;
  inserted: readonly AssetCard[];
  onInsert: (asset: AssetCard) => void;
}) {
  const excluded = inserted.map((image) => image.id);
  const picker = useQuery(assetPickerQuery(number));
  const [term, setTerm] = useState('');
  const [chosen, setChosen] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const data = picker.data;
  const assets = data ? data.assets.filter((asset) => !excluded.includes(asset.id)) : [];
  const shown = filterAssets(assets, term);
  // 打开时预选第一张推荐的（还没插过的）
  const selectedId =
    chosen ?? data?.recommendedIds.find((id) => assets.some((asset) => asset.id === id)) ?? null;
  const selected = assets.find((asset) => asset.id === selectedId) ?? null;
  const blockedReason = !selected
    ? PICKER.pickFirst
    : imageTooLarge(inserted, selected)
      ? linkMessages.imagesTooLarge
      : null;

  return (
    <div
      className="contents"
      onKeyDown={(event) => {
        // Ctrl K / ⌘K 在弹窗里聚焦素材搜索，不打开顶栏的全站搜索
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
          event.preventDefault();
          event.stopPropagation();
          searchRef.current?.focus();
        }
      }}
    >
      <DialogBody>
        <label className="flex h-8 items-center justify-between gap-2 rounded-md border bg-muted pr-2 pl-2.5 focus-within:border-primary focus-within:ring-3 focus-within:ring-primary/14">
          <span className="flex min-w-0 flex-1 items-center gap-2">
            <Search className="size-3.5 shrink-0 text-muted-foreground" />
            <input
              ref={searchRef}
              value={term}
              placeholder={PICKER.search}
              aria-label={PICKER.search}
              className="min-w-0 flex-1 bg-transparent text-body text-foreground outline-none placeholder:text-placeholder"
              onChange={(event) => setTerm(event.target.value)}
            />
          </span>
          <span className="flex items-center gap-0.75">
            <Kbd>Ctrl</Kbd>
            <Kbd>K</Kbd>
          </span>
        </label>
        {data && data.basis.length > 0 && (
          <div className="flex items-center gap-1.5" data-testid="asset-basis">
            <span className="text-12 whitespace-nowrap text-ink-2">{PICKER.recommended}</span>
            {data.basis.map((basis) => (
              <span
                key={basis}
                className="rounded-md bg-secondary px-1.75 text-11 leading-4.5 font-semibold whitespace-nowrap text-ink-2"
              >
                {basis}
              </span>
            ))}
          </div>
        )}
        {picker.isError ? (
          <LoadError onRetry={() => void picker.refetch()} />
        ) : picker.isPending ? (
          <div className="grid grid-cols-4 gap-2">
            {[0, 1, 2, 3].map((key) => (
              <Skeleton key={key} className="h-26" />
            ))}
          </div>
        ) : shown.length === 0 ? (
          <EmptyState
            compact
            icon={ImageIcon}
            title={PICKER.empty}
            description={PICKER.emptyHint}
          />
        ) : (
          <div className="grid max-h-75 grid-cols-4 gap-2 overflow-y-auto">
            {shown.map((asset) => (
              <AssetTile
                key={asset.id}
                asset={asset}
                selected={asset.id === selectedId}
                onSelect={() => setChosen(asset.id)}
                onConfirm={() => {
                  if (!imageTooLarge(inserted, asset)) onInsert(asset);
                }}
              />
            ))}
          </div>
        )}
        <p className="flex items-center gap-1.5 text-12 text-ink-2">
          <Lock className="size-3.25 shrink-0 text-muted-foreground" />
          {PICKER.note}
        </p>
      </DialogBody>
      <DialogFooter>
        <DialogClose>
          <Button variant="outline">{PICKER.cancel}</Button>
        </DialogClose>
        <DisabledReason reason={blockedReason}>
          <Button
            disabled={blockedReason !== null}
            onClick={() => {
              if (selected) onInsert(selected);
            }}
            data-testid="asset-insert"
          >
            <ImageIcon />
            {selected ? PICKER.insert(selected.code) : PICKER.insertNone}
          </Button>
        </DisabledReason>
      </DialogFooter>
    </div>
  );
}

export function AssetPickerDialog({
  number,
  open,
  onOpenChange,
  inserted,
  onInsert,
}: {
  number: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 已插入的素材（不再列出；算图片总大小） */
  inserted: readonly AssetCard[];
  onInsert: (asset: AssetCard) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-130" data-testid="asset-picker">
        <DialogHeader title={PICKER.title} />
        {open && (
          <PickerContent
            number={number}
            inserted={inserted}
            onInsert={(asset) => {
              onOpenChange(false);
              onInsert(asset);
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
