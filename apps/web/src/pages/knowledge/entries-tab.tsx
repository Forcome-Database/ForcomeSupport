import {
  knowledgeChannelLabels,
  knowledgeChannels,
  knowledgeChannelsLabel,
  knowledgeLanguageLabels,
  knowledgeLanguagesLabel,
  knowledgeLayerLabels,
  knowledgeLayers,
  knowledgeStateLabels,
  knowledgeStates,
  knowledgeStoresLabel,
  replyLanguages,
  type KnowledgeAccess,
  type KnowledgeEntryRow,
  type KnowledgeGapCluster,
  type KnowledgeLayer,
  type KnowledgeOverview,
  type KnowledgeReview,
  type KnowledgeState,
} from '@forcome/contracts';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  BookOpen,
  ChevronRight,
  CircleX,
  Clock,
  FileText,
  GitFork,
  Image,
  MessageSquare,
  Search,
  Shield,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { DisabledReason } from '@/components/disabled-reason';
import { EmptyState } from '@/components/empty-state';
import { ChoiceChip } from '@/components/filter-chip';
import { LoadError } from '@/components/load-error';
import { SectionLabel } from '@/components/section-label';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { knowledgeEntriesQuery, knowledgeGapsQuery, knowledgeReviewsQuery } from '@/lib/knowledge';
import { cn } from '@/lib/utils';
import { RenewButton, useEntryActions } from './entry-actions';
import { EntryPreview } from './entry-preview';
import { IntentFilter } from './intent-filter';
import { ClusterStatus, DraftButton, LayerTag, ReviewTag, StateBadge } from './knowledge-badges';
import {
  entriesFilterOf,
  hasEntryFilters,
  withFilter,
  withoutFilters,
  type KnowledgeSearch,
} from './knowledge-search';
import {
  COLUMNS,
  EMPTY,
  EXPIRING,
  FILTERS,
  GAP_CARD,
  GAPS,
  PAGER,
  REVIEW_CARD,
  SIDEBAR,
  validUntilLabel,
} from './p16-copy';

/*
 * P16「条目」页签（原型 KnowledgeBase、PRD P16）：三栏——左栏分类与有效期（带条目数）；中间即将过期横幅、待审核与知识缺口两张
 * 摘要卡（坐席没有这两个页签，不出卡）、搜索与筛选行、条目表与分页；右栏选中条目的预览（entry-preview.tsx）。
 * 筛选、分类、页码与选中的条目都在地址栏；没选时预览表里第一条。
 */

const LAYER_ICONS: Record<KnowledgeLayer, LucideIcon> = {
  product_facts: FileText,
  policy: Shield,
  troubleshooting: GitFork,
  template: Image,
  faq: MessageSquare,
};

function SidebarItem({
  icon: Icon,
  label,
  count,
  active,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  count: number | undefined;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-current={active || undefined}
      onClick={onClick}
      className={cn(
        'flex h-8 w-full items-center gap-2 rounded-md px-2.5 text-13 outline-none focus-visible:ring-2 focus-visible:ring-ring',
        active ? 'bg-primary-soft font-semibold text-primary-text' : 'text-ink-2 hover:bg-accent',
      )}
    >
      <Icon className={cn('size-4 shrink-0', active ? 'text-primary' : 'text-muted-foreground')} />
      <span className="min-w-0 flex-1 truncate text-left">{label}</span>
      <span
        className={cn(
          'text-12 tabular-nums',
          active ? 'text-primary-text' : 'text-subtle-foreground',
        )}
      >
        {count ?? ''}
      </span>
    </button>
  );
}

function Sidebar({
  overview,
  search,
  go,
}: {
  overview: KnowledgeOverview | undefined;
  search: KnowledgeSearch;
  go: (next: KnowledgeSearch) => void;
}) {
  const counts = overview?.counts;
  const pickLayer = (layer: KnowledgeLayer | undefined) => go(withFilter(search, { layer }));
  const pickState = (state: KnowledgeState) =>
    go(withFilter(search, { state: search.state === state ? undefined : state }));
  return (
    <nav
      data-testid="knowledge-sidebar"
      className="flex w-47 shrink-0 flex-col gap-4 overflow-hidden rounded-xl border bg-card px-2.5 py-3.5 shadow-xs"
    >
      <div className="flex flex-col gap-0.5">
        <div className="px-2.5 pb-1.5">
          <SectionLabel as="div">{SIDEBAR.categories}</SectionLabel>
        </div>
        <SidebarItem
          icon={BookOpen}
          label={SIDEBAR.all}
          count={counts?.total}
          active={search.layer === undefined}
          onClick={() => pickLayer(undefined)}
        />
        {knowledgeLayers.map((layer) => (
          <SidebarItem
            key={layer}
            icon={LAYER_ICONS[layer]}
            label={knowledgeLayerLabels[layer]}
            count={counts?.layers[layer]}
            active={search.layer === layer}
            onClick={() => pickLayer(layer)}
          />
        ))}
      </div>
      <div className="flex flex-col gap-0.5">
        <div className="px-2.5 pb-1.5">
          <SectionLabel as="div">{SIDEBAR.validity}</SectionLabel>
        </div>
        <SidebarItem
          icon={Clock}
          label={SIDEBAR.expiring}
          count={counts?.expiring}
          active={search.state === 'expiring'}
          onClick={() => pickState('expiring')}
        />
        <SidebarItem
          icon={CircleX}
          label={SIDEBAR.expired}
          count={counts?.expired}
          active={search.state === 'expired'}
          onClick={() => pickState('expired')}
        />
      </div>
    </nav>
  );
}

function ExpiringBanner({
  overview,
  access,
}: {
  overview: KnowledgeOverview;
  access: KnowledgeAccess;
}) {
  const actions = useEntryActions();
  const first = overview.expiring[0];
  if (!first) return null;
  const editable = access.edit.includes(first.layer);
  return (
    <Alert
      tone="warning"
      title={EXPIRING.title(overview.expiring.length)}
      description={EXPIRING.description(first, overview.expiring.length)}
      action={
        editable ? (
          <>
            <RenewButton
              entry={first}
              today={overview.today}
              onRenew={(validUntil) => void actions.renew(first, validUntil)}
            />
            <Button
              variant="destructive-outline"
              size="sm"
              disabled={actions.pending}
              onClick={() => void actions.archive(first)}
            >
              {EXPIRING.archive}
            </Button>
          </>
        ) : undefined
      }
    />
  );
}

function CountDot({ count }: { count: number }) {
  return (
    <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-11 font-bold text-primary-foreground tabular-nums">
      {count}
    </span>
  );
}

function CardHead({
  title,
  count,
  note,
  link,
  onLink,
}: {
  title: string;
  count: number;
  note: string;
  link: string;
  onLink: () => void;
}) {
  return (
    <div className="flex items-center gap-1.5">
      <span className="text-13 font-semibold text-foreground">{title}</span>
      <CountDot count={count} />
      <span className="text-12 text-muted-foreground">{note}</span>
      <span className="flex-1" />
      <Button variant="text-link" size="text" onClick={onLink}>
        {link}
        <ChevronRight className="size-3.5" />
      </Button>
    </div>
  );
}

function ReviewCard({
  reviews,
  count,
  onOpen,
}: {
  reviews: readonly KnowledgeReview[] | undefined;
  count: number;
  onOpen: (review?: string) => void;
}) {
  return (
    <section
      data-testid="review-card"
      className="flex min-w-0 flex-col gap-2.5 rounded-xl border bg-card px-3.5 py-3 shadow-xs"
    >
      <CardHead
        title={REVIEW_CARD.title}
        count={count}
        note={REVIEW_CARD.mine}
        link={REVIEW_CARD.go}
        onLink={() => onOpen()}
      />
      {reviews && reviews.length === 0 && (
        <p className="py-2 text-12 text-muted-foreground">{REVIEW_CARD.empty}</p>
      )}
      <ul className="flex flex-col gap-1">
        {(reviews ?? []).slice(0, 4).map((review) => (
          <li key={review.id}>
            <button
              type="button"
              onClick={() => onOpen(review.id)}
              className="flex h-7 w-full items-center gap-2 rounded-sm text-left outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span
                className="min-w-0 flex-1 truncate text-13 text-foreground"
                title={review.draft.title}
              >
                {review.draft.title}
              </span>
              <ReviewTag review={review} />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function GapCard({
  gaps,
  count,
  canDraft,
  drafting,
  onDraft,
  onOpen,
}: {
  gaps: { clusters: readonly KnowledgeGapCluster[] } | undefined;
  count: number;
  canDraft: boolean;
  drafting: string | null;
  onDraft: (cluster: KnowledgeGapCluster) => void;
  onOpen: () => void;
}) {
  const clusters = gaps?.clusters ?? [];
  return (
    <section
      data-testid="gap-card"
      className="flex min-w-0 flex-col gap-2.5 rounded-xl border bg-card px-3.5 py-3 shadow-xs"
    >
      <CardHead
        title={GAP_CARD.title}
        count={count}
        note={GAP_CARD.clusters(clusters.length)}
        link={GAP_CARD.all}
        onLink={onOpen}
      />
      {gaps && clusters.length === 0 && (
        <p className="py-2 text-12 text-muted-foreground">{GAP_CARD.empty}</p>
      )}
      <ul className="flex flex-col gap-1">
        {clusters.slice(0, 3).map((cluster) => (
          <li key={cluster.id} className="flex h-7 items-center gap-2">
            <span
              className="min-w-0 flex-1 truncate text-13 font-semibold text-foreground"
              title={cluster.name}
            >
              {cluster.name}
            </span>
            <span className="text-13 font-semibold text-foreground tabular-nums">
              {GAPS.count(cluster.gaps.length)}
            </span>
            <span className="text-11 whitespace-nowrap text-muted-foreground">
              {GAPS.where(cluster.site, cluster.language)}
            </span>
            <ClusterStatus cluster={cluster} />
            {canDraft && (
              <DraftButton
                cluster={cluster}
                pending={drafting === cluster.id}
                onDraft={() => onDraft(cluster)}
              />
            )}
          </li>
        ))}
      </ul>
      <p className="text-11 leading-normal text-muted-foreground">{GAP_CARD.note}</p>
    </section>
  );
}

/** 搜索框：回车或失焦时才筛（打字过程中不改地址栏） */
function SearchBox({
  value,
  onSearch,
}: {
  value: string | undefined;
  onSearch: (q: string | undefined) => void;
}) {
  const [text, setText] = useState(value ?? '');
  // 地址栏里的搜索词变了（清除筛选、前进后退）时跟着换（React「随属性调整状态」的写法，不用 effect）
  const [shown, setShown] = useState(value);
  if (shown !== value) {
    setShown(value);
    setText(value ?? '');
  }
  const commit = () => {
    const q = text.trim();
    if ((q || undefined) !== value) onSearch(q || undefined);
  };
  return (
    <label className="flex h-8 w-55 items-center gap-2 rounded-md border bg-card px-2.5 shadow-xs focus-within:ring-2 focus-within:ring-ring">
      <Search className="size-3.5 shrink-0 text-subtle-foreground" />
      <input
        value={text}
        placeholder={FILTERS.search}
        aria-label={FILTERS.search}
        className="min-w-0 flex-1 bg-transparent text-12 outline-none placeholder:text-placeholder"
        onChange={(event) => setText(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') commit();
        }}
      />
    </label>
  );
}

function FilterRow({
  overview,
  search,
  go,
}: {
  overview: KnowledgeOverview | undefined;
  search: KnowledgeSearch;
  go: (next: KnowledgeSearch) => void;
}) {
  const set = (next: Partial<KnowledgeSearch>) => go(withFilter(search, next));
  return (
    <div className="flex items-center gap-2">
      <SearchBox value={search.q} onSearch={(q) => set({ q })} />
      <span className="flex-1" />
      <ChoiceChip
        label={FILTERS.store}
        options={(overview?.stores ?? []).map((s) => ({ value: s.id, label: s.name }))}
        selected={search.store}
        onSelect={(store) => set({ store })}
      />
      <ChoiceChip
        label={FILTERS.language}
        options={replyLanguages.map((l) => ({ value: l, label: knowledgeLanguageLabels[l] }))}
        selected={search.language}
        onSelect={(language) => set({ language: language as KnowledgeSearch['language'] })}
      />
      <ChoiceChip
        label={FILTERS.channel}
        options={knowledgeChannels.map((c) => ({ value: c, label: knowledgeChannelLabels[c] }))}
        selected={search.channel}
        onSelect={(channel) => set({ channel: channel as KnowledgeSearch['channel'] })}
      />
      <IntentFilter
        selected={search.intents}
        counts={overview?.counts.intents ?? {}}
        onApply={(intents) => set({ intents })}
      />
      <ChoiceChip
        label={FILTERS.state}
        options={knowledgeStates.map((s) => ({ value: s, label: knowledgeStateLabels[s] }))}
        selected={search.state}
        onSelect={(state) => set({ state: state as KnowledgeState | undefined })}
      />
    </div>
  );
}

function EntriesTable({
  rows,
  overview,
  selectedId,
  onSelect,
  empty,
}: {
  rows: readonly KnowledgeEntryRow[] | null;
  overview: KnowledgeOverview | undefined;
  selectedId: string | null;
  onSelect: (id: string) => void;
  empty: ReactNode;
}) {
  const stores = overview?.stores ?? [];
  return (
    <Table data-testid="knowledge-entries">
      <colgroup>
        <col />
        <col className="w-21.5" />
        <col className="w-35" />
        <col className="w-13" />
        <col className="w-14" />
        <col className="w-12.5" />
        <col className="w-21" />
        <col className="w-16" />
        <col className="w-22" />
      </colgroup>
      <TableHeader>
        <TableRow>
          <TableHead>{COLUMNS.title}</TableHead>
          <TableHead>{COLUMNS.layer}</TableHead>
          <TableHead>{COLUMNS.stores}</TableHead>
          <TableHead>{COLUMNS.language}</TableHead>
          <TableHead>{COLUMNS.channel}</TableHead>
          <TableHead>{COLUMNS.owner}</TableHead>
          <TableHead>{COLUMNS.validUntil}</TableHead>
          <TableHead className="text-right">{COLUMNS.hits}</TableHead>
          <TableHead>{COLUMNS.state}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows !== null && rows.length === 0 && (
          <TableRow>
            <TableCell colSpan={9}>{empty}</TableCell>
          </TableRow>
        )}
        {(rows ?? []).map((row) => {
          const selected = row.id === selectedId;
          const storesText = knowledgeStoresLabel(row, stores);
          return (
            <TableRow
              key={row.id}
              data-selected={selected || undefined}
              aria-selected={selected}
              onClick={() => onSelect(row.id)}
              className={cn(
                'cursor-pointer',
                selected ? 'bg-primary-soft' : 'bg-card hover:bg-accent',
              )}
            >
              <TableCell
                className={cn(
                  'py-3 font-semibold',
                  selected && 'shadow-[inset_3px_0_0_var(--primary)]',
                )}
              >
                <button
                  type="button"
                  className="line-clamp-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  title={row.title}
                  onClick={(event) => {
                    event.stopPropagation();
                    onSelect(row.id);
                  }}
                >
                  {row.title}
                </button>
              </TableCell>
              <TableCell>
                <LayerTag layer={row.layer} />
              </TableCell>
              <TableCell className="truncate text-12 text-ink-2" title={storesText}>
                {storesText}
              </TableCell>
              <TableCell className="text-12 whitespace-nowrap text-ink-2">
                {knowledgeLanguagesLabel(row.languages)}
              </TableCell>
              <TableCell className="text-12 whitespace-nowrap text-ink-2">
                {knowledgeChannelsLabel(row.channels)}
              </TableCell>
              <TableCell className="truncate text-12 text-ink-2">
                {row.owner?.name ?? '—'}
              </TableCell>
              <TableCell
                className={cn(
                  'text-12 whitespace-nowrap tabular-nums',
                  row.state === 'expiring' ? 'text-warning-text' : 'text-ink-2',
                )}
              >
                {validUntilLabel(row.validUntil)}
              </TableCell>
              <TableCell className="text-right font-semibold tabular-nums">{row.hits}</TableCell>
              <TableCell>
                <StateBadge state={row.state} />
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

export function EntriesTab({
  search,
  go,
  access,
  overview,
  canDraft,
  drafting,
  onDraft,
  onEdit,
  onFull,
}: {
  search: KnowledgeSearch;
  go: (next: KnowledgeSearch) => void;
  access: KnowledgeAccess;
  overview: KnowledgeOverview | undefined;
  canDraft: boolean;
  drafting: string | null;
  onDraft: (cluster: KnowledgeGapCluster) => void;
  onEdit: (id: string) => void;
  onFull: (id: string) => void;
}) {
  const filter = entriesFilterOf(search);
  const entries = useQuery({ ...knowledgeEntriesQuery(filter), placeholderData: keepPreviousData });
  const showCards = access.tabs.includes('review');
  const reviews = useQuery({ ...knowledgeReviewsQuery, enabled: showCards });
  const gaps = useQuery({ ...knowledgeGapsQuery, enabled: access.tabs.includes('gaps') });
  const data = entries.data;
  const selectedId = search.entry ?? data?.entries[0]?.id ?? null;
  const pageCount = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const page = data?.page ?? 1;
  const filtered = hasEntryFilters(search);

  return (
    <div className="flex min-h-0 flex-1 gap-4">
      <Sidebar overview={overview} search={search} go={go} />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto pb-1">
        {overview && <ExpiringBanner overview={overview} access={access} />}
        {showCards && (
          <div className="grid grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] gap-3">
            <ReviewCard
              reviews={reviews.data}
              count={overview?.reviews ?? 0}
              onOpen={(review) => go({ tab: 'review', review })}
            />
            <GapCard
              gaps={gaps.data}
              count={overview?.gaps ?? 0}
              canDraft={canDraft}
              drafting={drafting}
              onDraft={onDraft}
              onOpen={() => go({ tab: 'gaps' })}
            />
          </div>
        )}
        <FilterRow overview={overview} search={search} go={go} />
        {entries.isError ? (
          <LoadError onRetry={() => void entries.refetch()} />
        ) : (
          <EntriesTable
            rows={data?.entries ?? null}
            overview={overview}
            selectedId={selectedId}
            onSelect={(entry) => go({ ...search, entry })}
            empty={
              <EmptyState
                compact
                icon={BookOpen}
                title={EMPTY.title}
                description={filtered ? EMPTY.filtered : EMPTY.none}
                action={
                  filtered ? (
                    <Button variant="outline" onClick={() => go(withoutFilters(search))}>
                      <X />
                      {FILTERS.clear}
                    </Button>
                  ) : undefined
                }
              />
            }
          />
        )}
        {data && data.total > 0 && (
          <div className="flex items-center justify-between gap-3">
            <span className="text-12 text-muted-foreground">{PAGER.summary(data.total)}</span>
            <div className="flex items-center gap-2">
              <DisabledReason reason={page <= 1 ? PAGER.first : null}>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={page <= 1}
                  onClick={() =>
                    go({ ...search, entry: undefined, page: page - 1 > 1 ? page - 1 : undefined })
                  }
                >
                  {PAGER.prev}
                </Button>
              </DisabledReason>
              <span className="text-12 text-ink-2 tabular-nums">
                {PAGER.position(page, pageCount)}
              </span>
              <DisabledReason reason={page >= pageCount ? PAGER.last : null}>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={page >= pageCount}
                  onClick={() => go({ ...search, entry: undefined, page: page + 1 })}
                >
                  {PAGER.next}
                </Button>
              </DisabledReason>
            </div>
          </div>
        )}
      </div>
      <EntryPreview
        entryId={selectedId}
        overview={overview}
        access={access}
        onEdit={onEdit}
        onFull={onFull}
      />
    </div>
  );
}
