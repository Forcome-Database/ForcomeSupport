import {
  isIntentBoundModelUse,
  MIN_OUTPUT_TOKENS_WITH_THINKING,
  modelKindOf,
  modelThinkingLabels,
  modelThinkings,
  noFallbackModelUses,
  type ModelSettings,
  type ModelThinking,
  type ModelUse,
  type ModelUseEdit,
  type ModelVersionOption,
} from '@forcome/contracts';
import { Lock } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { AffixInput } from '@/components/affix-input';
import { DisabledReason } from '@/components/disabled-reason';
import { FormField, useFocusField } from '@/components/form-field';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Sheet, SheetBody, SheetContent, SheetFooter, SheetHeader } from '@/components/ui/sheet';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { UnsavedChangesDialog } from '@/components/unsaved-changes-dialog';
import { drawerErrorsOf, type DrawerErrors } from './model-edits';
import { DRAWER, LEAVE } from './p25-copy';

/*
 * K28 模型编辑抽屉（P25 行尾「编辑」；原型 StatesAdminAI 的 K28，520 宽）：两栏排 主模型 | 备用模型、思考（后台）| 输出上限、
 * 时限 | 提示词版本，模式版本占一整行；triage、draft、check 末尾写 R-SD-06 的警示提示。
 * 思考是三段分段选择「模型默认 · 关 · 开」（v2.60）；嵌入、重排只配主模型与时限（服务端同样只收这两项），其余不出。
 * judge 不设备用：下拉置灰、悬停写原因（原型没画这一行）。
 * 「确定」只把改动交给页面（进吸底保存栏，K6），不调接口；校验在「确定」时做，错误写在字段下方并定位到第一个，
 * 改了哪个字段就撤掉它的错误。有没确定的改动时关闭抽屉先确认（G8，「保存并离开」= 确定）。
 */

/** 下拉里「未配置」的取值（Radix Select 的选项不能是空串） */
const NONE = '__none__';

/** 输入中的值：数字框保留原样的文字，「确定」时再转数字 */
interface DrawerDraft {
  primaryModel: string;
  fallbackModel: string | null;
  thinking: ModelThinking | null;
  maxOutputTokens: string;
  timeoutSeconds: string;
  promptVersion: string | null;
  schemaVersion: string | null;
}

function draftOf(edit: ModelUseEdit): DrawerDraft {
  return {
    primaryModel: edit.primaryModel,
    fallbackModel: edit.fallbackModel,
    thinking: edit.thinking,
    maxOutputTokens:
      edit.maxOutputTokens === null ? '' : edit.maxOutputTokens.toLocaleString('en-US'),
    timeoutSeconds: String(edit.timeoutSeconds),
    promptVersion: edit.promptVersion,
    schemaVersion: edit.schemaVersion,
  };
}

function editOfDraft(start: ModelUseEdit, draft: DrawerDraft): ModelUseEdit {
  // 输出上限照原型写千分位（「4,000」），转数字时去掉逗号；空的按填错
  const number = (text: string) => {
    const plain = text.replaceAll(',', '').trim();
    return plain === '' ? Number.NaN : Number(plain);
  };
  return {
    ...start,
    primaryModel: draft.primaryModel,
    fallbackModel: draft.fallbackModel,
    thinking: draft.thinking,
    maxOutputTokens: start.maxOutputTokens === null ? null : number(draft.maxOutputTokens),
    timeoutSeconds: number(draft.timeoutSeconds),
    promptVersion: draft.promptVersion,
    schemaVersion: draft.schemaVersion,
  };
}

const sameDraft = (a: DrawerDraft, b: DrawerDraft) =>
  (Object.keys(a) as (keyof DrawerDraft)[]).every((key) => a[key] === b[key]);

/** 可选项里没有现值时把现值补在最前（例如网关下线了某个模型），免得下拉显示为空 */
function withCurrent(options: readonly string[], current: string | null): readonly string[] {
  return current === null || options.includes(current) ? options : [current, ...options];
}

function VersionSelect({
  id,
  value,
  options,
  onChange,
}: {
  id: string;
  value: string | null;
  options: readonly ModelVersionOption[];
  onChange: (value: string) => void;
}) {
  const list =
    value === null || options.some((o) => o.version === value)
      ? options
      : [{ version: value, label: value }, ...options];
  return (
    <Select
      value={value ?? undefined}
      disabled={list.length === 0}
      onValueChange={(next) => {
        if (next) onChange(next);
      }}
    >
      <SelectTrigger id={id}>
        <SelectValue placeholder={DRAWER.noVersion} />
      </SelectTrigger>
      <SelectContent>
        {list.map((option) => (
          <SelectItem key={option.version} value={option.version}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function ModelDrawer({
  start,
  settings,
  onConfirm,
  onClose,
}: {
  /** 打开时这一行的值（已在保存栏里改过的，是改后的值） */
  start: ModelUseEdit;
  settings: ModelSettings;
  /** 「确定」：交给页面进保存栏 */
  onConfirm: (edit: ModelUseEdit) => void;
  onClose: () => void;
}) {
  const use: ModelUse = start.use;
  const ids = useId();
  const fieldId = (name: string) => `${ids}-${name}`;
  const kind = modelKindOf(use);
  const chat = kind === 'chat';
  const noFallback = (noFallbackModelUses as readonly ModelUse[]).includes(use);
  const floor = MIN_OUTPUT_TOKENS_WITH_THINKING[use];
  const versions = settings.versions[use] ?? { prompts: [], schemas: [] };
  const initial = draftOf(start);
  const [draft, setDraft] = useState(initial);
  const [errors, setErrors] = useState<DrawerErrors>({});
  const [leaving, setLeaving] = useState(false);
  const focusField = useFocusField();
  const dirty = !sameDraft(draft, initial);

  function change(patch: Partial<DrawerDraft>) {
    setDraft((current) => ({ ...current, ...patch }));
    setErrors((current) => {
      const next = { ...current };
      if ('fallbackModel' in patch || 'primaryModel' in patch) delete next.fallbackModel;
      if ('maxOutputTokens' in patch || 'thinking' in patch) delete next.maxOutputTokens;
      if ('timeoutSeconds' in patch) delete next.timeoutSeconds;
      return next;
    });
  }

  function confirm(event?: FormEvent) {
    event?.preventDefault();
    const edit = editOfDraft(start, draft);
    const found = drawerErrorsOf(edit);
    const first = (['fallbackModel', 'maxOutputTokens', 'timeoutSeconds'] as const).find(
      (field) => found[field],
    );
    if (first) {
      setErrors(found);
      focusField(fieldId(first));
      return;
    }
    onConfirm(edit);
  }

  /** Esc、点遮罩、×、「取消」：有没确定的改动先确认（G8） */
  function requestClose() {
    if (dirty) setLeaving(true);
    else onClose();
  }

  const describedBy = (name: keyof DrawerErrors) =>
    errors[name] ? `${fieldId(name)}-error` : undefined;

  const primaryField = (
    <FormField label={DRAWER.labels.primary} htmlFor={fieldId('primaryModel')}>
      <Select
        value={draft.primaryModel}
        onValueChange={(value) => {
          if (value) change({ primaryModel: value });
        }}
      >
        <SelectTrigger id={fieldId('primaryModel')}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {withCurrent(settings.catalog[kind], draft.primaryModel).map((model) => (
            <SelectItem key={model} value={model}>
              {model}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </FormField>
  );

  const timeoutField = (
    <FormField
      label={DRAWER.labels.timeout}
      htmlFor={fieldId('timeoutSeconds')}
      hint={DRAWER.timeoutHint}
      error={errors.timeoutSeconds}
    >
      <AffixInput
        id={fieldId('timeoutSeconds')}
        suffix={DRAWER.seconds}
        inputMode="numeric"
        autoComplete="off"
        value={draft.timeoutSeconds}
        aria-invalid={errors.timeoutSeconds ? true : undefined}
        aria-describedby={describedBy('timeoutSeconds')}
        onChange={(event) => change({ timeoutSeconds: event.target.value })}
      />
    </FormField>
  );

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) requestClose();
      }}
    >
      <SheetContent className="w-130" data-testid="model-drawer">
        <SheetHeader title={DRAWER.title(use)} description={DRAWER.description} />
        <form noValidate className="flex min-h-0 flex-1 flex-col" onSubmit={confirm}>
          <SheetBody>
            {chat ? (
              <>
                <div className="grid grid-cols-2 items-start gap-3">
                  {primaryField}
                  <FormField
                    label={DRAWER.labels.fallback}
                    htmlFor={fieldId('fallbackModel')}
                    hint={noFallback ? undefined : DRAWER.fallbackHint}
                    error={errors.fallbackModel}
                  >
                    <DisabledReason reason={noFallback ? DRAWER.noFallbackHint : null}>
                      <Select
                        value={draft.fallbackModel ?? NONE}
                        disabled={noFallback}
                        onValueChange={(value) => {
                          if (value) change({ fallbackModel: value === NONE ? null : value });
                        }}
                      >
                        <SelectTrigger
                          id={fieldId('fallbackModel')}
                          aria-invalid={errors.fallbackModel ? true : undefined}
                          aria-describedby={describedBy('fallbackModel')}
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={NONE}>{DRAWER.noFallback}</SelectItem>
                          {withCurrent(settings.catalog.chat, draft.fallbackModel).map((model) => (
                            <SelectItem key={model} value={model}>
                              {model}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </DisabledReason>
                  </FormField>
                </div>
                <div className="grid grid-cols-2 items-start gap-3">
                  <FormField
                    label={DRAWER.labels.thinking}
                    htmlFor={fieldId('thinking')}
                    hint={DRAWER.thinkingHint}
                  >
                    <ToggleGroup
                      id={fieldId('thinking')}
                      type="single"
                      // 原型的分段底色铺满这一栏，三段靠左
                      className="flex w-full justify-start"
                      value={draft.thinking ?? undefined}
                      onValueChange={(value) => {
                        // 再点选中的那一项时 Radix 回调空串：保持原选
                        if (value) change({ thinking: value as ModelThinking });
                      }}
                    >
                      {modelThinkings.map((value) => (
                        <ToggleGroupItem key={value} value={value}>
                          {modelThinkingLabels[value]}
                        </ToggleGroupItem>
                      ))}
                    </ToggleGroup>
                  </FormField>
                  <FormField
                    label={DRAWER.labels.maxOutputTokens}
                    htmlFor={fieldId('maxOutputTokens')}
                    hint={floor === undefined ? undefined : DRAWER.maxOutputTokensHint(floor)}
                    error={errors.maxOutputTokens}
                  >
                    <AffixInput
                      id={fieldId('maxOutputTokens')}
                      suffix={DRAWER.tokens}
                      inputMode="numeric"
                      autoComplete="off"
                      value={draft.maxOutputTokens}
                      aria-invalid={errors.maxOutputTokens ? true : undefined}
                      aria-describedby={describedBy('maxOutputTokens')}
                      onChange={(event) => change({ maxOutputTokens: event.target.value })}
                    />
                  </FormField>
                </div>
                <div className="grid grid-cols-2 items-start gap-3">
                  {timeoutField}
                  <FormField
                    label={DRAWER.labels.prompt}
                    htmlFor={fieldId('promptVersion')}
                    hint={DRAWER.promptHint}
                  >
                    <VersionSelect
                      id={fieldId('promptVersion')}
                      value={draft.promptVersion}
                      options={versions.prompts}
                      onChange={(value) => change({ promptVersion: value })}
                    />
                  </FormField>
                </div>
                <FormField label={DRAWER.labels.schema} htmlFor={fieldId('schemaVersion')}>
                  <VersionSelect
                    id={fieldId('schemaVersion')}
                    value={draft.schemaVersion}
                    options={versions.schemas}
                    onChange={(value) => change({ schemaVersion: value })}
                  />
                </FormField>
                {isIntentBoundModelUse(use) && (
                  <div className="flex items-start gap-2 rounded-md border border-warning-line bg-warning-soft px-2.5 py-2">
                    <Lock aria-hidden className="mt-px size-3.5 shrink-0 text-warning-text" />
                    <p className="text-12 leading-normal text-ink-2">{DRAWER.intentNote(use)}</p>
                  </div>
                )}
              </>
            ) : (
              <div className="grid grid-cols-2 items-start gap-3">
                {primaryField}
                {timeoutField}
              </div>
            )}
          </SheetBody>
          <SheetFooter>
            <Button type="button" variant="outline" onClick={requestClose}>
              {DRAWER.cancel}
            </Button>
            <Button type="submit">{DRAWER.confirm}</Button>
          </SheetFooter>
        </form>
      </SheetContent>

      <UnsavedChangesDialog
        open={leaving}
        onOpenChange={setLeaving}
        description={LEAVE.drawer(use)}
        onDiscard={() => {
          setLeaving(false);
          onClose();
        }}
        onSaveAndLeave={() => {
          setLeaving(false);
          confirm();
        }}
      />
    </Sheet>
  );
}
