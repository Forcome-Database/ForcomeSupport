import {
  ALL_STORES_LABEL,
  platformLabels,
  platforms,
  replyLanguageChineseNames,
  replyLanguages,
  scopePlatformLabel,
  scopeStoresLabel,
  SYSTEM_ACTOR_NAME,
  TEMPLATE_BODY_MAX,
  templatePurposeLabels,
  templatePurposes,
  templateVariables,
  type StoreOption,
  type Template,
} from '@forcome/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, Link2, Lock } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { DisabledReason } from '@/components/disabled-reason';
import {
  EditConflictAlert,
  OverwriteDialog,
  type EditConflictInfo,
} from '@/components/edit-conflict';
import { FormField, useFocusField } from '@/components/form-field';
import { HighlightTextarea, type TextHighlight } from '@/components/highlight-textarea';
import { LINK_TRIGGER_OPEN_CLASS, LinkInsertPopover } from '@/components/link-insert-popover';
import { Button } from '@/components/ui/button';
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
import { UnsavedChangesDialog } from '@/components/unsaved-changes-dialog';
import { api, ApiRequestError } from '@/lib/api';
import { formatClock } from '@/lib/channel';
import { dismissToast, showError, showSuccess } from '@/lib/notify';
import { endSessionIfUnauthenticated } from '@/lib/session';
import { cn } from '@/lib/utils';
import { DRAWER, LEAVE, SAVE_RESULT } from './k24-copy';
import {
  changedTemplateFields,
  emptyTemplateForm,
  insertAtCursor,
  plainTextOnly,
  storeChoicesFor,
  storeIdsAfterPlatform,
  TEMPLATE_FIELDS,
  templateBodyMarks,
  templateFieldOf,
  templateFormOf,
  templateInputOf,
  templateLinkText,
  unsavedTemplateFieldCount,
  type PlatformChoice,
  type TemplateField,
  type TemplateFormValues,
} from './template-form';

/*
 * K24 新建 / 编辑模板的右侧抽屉（原型 StatesAdmin K24 下半、PRD「设置 · 模板」操作与校验；合并期待办 12）：
 * 名称 | 用途 · 语言 · 渠道 | 适用店铺 | 正文（必填），正文下「插入变量」{客户名}{订单号}{店铺名}（插在光标处）与右侧「插入链接」；
 * 渠道含亚马逊（全部或亚马逊）时「插入链接」置灰、悬停写原因，下面一行带锁说明。点「保存」一律交接口校验（必填、
 * 进展回复不得含承诺、金额与具体时刻、纯文字与白名单），错误写在字段下方并定位到第一个错误；版本冲突给 G7 横幅；
 * 有未保存的输入时关闭先确认（G8）。照 P18 店铺抽屉（store-drawer.tsx）的写法。
 */

export type TemplateDrawerTarget = { mode: 'create' } | { mode: 'edit'; template: Template };

const SAVE_TOAST = 'template-save';

/** 正文的标注（原型 K24）：变量浅主色小标，报错片段红字、浅红底、红色波浪线 */
const BODY_MARK_CLASS = {
  variable: 'bg-primary-soft text-primary-text',
  error:
    'bg-destructive-soft text-destructive-text underline decoration-destructive decoration-wavy',
} as const;

function bodyHighlights(body: string, error: string | undefined): TextHighlight[] {
  return templateBodyMarks(body, error).map((mark) => ({
    start: mark.start,
    end: mark.end,
    className: BODY_MARK_CLASS[mark.tone],
  }));
}
export const TEMPLATES_QUERY_KEY = ['settings', 'templates'] as const;

interface Conflict extends EditConflictInfo {
  readonly latest: Template;
}

/** 适用店铺多选：没选写「全部店铺」，选了写店铺名（顿号连起，放不下截断） */
function StoresSelect({
  id,
  value,
  stores,
  storeNames,
  invalid,
  onChange,
  ref,
}: {
  id: string;
  value: string[];
  stores: readonly StoreOption[];
  storeNames: ReadonlyMap<string, string>;
  invalid: boolean;
  onChange: (storeIds: string[]) => void;
  ref: React.Ref<HTMLButtonElement>;
}) {
  const shown = scopeStoresLabel(value, storeNames);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          ref={ref}
          id={id}
          type="button"
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? `${id}-error` : undefined}
          className={cn(controlClass, 'flex items-center justify-between gap-2 px-2.5 text-left')}
        >
          <span className="min-w-0 truncate" title={shown}>
            {shown}
          </span>
          <ChevronDown className="size-3.5 shrink-0 text-subtle-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-(--radix-dropdown-menu-trigger-width)">
        <DropdownMenuCheckboxItem
          checked={value.length === 0}
          onCheckedChange={(checked) => {
            if (checked) onChange([]);
          }}
        >
          {ALL_STORES_LABEL}
        </DropdownMenuCheckboxItem>
        {stores.map((store) => (
          <DropdownMenuCheckboxItem
            key={store.id}
            checked={value.includes(store.id)}
            onSelect={(event) => event.preventDefault()}
            onCheckedChange={(checked) =>
              onChange(
                checked ? [...value, store.id] : value.filter((storeId) => storeId !== store.id),
              )
            }
          >
            {store.name}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function TemplateDrawer({
  target,
  stores,
  onClose,
}: {
  target: TemplateDrawerTarget | null;
  stores: readonly StoreOption[];
  onClose: () => void;
}) {
  if (!target) return null;
  return (
    <TemplateDrawerContent
      key={target.mode === 'edit' ? target.template.id : 'create'}
      target={target}
      stores={stores}
      onClose={onClose}
    />
  );
}

function TemplateDrawerContent({
  target,
  stores,
  onClose,
}: {
  target: TemplateDrawerTarget;
  stores: readonly StoreOption[];
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const ids = useId();
  const fieldId = (name: TemplateField) => `${ids}-${name}`;
  const editing = target.mode === 'edit';
  const [base, setBase] = useState<Template | null>(editing ? target.template : null);
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [confirmOverwrite, setConfirmOverwrite] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const bodyRef = useRef<HTMLTextAreaElement | null>(null);
  const storeNames = new Map(stores.map((store) => [store.id, store.name]));

  const form = useForm<TemplateFormValues>({
    defaultValues: base ? templateFormOf(base) : emptyTemplateForm(),
    shouldFocusError: false,
  });
  const { control, register, handleSubmit, formState, setError, clearErrors, reset, setValue } =
    form;
  const { isDirty, dirtyFields } = formState;
  const platform = useWatch({ control, name: 'platform' });
  const body = useWatch({ control, name: 'body' });
  const plainText = plainTextOnly(platform);

  const save = useMutation({
    mutationFn: ({ values, version }: { values: TemplateFormValues; version?: number }) => {
      const input = templateInputOf(values);
      return base
        ? api.updateTemplate(base.id, { ...input, version: version ?? base.version })
        : api.createTemplate(input);
    },
  });

  async function saved(template: Template) {
    dismissToast(SAVE_TOAST);
    await queryClient.invalidateQueries({ queryKey: TEMPLATES_QUERY_KEY });
    showSuccess({
      title: SAVE_RESULT.savedTitle,
      description: SAVE_RESULT.savedDescription(
        template.name,
        template.updatedBy ?? SYSTEM_ACTOR_NAME,
        formatClock(template.updatedAt),
      ),
    });
    onClose();
  }

  async function showConflict() {
    if (!base) return;
    const latest = (
      await queryClient.fetchQuery({
        queryKey: TEMPLATES_QUERY_KEY,
        queryFn: api.templates,
        staleTime: 0,
      })
    ).find((t) => t.id === base.id);
    if (!latest) return;
    setConflict({
      latest,
      who: latest.updatedBy ?? SYSTEM_ACTOR_NAME,
      at: formatClock(latest.updatedAt),
      fields: changedTemplateFields(base, latest),
    });
  }

  const focusField = useFocusField();

  function showFieldErrors(fields: Readonly<Record<string, string>>) {
    const failed: TemplateField[] = [];
    for (const [key, message] of Object.entries(fields)) {
      const field = templateFieldOf(key);
      if (!field) continue;
      setError(field, { type: 'server', message });
      failed.push(field);
    }
    const first = TEMPLATE_FIELDS.find((field) => failed.includes(field));
    if (first) focusField(fieldId(first));
  }

  function handledInDrawer(error: unknown): boolean {
    if (endSessionIfUnauthenticated(queryClient, error)) return true;
    if (!(error instanceof ApiRequestError)) return false;
    if (error.status === 400 && error.fields) {
      showFieldErrors(error.fields);
      return true;
    }
    if (error.status === 409) {
      void showConflict();
      return true;
    }
    return false;
  }

  async function submit(values: TemplateFormValues, version?: number) {
    try {
      await saved(await save.mutateAsync({ values, version }));
    } catch (error) {
      if (handledInDrawer(error)) return;
      showError({
        id: SAVE_TOAST,
        action: SAVE_RESULT.failedAction,
        error,
        description: SAVE_RESULT.failedDescription,
        retry: async () => {
          try {
            await saved(await save.mutateAsync({ values, version }));
          } catch (retryError) {
            if (handledInDrawer(retryError)) return;
            throw retryError;
          }
        },
      });
    }
  }

  const onSave = handleSubmit((values) => submit(values));

  function requestClose() {
    if (isDirty) setLeaving(true);
    else onClose();
  }

  /** 在正文光标处插入（变量、链接），插完把光标放到插入内容之后 */
  function insertIntoBody(insert: string) {
    const element = bodyRef.current;
    const selection = element ? { start: element.selectionStart, end: element.selectionEnd } : null;
    const next = insertAtCursor(form.getValues('body'), selection, insert);
    setValue('body', next.text, { shouldDirty: true });
    clearErrors('body');
    requestAnimationFrame(() => {
      element?.focus();
      element?.setSelectionRange(next.caret, next.caret);
    });
  }

  const { ref: registerBodyRef, ...bodyField } = register('body', {
    onChange: () => clearErrors('body'),
  });
  const errorOf = (field: TemplateField) => formState.errors[field]?.message;
  const describedBy = (field: TemplateField) =>
    errorOf(field) ? `${fieldId(field)}-error` : undefined;

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) requestClose();
      }}
    >
      <SheetContent className="w-115" data-testid="template-drawer">
        <SheetHeader
          title={base ? DRAWER.editTitle(base.name) : DRAWER.createTitle}
          description={DRAWER.description}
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
                  reset(templateFormOf(conflict.latest));
                  setConflict(null);
                }}
                onOverwrite={() => setConfirmOverwrite(true)}
              />
            )}
            <FormField
              label={DRAWER.labels.name}
              htmlFor={fieldId('name')}
              required
              error={errorOf('name')}
            >
              <Input
                id={fieldId('name')}
                autoComplete="off"
                aria-invalid={errorOf('name') ? true : undefined}
                aria-describedby={describedBy('name')}
                {...register('name', { onChange: () => clearErrors('name') })}
              />
            </FormField>
            <div className="grid grid-cols-3 items-start gap-3">
              <FormField
                label={DRAWER.labels.purpose}
                htmlFor={fieldId('purpose')}
                error={errorOf('purpose')}
              >
                <Controller
                  control={control}
                  name="purpose"
                  render={({ field }) => (
                    <Select
                      value={field.value}
                      onValueChange={(value) => {
                        if (!value) return;
                        field.onChange(value);
                        clearErrors(['purpose', 'body']);
                      }}
                    >
                      <SelectTrigger ref={field.ref} id={fieldId('purpose')}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {templatePurposes.map((purpose) => (
                          <SelectItem key={purpose} value={purpose}>
                            {templatePurposeLabels[purpose]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                />
              </FormField>
              <FormField
                label={DRAWER.labels.language}
                htmlFor={fieldId('language')}
                error={errorOf('language')}
              >
                <Controller
                  control={control}
                  name="language"
                  render={({ field }) => (
                    <Select
                      value={field.value}
                      onValueChange={(value) => {
                        if (!value) return;
                        field.onChange(value);
                        clearErrors('language');
                      }}
                    >
                      <SelectTrigger ref={field.ref} id={fieldId('language')}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {replyLanguages.map((language) => (
                          <SelectItem key={language} value={language}>
                            {replyLanguageChineseNames[language]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                />
              </FormField>
              <FormField
                label={DRAWER.labels.platform}
                htmlFor={fieldId('platform')}
                error={errorOf('platform')}
              >
                <Controller
                  control={control}
                  name="platform"
                  render={({ field }) => (
                    <Select
                      value={field.value}
                      onValueChange={(value) => {
                        if (!value) return;
                        const next = value as PlatformChoice;
                        field.onChange(next);
                        setValue(
                          'storeIds',
                          storeIdsAfterPlatform(form.getValues('storeIds'), next, stores),
                          { shouldDirty: true },
                        );
                        clearErrors(['platform', 'storeIds', 'body']);
                      }}
                    >
                      <SelectTrigger ref={field.ref} id={fieldId('platform')}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">{scopePlatformLabel(null)}</SelectItem>
                        {platforms.map((p) => (
                          <SelectItem key={p} value={p}>
                            {platformLabels[p]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                />
              </FormField>
            </div>
            <FormField
              label={DRAWER.labels.stores}
              htmlFor={fieldId('storeIds')}
              error={errorOf('storeIds')}
            >
              <Controller
                control={control}
                name="storeIds"
                render={({ field, fieldState }) => (
                  <StoresSelect
                    id={fieldId('storeIds')}
                    ref={field.ref}
                    value={field.value}
                    stores={storeChoicesFor(stores, platform)}
                    storeNames={storeNames}
                    invalid={fieldState.invalid}
                    onChange={(next) => {
                      field.onChange(next);
                      clearErrors(['storeIds', 'body']);
                    }}
                  />
                )}
              />
            </FormField>
            <FormField
              label={DRAWER.labels.body}
              htmlFor={fieldId('body')}
              required
              error={errorOf('body')}
            >
              <HighlightTextarea
                id={fieldId('body')}
                text={body}
                highlights={bodyHighlights(body, errorOf('body'))}
                className="min-h-24 resize-none"
                maxLength={TEMPLATE_BODY_MAX}
                aria-invalid={errorOf('body') ? true : undefined}
                aria-describedby={describedBy('body')}
                ref={(element) => {
                  registerBodyRef(element);
                  bodyRef.current = element;
                }}
                {...bodyField}
              />
            </FormField>
            <div className="flex items-center gap-1.5">
              <span className="text-12 whitespace-nowrap text-ink-2">{DRAWER.variables}</span>
              {templateVariables.map((variable) => (
                <button
                  key={variable}
                  type="button"
                  className="rounded-sm bg-primary-soft px-1.25 text-12 font-semibold text-primary-text outline-none hover:bg-primary-soft-hover focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => insertIntoBody(variable)}
                >
                  {variable}
                </button>
              ))}
              <span className="flex-1" />
              {plainText ? (
                <DisabledReason reason={DRAWER.plainTextReason}>
                  <Button type="button" variant="outline" size="sm" disabled>
                    <Link2 />
                    {DRAWER.insertLink}
                  </Button>
                </DisabledReason>
              ) : (
                <LinkInsertPopover
                  domains={null}
                  onInsert={(link) => insertIntoBody(templateLinkText(link))}
                >
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className={LINK_TRIGGER_OPEN_CLASS}
                  >
                    <Link2 />
                    {DRAWER.insertLink}
                  </Button>
                </LinkInsertPopover>
              )}
            </div>
            {plainText && (
              <p className="flex items-center gap-1.5 text-12 leading-normal text-ink-2">
                <Lock className="size-3.25 shrink-0 text-muted-foreground" />
                {DRAWER.plainTextNote}
              </p>
            )}
          </SheetBody>
          <SheetFooter>
            <Button type="button" variant="outline" onClick={requestClose}>
              {DRAWER.cancel}
            </Button>
            <Button type="submit" loading={save.isPending}>
              {DRAWER.save}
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
        description={editing ? LEAVE.edit(unsavedTemplateFieldCount(dirtyFields)) : LEAVE.create}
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
