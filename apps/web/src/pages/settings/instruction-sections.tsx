import {
  INSTRUCTION_EXAMPLES_PER_KIND,
  INSTRUCTION_SECTION_MAX,
  instructionExampleVerdict,
  instructionSections,
  isStoreOverridable,
  type InstructionDetail,
  type InstructionExample,
  type InstructionOverrides,
  type InstructionSection,
  type InstructionSections,
} from '@forcome/contracts';
import { Pencil, Plus, Store, X } from 'lucide-react';
import { useState } from 'react';
import { DisabledReason } from '@/components/disabled-reason';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { A11Y, EXAMPLES, SECTION } from './k21-copy';

/*
 * P19「处理说明」页签中间一栏（原型 StatesAdmin K21，PRD P19；合并期待办 43）：五段说明各一张卡（标题 + ✎），下接「正反例」。
 * - 全部店铺：✎ 就地改这一段，「存入草稿」存进全局草稿（没有草稿就建一个）。
 * - 选了店铺：卡里是全局在用的正文；可覆盖的四段（处理步骤、何时给哪种方案、3 版草稿如何区分、语气与禁忌）下面接本店铺的覆盖框，
 *   标题旁「店铺名 覆盖」；✎ 改的是覆盖（新建时为空，上方灰字是全局那段作参照，协调者 2026-12-11 ③），留空保存即取消覆盖。
 *   「适用与不适用」与正反例只能全局（R-ST-04「意图只能全局配置」），✎ 与「从工单添加」置灰并悬停说明。
 */

/** 存草稿时的改动：全局为段落与正反例，店铺为覆盖 */
export interface DraftPatch {
  readonly sections?: Partial<InstructionSections>;
  readonly overrides?: Partial<InstructionOverrides>;
  readonly examples?: readonly InstructionExample[];
}

function SectionEditor({
  initial,
  reference,
  required,
  saving,
  onCancel,
  onSave,
}: {
  initial: string;
  /** 店铺覆盖时上方的全局正文（灰字参照） */
  reference: string | null;
  required: boolean;
  saving: boolean;
  onCancel: () => void;
  onSave: (text: string) => void;
}) {
  const [text, setText] = useState(initial);
  const tooLong = text.length > INSTRUCTION_SECTION_MAX;
  const missing = required && text.trim() === '';
  const error = tooLong
    ? SECTION.tooLong(INSTRUCTION_SECTION_MAX)
    : missing
      ? SECTION.required
      : null;
  return (
    <div className="flex flex-col gap-2">
      {reference !== null && (
        <div className="flex flex-col gap-0.5">
          <span className="text-11 font-semibold text-subtle-foreground">
            {SECTION.globalReference}
          </span>
          <p className="text-12 leading-normal whitespace-pre-line text-subtle-foreground">
            {reference || SECTION.empty}
          </p>
        </div>
      )}
      <Textarea
        autoFocus
        rows={4}
        value={text}
        aria-invalid={error !== null}
        placeholder={reference !== null ? SECTION.overridePlaceholder : undefined}
        counter={SECTION.counter(text.length, INSTRUCTION_SECTION_MAX)}
        onChange={(event) => setText(event.target.value)}
      />
      <div className="flex items-center justify-between gap-3">
        <span className={cn('text-11', error ? 'text-destructive-text' : 'text-subtle-foreground')}>
          {error ?? (reference !== null ? SECTION.overrideHint : '')}
        </span>
        <div className="flex shrink-0 items-center gap-2">
          <Button variant="outline" size="sm" onClick={onCancel} disabled={saving}>
            {SECTION.cancel}
          </Button>
          <Button size="sm" loading={saving} disabled={error !== null} onClick={() => onSave(text)}>
            {SECTION.save}
          </Button>
        </div>
      </div>
    </div>
  );
}

function SectionCard({
  section,
  detail,
  saving,
  onSave,
}: {
  section: InstructionSection;
  detail: InstructionDetail;
  saving: boolean;
  onSave: (patch: DraftPatch) => Promise<boolean>;
}) {
  const [editing, setEditing] = useState(false);
  const storeName = detail.storeName;
  const text = detail.sections[section];
  const overridable = storeName !== null && isStoreOverridable(section);
  const override =
    overridable && isStoreOverridable(section) ? (detail.overrides?.[section] ?? null) : null;
  const locked = storeName !== null && !overridable;

  async function save(value: string) {
    const patch: DraftPatch = overridable
      ? { overrides: { [section]: value.trim() === '' ? null : value.trim() } }
      : { sections: { [section]: value } };
    if (await onSave(patch)) setEditing(false);
  }

  const editButton = (
    <Button
      variant="ghost"
      size="icon"
      className="size-7"
      aria-label={SECTION.edit(section)}
      disabled={locked || editing}
      onClick={() => setEditing(true)}
    >
      <Pencil className="size-3.5" />
    </Button>
  );

  return (
    <section
      className={cn(
        'flex flex-col gap-1.5 rounded-lg border bg-card px-3.5 py-3 shadow-xs',
        override !== null && 'border-primary-line',
      )}
      data-testid={`instruction-section-${section}`}
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <h3 className="text-13 leading-normal font-bold text-foreground">
            {SECTION.label(section)}
          </h3>
          {override !== null && storeName && (
            <Badge tone="accent">
              <Store aria-hidden className="size-3" strokeWidth={2} />
              {SECTION.overrideChip(storeName)}
            </Badge>
          )}
        </div>
        <DisabledReason reason={locked ? SECTION.globalOnly : null}>{editButton}</DisabledReason>
      </div>
      {/* 编辑本店铺覆盖时，全局那段改在编辑框上方以灰字参照出现，这里不再重复 */}
      {editing && overridable ? null : editing ? (
        <SectionEditor
          initial={text}
          reference={null}
          required={section === 'applicability'}
          saving={saving}
          onCancel={() => setEditing(false)}
          onSave={(value) => void save(value)}
        />
      ) : (
        <p
          className={cn(
            'text-13 leading-normal whitespace-pre-line',
            text ? 'text-ink-2' : 'text-subtle-foreground',
          )}
        >
          {text || SECTION.empty}
        </p>
      )}
      {editing && overridable ? (
        <SectionEditor
          initial={override ?? ''}
          reference={text}
          required={false}
          saving={saving}
          onCancel={() => setEditing(false)}
          onSave={(value) => void save(value)}
        />
      ) : (
        override !== null && (
          <div className="flex items-start gap-2 rounded-md border border-primary-line bg-primary-soft px-2.5 py-1.75">
            <Store
              aria-hidden
              className="mt-0.5 size-3.5 shrink-0 text-primary-text"
              strokeWidth={2}
            />
            <p className="text-12 leading-normal font-semibold whitespace-pre-line text-primary-text">
              {override}
            </p>
          </div>
        )
      )}
    </section>
  );
}

function ExampleRow({
  example,
  removable,
  saving,
  onRemove,
}: {
  example: InstructionExample;
  removable: boolean;
  saving: boolean;
  onRemove: () => void;
}) {
  return (
    <div className="group flex items-center gap-2" data-testid="instruction-example">
      <Badge tone={example.kind === 'positive' ? 'success' : 'neutral'}>
        {EXAMPLES.kind(example.kind)}
      </Badge>
      <span className="min-w-0 truncate text-12 text-ink-2" title={example.text}>
        {EXAMPLES.quote(example.text)}
      </span>
      <span className="shrink-0 text-12 font-semibold whitespace-nowrap text-muted-foreground">
        {EXAMPLES.verdict(instructionExampleVerdict(example))}
      </span>
      {removable && (
        <Button
          variant="ghost"
          size="icon"
          className="ml-auto size-6 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
          aria-label={EXAMPLES.remove(example.kind)}
          disabled={saving}
          onClick={onRemove}
        >
          <X className="size-3.5" />
        </Button>
      )}
    </div>
  );
}

function ExamplesCard({
  detail,
  saving,
  onAdd,
  onSave,
}: {
  detail: InstructionDetail;
  saving: boolean;
  onAdd: () => void;
  onSave: (patch: DraftPatch) => Promise<boolean>;
}) {
  const global = detail.storeName === null;
  const count = (kind: InstructionExample['kind']) =>
    detail.examples.filter((example) => example.kind === kind).length;
  const full =
    count('positive') >= INSTRUCTION_EXAMPLES_PER_KIND &&
    count('negative') >= INSTRUCTION_EXAMPLES_PER_KIND;
  const reason = !global ? SECTION.globalOnly : full ? EXAMPLES.full : null;
  return (
    <section
      aria-label={A11Y.examples}
      className="flex flex-col gap-1.5 rounded-lg border bg-card px-3.5 py-3 shadow-xs"
      data-testid="instruction-examples"
    >
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-13 leading-normal font-bold text-foreground">{EXAMPLES.title}</h3>
        <DisabledReason reason={reason}>
          <Button variant="text-link" size="text" disabled={reason !== null} onClick={onAdd}>
            {EXAMPLES.add}
            <Plus className="size-3.5" />
          </Button>
        </DisabledReason>
      </div>
      <div className="flex flex-col gap-1.25">
        {detail.examples.length === 0 ? (
          <span className="text-12 text-subtle-foreground">{EXAMPLES.empty}</span>
        ) : (
          // 正例在前
          [...detail.examples]
            .map((example, index) => ({ example, index }))
            .sort((a, b) =>
              a.example.kind === b.example.kind ? 0 : a.example.kind === 'positive' ? -1 : 1,
            )
            .map(({ example, index }) => (
              <ExampleRow
                key={`${index}-${example.text}`}
                example={example}
                removable={global}
                saving={saving}
                onRemove={() =>
                  void onSave({ examples: detail.examples.filter((_, i) => i !== index) })
                }
              />
            ))
        )}
      </div>
      <p className="text-12 leading-normal text-muted-foreground">{EXAMPLES.note}</p>
    </section>
  );
}

/** 中间一栏：五段说明与正反例 */
export function InstructionSectionsColumn({
  detail,
  saving,
  onSave,
  onAddExample,
}: {
  detail: InstructionDetail;
  saving: boolean;
  onSave: (patch: DraftPatch) => Promise<boolean>;
  onAddExample: () => void;
}) {
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-2.5">
      {instructionSections.map((section) => (
        <SectionCard
          key={section}
          section={section}
          detail={detail}
          saving={saving}
          onSave={onSave}
        />
      ))}
      <ExamplesCard detail={detail} saving={saving} onAdd={onAddExample} onSave={onSave} />
    </div>
  );
}
