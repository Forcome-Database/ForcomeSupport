import {
  ALL_STORES_LABEL,
  ASSET_IMAGE_MAX_BYTES,
  ASSET_STEPS_MAX,
  ASSET_TITLE_MAX,
  assetImageTypes,
  assetInputErrors,
  assetMessages,
  SYSTEM_ACTOR_NAME,
  type AssetInput,
  type KnowledgeOverview,
  type LibraryAsset,
  type Platform,
} from '@forcome/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Image as ImageIcon, Plus, TriangleAlert, X } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { Controller, useFieldArray, useForm } from 'react-hook-form';
import {
  EditConflictAlert,
  OverwriteDialog,
  type EditConflictInfo,
} from '@/components/edit-conflict';
import { FieldError, FormField, useFocusField } from '@/components/form-field';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Sheet, SheetBody, SheetContent, SheetFooter, SheetHeader } from '@/components/ui/sheet';
import { UnsavedChangesDialog } from '@/components/unsaved-changes-dialog';
import { api, ApiRequestError } from '@/lib/api';
import { formatClock } from '@/lib/channel';
import { KNOWLEDGE_QUERY_KEY, libraryAssetsQuery } from '@/lib/knowledge';
import { dismissToast, showError, showSuccess } from '@/lib/notify';
import { endSessionIfUnauthenticated } from '@/lib/session';
import { cn } from '@/lib/utils';
import { CheckDropdown } from './entry-drawer';
import { ASSET_DRAWER, ASSETS, LEAVE } from './p16-copy';

/*
 * K29 ⑥ 上传或编辑素材的右侧抽屉（PRD P16「素材管理」、R-CC）：名称、逐步内容（每一步图文版的一张图 + 纯文字版的一句，可加可删）、
 * 适用渠道（邮件用图文版、亚马逊用纯文字版）与适用店铺。图片选好就传（POST /api/knowledge/asset-images，拿回内容哈希），保存时
 * 按 contracts 的 assetInputErrors 校验（与服务端同一套），步骤的错误写在「逐步内容」下（K29 ⑥「第 3 步还没有图片……」）。
 * 版本冲突给 G7 横幅，有未保存的输入时关闭先确认（G8）。写法照条目抽屉（entry-drawer.tsx）。
 */

export type AssetDrawerTarget = { mode: 'create' } | { mode: 'edit'; asset: LibraryAsset };

interface StepValue {
  imageHash: string | null;
  fileName: string;
  text: string;
}

type AssetChannel = 'email' | 'amazon';

interface AssetFormValues {
  title: string;
  steps: StepValue[];
  channels: AssetChannel[];
  storeIds: string[];
}

const FIELDS = ['title', 'steps', 'channels', 'storeIds'] as const;
type AssetField = (typeof FIELDS)[number];
const FIELD_NAMES: Record<AssetField, string> = {
  title: ASSET_DRAWER.name,
  steps: ASSET_DRAWER.steps,
  channels: ASSET_DRAWER.channels,
  storeIds: ASSET_DRAWER.stores,
};

/** 适用渠道 ↔ 适用范围的平台：邮件是 Shopify 店铺的渠道；两个都选为不限 */
function platformOf(channels: readonly AssetChannel[]): Platform | null {
  if (channels.length !== 1) return null;
  return channels[0] === 'email' ? 'shopify' : 'amazon';
}

function channelsOf(platform: Platform | null): AssetChannel[] {
  if (platform === 'shopify') return ['email'];
  if (platform === 'amazon') return ['amazon'];
  return ['email', 'amazon'];
}

function formOf(asset: LibraryAsset): AssetFormValues {
  return {
    title: asset.title,
    steps: asset.steps.map((step) => ({ ...step })),
    channels: channelsOf(asset.scope.platform),
    storeIds: [...asset.scope.storeIds],
  };
}

const EMPTY_FORM: AssetFormValues = {
  title: '',
  steps: [{ imageHash: null, fileName: '', text: '' }],
  channels: ['email', 'amazon'],
  storeIds: [],
};

function inputOf(values: AssetFormValues): AssetInput {
  return {
    title: values.title.trim(),
    steps: values.steps.map((step) => ({
      imageHash: step.imageHash,
      ...(step.fileName ? { fileName: step.fileName } : {}),
      text: step.text.trim(),
    })),
    scope: { platform: platformOf(values.channels), storeIds: values.storeIds },
  };
}

function changedFields(a: AssetFormValues, b: AssetFormValues): string[] {
  const parts: Record<AssetField, (v: AssetFormValues) => unknown> = {
    title: (v) => v.title,
    steps: (v) => v.steps,
    channels: (v) => v.channels,
    storeIds: (v) => v.storeIds,
  };
  return FIELDS.filter((f) => JSON.stringify(parts[f](a)) !== JSON.stringify(parts[f](b))).map(
    (f) => FIELD_NAMES[f],
  );
}

/** 选图片前在本机先挡类型与大小（服务端同样会挡） */
function imageProblem(file: File): string | null {
  if (!(assetImageTypes as readonly string[]).includes(file.type)) return assetMessages.badImage;
  if (file.size > ASSET_IMAGE_MAX_BYTES) return assetMessages.imageTooLarge;
  return null;
}

/** 每步行尾的图片标签：已上传写文件名，没传写「缺图片」（K29 ⑥）；点了选一张图上传或替换 */
function StepImage({
  step,
  index,
  uploading,
  onPick,
}: {
  step: StepValue;
  index: number;
  uploading: boolean;
  onPick: (file: File) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const label = uploading
    ? ASSET_DRAWER.uploading
    : step.imageHash
      ? ASSET_DRAWER.uploaded(step.fileName)
      : ASSET_DRAWER.missing;
  return (
    <>
      <input
        ref={input}
        type="file"
        accept={assetImageTypes.join(',')}
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        data-testid={`asset-step-file-${index + 1}`}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) onPick(file);
        }}
      />
      <button
        type="button"
        disabled={uploading}
        title={step.imageHash ? `${label} · ${ASSET_DRAWER.replace}` : ASSET_DRAWER.pick}
        aria-label={`${index + 1} · ${label} · ${step.imageHash ? ASSET_DRAWER.replace : ASSET_DRAWER.pick}`}
        onClick={() => input.current?.click()}
        className={cn(
          'inline-flex h-6 max-w-36 shrink-0 items-center gap-1 rounded-md px-2 text-11 font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60',
          step.imageHash || uploading
            ? 'bg-muted text-ink-2 hover:bg-accent'
            : 'bg-warning-soft text-warning-text hover:bg-warning-soft/80',
        )}
      >
        {step.imageHash || uploading ? (
          <ImageIcon className="size-3 shrink-0" />
        ) : (
          <TriangleAlert className="size-3 shrink-0" />
        )}
        <span className="truncate">{label}</span>
      </button>
    </>
  );
}

export function AssetDrawer({
  target,
  overview,
  onClose,
}: {
  target: AssetDrawerTarget | null;
  overview: KnowledgeOverview | undefined;
  onClose: () => void;
}) {
  if (!target || !overview) return null;
  return (
    <AssetDrawerContent
      key={target.mode === 'edit' ? target.asset.id : 'create'}
      initial={target.mode === 'edit' ? target.asset : null}
      overview={overview}
      onClose={onClose}
    />
  );
}

function AssetDrawerContent({
  initial,
  overview,
  onClose,
}: {
  initial: LibraryAsset | null;
  overview: KnowledgeOverview;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const ids = useId();
  const fieldId = (name: AssetField) => `${ids}-${name}`;
  const [base, setBase] = useState<LibraryAsset | null>(initial);
  const [conflict, setConflict] = useState<(EditConflictInfo & { latest: LibraryAsset }) | null>(
    null,
  );
  const [confirmOverwrite, setConfirmOverwrite] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [uploading, setUploading] = useState<ReadonlySet<number>>(new Set());
  const form = useForm<AssetFormValues>({
    defaultValues: base ? formOf(base) : EMPTY_FORM,
    shouldFocusError: false,
  });
  const { control, register, handleSubmit, formState, setError, clearErrors, reset, setValue } =
    form;
  const steps = useFieldArray({ control, name: 'steps' });
  const focusField = useFocusField();

  const save = useMutation({
    mutationFn: ({ values, version }: { values: AssetFormValues; version?: number }) =>
      base
        ? api.updateAsset(base.id, { ...inputOf(values), version: version ?? base.version })
        : api.createAsset(inputOf(values)),
  });

  async function upload(index: number, file: File) {
    const problem = imageProblem(file);
    if (problem) {
      setError('steps', { type: 'client', message: problem });
      return;
    }
    setUploading((current) => new Set(current).add(index));
    try {
      const uploaded = await api.uploadAssetImage(file);
      setValue(`steps.${index}.imageHash`, uploaded.imageHash, { shouldDirty: true });
      setValue(`steps.${index}.fileName`, uploaded.fileName, { shouldDirty: true });
      clearErrors('steps');
    } catch (error) {
      if (endSessionIfUnauthenticated(queryClient, error)) return;
      if (error instanceof ApiRequestError && error.status === 400) {
        setError('steps', { type: 'server', message: error.fields?.image ?? error.message });
        return;
      }
      showError({
        id: 'knowledge-asset-upload',
        action: ASSET_DRAWER.uploadFailed,
        error,
        description: ASSET_DRAWER.uploadFailedDescription,
      });
    } finally {
      setUploading((current) => {
        const next = new Set(current);
        next.delete(index);
        return next;
      });
    }
  }

  function showFieldErrors(fields: Readonly<Record<string, string>>): boolean {
    const failed: AssetField[] = [];
    for (const [key, message] of Object.entries(fields)) {
      const field = FIELDS.find((f) => f === key || (f === 'steps' && key.startsWith('steps')));
      if (!field || failed.includes(field)) continue;
      setError(field, { type: 'server', message });
      failed.push(field);
    }
    const first = FIELDS.find((field) => failed.includes(field));
    if (first) focusField(fieldId(first));
    return failed.length > 0;
  }

  async function showConflict() {
    if (!base) return;
    const assets = await queryClient.fetchQuery({ ...libraryAssetsQuery, staleTime: 0 });
    const latest = assets.find((a) => a.id === base.id);
    if (!latest) return;
    setConflict({
      latest,
      who: latest.updatedBy ?? SYSTEM_ACTOR_NAME,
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

  async function submit(values: AssetFormValues, version?: number) {
    const errors = assetInputErrors(inputOf(values));
    if (Object.keys(errors).length > 0) {
      showFieldErrors(errors);
      return;
    }
    const attempt = async () => {
      await save.mutateAsync({ values, version });
      dismissToast('knowledge-asset-save');
      await queryClient.invalidateQueries({ queryKey: KNOWLEDGE_QUERY_KEY });
      showSuccess({ title: ASSET_DRAWER.saved(values.title.trim()) });
      onClose();
    };
    try {
      await attempt();
    } catch (error) {
      if (handledInDrawer(error)) return;
      showError({
        id: 'knowledge-asset-save',
        action: ASSET_DRAWER.failedAction,
        error,
        description: ASSET_DRAWER.failedDescription,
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
  const stepsError = formState.errors.steps?.message ?? formState.errors.steps?.root?.message;
  const channelsError = formState.errors.channels?.message;

  return (
    <Sheet open onOpenChange={(open) => !open && requestClose()}>
      <SheetContent className="w-115" data-testid="knowledge-asset-drawer">
        <SheetHeader
          title={base ? ASSET_DRAWER.editTitle : ASSET_DRAWER.createTitle}
          description={ASSET_DRAWER.description}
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
            <FormField
              label={ASSET_DRAWER.name}
              htmlFor={fieldId('title')}
              required
              error={formState.errors.title?.message}
            >
              <Input
                id={fieldId('title')}
                autoComplete="off"
                maxLength={ASSET_TITLE_MAX * 2}
                aria-invalid={formState.errors.title ? true : undefined}
                {...register('title', { onChange: () => clearErrors('title') })}
              />
            </FormField>
            <div data-form-field className="flex min-w-0 flex-col gap-2">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <Label htmlFor={fieldId('steps')}>{ASSET_DRAWER.steps}</Label>
                <span className="text-12 text-muted-foreground">{ASSET_DRAWER.stepsHint}</span>
              </div>
              <ol id={fieldId('steps')} tabIndex={-1} className="flex flex-col gap-2 outline-none">
                {steps.fields.map((field, index) => (
                  <li
                    key={field.id}
                    className="group flex items-center gap-2"
                    data-testid="asset-step"
                  >
                    <span className="w-3 shrink-0 text-right text-12 text-ink-2 tabular-nums">
                      {index + 1}
                    </span>
                    <Input
                      autoComplete="off"
                      maxLength={500}
                      className="min-w-0 flex-1"
                      placeholder={ASSET_DRAWER.stepPlaceholder}
                      aria-label={`${ASSET_DRAWER.steps} ${index + 1}`}
                      {...register(`steps.${index}.text`, { onChange: () => clearErrors('steps') })}
                    />
                    <Controller
                      control={control}
                      name={`steps.${index}`}
                      render={({ field: step }) => (
                        <StepImage
                          step={step.value}
                          index={index}
                          uploading={uploading.has(index)}
                          onPick={(file) => void upload(index, file)}
                        />
                      )}
                    />
                    {steps.fields.length > 1 && (
                      // 删一步：只在悬停或聚焦这一行时出现（原型只画了添加，没画删除，代理补的）
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-6 shrink-0 text-subtle-foreground opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"
                        aria-label={ASSET_DRAWER.removeStep(index + 1)}
                        title={ASSET_DRAWER.removeStep(index + 1)}
                        disabled={uploading.size > 0}
                        onClick={() => {
                          steps.remove(index);
                          clearErrors('steps');
                        }}
                      >
                        <X />
                      </Button>
                    )}
                  </li>
                ))}
              </ol>
              <div>
                <Button
                  type="button"
                  variant="text-link"
                  size="text"
                  disabled={steps.fields.length >= ASSET_STEPS_MAX || uploading.size > 0}
                  onClick={() => {
                    steps.append({ imageHash: null, fileName: '', text: '' });
                    clearErrors('steps');
                  }}
                >
                  {ASSET_DRAWER.addStep}
                  <Plus />
                </Button>
              </div>
            </div>
            <div className="grid grid-cols-2 items-start gap-3">
              <FormField
                label={ASSET_DRAWER.channels}
                htmlFor={fieldId('channels')}
                hint={ASSET_DRAWER.channelsHint}
                error={channelsError}
              >
                <Controller
                  control={control}
                  name="channels"
                  render={({ field }) => (
                    <CheckDropdown
                      id={fieldId('channels')}
                      ref={field.ref}
                      value={field.value}
                      options={(['email', 'amazon'] as const).map((c) => ({
                        value: c,
                        label: ASSETS[c],
                      }))}
                      onChange={(next) => {
                        // 至少留一个渠道
                        if (next.length > 0) field.onChange(next);
                      }}
                    />
                  )}
                />
              </FormField>
              <FormField label={ASSET_DRAWER.stores} htmlFor={fieldId('storeIds')}>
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
                      onChange={field.onChange}
                    />
                  )}
                />
              </FormField>
            </div>
            {stepsError && <FieldError id={`${fieldId('steps')}-error`} messages={[stepsError]} />}
          </SheetBody>
          <SheetFooter>
            <Button type="button" variant="outline" onClick={requestClose}>
              {ASSET_DRAWER.cancel}
            </Button>
            <Button type="submit" loading={save.isPending} disabled={uploading.size > 0}>
              {ASSET_DRAWER.save}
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
        description={
          base ? LEAVE.assetEdit(Object.keys(formState.dirtyFields).length) : LEAVE.asset
        }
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
