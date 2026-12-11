import {
  ALL_INTENTS_LABEL,
  ALL_PLATFORMS_LABEL,
  ALL_STORES_LABEL,
  intentLabels,
  intents as allIntents,
  KNOWLEDGE_BODY_MAX,
  KNOWLEDGE_TITLE_MAX,
  knowledgeChannelLabels,
  knowledgeChannels,
  knowledgeDraftErrors,
  knowledgeLanguageLabels,
  knowledgeLayerLabels,
  replyLanguages,
  type Intent,
  type KnowledgeAccess,
  type KnowledgeChannel,
  type KnowledgeDraft,
  type KnowledgeEntry,
  type KnowledgeLayer,
  type KnowledgeOverview,
  type ReplyLanguage,
} from '@forcome/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, Pencil } from 'lucide-react';
import { useId, useState, type Ref } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { DateField } from '@/components/date-field';
import {
  EditConflictAlert,
  OverwriteDialog,
  type EditConflictInfo,
} from '@/components/edit-conflict';
import { FormField, useFocusField } from '@/components/form-field';
import { LoadError } from '@/components/load-error';
import { SectionLabel } from '@/components/section-label';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { controlClass, Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Sheet, SheetBody, SheetContent, SheetFooter, SheetHeader } from '@/components/ui/sheet';
import { Textarea } from '@/components/ui/textarea';
import { UnsavedChangesDialog } from '@/components/unsaved-changes-dialog';
import { api, ApiRequestError } from '@/lib/api';
import { formatClock } from '@/lib/channel';
import { KNOWLEDGE_QUERY_KEY, knowledgeEntryQuery } from '@/lib/knowledge';
import { dismissToast, showError, showSuccess } from '@/lib/notify';
import { endSessionIfUnauthenticated } from '@/lib/session';
import { cn } from '@/lib/utils';
import { renewDefault } from './entry-actions';
import { BodyText, EntryHead, EntryScope } from './entry-preview';
import { ENTRY_DRAWER, FULL, LEAVE, PREVIEW, TOGGLE } from './p16-copy';

/*
 * K29 ② 新建或编辑条目的右侧抽屉（PRD P16「操作」）：层与负责人（同一行）、标题、正文、适用店铺、语言、渠道、有效期（政策规则必填，
 * 新建默认 1 年）、适用意图（默认全部意图）。保存前按 contracts 的 knowledgeDraftErrors 校验（与服务端同一套），错误写在字段下方并
 * 定位到第一个；服务端的 400 同样落到字段。政策规则保存后进待审核（旧版继续生效）。版本冲突给 G7 横幅；有未保存的输入时关闭先确认（G8）。
 * 不是政策规则的可以「长期有效」（有效期为空，代理自拟的勾选）。写法照 K24 模板抽屉（template-drawer.tsx）。
 */

export type EntryDrawerTarget = { mode: 'create' } | { mode: 'edit'; id: string };

type ChannelChoice = 'all' | KnowledgeChannel;

interface EntryFormValues {
  layer: KnowledgeLayer;
  ownerId: string | null;
  title: string;
  body: string;
  storeIds: string[];
  languages: ReplyLanguage[];
  channel: ChannelChoice;
  validUntil: string | null;
  intents: Intent[];
}

const FIELDS = [
  'layer',
  'ownerId',
  'title',
  'body',
  'storeIds',
  'languages',
  'channel',
  'validUntil',
  'intents',
] as const;
type EntryField = (typeof FIELDS)[number];

const FIELD_NAMES: Record<EntryField, string> = {
  layer: ENTRY_DRAWER.labels.layer,
  ownerId: ENTRY_DRAWER.labels.owner,
  title: ENTRY_DRAWER.labels.title,
  body: ENTRY_DRAWER.labels.body,
  storeIds: ENTRY_DRAWER.labels.stores,
  languages: ENTRY_DRAWER.labels.languages,
  channel: ENTRY_DRAWER.labels.channel,
  validUntil: ENTRY_DRAWER.labels.validUntil,
  intents: ENTRY_DRAWER.labels.intents,
};

function formOf(entry: KnowledgeEntry): EntryFormValues {
  return {
    layer: entry.layer,
    ownerId: entry.owner?.id ?? null,
    title: entry.title,
    body: entry.body,
    storeIds: [...entry.storeIds],
    languages: [...entry.languages],
    channel: entry.channels.length === 1 ? entry.channels[0]! : 'all',
    validUntil: entry.validUntil,
    intents: [...entry.intents],
  };
}

function emptyForm(layer: KnowledgeLayer, ownerId: string | null, today: string): EntryFormValues {
  return {
    layer,
    ownerId,
    title: '',
    body: '',
    storeIds: [],
    languages: ['en', 'es'],
    channel: 'all',
    validUntil: renewDefault(null, today),
    intents: [],
  };
}

function draftOf(values: EntryFormValues): KnowledgeDraft {
  return {
    layer: values.layer,
    ownerId: values.ownerId,
    title: values.title.trim(),
    body: values.body.trim(),
    storeIds: values.storeIds,
    languages: replyLanguages.filter((l) => values.languages.includes(l)),
    channels: values.channel === 'all' ? [] : [values.channel],
    validUntil: values.validUntil,
    intents: allIntents.filter((i) => values.intents.includes(i)),
  };
}

/** 两版之间改了哪些项（G7 横幅「改了哪些项」） */
function changedFields(a: EntryFormValues, b: EntryFormValues): string[] {
  return FIELDS.filter((field) => JSON.stringify(a[field]) !== JSON.stringify(b[field])).map(
    (field) => FIELD_NAMES[field],
  );
}

/**
 * 多选下拉（写法同 K24 模板抽屉的「适用店铺」）：没选写 allLabel（有「全部」一项的），选了写名字（顿号连起，放不下截断）；
 * 没有「全部」一项的（语言）没选时写占位
 */
export function CheckDropdown<T extends string>({
  id,
  value,
  options,
  allLabel,
  placeholder = '',
  invalid = false,
  onChange,
  ref,
}: {
  id: string;
  value: readonly T[];
  options: readonly { readonly value: T; readonly label: string }[];
  allLabel?: string;
  placeholder?: string;
  invalid?: boolean;
  onChange: (next: T[]) => void;
  ref?: Ref<HTMLButtonElement>;
}) {
  const shown =
    value.length === 0
      ? (allLabel ?? placeholder)
      : options
          .filter((o) => value.includes(o.value))
          .map((o) => o.label)
          .join('、');
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          ref={ref}
          id={id}
          type="button"
          aria-invalid={invalid || undefined}
          className={cn(controlClass, 'flex items-center justify-between gap-2 px-2.5 text-left')}
        >
          <span
            className={cn(
              'min-w-0 truncate',
              value.length === 0 && !allLabel && 'text-placeholder',
            )}
            title={shown}
          >
            {shown}
          </span>
          <ChevronDown className="size-3.5 shrink-0 text-subtle-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="max-h-72 w-(--radix-dropdown-menu-trigger-width) overflow-y-auto"
      >
        {allLabel !== undefined && (
          <DropdownMenuCheckboxItem
            checked={value.length === 0}
            onCheckedChange={(checked) => {
              if (checked) onChange([]);
            }}
          >
            {allLabel}
          </DropdownMenuCheckboxItem>
        )}
        {options.map((option) => (
          <DropdownMenuCheckboxItem
            key={option.value}
            checked={value.includes(option.value)}
            onSelect={(event) => event.preventDefault()}
            onCheckedChange={(checked) =>
              onChange(
                checked
                  ? options
                      .map((o) => o.value)
                      .filter((v) => v === option.value || value.includes(v))
                  : value.filter((v) => v !== option.value),
              )
            }
          >
            {option.label}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function EntryDrawer({
  target,
  overview,
  access,
  memberId,
  onClose,
}: {
  target: EntryDrawerTarget | null;
  overview: KnowledgeOverview | undefined;
  access: KnowledgeAccess;
  memberId: string;
  onClose: () => void;
}) {
  const entry = useQuery({
    ...knowledgeEntryQuery(target?.mode === 'edit' ? target.id : ''),
    enabled: target?.mode === 'edit',
    staleTime: 0,
  });
  if (!target || !overview) return null;
  if (target.mode === 'edit' && !entry.data) {
    if (!entry.isError) return null;
    return (
      <Sheet open onOpenChange={(open) => !open && onClose()}>
        <SheetContent className="w-115">
          <SheetHeader title={ENTRY_DRAWER.editTitle} />
          <SheetBody>
            <LoadError onRetry={() => void entry.refetch()} />
          </SheetBody>
        </SheetContent>
      </Sheet>
    );
  }
  return (
    <EntryDrawerContent
      key={target.mode === 'edit' ? target.id : 'create'}
      base={target.mode === 'edit' ? entry.data! : null}
      overview={overview}
      access={access}
      memberId={memberId}
      onClose={onClose}
    />
  );
}

function EntryDrawerContent({
  base: initial,
  overview,
  access,
  memberId,
  onClose,
}: {
  base: KnowledgeEntry | null;
  overview: KnowledgeOverview;
  access: KnowledgeAccess;
  memberId: string;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const ids = useId();
  const fieldId = (name: EntryField) => `${ids}-${name}`;
  const [base, setBase] = useState<KnowledgeEntry | null>(initial);
  const [conflict, setConflict] = useState<(EditConflictInfo & { latest: KnowledgeEntry }) | null>(
    null,
  );
  const [confirmOverwrite, setConfirmOverwrite] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const layers = base ? access.edit : access.create;
  const defaultOwner = overview.owners.some((o) => o.id === memberId) ? memberId : null;
  const form = useForm<EntryFormValues>({
    defaultValues: base
      ? formOf(base)
      : emptyForm(layers[0] ?? 'faq', defaultOwner, overview.today),
    shouldFocusError: false,
  });
  const { control, register, handleSubmit, formState, setError, clearErrors, reset, setValue } =
    form;
  const layer = useWatch({ control, name: 'layer' });
  const validUntil = useWatch({ control, name: 'validUntil' });
  const policy = layer === 'policy';
  const focusField = useFocusField();

  const save = useMutation({
    mutationFn: ({ values, version }: { values: EntryFormValues; version?: number }) => {
      const draft = draftOf(values);
      return base
        ? api.updateKnowledgeEntry(base.id, { ...draft, version: version ?? base.version })
        : api.createKnowledgeEntry(draft);
    },
  });

  function showFieldErrors(fields: Readonly<Record<string, string>>): boolean {
    const failed: EntryField[] = [];
    for (const [key, message] of Object.entries(fields)) {
      const field = FIELDS.find((f) => f === key);
      if (!field) continue;
      setError(field, { type: 'server', message });
      failed.push(field);
    }
    const first = FIELDS.find((field) => failed.includes(field));
    if (first) focusField(fieldId(first));
    return failed.length > 0;
  }

  async function showConflict() {
    if (!base) return;
    const latest = await queryClient.fetchQuery({ ...knowledgeEntryQuery(base.id), staleTime: 0 });
    setConflict({
      latest,
      who: latest.updatedBy,
      at: formatClock(latest.updatedAt),
      fields: changedFields(formOf(base), formOf(latest)),
    });
  }

  function handledInDrawer(error: unknown): boolean {
    if (endSessionIfUnauthenticated(queryClient, error)) return true;
    if (!(error instanceof ApiRequestError)) return false;
    if (error.status === 400 && error.fields) return showFieldErrors(error.fields);
    if (error.status === 409) {
      void showConflict();
      return true;
    }
    return false;
  }

  async function done(outcome: 'saved' | 'submitted', title: string) {
    dismissToast('knowledge-entry-save');
    await queryClient.invalidateQueries({ queryKey: KNOWLEDGE_QUERY_KEY });
    if (outcome === 'submitted') {
      showSuccess({ title: TOGGLE.submitted, description: TOGGLE.submittedDescription });
    } else {
      showSuccess({ title: ENTRY_DRAWER.saved(title), description: ENTRY_DRAWER.savedDescription });
    }
    onClose();
  }

  async function submit(values: EntryFormValues, version?: number) {
    const errors = knowledgeDraftErrors(draftOf(values), { today: overview.today });
    if (Object.keys(errors).length > 0) {
      showFieldErrors(errors);
      return;
    }
    const attempt = async () => {
      const result = await save.mutateAsync({ values, version });
      await done(result.outcome, values.title.trim());
    };
    try {
      await attempt();
    } catch (error) {
      if (handledInDrawer(error)) return;
      showError({
        id: 'knowledge-entry-save',
        action: ENTRY_DRAWER.failedAction,
        error,
        description: ENTRY_DRAWER.failedDescription,
        retry: async () => {
          try {
            await attempt();
          } catch (retryError) {
            if (handledInDrawer(retryError)) return;
            throw retryError;
          }
        },
      });
    }
  }

  const onSave = handleSubmit((values) => submit(values));
  const requestClose = () => (formState.isDirty ? setLeaving(true) : onClose());
  const errorOf = (field: EntryField) => formState.errors[field]?.message;
  const owners = overview.owners;

  return (
    <Sheet open onOpenChange={(open) => !open && requestClose()}>
      <SheetContent className="w-115" data-testid="knowledge-entry-drawer">
        <SheetHeader
          title={base ? ENTRY_DRAWER.editTitle : ENTRY_DRAWER.createTitle}
          description={ENTRY_DRAWER.description}
        />
        <form
          noValidate
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(event) => void onSave(event)}
        >
          <SheetBody>
            {conflict && (
              <EditConflictAlert
                conflict={conflict}
                onReload={() => {
                  setBase(conflict.latest);
                  reset(formOf(conflict.latest));
                  setConflict(null);
                }}
                onOverwrite={() => setConfirmOverwrite(true)}
              />
            )}
            <div className="grid grid-cols-2 items-start gap-3">
              <FormField
                label={ENTRY_DRAWER.labels.layer}
                htmlFor={fieldId('layer')}
                required
                error={errorOf('layer')}
              >
                <Controller
                  control={control}
                  name="layer"
                  render={({ field }) => (
                    <Select
                      value={field.value}
                      onValueChange={(value) => {
                        if (!value) return;
                        field.onChange(value);
                        clearErrors(['layer', 'validUntil']);
                      }}
                    >
                      <SelectTrigger ref={field.ref} id={fieldId('layer')}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {(layers.includes(field.value) ? layers : [field.value, ...layers]).map(
                          (l) => (
                            <SelectItem key={l} value={l}>
                              {knowledgeLayerLabels[l]}
                            </SelectItem>
                          ),
                        )}
                      </SelectContent>
                    </Select>
                  )}
                />
              </FormField>
              <FormField
                label={ENTRY_DRAWER.labels.owner}
                htmlFor={fieldId('ownerId')}
                required
                error={errorOf('ownerId')}
              >
                <Controller
                  control={control}
                  name="ownerId"
                  render={({ field }) => (
                    <Select
                      value={field.value ?? ''}
                      onValueChange={(value) => {
                        if (!value) return;
                        field.onChange(value);
                        clearErrors('ownerId');
                      }}
                    >
                      <SelectTrigger
                        ref={field.ref}
                        id={fieldId('ownerId')}
                        aria-invalid={errorOf('ownerId') ? true : undefined}
                      >
                        <SelectValue placeholder={ENTRY_DRAWER.ownerPlaceholder} />
                      </SelectTrigger>
                      <SelectContent>
                        {owners.map((owner) => (
                          <SelectItem key={owner.id} value={owner.id}>
                            {owner.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                />
              </FormField>
            </div>
            <FormField
              label={ENTRY_DRAWER.labels.title}
              htmlFor={fieldId('title')}
              required
              error={errorOf('title')}
            >
              <Input
                id={fieldId('title')}
                autoComplete="off"
                maxLength={KNOWLEDGE_TITLE_MAX * 2}
                aria-invalid={errorOf('title') ? true : undefined}
                {...register('title', { onChange: () => clearErrors('title') })}
              />
            </FormField>
            <FormField
              label={ENTRY_DRAWER.labels.body}
              htmlFor={fieldId('body')}
              required
              error={errorOf('body')}
            >
              <Textarea
                id={fieldId('body')}
                className="min-h-36"
                maxLength={KNOWLEDGE_BODY_MAX * 2}
                aria-invalid={errorOf('body') ? true : undefined}
                {...register('body', { onChange: () => clearErrors('body') })}
              />
            </FormField>
            <div className="grid grid-cols-2 items-start gap-3">
              <FormField
                label={ENTRY_DRAWER.labels.stores}
                htmlFor={fieldId('storeIds')}
                error={errorOf('storeIds')}
              >
                <Controller
                  control={control}
                  name="storeIds"
                  render={({ field }) => (
                    <CheckDropdown
                      id={fieldId('storeIds')}
                      ref={field.ref}
                      value={field.value}
                      options={overview.stores.map((s) => ({ value: s.id, label: s.name }))}
                      allLabel={ALL_STORES_LABEL}
                      invalid={errorOf('storeIds') !== undefined}
                      onChange={(next) => {
                        field.onChange(next);
                        clearErrors('storeIds');
                      }}
                    />
                  )}
                />
              </FormField>
              <FormField
                label={ENTRY_DRAWER.labels.languages}
                htmlFor={fieldId('languages')}
                error={errorOf('languages')}
              >
                <Controller
                  control={control}
                  name="languages"
                  render={({ field }) => (
                    <CheckDropdown
                      id={fieldId('languages')}
                      ref={field.ref}
                      value={field.value}
                      options={replyLanguages.map((l) => ({
                        value: l,
                        label: knowledgeLanguageLabels[l],
                      }))}
                      placeholder={ENTRY_DRAWER.languagesPlaceholder}
                      invalid={errorOf('languages') !== undefined}
                      onChange={(next) => {
                        field.onChange(next);
                        clearErrors('languages');
                      }}
                    />
                  )}
                />
              </FormField>
            </div>
            <div className="grid grid-cols-2 items-start gap-3">
              <FormField label={ENTRY_DRAWER.labels.channel} htmlFor={fieldId('channel')}>
                <Controller
                  control={control}
                  name="channel"
                  render={({ field }) => (
                    <Select
                      value={field.value}
                      onValueChange={(value) => value && field.onChange(value)}
                    >
                      <SelectTrigger ref={field.ref} id={fieldId('channel')}>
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
                  )}
                />
              </FormField>
              <FormField
                label={ENTRY_DRAWER.labels.validUntil}
                htmlFor={fieldId('validUntil')}
                required={policy}
                hint={ENTRY_DRAWER.validUntilHint}
                error={errorOf('validUntil')}
              >
                <Controller
                  control={control}
                  name="validUntil"
                  render={({ field }) => (
                    <DateField
                      id={fieldId('validUntil')}
                      ref={field.ref}
                      value={field.value ?? ''}
                      placeholder={ENTRY_DRAWER.noExpiry}
                      invalid={errorOf('validUntil') !== undefined}
                      disabled={!policy && field.value === null}
                      onChange={(value) => {
                        field.onChange(value);
                        clearErrors('validUntil');
                      }}
                    />
                  )}
                />
                {!policy && (
                  <label className="flex items-center gap-1.5 text-12 text-ink-2">
                    <Checkbox
                      checked={validUntil === null}
                      onCheckedChange={(checked) => {
                        setValue(
                          'validUntil',
                          checked === true ? null : renewDefault(null, overview.today),
                          { shouldDirty: true },
                        );
                        clearErrors('validUntil');
                      }}
                    />
                    {ENTRY_DRAWER.noExpiry}
                  </label>
                )}
              </FormField>
            </div>
            <FormField
              label={ENTRY_DRAWER.labels.intents}
              htmlFor={fieldId('intents')}
              hint={ENTRY_DRAWER.intentsHint}
            >
              <Controller
                control={control}
                name="intents"
                render={({ field }) => (
                  <CheckDropdown
                    id={fieldId('intents')}
                    ref={field.ref}
                    value={field.value}
                    options={allIntents.map((i) => ({ value: i, label: intentLabels[i] }))}
                    allLabel={ALL_INTENTS_LABEL}
                    onChange={field.onChange}
                  />
                )}
              />
            </FormField>
          </SheetBody>
          <SheetFooter>
            <Button type="button" variant="outline" onClick={requestClose}>
              {ENTRY_DRAWER.cancel}
            </Button>
            <Button type="submit" loading={save.isPending}>
              {ENTRY_DRAWER.save}
            </Button>
          </SheetFooter>
        </form>
      </SheetContent>
      <OverwriteDialog
        conflict={conflict}
        open={confirmOverwrite}
        onOpenChange={setConfirmOverwrite}
        pending={save.isPending}
        onConfirm={() => {
          const latest = conflict?.latest;
          setConfirmOverwrite(false);
          if (!latest) return;
          setConflict(null);
          void submit(form.getValues(), latest.version);
        }}
      />
      <UnsavedChangesDialog
        open={leaving}
        onOpenChange={setLeaving}
        description={base ? LEAVE.edit(Object.keys(formState.dirtyFields).length) : LEAVE.create}
        onDiscard={() => {
          setLeaving(false);
          onClose();
        }}
        onSaveAndLeave={() => {
          setLeaving(false);
          void onSave();
        }}
      />
    </Sheet>
  );
}

/** 「查看全文」：只读的抽屉，结构同右栏预览，正文写全；能编辑的底部有「编辑」 */
export function EntryFullDrawer({
  entryId,
  overview,
  access,
  onEdit,
  onClose,
}: {
  entryId: string | null;
  overview: KnowledgeOverview | undefined;
  access: KnowledgeAccess;
  onEdit: (id: string) => void;
  onClose: () => void;
}) {
  const entry = useQuery({ ...knowledgeEntryQuery(entryId ?? ''), enabled: entryId !== null });
  if (entryId === null) return null;
  const data = entry.data;
  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="w-130" data-testid="knowledge-entry-full">
        <SheetHeader title={data?.title ?? PREVIEW.full} />
        <SheetBody>
          {entry.isError && <LoadError onRetry={() => void entry.refetch()} />}
          {data && (
            <>
              <EntryHead entry={data} />
              <div className="flex flex-col gap-2 border-t pt-3.5">
                <SectionLabel as="div">{FULL.body}</SectionLabel>
                <BodyText body={data.body} />
              </div>
              <div className="flex flex-col gap-2 border-t pt-3.5">
                <SectionLabel as="div">{PREVIEW.scope}</SectionLabel>
                <EntryScope entry={data} overview={overview} />
              </div>
            </>
          )}
        </SheetBody>
        {data && access.edit.includes(data.layer) && (
          <SheetFooter>
            <Button
              variant="outline"
              onClick={() => {
                onClose();
                onEdit(data.id);
              }}
            >
              <Pencil />
              {PREVIEW.edit}
            </Button>
          </SheetFooter>
        )}
      </SheetContent>
    </Sheet>
  );
}
