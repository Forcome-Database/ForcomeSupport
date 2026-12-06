import {
  riskSignalLabels,
  type PredraftRiskSignal,
  type RiskSignalCode,
  type RiskSignalRow,
  type RiskSignalSettings,
} from '@forcome/contracts';
import { ChevronDown, ChevronRight, Lock, TriangleAlert } from 'lucide-react';
import { useId, useState, type KeyboardEvent } from 'react';
import { AffixInput } from '@/components/affix-input';
import { FieldError } from '@/components/form-field';
import { SectionLabel } from '@/components/section-label';
import { TicketPriorityBadge } from '@/components/ticket-badges';
import {
  AlertDialog,
  AlertDialogBody,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogHeader,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { A11Y, RISK, RISK_CONFIRM } from './p19-copy';
import { parseThreshold, type RiskForm } from './risk-signal-edits';

/*
 * P19「风险信号」页签（原型 StatesAdmin K15，build_settings.p19_risk；PRD 7.4、P19，合并期待办 16）：
 * - 区块头「风险信号 7 条 · 命中即转人工，多条命中取优先级最高的一条」，右侧图例「锁定，不可关闭」「关闭需二次确认」；
 * - 一张卡里 7 行：信号名 + 优先级徽标、说明（高价值那行是「订单或累计消费超过 [$ 300] 改阈值需二次确认，记入审计日志」）、
 *   可关的两类写关闭影响（警示色）、关键词清单只读展开（「关键词 N 个」，展开后带「只读 · 代码仓库维护，随回归发布」）；右侧
 *   「命中后预先起草」开关（四类）或「不起草」、竖线、锁定的写「不可关闭」带锁的灰开关，可关的是开关。
 * - 二次确认（协调者 2026-12-06）：关掉重复联系、高价值，改阈值（失焦或回车时）先确认，确认后进底部保存栏，取消则恢复；
 *   重新打开与「命中后预先起草」不确认。改阈值的影响按近 30 天高价值判定依据的金额数（和现在生效的阈值比）。
 */

type Confirm =
  | { readonly kind: 'close_repeat' }
  | { readonly kind: 'close_high_value' }
  | { readonly kind: 'threshold'; readonly to: number };

function KeywordList({ row }: { row: RiskSignalRow }) {
  const [open, setOpen] = useState(false);
  const unprocessable = row.code === 'unprocessable_content';
  if (!row.keywords && !unprocessable) return null;
  const label = unprocessable ? RISK.judging : RISK.keywords(row.keywords?.length ?? 0);
  const words = unprocessable
    ? RISK.judgingRule
    : [
        ...(row.keywords ?? []).map((keyword) => keyword.word),
        ...(row.code === 'injection_suspected' ? [RISK.alsoModel] : []),
      ].join(' · ');
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
          className="flex items-center gap-1 rounded-xs text-12 outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Chevron aria-hidden className="size-3 text-subtle-foreground" strokeWidth={2} />
          <span className={open ? 'font-semibold text-ink-2' : 'text-muted-foreground'}>
            {label}
          </span>
        </button>
        {open && (
          <Badge tone="muted">
            <Lock aria-hidden className="size-2.5" strokeWidth={2.25} />
            {RISK.readOnly}
          </Badge>
        )}
      </div>
      {open && (
        <div
          className="rounded-md bg-muted px-2.5 py-1.5 text-12 leading-[1.6] text-ink-2"
          data-testid={`risk-keywords-${row.code}`}
        >
          {words}
        </div>
      )}
    </div>
  );
}

function ThresholdInput({
  value,
  onCommit,
}: {
  value: number;
  /** 输入了与当前不同的有效阈值（失焦或回车） */
  onCommit: (to: number) => void;
}) {
  const id = useId();
  /** 正在输入的字；没在改时为 null（显示当前值） */
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  function commit() {
    if (draft === null) return;
    const to = parseThreshold(draft);
    if (to === null) {
      setError(RISK.thresholdInvalid);
      return;
    }
    setDraft(null);
    setError(null);
    if (to !== value) onCommit(to);
  }

  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-12 whitespace-nowrap text-muted-foreground">
          {RISK.highValueBefore}
        </span>
        <AffixInput
          id={id}
          prefix="$"
          inputMode="numeric"
          aria-label={RISK.thresholdInput}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          className="h-6.5 w-21"
          value={draft ?? String(value)}
          onChange={(event) => {
            setDraft(event.target.value);
            if (error) setError(null);
          }}
          onBlur={commit}
          onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
            if (event.key === 'Enter') {
              // 不让这次回车再落到弹出的确认框上（焦点先移到「取消」，回车的 keypress 会点到它）
              event.preventDefault();
              commit();
            }
            if (event.key === 'Escape') {
              setDraft(null);
              setError(null);
            }
          }}
        />
        <span className="text-12 whitespace-nowrap text-subtle-foreground">
          {RISK.highValueAfter}
        </span>
      </div>
      {error && <FieldError id={`${id}-error`} messages={[error]} />}
    </div>
  );
}

function SignalRow({
  row,
  form,
  onToggle,
  onPredraft,
  onThreshold,
}: {
  row: RiskSignalRow;
  form: RiskForm;
  onToggle: (code: RiskSignalCode, on: boolean) => void;
  onPredraft: (code: PredraftRiskSignal, on: boolean) => void;
  onThreshold: (to: number) => void;
}) {
  const enabled =
    row.code === 'repeat_contact'
      ? form.repeatContactEnabled
      : row.code === 'high_value'
        ? form.highValueEnabled
        : row.enabled;
  const predraft = row.predraft === null ? null : form.predraft[row.code as PredraftRiskSignal];
  return (
    <li
      className="flex items-start gap-4 border-border-soft px-4 py-2.5 not-first:border-t"
      data-testid={`risk-signal-${row.code}`}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex items-center gap-2">
          <span className="text-13 font-semibold text-foreground">
            {riskSignalLabels[row.code]}
          </span>
          <TicketPriorityBadge priority={row.priority} />
        </div>
        {row.code === 'high_value' ? (
          <ThresholdInput value={form.highValueThresholdUsd} onCommit={onThreshold} />
        ) : (
          <p className="text-12 text-muted-foreground">{RISK.descriptions[row.code]}</p>
        )}
        {row.handoffs30d !== null && (
          <p className="flex items-center gap-1.25 text-12 text-warning-text">
            <TriangleAlert aria-hidden className="size-3.25 shrink-0" strokeWidth={2} />
            {RISK.offImpact(row.handoffs30d)}
          </p>
        )}
        <KeywordList row={row} />
      </div>
      <div className="flex shrink-0 items-center gap-3 pt-0.5">
        {predraft === null ? (
          <span className="text-12 whitespace-nowrap text-subtle-foreground">{RISK.noDraft}</span>
        ) : (
          <span className="flex items-center gap-1.5">
            <Switch
              checked={predraft}
              aria-label={RISK.predraftToggle(row.code)}
              onCheckedChange={(on) => onPredraft(row.code as PredraftRiskSignal, on)}
            />
            <span className="text-12 whitespace-nowrap text-ink-2">{RISK.predraft}</span>
          </span>
        )}
        <span aria-hidden className="h-4.5 w-px bg-border" />
        {row.locked ? (
          <>
            <span className="text-12 whitespace-nowrap text-subtle-foreground">{RISK.locked}</span>
            <span className="flex items-center gap-1.5">
              <Switch checked disabled aria-label={RISK.toggle(row.code)} />
              <Lock aria-hidden className="size-3.25 text-subtle-foreground" strokeWidth={2} />
            </span>
          </>
        ) : (
          <Switch
            checked={enabled}
            aria-label={RISK.toggle(row.code)}
            onCheckedChange={(on) => onToggle(row.code, on)}
          />
        )}
      </div>
    </li>
  );
}

function ConfirmDialog({
  confirm,
  settings,
  form,
  onCancel,
  onConfirm,
}: {
  confirm: Confirm | null;
  settings: RiskSignalSettings;
  form: RiskForm;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const impactOf = (code: RiskSignalCode) =>
    settings.signals.find((signal) => signal.code === code)?.handoffs30d ?? 0;
  const copy =
    confirm?.kind === 'close_repeat'
      ? {
          title: RISK_CONFIRM.closeRepeat.title,
          body: RISK_CONFIRM.closeRepeat.body(impactOf('repeat_contact')),
          confirm: RISK_CONFIRM.closeRepeat.confirm,
        }
      : confirm?.kind === 'close_high_value'
        ? {
            title: RISK_CONFIRM.closeHighValue.title,
            body: RISK_CONFIRM.closeHighValue.body(
              form.highValueThresholdUsd,
              impactOf('high_value'),
            ),
            confirm: RISK_CONFIRM.closeHighValue.confirm,
          }
        : confirm?.kind === 'threshold'
          ? {
              title: RISK_CONFIRM.threshold.title,
              body: RISK_CONFIRM.threshold.body(
                confirm.to,
                settings.highValueAmounts30d,
                settings.highValueThresholdUsd,
              ),
              confirm: RISK_CONFIRM.threshold.confirm,
            }
          : null;
  return (
    <AlertDialog
      open={copy !== null}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      {copy && (
        <AlertDialogContent className="w-110">
          <AlertDialogHeader tone="warning" title={copy.title} />
          <AlertDialogBody className="text-13 leading-normal text-muted-foreground">
            {copy.body}
          </AlertDialogBody>
          <AlertDialogFooter>
            <AlertDialogCancel>
              <Button type="button" variant="outline" autoFocus>
                {RISK_CONFIRM.cancel}
              </Button>
            </AlertDialogCancel>
            <Button type="button" onClick={onConfirm}>
              {copy.confirm}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      )}
    </AlertDialog>
  );
}

export function RiskSignalsTab({
  settings,
  form,
  onChange,
}: {
  settings: RiskSignalSettings;
  form: RiskForm;
  onChange: (form: RiskForm) => void;
}) {
  const [confirm, setConfirm] = useState<Confirm | null>(null);

  function toggle(code: RiskSignalCode, on: boolean) {
    if (code !== 'repeat_contact' && code !== 'high_value') return;
    if (on) {
      onChange(
        code === 'repeat_contact'
          ? { ...form, repeatContactEnabled: true }
          : { ...form, highValueEnabled: true },
      );
      return;
    }
    setConfirm({ kind: code === 'repeat_contact' ? 'close_repeat' : 'close_high_value' });
  }

  function confirmed() {
    if (!confirm) return;
    if (confirm.kind === 'close_repeat') onChange({ ...form, repeatContactEnabled: false });
    if (confirm.kind === 'close_high_value') onChange({ ...form, highValueEnabled: false });
    if (confirm.kind === 'threshold') onChange({ ...form, highValueThresholdUsd: confirm.to });
    setConfirm(null);
  }

  return (
    <section aria-label={A11Y.signals} className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <div className="flex items-center gap-2">
          <SectionLabel>{RISK.label}</SectionLabel>
          <span className="text-12 whitespace-nowrap text-muted-foreground">
            {RISK.count(settings.signals.length)}
          </span>
        </div>
        <div className="flex items-center gap-3.5">
          <span className="flex items-center gap-1 text-12 whitespace-nowrap text-muted-foreground">
            <Lock aria-hidden className="size-3 text-subtle-foreground" strokeWidth={2} />
            {RISK.legendLocked}
          </span>
          <span className="flex items-center gap-1 text-12 whitespace-nowrap text-muted-foreground">
            <TriangleAlert aria-hidden className="size-3 text-warning-text" strokeWidth={2} />
            {RISK.legendConfirm}
          </span>
        </div>
      </div>
      <ul className="overflow-hidden rounded-xl border bg-card shadow-xs">
        {settings.signals.map((row) => (
          <SignalRow
            key={row.code}
            row={row}
            form={form}
            onToggle={toggle}
            onPredraft={(code, on) =>
              onChange({ ...form, predraft: { ...form.predraft, [code]: on } })
            }
            onThreshold={(to) => setConfirm({ kind: 'threshold', to })}
          />
        ))}
      </ul>
      <ConfirmDialog
        confirm={confirm}
        settings={settings}
        form={form}
        onCancel={() => setConfirm(null)}
        onConfirm={confirmed}
      />
    </section>
  );
}
