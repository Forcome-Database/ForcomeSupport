import type { KnowledgeOverview, LibraryAsset } from '@forcome/contracts';
import { useQuery } from '@tanstack/react-query';
import { ImageOff, Info, Search, Upload, X } from 'lucide-react';
import { EmptyState } from '@/components/empty-state';
import { LoadError } from '@/components/load-error';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { assetStepImageUrl } from '@/lib/api';
import { libraryAssetsQuery } from '@/lib/knowledge';
import { cn } from '@/lib/utils';
import { ASSETS } from './p16-copy';

/*
 * P16「素材库」页签（StatesAdmin K11；PRD P16「素材管理」、R-CC）：说明一行，下面两列网格卡片。每张卡：名称与近 30 天引用次数；
 * 左边图文版（第一步的图、「图文版 · 邮件」、编号 · 步数 · 已定稿），右边纯文字版（逐步英文、「纯文字版 · 亚马逊」、与图文版同步更新）。
 * 只适用一个渠道的，另一版不写渠道。搜索框与「上传素材」在页签行右侧（由 knowledge-page 摆放，见 AssetsToolbar）。
 * 从 P18 店铺表「素材 N」跳来带 store：只列适用店铺里有这家店的（与「覆盖项」的计数同一口径），上面一条说明与「看全部素材」。
 * 只有知识库负责人能上传与编辑（knowledgeAccessOf 的 assets）；能编辑的点卡片打开编辑抽屉，其他角色只读。
 */

/** 页签行右侧：搜索素材名称或编号（输入即筛）与「上传素材」 */
export function AssetsToolbar({
  query,
  canUpload,
  onQuery,
  onUpload,
}: {
  query: string;
  canUpload: boolean;
  onQuery: (query: string) => void;
  onUpload: () => void;
}) {
  return (
    <div className="flex items-center gap-2.5">
      <label className="flex h-8 w-50 items-center gap-2 rounded-md border bg-card px-2.5 shadow-xs focus-within:ring-2 focus-within:ring-ring">
        <Search className="size-3.5 shrink-0 text-subtle-foreground" />
        <input
          type="search"
          value={query}
          placeholder={ASSETS.search}
          aria-label={ASSETS.search}
          className="min-w-0 flex-1 bg-transparent text-13 outline-none placeholder:text-placeholder"
          onChange={(event) => onQuery(event.target.value)}
        />
      </label>
      {canUpload && (
        <Button size="sm" onClick={onUpload}>
          <Upload />
          {ASSETS.upload}
        </Button>
      )}
    </div>
  );
}

function matches(asset: LibraryAsset, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return asset.title.toLowerCase().includes(q) || asset.code.toLowerCase().includes(q);
}

function AssetCard({
  asset,
  editable,
  onEdit,
}: {
  asset: LibraryAsset;
  editable: boolean;
  onEdit: () => void;
}) {
  const platform = asset.scope.platform;
  const cover = asset.steps[0];
  const body = (
    <>
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="min-w-0 truncate text-13 font-bold text-foreground" title={asset.title}>
          {asset.title}
        </h3>
        <span className="shrink-0 text-11 text-muted-foreground tabular-nums">
          {ASSETS.uses(asset.uses)}
        </span>
      </div>
      <div className="grid grid-cols-2 items-start gap-2.5">
        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="flex h-20 w-38 max-w-full items-center justify-center overflow-hidden rounded-lg border bg-muted">
            {cover ? (
              <img
                src={assetStepImageUrl(cover.imageHash)}
                alt=""
                className="max-h-full max-w-full object-contain"
              />
            ) : (
              <ImageOff className="size-5 text-subtle-foreground" />
            )}
          </div>
          <div className="flex items-center gap-1.5 text-11">
            <Badge tone="accent">{ASSETS.picture}</Badge>
            {platform !== 'amazon' && <span className="text-muted-foreground">{ASSETS.email}</span>}
          </div>
          <div className="truncate text-11 text-subtle-foreground tabular-nums">
            {ASSETS.meta(asset.code, asset.steps.length)}
          </div>
        </div>
        <div className="flex min-w-0 flex-col gap-1.5">
          <ol className="flex min-h-20 flex-col rounded-md border border-dashed border-input px-2.25 py-1.75 text-11 leading-[1.45] text-muted-foreground">
            {asset.steps.map((step, index) => (
              <li key={`${step.imageHash}-${index}`}>
                {index + 1}. {step.text}
              </li>
            ))}
          </ol>
          <div className="flex items-center gap-1.5 text-11">
            <Badge tone="neutral">{ASSETS.plain}</Badge>
            {platform !== 'shopify' && (
              <span className="text-muted-foreground">{ASSETS.amazon}</span>
            )}
          </div>
          <div className="text-11 text-subtle-foreground">{ASSETS.synced}</div>
        </div>
      </div>
    </>
  );
  const className =
    'flex min-w-0 flex-col gap-2.5 rounded-xl border bg-card px-3.5 py-3 text-left shadow-xs';
  return editable ? (
    <button
      type="button"
      data-testid="asset-card"
      aria-label={`${ASSETS.edit} · ${asset.title}`}
      onClick={onEdit}
      className={cn(
        className,
        'outline-none hover:border-primary-line focus-visible:ring-2 focus-visible:ring-ring',
      )}
    >
      {body}
    </button>
  ) : (
    <article data-testid="asset-card" className={className}>
      {body}
    </article>
  );
}

export function AssetsTab({
  query,
  storeId,
  overview,
  editable,
  onEdit,
  onClearStore,
}: {
  query: string;
  storeId: string | undefined;
  overview: KnowledgeOverview | undefined;
  editable: boolean;
  onEdit: (asset: LibraryAsset) => void;
  onClearStore: () => void;
}) {
  const assets = useQuery(libraryAssetsQuery);
  if (assets.isError) return <LoadError onRetry={() => void assets.refetch()} />;
  const store = storeId ? overview?.stores.find((s) => s.id === storeId) : undefined;
  const shown = (assets.data ?? []).filter(
    (asset) => matches(asset, query) && (!storeId || asset.scope.storeIds.includes(storeId)),
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pb-1">
      <p className="flex items-center gap-1.5 text-12 text-ink-2">
        <Info className="size-3.5 shrink-0 text-subtle-foreground" />
        {ASSETS.note}
      </p>
      {storeId && (
        <div className="flex items-center gap-2 rounded-lg border bg-card px-3 py-2 text-12 shadow-xs">
          <span className="font-medium text-foreground">
            {ASSETS.storeFilter(store?.name ?? '')}
          </span>
          <Button variant="text-link" size="text" onClick={onClearStore}>
            <X />
            {ASSETS.clearStore}
          </Button>
        </div>
      )}
      {assets.data &&
        (shown.length === 0 ? (
          <div className="rounded-xl border bg-card shadow-xs">
            <EmptyState
              icon={ImageOff}
              title={assets.data.length === 0 ? ASSETS.empty : ASSETS.emptyFiltered}
              description={ASSETS.emptyDescription}
            />
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            {shown.map((asset) => (
              <AssetCard
                key={asset.id}
                asset={asset}
                editable={editable}
                onEdit={() => onEdit(asset)}
              />
            ))}
          </div>
        ))}
    </div>
  );
}
