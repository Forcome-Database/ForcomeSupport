import {
  ALL_INTENTS_LABEL,
  ALL_PLATFORMS_LABEL,
  ALL_STORES_LABEL,
  intentLabels,
  intents as allIntents,
  KNOWLEDGE_RETURN_REASON_MAX,
  KNOWLEDGE_RETURN_REASON_REQUIRED,
  knowledgeBodyEdited,
  knowledgeChannelLabels,
  knowledgeChannels,
  knowledgeDraftErrors,
  knowledgeLanguageLabels,
  knowledgeLayerLabels,
  knowledgeLayers,
  replyLanguages,
  type KnowledgeAccess,
  type KnowledgeDraft,
  type KnowledgeOverview,
  type KnowledgeReview,
} from '@forcome/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { diffArrays } from 'diff';
import { Check, CircleCheck, X } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { DateField } from '@/components/date-field';
import { EmptyState } from '@/components/empty-state';
import { FieldError, FormField } from '@/components/form-field';
import { LoadError } from '@/components/load-error';
import { TicketStatusBadge } from '@/components/ticket-badges';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { api, ApiRequestError } from '@/lib/api';
import { formatDayClock, formatMonthDay } from '@/lib/channel';
import { KNOWLEDGE_QUERY_KEY, knowledgeReviewsQuery } from '@/lib/knowledge';
import { dismissToast, showError, showSuccess } from '@/lib/notify';
import { ticketDetailPath } from '@/lib/pages';
import { useCurrentMember } from '@/lib/current-member';
import { endSessionIfUnauthenticated } from '@/lib/session';
import { cn } from '@/lib/utils';
import { renewDefault } from './entry-actions';
import { CheckDropdown } from './entry-drawer';
import { ReviewTag } from './knowledge-badges';
import type { KnowledgeSearch } from './knowledge-search';
import { REVIEW, REVIEW_EMPTY } from './p16-copy';

/*
 * P16「待审核」页签（StatesAdmin K12、K2；PRD P16「审核」、R-KB-03）：左侧分给自己的待审核列表（每条带来源标签、来源与提交人），
 * 右侧审核面板——来源工单与提交人、问题（标题）、答案（正文，✦ 起草的写生成时刻与依据，可直接改，改过后主按钮由「通过」变
 * 「改后通过」）、归入、适用店铺、语言、渠道、适用意图（✦ 预填）、负责人、有效期；退回原因必填（K12 ①）。来源「建议修改」的给
 * 「现有 vs 建议」两栏对照（K12 ②，改动按句高亮：新增浅底、删去的删除线）。没有分给自己的为 K2 空状态。
 */

/**
 * 审核面板的初值（K12 ①：负责人预填审核人自己、有效期默认 1 年，PRD「通过（或改后通过）后进入检索；有效期默认 1 年」）：新的候选
 * （FAQ、缺口起草、种子起草）没定负责人的，审核人在可选负责人里就填审核人；没定有效期的填今天起 1 年。改已有条目的（建议修改、
 * 人工修改）照原样，长期有效的仍是长期。
 */
export function reviewDraftDefaults(
  draft: KnowledgeDraft,
  options: {
    readonly existing: boolean;
    readonly today: string;
    readonly memberId: string;
    readonly owners: readonly { readonly id: string }[];
  },
): KnowledgeDraft {
  if (options.existing) return draft;
  const reviewerOwns = options.owners.some((owner) => owner.id === options.memberId);
  return {
    ...draft,
    ownerId: draft.ownerId ?? (reviewerOwns ? options.memberId : null),
    validUntil: draft.validUntil ?? renewDefault(null, options.today),
  };
}

/**
 * 正文按句切开（句末标点、换行留在句子里），给「现有 vs 建议」逐句对照；英文的句点后面要跟空白或结尾才算句末
 * （「1.5 m」「v2.3」不切开）
 */
export function sentencesOf(text: string): string[] {
  return text.split(/(?<=[。！？；\n])|(?<=[.!?;])(?=\s|$)/u).filter((part) => part.length > 0);
}

/** 「现有 vs 建议」：现有一栏删去的句子划线，建议一栏新增的句子浅底 */
export function SentenceDiff({
  before,
  after,
  side,
}: {
  before: string;
  after: string;
  side: 'before' | 'after';
}) {
  const parts = diffArrays(sentencesOf(before), sentencesOf(after));
  return (
    <p className="text-13 leading-[1.6] whitespace-pre-line text-ink-2">
      {parts.map((part, index) => {
        if (side === 'before' && part.added) return null;
        if (side === 'after' && part.removed) return null;
        const text = part.value.join('');
        if (part.removed) {
          return (
            <span key={index} className="text-muted-foreground line-through">
              {text}
            </span>
          );
        }
        if (part.added) {
          return (
            <span key={index} className="rounded-xs bg-primary-soft text-primary-text">
              {text}
            </span>
          );
        }
        return <span key={index}>{text}</span>;
      })}
    </p>
  );
}

function ReviewList({
  reviews,
  selectedId,
  onSelect,
}: {
  reviews: readonly KnowledgeReview[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  return (
    <ul className="flex max-h-full w-75 shrink-0 flex-col overflow-y-auto rounded-xl border bg-card shadow-xs">
      {reviews.map((review) => {
        const selected = review.id === selectedId;
        return (
          <li key={review.id} className="border-b last:border-b-0">
            <button
              type="button"
              aria-current={selected || undefined}
              onClick={() => onSelect(review.id)}
              className={cn(
                'flex w-full flex-col gap-1.5 px-3.5 py-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring',
                selected
                  ? 'bg-primary-soft shadow-[inset_3px_0_0_var(--primary)]'
                  : 'hover:bg-accent',
              )}
            >
              <span className="line-clamp-2 text-13 font-semibold text-foreground">
                {review.draft.title}
              </span>
              <span className="flex min-w-0 items-center gap-2 text-12">
                <ReviewTag review={review} />
                <span
                  className="min-w-0 truncate font-medium text-primary"
                  title={review.reference}
                >
                  {review.reference}
                </span>
                <span className="ml-auto shrink-0 whitespace-nowrap text-muted-foreground">
                  {REVIEW.byline(review.submitter, formatMonthDay(review.submittedAt))}
                </span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function InfoRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 text-12">
      <span className="text-muted-foreground">{label}</span>
      <span className="flex min-w-0 items-center gap-2 font-semibold text-foreground">
        {children}
      </span>
    </div>
  );
}

function AiLine({ at, basis }: { at: string; basis: string }) {
  return (
    <span className="flex min-w-0 items-center gap-1 text-11 whitespace-nowrap">
      <span aria-hidden className="font-bold text-primary">
        ✦
      </span>
      <span className="shrink-0 font-semibold text-muted-foreground">{REVIEW.aiDrafted}</span>
      <span className="min-w-0 truncate text-subtle-foreground" title={basis}>
        {REVIEW.basis(formatDayClock(at), basis)}
      </span>
    </span>
  );
}

function ReviewPanel({
  review,
  overview,
  onClose,
  onDone,
}: {
  review: KnowledgeReview;
  overview: KnowledgeOverview;
  onClose: () => void;
  onDone: () => void;
}) {
  const queryClient = useQueryClient();
  const ids = useId();
  const member = useCurrentMember();
  const [draft, setDraft] = useState<KnowledgeDraft>(() =>
    reviewDraftDefaults(review.draft, {
      existing: review.existing !== null,
      today: overview.today,
      memberId: member.id,
      owners: overview.owners,
    }),
  );
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [returning, setReturning] = useState(review.source !== 'suggestion');
  const suggestion = review.source === 'suggestion' && review.existing !== null;
  const edited = knowledgeBodyEdited(review.draft.body, draft.body);
  const faq = draft.layer === 'faq';
  const update = (next: Partial<KnowledgeDraft>) => {
    setDraft((current) => ({ ...current, ...next }));
    setErrors((current) => {
      const rest = { ...current };
      for (const key of Object.keys(next)) delete rest[key];
      return rest;
    });
  };

  const approve = useMutation({
    mutationFn: () =>
      api.approveKnowledgeReview(review.id, {
        ...draft,
        version: review.version,
        existingVersion: review.existing?.version ?? null,
      }),
  });
  const reject = useMutation({
    mutationFn: () =>
      api.returnKnowledgeReview(review.id, { version: review.version, reason: reason.trim() }),
  });

  async function finished(title: string, description: string) {
    await queryClient.invalidateQueries({ queryKey: KNOWLEDGE_QUERY_KEY });
    showSuccess({ title, description });
    onDone();
  }

  function failed(id: string, action: string, error: unknown, retry: () => Promise<void>) {
    if (endSessionIfUnauthenticated(queryClient, error)) return;
    if (error instanceof ApiRequestError && error.status === 400 && error.fields) {
      setErrors(error.fields);
      return;
    }
    if (error instanceof ApiRequestError && error.status < 500) {
      void queryClient.invalidateQueries({ queryKey: KNOWLEDGE_QUERY_KEY });
      showError({ id, action, error, description: REVIEW.stale });
      return;
    }
    showError({ id, action, error, description: REVIEW.failedDescription, retry });
  }

  async function onApprove() {
    const found = knowledgeDraftErrors(draft, { today: overview.today });
    if (Object.keys(found).length > 0) {
      setErrors(found);
      return;
    }
    const id = `knowledge-approve-${review.id}`;
    const attempt = async () => {
      await approve.mutateAsync();
      dismissToast(id);
      await finished(REVIEW.approved(draft.title), REVIEW.approvedDescription);
    };
    try {
      await attempt();
    } catch (error) {
      failed(id, REVIEW.approveFailed, error, attempt);
    }
  }

  async function onReturn() {
    setReturning(true);
    if (!reason.trim()) {
      setErrors((current) => ({ ...current, reason: KNOWLEDGE_RETURN_REASON_REQUIRED }));
      return;
    }
    const id = `knowledge-return-${review.id}`;
    const attempt = async () => {
      await reject.mutateAsync();
      dismissToast(id);
      await finished(REVIEW.returned(draft.title), REVIEW.returnedDescription);
    };
    try {
      await attempt();
    } catch (error) {
      failed(id, REVIEW.returnFailed, error, attempt);
    }
  }

  const fieldId = (name: string) => `${ids}-${name}`;
  const reasonField = returning && (
    <FormField
      label={REVIEW.returnReason}
      htmlFor={fieldId('reason')}
      required
      error={errors.reason}
    >
      <div className="relative">
        <Textarea
          id={fieldId('reason')}
          value={reason}
          maxLength={KNOWLEDGE_RETURN_REASON_MAX}
          placeholder={REVIEW.returnPlaceholder}
          aria-invalid={errors.reason ? true : undefined}
          className="min-h-13 pr-16"
          onChange={(event) => {
            setReason(event.target.value);
            setErrors(({ reason: _, ...rest }) => rest);
          }}
        />
        <span
          className={cn(
            'pointer-events-none absolute right-2.5 bottom-1.5 text-11 tabular-nums',
            errors.reason ? 'text-destructive-text' : 'text-subtle-foreground',
          )}
        >
          {REVIEW.counter(reason.length)}
        </span>
      </div>
    </FormField>
  );

  return (
    <section
      aria-label={REVIEW.heading}
      data-testid="knowledge-review-panel"
      className="flex max-h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border bg-card shadow-xs"
    >
      <header className="flex shrink-0 items-center gap-2 px-4.5 pt-4 pb-2">
        <h2 className="text-15 font-semibold text-foreground">{REVIEW.heading}</h2>
        <ReviewTag review={review} />
        <span className="flex-1" />
        <Button variant="ghost" size="icon" aria-label="关闭" onClick={onClose}>
          <X />
        </Button>
      </header>
      <div className="flex min-h-0 flex-col gap-3.5 overflow-y-auto px-4.5 pb-4">
        {suggestion && review.existing ? (
          <>
            <p className="text-12 leading-normal text-muted-foreground">{REVIEW.suggestionNote}</p>
            <div className="grid grid-cols-2 gap-3">
              <div className="flex min-w-0 flex-col gap-1.5">
                <div className="flex min-w-0 items-center gap-1.5 text-12">
                  <span className="font-semibold text-foreground">{REVIEW.current}</span>
                  <span className="truncate text-muted-foreground">
                    {REVIEW.currentHead(
                      review.existing.title,
                      review.existing.version,
                      review.existing.ownerName,
                    )}
                  </span>
                </div>
                <div className="rounded-lg border bg-muted px-3 py-2.5">
                  <SentenceDiff before={review.existing.body} after={draft.body} side="before" />
                </div>
              </div>
              <div className="flex min-w-0 flex-col gap-1.5">
                <div className="flex min-w-0 items-center gap-1.5 text-12">
                  <span className="font-semibold text-foreground">{REVIEW.proposed}</span>
                  {review.ai && <AiLine at={review.ai.at} basis={review.ai.basis} />}
                </div>
                <div className="rounded-lg border px-3 py-2.5">
                  <SentenceDiff before={review.existing.body} after={draft.body} side="after" />
                </div>
              </div>
            </div>
          </>
        ) : (
          <>
            {review.ticket ? (
              <InfoRow label={REVIEW.sourceTicket}>
                <Link
                  to={ticketDetailPath}
                  params={{ number: review.ticket.number }}
                  className="text-primary tabular-nums hover:underline"
                >
                  {review.ticket.number}
                </Link>
                {review.ticket.status && <TicketStatusBadge status={review.ticket.status} />}
              </InfoRow>
            ) : (
              <InfoRow label={REVIEW.source}>
                <span className="truncate" title={review.reference}>
                  {review.reference}
                </span>
              </InfoRow>
            )}
            {review.gapTickets.length > 0 && (
              <InfoRow label={REVIEW.sourceTicket}>
                <span className="flex flex-wrap justify-end gap-x-2">
                  {review.gapTickets.map((number) => (
                    <Link
                      key={number}
                      to={ticketDetailPath}
                      params={{ number }}
                      className="text-primary tabular-nums hover:underline"
                    >
                      {number}
                    </Link>
                  ))}
                </span>
              </InfoRow>
            )}
            {review.submitter && (
              <InfoRow label={REVIEW.submitter}>
                {`${review.submitter} · ${formatDayClock(review.submittedAt)}`}
              </InfoRow>
            )}
            <div className="flex flex-col gap-1">
              <span className="text-12 font-semibold text-ink-2">
                {faq ? REVIEW.question : REVIEW.title}
              </span>
              <span className="text-14 text-foreground">{draft.title}</span>
              {errors.title && <FieldError messages={[errors.title]} />}
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor={fieldId('body')} className="flex min-w-0 items-center gap-2">
                <span className="text-12 font-semibold text-ink-2">
                  {faq ? REVIEW.answer : REVIEW.body}
                </span>
                {review.ai && <AiLine at={review.ai.at} basis={review.ai.basis} />}
                {edited && <Badge tone="warning">{REVIEW.edited}</Badge>}
              </label>
              <Textarea
                id={fieldId('body')}
                value={draft.body}
                aria-invalid={errors.body ? true : undefined}
                className={cn(
                  'field-sizing-content min-h-12 text-13 leading-[1.6]',
                  !edited &&
                    'border-transparent px-0 shadow-none hover:border-input hover:px-2.5 focus-visible:px-2.5',
                )}
                onChange={(event) => update({ body: event.target.value })}
              />
              {errors.body && <FieldError messages={[errors.body]} />}
            </div>
            <div className="grid grid-cols-2 items-start gap-x-3 gap-y-3">
              <FormField label={REVIEW.layer} htmlFor={fieldId('layer')}>
                <Select
                  value={draft.layer}
                  onValueChange={(layer) =>
                    layer && update({ layer: layer as KnowledgeDraft['layer'] })
                  }
                >
                  <SelectTrigger id={fieldId('layer')}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {knowledgeLayers.map((layer) => (
                      <SelectItem key={layer} value={layer}>
                        {knowledgeLayerLabels[layer]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </FormField>
              <FormField label={REVIEW.stores} htmlFor={fieldId('stores')}>
                <CheckDropdown
                  id={fieldId('stores')}
                  value={draft.storeIds}
                  options={overview.stores.map((s) => ({ value: s.id, label: s.name }))}
                  allLabel={ALL_STORES_LABEL}
                  onChange={(storeIds) => update({ storeIds })}
                />
              </FormField>
              <FormField
                label={REVIEW.languages}
                htmlFor={fieldId('languages')}
                error={errors.languages}
              >
                <CheckDropdown
                  id={fieldId('languages')}
                  value={draft.languages}
                  options={replyLanguages.map((l) => ({
                    value: l,
                    label: knowledgeLanguageLabels[l],
                  }))}
                  allLabel="—"
                  invalid={errors.languages !== undefined}
                  onChange={(languages) => update({ languages })}
                />
              </FormField>
              <FormField label={REVIEW.channel} htmlFor={fieldId('channel')}>
                <Select
                  value={draft.channels.length === 1 ? draft.channels[0]! : 'all'}
                  onValueChange={(value) =>
                    value &&
                    update({
                      channels:
                        value === 'all' ? [] : [value as KnowledgeDraft['channels'][number]],
                    })
                  }
                >
                  <SelectTrigger id={fieldId('channel')}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{ALL_PLATFORMS_LABEL}</SelectItem>
                    {knowledgeChannels.map((c) => (
                      <SelectItem key={c} value={c}>
                        {knowledgeChannelLabels[c]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </FormField>
              <FormField
                label={review.ai ? `${REVIEW.intents} ✦` : REVIEW.intents}
                htmlFor={fieldId('intents')}
                hint={review.ai ? REVIEW.aiPrefilled : undefined}
              >
                <CheckDropdown
                  id={fieldId('intents')}
                  value={draft.intents}
                  options={allIntents.map((i) => ({ value: i, label: intentLabels[i] }))}
                  allLabel={ALL_INTENTS_LABEL}
                  onChange={(intents) => update({ intents })}
                />
              </FormField>
              <FormField label={REVIEW.owner} htmlFor={fieldId('owner')} error={errors.ownerId}>
                <Select
                  value={draft.ownerId ?? ''}
                  onValueChange={(ownerId) => ownerId && update({ ownerId })}
                >
                  <SelectTrigger
                    id={fieldId('owner')}
                    aria-invalid={errors.ownerId ? true : undefined}
                  >
                    <SelectValue placeholder="—" />
                  </SelectTrigger>
                  <SelectContent>
                    {overview.owners.map((owner) => (
                      <SelectItem key={owner.id} value={owner.id}>
                        {owner.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </FormField>
              <FormField
                label={REVIEW.validUntil}
                htmlFor={fieldId('validUntil')}
                error={errors.validUntil}
              >
                <DateField
                  id={fieldId('validUntil')}
                  value={draft.validUntil ?? ''}
                  invalid={errors.validUntil !== undefined}
                  onChange={(validUntil) => update({ validUntil })}
                />
              </FormField>
            </div>
          </>
        )}
        {reasonField}
      </div>
      <footer className="flex shrink-0 items-center gap-3 border-t px-4.5 py-3">
        <p className="min-w-0 flex-1 text-12 leading-normal text-muted-foreground">
          {suggestion && review.existing
            ? REVIEW.suggestionFoot(review.existing.title, review.existing.version)
            : edited
              ? REVIEW.editedNote
              : REVIEW.note}
        </p>
        <Button
          variant="destructive-outline"
          loading={reject.isPending}
          onClick={() => void onReturn()}
        >
          {REVIEW.return}
        </Button>
        <Button loading={approve.isPending} onClick={() => void onApprove()}>
          {!approve.isPending && <Check />}
          {edited ? REVIEW.approveEdited : REVIEW.approve}
        </Button>
      </footer>
    </section>
  );
}

export function ReviewTab({
  search,
  go,
  overview,
}: {
  search: KnowledgeSearch;
  go: (next: KnowledgeSearch) => void;
  access: KnowledgeAccess;
  overview: KnowledgeOverview | undefined;
}) {
  const reviews = useQuery(knowledgeReviewsQuery);
  // 右侧审核面板点 × 收起，再点左侧一条重新打开
  const [closed, setClosed] = useState(false);
  if (reviews.isError) return <LoadError onRetry={() => void reviews.refetch()} />;
  const list = reviews.data;
  if (!list || !overview) return null;
  if (list.length === 0) {
    return (
      <div className="rounded-xl border bg-card shadow-xs">
        <EmptyState
          icon={CircleCheck}
          title={REVIEW_EMPTY.title}
          description={REVIEW_EMPTY.description}
          action={
            <div className="flex items-center gap-2">
              <Button variant="outline" onClick={() => go({ tab: 'gaps' })}>
                {REVIEW_EMPTY.gaps(overview.gaps)}
              </Button>
              <Button variant="ghost" onClick={() => go({ layer: 'faq' })}>
                {REVIEW_EMPTY.faq}
              </Button>
            </div>
          }
        />
      </div>
    );
  }
  const selected = list.find((r) => r.id === search.review) ?? list[0]!;
  const next = (current: KnowledgeReview) => {
    const rest = list.filter((r) => r.id !== current.id);
    go({ tab: 'review', review: rest[0]?.id });
  };
  return (
    <div className="flex min-h-0 flex-1 items-start gap-4">
      <ReviewList
        reviews={list}
        selectedId={closed ? null : selected.id}
        onSelect={(review) => {
          setClosed(false);
          go({ tab: 'review', review });
        }}
      />
      {!closed && (
        <ReviewPanel
          key={`${selected.id}-${selected.version}`}
          review={selected}
          overview={overview}
          onClose={() => setClosed(true)}
          onDone={() => next(selected)}
        />
      )}
    </div>
  );
}
