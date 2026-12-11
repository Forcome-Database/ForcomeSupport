import {
  ALL_STORES_LABEL,
  gapLanguageLabels,
  gapReasonLabels,
  knowledgeLanguagesLabel,
  knowledgeLayerLabels,
  knowledgeStoresLabel,
  replyLanguages,
  type GapReason,
  type KnowledgeGapCluster,
  type KnowledgeOverview,
} from '@forcome/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ChevronDown, ChevronRight, Info, Search, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { AiBadge } from '@/components/ai-badge';
import { EmptyState } from '@/components/empty-state';
import { LoadError } from '@/components/load-error';
import { Badge, type BadgeTone } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { api, ApiRequestError } from '@/lib/api';
import { formatDayClock, formatMonthDay } from '@/lib/channel';
import { KNOWLEDGE_QUERY_KEY, knowledgeEntriesQuery, knowledgeGapsQuery } from '@/lib/knowledge';
import { dismissToast, showError, showSuccess } from '@/lib/notify';
import { ticketDetailPath } from '@/lib/pages';
import { endSessionIfUnauthenticated } from '@/lib/session';
import { dismissWithUndo, usePendingDismissals } from './gap-dismiss';
import { ClusterStatus, DraftButton } from './knowledge-badges';
import { GAPS, LINK_PICKER } from './p16-copy';

/*
 * P16「知识缺口」页签（StatesAdmin K13、StatesAdminAI K29 ④；PRD P16「处理缺口」、R-KB-04）：顶部说明（上周几个缺口聚成几类、来源、
 * 每周一聚类与自动起草的规则），超出每周上限时另有一行表头（K13 ②）；每簇一张卡——名字、×次数、站点与语言、起草状态与
 * 「关联已有条目 · 无需处理 · 重新起草（或 ✦ AI 起草条目）」，展开为每条缺口的问题、来源工单、原因与日期，以及 ✦ 草稿。
 * 第一簇默认展开（K13 ①）。只有知识库负责人能处理（contracts knowledgeAccessOf 的 gaps），其他角色只读不出按钮。
 * 正在起草的簇每 3 秒刷新一次，起草好了换成「已起草」。
 */

const DRAFTING_POLL_MS = 3_000;

/** 起草状态 → 按钮与「起草」的提交（摘要卡与本页签共用） */
export function useGapDraft() {
  const queryClient = useQueryClient();
  const [drafting, setDrafting] = useState<string | null>(null);
  const draft = useMutation({ mutationFn: (id: string) => api.draftGapCluster(id) });
  async function start(cluster: KnowledgeGapCluster) {
    const id = `gap-draft-${cluster.id}`;
    const attempt = async () => {
      await draft.mutateAsync(cluster.id);
      dismissToast(id);
      await queryClient.invalidateQueries({ queryKey: KNOWLEDGE_QUERY_KEY });
    };
    setDrafting(cluster.id);
    try {
      await attempt();
    } catch (error) {
      if (endSessionIfUnauthenticated(queryClient, error)) return;
      if (error instanceof ApiRequestError && error.status < 500) {
        void queryClient.invalidateQueries({ queryKey: KNOWLEDGE_QUERY_KEY });
        showError({ id, action: GAPS.draftFailed, error, description: '已刷新为最新内容。' });
      } else {
        showError({ id, action: GAPS.draftFailed, error, retry: attempt });
      }
    } finally {
      setDrafting(null);
    }
  }
  return { drafting, start };
}

function LinkPicker({
  cluster,
  overview,
}: {
  cluster: KnowledgeGapCluster;
  overview: KnowledgeOverview | undefined;
}) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const entries = useQuery({
    ...knowledgeEntriesQuery({ q: query.trim() || undefined, states: ['active', 'expiring'] }),
    enabled: open,
  });
  const link = useMutation({
    mutationFn: () =>
      api.linkGapCluster(cluster.id, { version: cluster.version, entryIds: picked }),
  });
  async function confirm() {
    const id = `gap-link-${cluster.id}`;
    const attempt = async () => {
      await link.mutateAsync();
      dismissToast(id);
      setOpen(false);
      await queryClient.invalidateQueries({ queryKey: KNOWLEDGE_QUERY_KEY });
      showSuccess({ title: GAPS.linked(cluster.name), description: GAPS.linkedDescription });
    };
    try {
      await attempt();
    } catch (error) {
      if (endSessionIfUnauthenticated(queryClient, error)) return;
      if (error instanceof ApiRequestError && error.status < 500) {
        setOpen(false);
        void queryClient.invalidateQueries({ queryKey: KNOWLEDGE_QUERY_KEY });
        showError({ id, action: GAPS.linkFailed, error, description: '已刷新为最新内容。' });
      } else {
        showError({ id, action: GAPS.linkFailed, error, retry: attempt });
      }
    }
  }
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setQuery('');
          setPicked([]);
        }
      }}
    >
      <PopoverTrigger asChild>
        <Button variant="text-link" size="text">
          {GAPS.link}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-0" aria-label={GAPS.link}>
        <div className="border-b p-2">
          <label className="flex h-8 items-center gap-2 rounded-md border bg-background px-2.5">
            <Search className="size-3.5 shrink-0 text-subtle-foreground" />
            <input
              autoFocus
              value={query}
              placeholder={LINK_PICKER.search}
              className="min-w-0 flex-1 bg-transparent text-12 outline-none placeholder:text-placeholder"
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
        </div>
        <ul className="max-h-64 overflow-y-auto p-1">
          {!entries.data && (
            <li className="px-3 py-2 text-12 text-muted-foreground">{LINK_PICKER.loading}</li>
          )}
          {entries.data?.entries.length === 0 && (
            <li className="px-3 py-2 text-12 text-muted-foreground">{LINK_PICKER.empty}</li>
          )}
          {entries.data?.entries.map((entry) => {
            const chosen = picked.includes(entry.id);
            return (
              <li key={entry.id}>
                <button
                  type="button"
                  aria-pressed={chosen}
                  onClick={() =>
                    setPicked((current) =>
                      chosen
                        ? current.filter((id) => id !== entry.id)
                        : current.length < 5
                          ? [...current, entry.id]
                          : current,
                    )
                  }
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.25 text-left outline-none hover:bg-accent focus-visible:bg-accent"
                >
                  <Checkbox
                    checked={chosen}
                    tabIndex={-1}
                    aria-hidden
                    className="pointer-events-none"
                  />
                  <span className="flex min-w-0 flex-1 flex-col gap-px">
                    <span className="truncate text-13 font-semibold text-foreground">
                      {entry.title}
                    </span>
                    <span className="truncate text-11 text-subtle-foreground">
                      {knowledgeLayerLabels[entry.layer]} ·{' '}
                      {knowledgeStoresLabel(entry, overview?.stores ?? [])} ·{' '}
                      {knowledgeLanguagesLabel(entry.languages)}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        <p className="border-t px-3 py-2 text-11 leading-normal text-muted-foreground">
          {LINK_PICKER.note}
        </p>
        <div className="flex items-center justify-between gap-2 border-t px-3 py-2">
          <Button variant="text-link" size="text" onClick={() => setOpen(false)}>
            {LINK_PICKER.cancel}
          </Button>
          <Button
            size="sm"
            disabled={picked.length === 0}
            loading={link.isPending}
            onClick={() => void confirm()}
          >
            {LINK_PICKER.confirm}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** 缺口原因的小标色调（原型 build_approval_kb_reports.GAP_TONE：置信度低提醒、知识错误危险、其余中性） */
const GAP_REASON_TONES: Record<GapReason, BadgeTone> = {
  intent_unknown: 'neutral',
  check_failed: 'neutral',
  knowledge_gap: 'neutral',
  rejected_knowledge_error: 'danger',
  sampled_knowledge_error: 'danger',
  low_confidence: 'warning',
  edited_facts: 'neutral',
};

/** ✦ 草稿的适用店铺：没限定写「全部店铺」，否则写店铺名，后面括号站点（K13「Forcome Direct（MX）」） */
function draftStores(
  cluster: KnowledgeGapCluster,
  overview: KnowledgeOverview | undefined,
): string {
  const ids = cluster.draft?.storeIds ?? [];
  if (ids.length === 0) return ALL_STORES_LABEL;
  const names = (overview?.stores ?? []).filter((s) => ids.includes(s.id)).map((s) => s.name);
  return `${names.join('、')}（${cluster.site}）`;
}

function ClusterCard({
  cluster,
  overview,
  canHandle,
  expanded,
  drafting,
  memberId,
  onToggle,
  onDraft,
}: {
  cluster: KnowledgeGapCluster;
  overview: KnowledgeOverview | undefined;
  canHandle: boolean;
  expanded: boolean;
  drafting: boolean;
  memberId: string;
  onToggle: () => void;
  onDraft: () => void;
}) {
  const Chevron = expanded ? ChevronDown : ChevronRight;
  const draft = cluster.draft;
  return (
    <li className="flex flex-col gap-1.5 rounded-lg border px-3 py-2.5" data-testid="gap-cluster">
      <div className="flex items-center gap-2.5">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={onToggle}
          className="flex min-w-0 flex-1 items-center gap-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Chevron className="size-4 shrink-0 text-subtle-foreground" />
          <span className="min-w-0 truncate text-13 font-bold text-foreground" title={cluster.name}>
            {cluster.name}
          </span>
          <span className="text-13 font-bold whitespace-nowrap text-ink-2 tabular-nums">
            {GAPS.count(cluster.gaps.length)}
          </span>
          <Badge tone="neutral" className="shrink-0">
            {GAPS.where(cluster.site, cluster.language)}
          </Badge>
          <ClusterStatus cluster={cluster} />
        </button>
        {canHandle && (
          <div className="flex shrink-0 items-center gap-2.5">
            <LinkPicker cluster={cluster} overview={overview} />
            <Button
              variant="text-link"
              size="text"
              onClick={() => dismissWithUndo(cluster, memberId)}
            >
              {GAPS.dismiss}
            </Button>
            <DraftButton cluster={cluster} pending={drafting} onDraft={onDraft} />
          </div>
        )}
      </div>
      {expanded && (
        <>
          <ul className="flex flex-col">
            {cluster.gaps.map((gap) => (
              <li
                key={gap.id}
                className="grid grid-cols-[minmax(0,1fr)_128px_150px_40px] items-center gap-3 border-t border-border-soft py-1.5 pl-3 text-12"
              >
                <span className="truncate text-ink-2" title={gap.question}>
                  {gap.question}
                </span>
                <Link
                  to={ticketDetailPath}
                  params={{ number: gap.ticketNumber }}
                  className="font-semibold whitespace-nowrap text-primary tabular-nums hover:underline"
                >
                  {gap.ticketNumber}
                </Link>
                <span className="min-w-0">
                  <Badge tone={GAP_REASON_TONES[gap.reason]} className="max-w-full truncate">
                    {gapReasonLabels[gap.reason]}
                  </Badge>
                </span>
                <span className="whitespace-nowrap text-muted-foreground tabular-nums">
                  {formatMonthDay(gap.at)}
                </span>
              </li>
            ))}
          </ul>
          {draft && (
            <div className="flex flex-col gap-1 rounded-lg border border-primary-line bg-primary-soft/40 px-2.5 py-2">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-12">
                <AiBadge>{GAPS.drafted(draft.automatic)}</AiBadge>
                <span className="text-muted-foreground">
                  {GAPS.draftBasis(formatDayClock(draft.at), draft.basis)}
                </span>
                <span className="text-subtle-foreground">
                  {GAPS.draftScope(
                    draft.layer,
                    draftStores(cluster, overview),
                    replyLanguages
                      .filter((l) => draft.languages.includes(l))
                      .map((l) => gapLanguageLabels[l])
                      .join('、'),
                  )}
                </span>
              </div>
              <p className="text-12 leading-[1.6] whitespace-pre-line text-ink-2">{draft.body}</p>
            </div>
          )}
        </>
      )}
    </li>
  );
}

export function GapsTab({
  overview,
  canHandle,
  memberId,
  draft,
}: {
  overview: KnowledgeOverview | undefined;
  canHandle: boolean;
  memberId: string;
  draft: ReturnType<typeof useGapDraft>;
}) {
  const gaps = useQuery({
    ...knowledgeGapsQuery,
    refetchInterval: (query) =>
      query.state.data?.clusters.some((c) => c.draftState === 'drafting')
        ? DRAFTING_POLL_MS
        : false,
  });
  const pending = usePendingDismissals();
  const [expanded, setExpanded] = useState<ReadonlySet<string> | null>(null);
  if (gaps.isError) return <LoadError onRetry={() => void gaps.refetch()} />;
  const data = gaps.data;
  if (!data) return null;
  const clusters = data.clusters.filter((c) => !pending.has(c.id));
  const open = expanded ?? new Set(clusters[0] ? [clusters[0].id] : []);
  const week = data.week;
  const overLimit = week !== null && week.drafted < week.newClusters;
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto pb-1">
      <div className="flex flex-col gap-2.5 rounded-xl border bg-card px-5 py-4 shadow-xs">
        <p className="flex items-start gap-1.5 text-12 leading-[1.6] text-muted-foreground">
          <Info className="mt-0.75 size-3.5 shrink-0 text-subtle-foreground" />
          <span>
            {week ? GAPS.intro({ ...week, at: formatDayClock(week.at) }) : GAPS.introNone}
            {data.waiting > 0 && ` ${GAPS.waiting(data.waiting)}`}
          </span>
        </p>
        {overLimit && week && (
          <div className="flex items-center gap-1.5 text-12 font-semibold text-ink-2">
            <Info className="size-3.5 shrink-0 text-subtle-foreground" />
            {GAPS.overLimit(formatDayClock(week.at), week.newClusters, week.drafted)}
          </div>
        )}
        {clusters.length === 0 ? (
          <EmptyState icon={Sparkles} title={GAPS.empty} description={GAPS.emptyDescription} />
        ) : (
          <ul className="flex flex-col gap-2.5">
            {clusters.map((cluster) => (
              <ClusterCard
                key={cluster.id}
                cluster={cluster}
                overview={overview}
                canHandle={canHandle}
                expanded={open.has(cluster.id)}
                drafting={draft.drafting === cluster.id}
                memberId={memberId}
                onToggle={() => {
                  const next = new Set(open);
                  if (next.has(cluster.id)) next.delete(cluster.id);
                  else next.add(cluster.id);
                  setExpanded(next);
                }}
                onDraft={() => void draft.start(cluster)}
              />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
