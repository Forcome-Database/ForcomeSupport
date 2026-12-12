import {
  intentLabels,
  intents,
  intentSchema,
  type InstructionDetail,
  type InstructionExample,
  type InstructionIntentItem,
  type InstructionSuggestion,
  type InstructionVersion,
  type Intent,
} from '@forcome/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { History, Upload } from 'lucide-react';
import { useState } from 'react';
import { DisabledReason } from '@/components/disabled-reason';
import { LoadError } from '@/components/load-error';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { api, ApiRequestError } from '@/lib/api';
import { CHANNEL_QUERY_KEY, formatMonthDay, storeOptionsQuery } from '@/lib/channel';
import {
  INSTRUCTIONS_QUERY_KEY,
  instructionDetailQuery,
  instructionIntentsQuery,
  instructionPublishCheckQuery,
  instructionSuggestionsQuery,
} from '@/lib/instructions';
import { showError, showSuccess } from '@/lib/notify';
import { pages } from '@/lib/pages';
import { cn } from '@/lib/utils';
import {
  AddExampleDialog,
  HistoryDialog,
  PublishConfirmDialog,
  rollbackCopy,
} from './instruction-dialogs';
import { InstructionSectionsColumn, type DraftPatch } from './instruction-sections';
import { PublishNote, StructuredCard, SuggestionsCard } from './instruction-side';
import { A11Y, HEADER, INTENT_LIST, PUBLISH_CONFIRM, RESULT } from './k21-copy';

/*
 * P19 处理规则 ·「处理说明」页签（原型 StatesAdmin K21、补充小样 ③；PRD P19「页签「处理说明」」、R-ST-04、R-KB-05；合并期待办 43）：
 * 左栏 12 个意图（每项写全局发布版本，有草稿标「草稿 vN 未发布」），右边所选意图在所选范围（「全部店铺」或某店铺）的处理说明：
 * 头部版本行与店铺下拉、「历史版本与对比」、「发布 vN」（发布门没过置灰、悬停写原因）；中间五段与正反例（段落旁 ✎ 改了存草稿）；
 * 右栏 ✦ 本周修改建议、结构化部分（只读）与发布说明。回归样例卡由第 44 张接上。
 * 意图与店铺写在地址栏（?intent=、?store=），P18「覆盖项」的「处理说明 N」点进来直接打开该店铺。
 * 店铺下拉照原型只列「全部店铺」与各店铺（协调者 2026-12-11 ①：平台层界面与接口以后一起加）。
 */

const SAVE_TOAST = 'instruction-save';
const PUBLISH_TOAST = 'instruction-publish';
const SUGGESTION_TOAST = 'instruction-suggestion';
const ALL_STORES = 'all';

function IntentListItem({
  item,
  selected,
  onSelect,
}: {
  item: InstructionIntentItem;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={selected ? 'true' : undefined}
      className={cn(
        'flex flex-col gap-px rounded-md px-2.5 py-1.75 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring',
        selected ? 'bg-primary-soft shadow-[inset_3px_0_0_var(--primary)]' : 'hover:bg-accent',
      )}
      data-testid="instruction-intent"
    >
      <span
        className={cn(
          'text-13 whitespace-nowrap',
          selected ? 'font-bold text-primary-text' : 'font-medium text-ink-2',
        )}
      >
        {intentLabels[item.intent]}
      </span>
      <span className="flex items-center gap-1.5">
        <span
          className={cn(
            'text-11 whitespace-nowrap',
            selected ? 'text-primary-text' : 'text-subtle-foreground',
          )}
        >
          {item.publishedNo !== null
            ? INTENT_LIST.published(item.publishedNo)
            : INTENT_LIST.unpublished}
        </span>
        {item.draftNo !== null && <Badge tone="warning">{INTENT_LIST.draft(item.draftNo)}</Badge>}
      </span>
    </button>
  );
}

function IntentList({
  items,
  selected,
  onSelect,
}: {
  items: readonly InstructionIntentItem[];
  selected: Intent;
  onSelect: (intent: Intent) => void;
}) {
  return (
    <nav
      aria-label={A11Y.intents}
      className="flex w-59 shrink-0 flex-col gap-2 rounded-xl border bg-card px-2 py-3 shadow-xs"
    >
      <div className="flex items-center gap-1.5 px-1">
        <span className="text-12 font-semibold tracking-[0.03em] text-muted-foreground">
          {INTENT_LIST.title}
        </span>
        <span className="text-12 whitespace-nowrap text-subtle-foreground">
          {INTENT_LIST.count(items.length)}
        </span>
      </div>
      <div className="flex flex-col gap-px">
        {items.map((item) => (
          <IntentListItem
            key={item.intent}
            item={item}
            selected={item.intent === selected}
            onSelect={() => onSelect(item.intent)}
          />
        ))}
      </div>
    </nav>
  );
}

/** 等意图列表时（超过 300ms 由 Skeleton 自己淡入）：左栏 12 行与右边的头部、三张卡 */
function TabSkeleton() {
  return (
    <div aria-busy className="flex items-start gap-4">
      <div className="flex w-59 shrink-0 flex-col gap-2 rounded-xl border bg-card px-3 py-3 shadow-xs">
        {Array.from({ length: 12 }, (_, i) => (
          <Skeleton key={i} className="h-8 w-full" />
        ))}
      </div>
      <BodySkeleton />
    </div>
  );
}

function BodySkeleton() {
  return (
    <div aria-busy className="flex min-w-0 flex-1 flex-col gap-3.5">
      <Skeleton className="h-6 w-[30%]" />
      <div className="flex items-start gap-4">
        <div className="flex min-w-0 flex-1 flex-col gap-2.5">
          {Array.from({ length: 3 }, (_, i) => (
            <Skeleton key={i} className="h-24 w-full rounded-xl" />
          ))}
        </div>
        <Skeleton className="h-48 w-100 shrink-0 rounded-xl" />
      </div>
    </div>
  );
}

/** 失败浮层的说明：别人先改过（409）时写清楚要刷新，其余写「修改还在」 */
function failureDescription(error: unknown): string {
  return error instanceof ApiRequestError && error.code === 'optimistic_lock'
    ? '已刷新为最新内容，请在最新内容上再改。'
    : RESULT.failedDescription;
}

/** 所选意图在所选范围的处理说明：头部、五段与正反例、右栏 */
function InstructionBody({
  intent,
  storeId,
  globalItem,
  stores,
  onStoreChange,
}: {
  intent: Intent;
  storeId: string | null;
  globalItem: InstructionIntentItem;
  stores: readonly { id: string; name: string }[];
  onStoreChange: (storeId: string | null) => void;
}) {
  const queryClient = useQueryClient();
  const detailQuery = instructionDetailQuery(intent, storeId);
  const detail = useQuery(detailQuery);
  const suggestions = useQuery(instructionSuggestionsQuery(intent));
  const draft = detail.data?.draft ?? null;
  const check = useQuery({
    ...instructionPublishCheckQuery(intent, storeId, { draftVersion: draft?.version ?? 0 }),
    enabled: draft !== null,
  });
  const [confirmPublish, setConfirmPublish] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(0);
  const [rollbackTarget, setRollbackTarget] = useState<InstructionVersion | null>(null);
  const rollbackCheck = useQuery({
    ...instructionPublishCheckQuery(intent, storeId, { versionId: rollbackTarget?.id ?? '' }),
    enabled: rollbackTarget !== null,
  });
  const scope = { platform: null, storeId };

  /** 改了处理说明之后：本意图这一范围换成接口返回的，其余（左栏、历史版本、发布门、P18 覆盖项计数）重新取 */
  function refreshAfter(next: InstructionDetail) {
    queryClient.setQueryData(detailQuery.queryKey, next);
    void queryClient.invalidateQueries({ queryKey: INSTRUCTIONS_QUERY_KEY });
    if (storeId !== null) void queryClient.invalidateQueries({ queryKey: CHANNEL_QUERY_KEY });
  }

  function onConflict(error: unknown) {
    if (error instanceof ApiRequestError && error.status === 409) {
      void queryClient.invalidateQueries({ queryKey: INSTRUCTIONS_QUERY_KEY });
    }
  }

  const save = useMutation({
    mutationFn: (patch: DraftPatch) =>
      api.saveInstructionDraft(intent, {
        scope,
        draftVersion: detail.data?.draft?.version ?? null,
        ...(patch.sections && { sections: patch.sections }),
        ...(patch.overrides && { overrides: patch.overrides }),
        ...(patch.examples && { examples: [...patch.examples] }),
      }),
    onSuccess: (next) => {
      refreshAfter(next);
      showSuccess({
        title: RESULT.savedTitle(next.draft?.versionNo ?? 0),
        description: RESULT.savedDescription,
      });
    },
    onError: (error) => {
      onConflict(error);
      showError({
        id: SAVE_TOAST,
        action: RESULT.saveAction,
        error,
        description: failureDescription(error),
      });
    },
  });

  const publish = useMutation({
    mutationFn: (target: { id: string; version: number }) =>
      api.publishInstructions(intent, { scope, draftId: target.id, draftVersion: target.version }),
    onSuccess: (next) => {
      setConfirmPublish(false);
      refreshAfter(next);
      const no = next.published?.versionNo ?? 0;
      showSuccess({
        title: RESULT.publishedTitle(no),
        description: RESULT.publishedDescription(intent, no),
      });
    },
    onError: (error) => {
      setConfirmPublish(false);
      onConflict(error);
      showError({
        id: PUBLISH_TOAST,
        action: RESULT.publishAction,
        error,
        description: failureDescription(error),
      });
    },
  });

  const rollback = useMutation({
    mutationFn: (input: { target: InstructionVersion; publishedId: string }) =>
      api.rollbackInstructions(intent, {
        scope,
        toVersionId: input.target.id,
        publishedId: input.publishedId,
      }),
    onSuccess: (next, input) => {
      setRollbackTarget(null);
      refreshAfter(next);
      showSuccess({
        title: RESULT.rolledBackTitle(input.target.versionNo),
        description: RESULT.rolledBackDescription(next.published?.versionNo ?? 0),
      });
    },
    onError: (error) => {
      setRollbackTarget(null);
      onConflict(error);
      showError({
        id: PUBLISH_TOAST,
        action: RESULT.rollbackAction,
        error,
        description: failureDescription(error),
      });
    },
  });

  /** 采纳写进的全局草稿号：已有草稿为它，没有为下一个号 */
  const adoptDraftNo = globalItem.draftNo ?? (globalItem.publishedNo ?? 0) + 1;
  const decide = useMutation({
    mutationFn: (input: { item: InstructionSuggestion; decision: 'adopt' | 'ignore' }) =>
      api.decideInstructionSuggestion(input.item.id, input.decision),
    onSuccess: (next, input) => {
      queryClient.setQueryData(instructionSuggestionsQuery(intent).queryKey, next);
      if (input.decision === 'adopt')
        void queryClient.invalidateQueries({ queryKey: INSTRUCTIONS_QUERY_KEY });
      showSuccess({
        title: input.decision === 'adopt' ? RESULT.adoptedTitle(adoptDraftNo) : RESULT.ignoredTitle,
        description: RESULT.decidedDescription,
      });
    },
    onError: (error, input) => {
      if (error instanceof ApiRequestError && error.status === 409) {
        void queryClient.invalidateQueries({
          queryKey: instructionSuggestionsQuery(intent).queryKey,
        });
      }
      showError({
        id: SUGGESTION_TOAST,
        action: input.decision === 'adopt' ? RESULT.adoptAction : RESULT.ignoreAction,
        error,
        description: RESULT.failedDescription,
      });
    },
  });

  async function saveDraft(patch: DraftPatch): Promise<boolean> {
    try {
      await save.mutateAsync(patch);
      return true;
    } catch {
      return false;
    }
  }

  async function addExample(example: InstructionExample) {
    if (!detail.data) return;
    if (await saveDraft({ examples: [...detail.data.examples, example] })) setAddOpen(0);
  }

  if (detail.isError) return <LoadError onRetry={() => void detail.refetch()} />;
  if (!detail.data) return <BodySkeleton />;
  const data = detail.data;
  const published = data.published;
  const storeName = data.storeName;
  const nextNo = draft?.versionNo ?? (published?.versionNo ?? 0) + 1;
  const publishReason =
    draft === null
      ? HEADER.noDraft
      : check.data
        ? check.data.gate.outcome === 'passed'
          ? null
          : (check.data.gate.reason ?? HEADER.checking)
        : check.isError
          ? check.error.message
          : HEADER.checking;

  const publishedChip = published
    ? HEADER.published(
        published.versionNo,
        formatMonthDay(published.publishedAt ?? published.updatedAt),
        published.publishedBy,
      )
    : storeName !== null
      ? HEADER.noStoreVersion
      : HEADER.initial;

  const rollbackTexts =
    rollbackTarget && published
      ? rollbackCopy(intent, rollbackTarget, published, published.versionNo + 1, storeName)
      : null;

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-3.5" data-testid="instruction-body">
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-16 leading-normal font-bold text-foreground">
              {intentLabels[intent]}
            </h2>
            <Badge tone="neutral" data-testid="instruction-published">
              {publishedChip}
            </Badge>
            {draft && (
              <Badge tone="warning" dot data-testid="instruction-draft">
                {HEADER.draft(draft.versionNo)}
              </Badge>
            )}
          </div>
          <p className="text-12 leading-normal text-muted-foreground">
            {draft ? HEADER.editing(draft.versionNo) : HEADER.idle(nextNo)}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-3">
          <div className="flex items-center gap-1.5">
            <span className="text-12 whitespace-nowrap text-muted-foreground">{HEADER.store}</span>
            <Select
              value={storeId ?? ALL_STORES}
              onValueChange={(value) => onStoreChange(value === ALL_STORES ? null : value)}
            >
              <SelectTrigger className="w-42" aria-label={A11Y.store}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL_STORES}>{HEADER.allStores}</SelectItem>
                {stores.map((store) => (
                  <SelectItem key={store.id} value={store.id}>
                    {store.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Button variant="text-link" size="text" onClick={() => setHistoryOpen(true)}>
            {HEADER.history}
            <History className="size-3.5" />
          </Button>
          <DisabledReason reason={publishReason}>
            <Button disabled={publishReason !== null} onClick={() => setConfirmPublish(true)}>
              <Upload />
              {HEADER.publish(nextNo)}
            </Button>
          </DisabledReason>
        </div>
      </div>

      <div className="flex items-start gap-4">
        <InstructionSectionsColumn
          detail={data}
          saving={save.isPending}
          onSave={saveDraft}
          onAddExample={() => setAddOpen((n) => n + 1)}
        />
        <div className="flex w-100 shrink-0 flex-col gap-3">
          {suggestions.data?.suggestions && (
            <SuggestionsCard
              suggestions={suggestions.data.suggestions}
              draftNo={adoptDraftNo}
              busyId={decide.isPending ? (decide.variables?.item.id ?? null) : null}
              onDecide={(item, decision) => decide.mutate({ item, decision })}
              onShowGlobal={storeId ? () => onStoreChange(null) : null}
            />
          )}
          <StructuredCard rows={data.structured} />
          <PublishNote />
        </div>
      </div>

      <PublishConfirmDialog
        open={confirmPublish}
        title={PUBLISH_CONFIRM.title(intent, nextNo, storeName)}
        description={PUBLISH_CONFIRM.description}
        regression={PUBLISH_CONFIRM.regressionPassed(nextNo)}
        check={check.data ?? null}
        checkError={check.error?.message ?? null}
        confirm={PUBLISH_CONFIRM.confirm(nextNo)}
        pending={publish.isPending}
        onOpenChange={setConfirmPublish}
        onConfirm={() => draft && publish.mutate({ id: draft.id, version: draft.version })}
      />
      {rollbackTarget && rollbackTexts && published && (
        <PublishConfirmDialog
          open
          title={rollbackTexts.title}
          description={rollbackTexts.description}
          regression={rollbackTexts.regression}
          check={rollbackCheck.data ?? null}
          checkError={rollbackCheck.error?.message ?? null}
          confirm={rollbackTexts.confirm}
          pending={rollback.isPending}
          onOpenChange={(open) => !open && setRollbackTarget(null)}
          onConfirm={() => rollback.mutate({ target: rollbackTarget, publishedId: published.id })}
        />
      )}
      <HistoryDialog
        key={`${intent}:${storeId ?? ''}`}
        open={historyOpen}
        intent={intent}
        storeId={storeId}
        storeName={storeName}
        onOpenChange={setHistoryOpen}
        onRollback={(version) => {
          setHistoryOpen(false);
          setRollbackTarget(version);
        }}
      />
      {addOpen > 0 && (
        <AddExampleDialog
          key={addOpen}
          open
          intent={intent}
          examples={data.examples}
          pending={save.isPending}
          onOpenChange={(open) => !open && setAddOpen(0)}
          onAdd={(example) => void addExample(example)}
        />
      )}
    </div>
  );
}

/** 「处理说明」页签 */
export function InstructionsTab({
  intent: intentParam,
  store: storeParam,
}: {
  intent: string | undefined;
  store: string | undefined;
}) {
  const navigate = useNavigate();
  const list = useQuery(instructionIntentsQuery);
  const stores = useQuery(storeOptionsQuery);

  if (list.isError) return <LoadError onRetry={() => void list.refetch()} />;
  if (!list.data) return <TabSkeleton />;
  const items = list.data.items;
  const parsed = intentSchema.safeParse(intentParam);
  const intent: Intent = parsed.success ? parsed.data : (items[0]?.intent ?? intents[0]);
  const globalItem = items.find((item) => item.intent === intent) ?? {
    intent,
    publishedNo: null,
    draftNo: null,
  };
  const storeList = stores.data ?? [];
  const storeId = storeParam && storeList.some((s) => s.id === storeParam) ? storeParam : null;

  function go(next: { intent?: Intent; store?: string | null }) {
    void navigate({
      to: pages.settingsRules.path,
      search: (prev) => ({
        ...prev,
        tab: 'instructions' as const,
        intent: next.intent ?? intent,
        store: next.store === undefined ? (storeId ?? undefined) : (next.store ?? undefined),
      }),
      replace: true,
    });
  }

  return (
    <div className="flex items-start gap-4">
      <IntentList items={items} selected={intent} onSelect={(next) => go({ intent: next })} />
      {storeParam && !stores.data && !stores.isError ? (
        <BodySkeleton />
      ) : (
        <InstructionBody
          key={`${intent}:${storeId ?? ''}`}
          intent={intent}
          storeId={storeId}
          globalItem={globalItem}
          stores={storeList}
          onStoreChange={(next) => go({ store: next })}
        />
      )}
    </div>
  );
}
