import {
  INSTRUCTION_EXAMPLE_MAX,
  INSTRUCTION_EXAMPLE_NOTE_MAX,
  instructionExampleKinds,
  instructionExampleVerdict,
  instructionSections,
  intentLabels,
  intents,
  isStoreOverridable,
  type InstructionExample,
  type InstructionExampleKind,
  type InstructionPublishCheck,
  type InstructionVersion,
  type Intent,
} from '@forcome/contracts';
import { useQuery } from '@tanstack/react-query';
import { CircleCheck, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { DisabledReason } from '@/components/disabled-reason';
import { FormField } from '@/components/form-field';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogHeader,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { api } from '@/lib/api';
import { formatDayClock } from '@/lib/channel';
import { instructionVersionsQuery } from '@/lib/instructions';
import { cn } from '@/lib/utils';
import {
  ADD_EXAMPLE,
  EXAMPLES,
  HEADER,
  HISTORY,
  PUBLISH_CONFIRM,
  ROLLBACK_CONFIRM,
  SECTION,
} from './k21-copy';

/*
 * P19「处理说明」页签的弹窗（合并期待办 43）：
 * - 发布的二次确认（K21 ③）：标题「发布「意图」处理说明 vN？」、说明、回归一行与 judge 质量分一行（第 44 张接上回归后才有分数），
 *   有发布的影响时（第 45、47、51 张）再加警示框；回滚的二次确认同一个写法。
 * - 历史版本与对比、从工单添加（代理补，原型只画了入口）。
 */

/** 发布与回滚的二次确认 */
export function PublishConfirmDialog({
  open,
  title,
  description,
  regression,
  check,
  checkError,
  confirm,
  pending,
  onOpenChange,
  onConfirm,
}: {
  open: boolean;
  title: string;
  description: string;
  regression: string;
  /** 发布门的判定；还在核对为 null */
  check: InstructionPublishCheck | null;
  /** 核对失败（接口出错）的原因 */
  checkError: string | null;
  confirm: string;
  pending: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}) {
  const judge = check?.gate.judge ?? null;
  /** 不能确认的原因：还在核对、核对出错、发布门没过（回滚时才会遇到：发布按钮在门没过时已置灰） */
  const blocked =
    check === null
      ? (checkError ?? HEADER.checking)
      : check.gate.outcome === 'passed'
        ? null
        : (check.gate.reason ?? HEADER.checking);
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent className="w-115" data-testid="instruction-publish-dialog">
        <AlertDialogHeader title={title} description={description} />
        <div className="flex flex-col gap-3 px-5 pt-3.5 pb-4.5">
          <div className="flex flex-col gap-1.5">
            <div className="flex items-start gap-1.5">
              {blocked === null ? (
                <CircleCheck
                  aria-hidden
                  className="mt-0.5 size-3.5 shrink-0 text-success"
                  strokeWidth={2}
                />
              ) : (
                <TriangleAlert
                  aria-hidden
                  className="mt-0.5 size-3.5 shrink-0 text-warning"
                  strokeWidth={2}
                />
              )}
              <span className="text-12 font-semibold whitespace-nowrap text-ink-2">
                {PUBLISH_CONFIRM.regression}
              </span>
              <span className="text-12 leading-normal text-muted-foreground">
                {blocked ?? regression}
              </span>
            </div>
            {judge && (
              <div className="flex items-start gap-1.5">
                <CircleCheck
                  aria-hidden
                  className="mt-0.5 size-3.5 shrink-0 text-success"
                  strokeWidth={2}
                />
                <span className="text-12 font-semibold whitespace-nowrap text-ink-2">
                  {PUBLISH_CONFIRM.judge}
                </span>
                <span className="text-12 leading-normal text-muted-foreground">
                  {PUBLISH_CONFIRM.judgeLine(judge.score, judge.previousNo, judge.previous)}
                </span>
              </div>
            )}
          </div>
          {check?.impact && (
            <div className="flex items-start gap-2.5 rounded-lg border border-warning-line bg-warning-banner px-3 py-2.5">
              <div className="flex size-6 shrink-0 items-center justify-center rounded-full bg-warning-banner-icon">
                <TriangleAlert aria-hidden className="size-3.5 text-warning" strokeWidth={2} />
              </div>
              <div className="flex min-w-0 flex-1 flex-col gap-0.5 pt-0.5">
                <span className="text-13 font-semibold text-foreground">{check.impact.title}</span>
                <span className="text-12 leading-[1.55] text-ink-2">{check.impact.detail}</span>
              </div>
            </div>
          )}
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel>
            <Button variant="outline" autoFocus>
              {PUBLISH_CONFIRM.cancel}
            </Button>
          </AlertDialogCancel>
          <DisabledReason reason={pending ? null : blocked}>
            <Button loading={pending} disabled={!pending && blocked !== null} onClick={onConfirm}>
              {confirm}
            </Button>
          </DisabledReason>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

const day = (iso: string | null) => (iso ? formatDayClock(iso) : '');

function VersionRow({
  version,
  selected,
  onSelect,
}: {
  version: InstructionVersion;
  selected: boolean;
  onSelect: () => void;
}) {
  const source = HISTORY.source(version.source, version.rolledBackFromNo);
  const at = version.publishedAt ?? version.updatedAt;
  const who = version.publishedAt ? version.publishedBy : version.updatedBy;
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      className={cn(
        'flex flex-col gap-0.5 rounded-md px-2.5 py-1.75 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring',
        selected ? 'bg-primary-soft shadow-[inset_3px_0_0_var(--primary)]' : 'hover:bg-accent',
      )}
      data-testid="instruction-version"
    >
      <span className="flex items-center gap-1.5">
        <span
          className={cn('text-13 font-semibold', selected ? 'text-primary-text' : 'text-ink-2')}
        >
          {HISTORY.version(version.versionNo)}
        </span>
        <Badge
          tone={
            version.status === 'published'
              ? 'success'
              : version.status === 'draft'
                ? 'warning'
                : 'muted'
          }
        >
          {HISTORY.status[version.status]}
        </Badge>
      </span>
      <span className="text-11 text-subtle-foreground">
        {HISTORY.at(day(at), who)}
        {source && ` · ${source}`}
      </span>
    </button>
  );
}

/** 一段的对比：没改写「未改动」，改了左右并排（左边所选的版本，右边发布版本） */
function CompareRow({
  label,
  current,
  selected,
  currentNo,
  selectedNo,
}: {
  label: string;
  current: string;
  selected: string;
  currentNo: number;
  selectedNo: number;
}) {
  const same = current === selected;
  return (
    <div className="flex flex-col gap-1 border-t border-border-soft py-2 first:border-t-0">
      <div className="flex items-center gap-2">
        <span className="text-12 font-semibold text-ink-2">{label}</span>
        {same && <span className="text-11 text-subtle-foreground">{HISTORY.unchanged}</span>}
      </div>
      {!same && (
        <div className="grid grid-cols-2 gap-2.5">
          {[
            { no: selectedNo, text: selected, tone: 'text-foreground' },
            { no: currentNo, text: current, tone: 'text-muted-foreground' },
          ].map((side) => (
            <div key={side.no} className="flex flex-col gap-0.5 rounded-md bg-muted px-2.5 py-1.5">
              <span className="text-11 font-semibold text-subtle-foreground">
                {HISTORY.version(side.no)}
              </span>
              <p className={cn('text-12 leading-normal whitespace-pre-line', side.tone)}>
                {side.text || HISTORY.removed}
              </p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function examplesText(examples: readonly InstructionExample[]): string {
  return examples
    .map(
      (e) =>
        `${EXAMPLES.kind(e.kind)} ${EXAMPLES.quote(e.text)} ${EXAMPLES.verdict(instructionExampleVerdict(e))}`,
    )
    .join('\n');
}

/** 历史版本与对比（代理补）：左列版本，右边与发布版本逐段对比；已发布过、不是当前的那一版可「回滚到这一版」 */
export function HistoryDialog({
  open,
  intent,
  storeId,
  storeName,
  onOpenChange,
  onRollback,
}: {
  open: boolean;
  intent: Intent;
  storeId: string | null;
  storeName: string | null;
  onOpenChange: (open: boolean) => void;
  onRollback: (version: InstructionVersion) => void;
}) {
  const versions = useQuery({ ...instructionVersionsQuery(intent, storeId), enabled: open });
  const items = versions.data?.items ?? [];
  const [chosen, setChosen] = useState<string | null>(null);
  const current = items.find((v) => v.status === 'published') ?? null;
  const selected = items.find((v) => v.id === chosen) ?? items[0] ?? null;
  const store = storeId !== null;
  const sectionRows = (version: InstructionVersion) =>
    instructionSections
      .filter((section) => !store || isStoreOverridable(section))
      .map((section) => ({
        key: section,
        label: SECTION.label(section),
        text: store
          ? ((isStoreOverridable(section) ? version.overrides?.[section] : null) ?? '')
          : (version.sections?.[section] ?? ''),
      }));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-220" data-testid="instruction-history">
        <DialogHeader title={HISTORY.title(intent, storeName)} />
        <DialogBody className="max-h-[70vh] flex-row gap-4 overflow-hidden">
          {items.length === 0 ? (
            <p className="text-13 text-muted-foreground">
              {versions.isPending ? '' : HISTORY.empty}
            </p>
          ) : (
            <>
              <div className="flex w-52 shrink-0 flex-col gap-0.5 overflow-y-auto">
                {items.map((version) => (
                  <VersionRow
                    key={version.id}
                    version={version}
                    selected={version.id === selected?.id}
                    onSelect={() => setChosen(version.id)}
                  />
                ))}
              </div>
              {selected && (
                <div className="flex min-w-0 flex-1 flex-col gap-2 overflow-y-auto">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-13 font-semibold text-foreground">
                      {current
                        ? current.id === selected.id
                          ? `${HISTORY.version(selected.versionNo)} · ${HISTORY.same}`
                          : HISTORY.compare(selected.versionNo, current.versionNo)
                        : HISTORY.noPublished(selected.versionNo)}
                    </span>
                    {current && selected.status !== 'draft' && selected.id !== current.id && (
                      <Button variant="outline" size="sm" onClick={() => onRollback(selected)}>
                        {HISTORY.rollback}
                      </Button>
                    )}
                  </div>
                  <div className="flex flex-col">
                    {sectionRows(selected).map((row) => (
                      <CompareRow
                        key={row.key}
                        label={row.label}
                        current={
                          current
                            ? (sectionRows(current).find((r) => r.key === row.key)?.text ?? '')
                            : row.text
                        }
                        selected={row.text}
                        currentNo={current?.versionNo ?? selected.versionNo}
                        selectedNo={selected.versionNo}
                      />
                    ))}
                    {!store && (
                      <CompareRow
                        label={HISTORY.examples}
                        current={examplesText(current?.examples ?? selected.examples)}
                        selected={examplesText(selected.examples)}
                        currentNo={current?.versionNo ?? selected.versionNo}
                        selectedNo={selected.versionNo}
                      />
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

/** 「从工单添加」（代理补）：读工单最近一封客户来信与它的意图预填，客服主管核对后加进草稿 */
export function AddExampleDialog({
  open,
  intent,
  examples,
  pending,
  onOpenChange,
  onAdd,
}: {
  open: boolean;
  intent: Intent;
  examples: readonly InstructionExample[];
  pending: boolean;
  onOpenChange: (open: boolean) => void;
  onAdd: (example: InstructionExample) => void;
}) {
  const [ticket, setTicket] = useState('');
  const [loaded, setLoaded] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [text, setText] = useState('');
  const [kind, setKind] = useState<InstructionExampleKind>('positive');
  const [target, setTarget] = useState<Intent>(intent);
  const [note, setNote] = useState('');
  const full = (k: InstructionExampleKind) => examples.filter((e) => e.kind === k).length >= 2;

  async function load() {
    setLoading(true);
    setLoadError(null);
    try {
      const detail = await api.inboxTicket(ticket.trim());
      const letter = detail.messages.findLast((message) => message.direction === 'inbound');
      if (!letter) {
        setLoadError(ADD_EXAMPLE.noLetter);
        return;
      }
      setText(letter.body.trim().slice(0, INSTRUCTION_EXAMPLE_MAX));
      const judged = detail.analysis?.intent ?? null;
      if (judged) {
        setTarget(judged);
        setKind(judged === intent ? 'positive' : 'negative');
      }
      setLoaded(detail.ticket.number);
    } catch {
      setLoadError(ADD_EXAMPLE.loadFailed);
    } finally {
      setLoading(false);
    }
  }

  const effectiveTarget = kind === 'positive' ? intent : target;
  const problem =
    text.trim() === ''
      ? ''
      : text.length > INSTRUCTION_EXAMPLE_MAX
        ? SECTION.tooLong(INSTRUCTION_EXAMPLE_MAX)
        : kind === 'negative' && effectiveTarget === intent
          ? ADD_EXAMPLE.intentHint(intentLabels[intent])
          : full(kind)
            ? EXAMPLES.full
            : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-130" data-testid="instruction-add-example">
        <DialogHeader title={ADD_EXAMPLE.title} />
        <DialogBody>
          <FormField
            label={ADD_EXAMPLE.ticket}
            htmlFor="example-ticket"
            error={loadError ?? undefined}
          >
            <div className="flex items-center gap-2">
              <Input
                id="example-ticket"
                value={ticket}
                placeholder={ADD_EXAMPLE.ticketPlaceholder}
                onChange={(event) => setTicket(event.target.value)}
              />
              <Button
                variant="outline"
                loading={loading}
                disabled={ticket.trim() === ''}
                onClick={() => void load()}
              >
                {ADD_EXAMPLE.load}
              </Button>
            </div>
          </FormField>
          <FormField
            label={ADD_EXAMPLE.text}
            htmlFor="example-text"
            required
            hint={ADD_EXAMPLE.textHint}
          >
            <Textarea
              id="example-text"
              rows={3}
              value={text}
              counter={`${text.length} / ${INSTRUCTION_EXAMPLE_MAX}`}
              onChange={(event) => setText(event.target.value)}
            />
          </FormField>
          <div className="flex items-start gap-4">
            <FormField label={ADD_EXAMPLE.kind}>
              <ToggleGroup
                type="single"
                aria-label={ADD_EXAMPLE.kind}
                value={kind}
                onValueChange={(value) => {
                  if (value === 'positive' || value === 'negative') setKind(value);
                }}
              >
                {instructionExampleKinds.map((k) => (
                  <ToggleGroupItem key={k} value={k}>
                    {EXAMPLES.kind(k)}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </FormField>
            <div className="min-w-0 flex-1">
              <FormField
                label={ADD_EXAMPLE.intent}
                hint={ADD_EXAMPLE.intentHint(intentLabels[intent])}
              >
                <Select
                  value={effectiveTarget}
                  disabled={kind === 'positive'}
                  onValueChange={(value) => setTarget(value as Intent)}
                >
                  <SelectTrigger aria-label={ADD_EXAMPLE.intent}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {intents.map((i) => (
                      <SelectItem key={i} value={i}>
                        {intentLabels[i]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </FormField>
            </div>
          </div>
          <FormField label={ADD_EXAMPLE.note} htmlFor="example-note">
            <Input
              id="example-note"
              value={note}
              maxLength={INSTRUCTION_EXAMPLE_NOTE_MAX}
              placeholder={ADD_EXAMPLE.notePlaceholder}
              onChange={(event) => setNote(event.target.value)}
            />
          </FormField>
          {problem && <p className="text-12 text-destructive-text">{problem}</p>}
        </DialogBody>
        <DialogFooter>
          <DialogClose>
            <Button variant="outline">{ADD_EXAMPLE.cancel}</Button>
          </DialogClose>
          <Button
            loading={pending}
            disabled={problem !== null}
            onClick={() =>
              onAdd({
                kind,
                text: text.trim(),
                intent: effectiveTarget,
                note: note.trim() || null,
                ticketNumber: loaded,
              })
            }
          >
            {ADD_EXAMPLE.confirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** 回滚确认的文案参数（发布版本号与新版本号） */
export function rollbackCopy(
  intent: Intent,
  target: InstructionVersion,
  current: { readonly versionNo: number },
  nextNo: number,
  store: string | null,
) {
  return {
    title: ROLLBACK_CONFIRM.title(intent, target.versionNo, store),
    description: ROLLBACK_CONFIRM.description(target.versionNo, nextNo, current.versionNo),
    regression: ROLLBACK_CONFIRM.regressionPassed(target.versionNo),
    confirm: ROLLBACK_CONFIRM.confirm(target.versionNo),
  };
}
