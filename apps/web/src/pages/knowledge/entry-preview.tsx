import {
  knowledgeChannelsLabel,
  knowledgeLanguagesLabel,
  knowledgeStoresLabel,
  type KnowledgeAccess,
  type KnowledgeEntry,
  type KnowledgeOverview,
} from '@forcome/contracts';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { BookOpen, ChevronRight, Link2, Pencil } from 'lucide-react';
import type { ReactNode } from 'react';
import { EmptyState } from '@/components/empty-state';
import { LoadError } from '@/components/load-error';
import { SectionLabel } from '@/components/section-label';
import { TicketStatusBadge } from '@/components/ticket-badges';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { formatMonthDay } from '@/lib/channel';
import { knowledgeEntryQuery } from '@/lib/knowledge';
import { ticketDetailPath } from '@/lib/pages';
import { useEntryActions } from './entry-actions';
import { LayerTag, StateBadge } from './knowledge-badges';
import { intentsLabel, PREVIEW, validUntilLabel } from './p16-copy';

/*
 * P16 右栏：选中条目的预览（原型 KnowledgeBase 右栏、PRD P16「右栏」）——层与状态、标题、负责人 · 更新于 · 版本；正文摘要（分条的
 * 写前几条）；适用范围（店铺、语言、渠道、意图、有效期、近 30 天命中）；引用它的最近工单；按钮：编辑 · 停用（或重新启用）· 查看全文。
 * 能编辑这一层的才有编辑与停用（坐席只读只有「查看全文」，K29 ③）。
 */

/**
 * 正文分条（原型 KnowledgeBase 右栏「正文摘要」：一行一条、编号）：多行的每行一条，行首自带的「1.」「2、」去掉；只有一行且不是
 * 「1. …」的整段照写（null）
 */
export function numberedItems(body: string): string[] | null {
  const lines = body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const numbered = /^\d+[.、)]\s*/;
  if (lines.length === 0 || (lines.length === 1 && !numbered.test(lines[0]!))) return null;
  return lines.map((line) => line.replace(numbered, ''));
}

const SUMMARY_ITEMS = 4;

/** 正文的条目（预览只写前几条；全文抽屉写全部） */
export function BodyText({ body, limit }: { body: string; limit?: number }) {
  const items = numberedItems(body);
  if (!items) {
    return (
      <p
        className={`text-13 leading-[1.6] whitespace-pre-line text-ink-2 ${limit ? 'line-clamp-8' : ''}`}
      >
        {body}
      </p>
    );
  }
  const shown = limit ? items.slice(0, limit) : items;
  return (
    <ol className="flex flex-col gap-1.5">
      {shown.map((item, index) => (
        <li key={index} className="flex gap-2 text-13 leading-[1.6] text-ink-2">
          <span className="w-3.5 shrink-0 font-semibold text-muted-foreground">{index + 1}.</span>
          <span className="min-w-0 flex-1">{item}</span>
        </li>
      ))}
    </ol>
  );
}

function ScopeRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 text-12">
      <span className="shrink-0 text-muted-foreground">{label}</span>
      <span className="min-w-0 text-right font-semibold text-foreground">{children}</span>
    </div>
  );
}

/** 适用范围（预览与全文抽屉共用） */
export function EntryScope({
  entry,
  overview,
}: {
  entry: KnowledgeEntry;
  overview: KnowledgeOverview | undefined;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <ScopeRow label={PREVIEW.store}>
        {knowledgeStoresLabel(entry, overview?.stores ?? [])}
      </ScopeRow>
      <ScopeRow label={PREVIEW.language}>{knowledgeLanguagesLabel(entry.languages)}</ScopeRow>
      <ScopeRow label={PREVIEW.channel}>{knowledgeChannelsLabel(entry.channels)}</ScopeRow>
      <ScopeRow label={PREVIEW.intent}>{intentsLabel(entry.intents)}</ScopeRow>
      <ScopeRow label={PREVIEW.validUntil}>
        <span className="tabular-nums">{validUntilLabel(entry.validUntil)}</span>
      </ScopeRow>
      <ScopeRow label={PREVIEW.hits}>{PREVIEW.hitsValue(entry.hits)}</ScopeRow>
    </div>
  );
}

/** 条目的头：层与状态、标题、负责人 · 更新于 · 版本（预览与全文抽屉共用） */
export function EntryHead({ entry }: { entry: KnowledgeEntry }) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <LayerTag layer={entry.layer} />
        <StateBadge state={entry.state} />
        {entry.linkedByGap && (
          <Badge tone="info">
            <Link2 className="size-3" strokeWidth={2} />
            {PREVIEW.linkedByGap}
          </Badge>
        )}
      </div>
      <h2 className="text-16 leading-snug font-bold text-foreground">{entry.title}</h2>
      <p className="text-12 text-muted-foreground">
        {PREVIEW.meta(entry.owner?.name ?? null, formatMonthDay(entry.updatedAt), entry.version)}
      </p>
      {entry.pendingReview && (
        <p className="rounded-md bg-warning-soft px-2 py-1 text-12 text-warning-text">
          {PREVIEW.pendingReview}
        </p>
      )}
    </div>
  );
}

function Citations({ entry }: { entry: KnowledgeEntry }) {
  return (
    <div className="flex flex-col gap-2">
      <SectionLabel as="div">{PREVIEW.citations}</SectionLabel>
      {entry.citations.length === 0 ? (
        <p className="text-12 text-muted-foreground">{PREVIEW.noCitations}</p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {entry.citations.map((citation) => (
            <li key={citation.ticketNumber} className="flex items-center gap-2 text-12">
              <Link
                to={ticketDetailPath}
                params={{ number: citation.ticketNumber }}
                className="font-semibold whitespace-nowrap text-primary tabular-nums hover:underline"
              >
                {citation.ticketNumber}
              </Link>
              <span className="min-w-0 flex-1 truncate text-ink-2">{citation.customerName}</span>
              <TicketStatusBadge status={citation.status} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function EntryPreview({
  entryId,
  overview,
  access,
  onEdit,
  onFull,
}: {
  entryId: string | null;
  overview: KnowledgeOverview | undefined;
  access: KnowledgeAccess;
  onEdit: (id: string) => void;
  onFull: (id: string) => void;
}) {
  const entry = useQuery({ ...knowledgeEntryQuery(entryId ?? ''), enabled: entryId !== null });
  const actions = useEntryActions();
  const data = entry.data;
  let content: ReactNode;
  if (entryId === null) {
    content = <EmptyState compact icon={BookOpen} title={PREVIEW.none} />;
  } else if (entry.isError) {
    content = <LoadError onRetry={() => void entry.refetch()} />;
  } else if (!data) {
    content = null;
  } else {
    const editable = access.edit.includes(data.layer);
    content = (
      <>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4.5 pt-4 pb-3">
          <EntryHead entry={data} />
          <div className="flex flex-col gap-2 border-t pt-3.5">
            <SectionLabel as="div">{PREVIEW.summary}</SectionLabel>
            <BodyText body={data.body} limit={SUMMARY_ITEMS} />
          </div>
          <div className="flex flex-col gap-2 border-t pt-3.5">
            <SectionLabel as="div">{PREVIEW.scope}</SectionLabel>
            <EntryScope entry={data} overview={overview} />
          </div>
          <div className="border-t pt-3.5">
            <Citations entry={data} />
          </div>
        </div>
        <div className="flex items-center gap-2 border-t px-4.5 py-3">
          {editable && (
            <>
              <Button variant="outline" size="sm" onClick={() => onEdit(data.id)}>
                <Pencil />
                {PREVIEW.edit}
              </Button>
              {data.state === 'archived' ? (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={actions.pending}
                  onClick={() => void actions.restore(data)}
                >
                  {PREVIEW.restore}
                </Button>
              ) : (
                <Button
                  variant="destructive-outline"
                  size="sm"
                  disabled={actions.pending}
                  onClick={() => void actions.archive(data)}
                >
                  {PREVIEW.archive}
                </Button>
              )}
            </>
          )}
          <span className="flex-1" />
          <Button variant="text-link" size="text" onClick={() => onFull(data.id)}>
            {PREVIEW.full}
            <ChevronRight className="size-3.5" />
          </Button>
        </div>
      </>
    );
  }
  return (
    <aside
      aria-label={data?.title}
      data-testid="entry-preview"
      className="flex min-h-0 w-84 shrink-0 flex-col overflow-hidden rounded-xl border bg-card shadow-xs"
    >
      {content}
    </aside>
  );
}
