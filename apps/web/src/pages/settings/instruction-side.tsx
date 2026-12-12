import {
  instructionSuggestionBasis,
  instructionSuggestionChip,
  type InstructionStructuredRow,
  type InstructionSuggestion,
  type InstructionSuggestions,
} from '@forcome/contracts';
import { Link } from '@tanstack/react-router';
import { Check, Info, Lock } from 'lucide-react';
import { Fragment } from 'react';
import { AiBadge, Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { formatDayClock } from '@/lib/channel';
import { ticketDetailPath } from '@/lib/pages';
import { A11Y, PUBLISH_NOTE, STRUCTURED, SUGGESTIONS } from './k21-copy';

/*
 * P19「处理说明」页签的右栏（原型 StatesAdmin K21 右栏，PRD P19；合并期待办 43）：自上而下 ✦ 本周修改建议（R-KB-05）、结构化部分
 * （只读 · 代码执行）与发布说明。回归样例卡（「上次回归 v5 草稿 · 跑 1 次」与 ④ 待标注）由第 44 张接在结构化部分之下。
 */

/** 依据的工单：前两张写号（点进工单详情），其余写「另 N 张」 */
function TicketRefs({ numbers }: { numbers: readonly string[] }) {
  const shown = numbers.slice(0, 2);
  const rest = numbers.length - shown.length;
  return (
    <span className="min-w-0 truncate text-11 text-primary">
      {SUGGESTIONS.tickets('')}
      {shown.map((number, i) => (
        <Fragment key={number}>
          {i > 0 && '、'}
          <Link to={ticketDetailPath} params={{ number }} className="hover:underline">
            {number}
          </Link>
        </Fragment>
      ))}
      {rest > 0 && `、另 ${rest} 张`}
    </span>
  );
}

function SuggestionItem({
  item,
  busy,
  onDecide,
}: {
  item: InstructionSuggestion;
  busy: boolean;
  /** 店铺范围下只读（建议改的是全局）：为 null，不出采纳与忽略 */
  onDecide: ((decision: 'adopt' | 'ignore') => void) | null;
}) {
  return (
    <div
      className="flex flex-col gap-1 py-2 not-first:border-t not-first:border-border-soft"
      data-testid="instruction-suggestion"
    >
      <div className="flex items-center gap-1.5">
        <span className="text-12 font-bold whitespace-nowrap text-foreground">
          {SUGGESTIONS.item(item.section)}
        </span>
        <Badge tone="neutral">
          {instructionSuggestionChip(item.category, item.tickets.length)}
        </Badge>
      </div>
      <p className="text-12 leading-normal text-ink-2">{item.change}</p>
      <div className="flex items-center justify-between gap-3">
        <TicketRefs numbers={item.tickets} />
        {item.status === 'pending' ? (
          onDecide && (
            <div className="flex shrink-0 items-center gap-1">
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => onDecide('ignore')}>
                {SUGGESTIONS.ignore}
              </Button>
              <Button variant="outline" size="sm" disabled={busy} onClick={() => onDecide('adopt')}>
                <Check strokeWidth={2.25} />
                {SUGGESTIONS.adopt}
              </Button>
            </div>
          )
        ) : (
          <span className="shrink-0 text-11 whitespace-nowrap text-subtle-foreground">
            {item.status === 'adopted'
              ? SUGGESTIONS.adopted(item.decidedBy)
              : SUGGESTIONS.ignored(item.decidedBy)}
          </span>
        )}
      </div>
    </div>
  );
}

/**
 * ✦ 本周修改建议（每周一 09:30 起草；没有这一批时不出卡）。建议只改全局处理说明：选了店铺时只读，卡头写「建议改的是全局处理说明，
 * 切到「全部店铺」处理」，不出采纳与忽略（协调者 2026-12-12 定，免得看着店铺覆盖点采纳、改的却是全局草稿）
 */
export function SuggestionsCard({
  suggestions,
  draftNo,
  busyId,
  onDecide,
  onShowGlobal,
}: {
  suggestions: InstructionSuggestions;
  /** 采纳写进的全局草稿号（还没有草稿时为下一个号） */
  draftNo: number;
  busyId: string | null;
  onDecide: (item: InstructionSuggestion, decision: 'adopt' | 'ignore') => void;
  /** 店铺范围下给：切到「全部店铺」；为 null 时（全部店铺）可采纳与忽略 */
  onShowGlobal: (() => void) | null;
}) {
  return (
    <section
      aria-label={A11Y.suggestions}
      className="flex flex-col gap-1.5 rounded-lg border border-primary-line bg-card px-3.5 py-3 shadow-xs"
      data-testid="instruction-suggestions"
    >
      <div className="flex flex-col gap-0.5">
        <div className="flex items-center gap-1.5">
          <AiBadge>{SUGGESTIONS.badge}</AiBadge>
          {onShowGlobal ? (
            <span className="text-12 font-semibold whitespace-nowrap text-ink-2">
              {SUGGESTIONS.globalOnly.before}
              <Button
                variant="text-link"
                size="text"
                className="font-semibold"
                onClick={onShowGlobal}
              >
                {SUGGESTIONS.globalOnly.link}
              </Button>
              {SUGGESTIONS.globalOnly.after}
            </span>
          ) : (
            <span className="text-12 font-semibold whitespace-nowrap text-ink-2">
              {SUGGESTIONS.adoptInto(draftNo)}
            </span>
          )}
        </div>
        <span className="text-11 text-subtle-foreground">
          {SUGGESTIONS.meta(
            formatDayClock(suggestions.generatedAt),
            instructionSuggestionBasis(suggestions.basis),
          )}
        </span>
      </div>
      {suggestions.items.length === 0 ? (
        <p className="py-2 text-12 text-muted-foreground">{SUGGESTIONS.empty}</p>
      ) : (
        <div className="flex flex-col">
          {suggestions.items.map((item) => (
            <SuggestionItem
              key={item.id}
              item={item}
              busy={busyId !== null}
              onDecide={onShowGlobal ? null : (decision) => onDecide(item, decision)}
            />
          ))}
        </div>
      )}
    </section>
  );
}

/** 结构化部分（只读 · 代码执行） */
export function StructuredCard({ rows }: { rows: readonly InstructionStructuredRow[] }) {
  return (
    <section
      className="flex flex-col gap-2.5 rounded-lg border bg-card px-3.5 py-3 shadow-xs"
      data-testid="instruction-structured"
    >
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-12 font-semibold tracking-[0.03em] text-muted-foreground">
          {STRUCTURED.title}
        </h3>
        <Badge tone="muted">
          <Lock aria-hidden className="size-2.5" strokeWidth={2.25} />
          {STRUCTURED.readOnly}
        </Badge>
      </div>
      <dl className="flex flex-col gap-1.5">
        {rows.map((row) => (
          <div key={row.label} className="flex items-baseline gap-2.5 text-12 leading-[1.55]">
            <dt className="w-21 shrink-0 text-muted-foreground">{row.label}</dt>
            <dd className="min-w-0 flex-1 text-foreground">{row.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** 右栏底部的发布说明 */
export function PublishNote() {
  return (
    <p className="flex items-start gap-1.5 text-12 leading-normal text-muted-foreground">
      <Info aria-hidden className="mt-0.5 size-3.5 shrink-0 text-subtle-foreground" />
      {PUBLISH_NOTE}
    </p>
  );
}
