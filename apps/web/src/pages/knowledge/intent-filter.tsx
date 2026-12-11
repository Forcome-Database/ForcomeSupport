import { intentLabels, intents, type Intent } from '@forcome/contracts';
import { Search } from 'lucide-react';
import { useState } from 'react';
import { ChipFace } from '@/components/filter-chip';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { FILTERS, INTENT_FILTER } from './p16-copy';

/*
 * 条目表的「意图」筛选（K29 ①，PRD P16「意图多选，每个意图写适用的条目数，不加列」）：芯片点开为浮层——上方搜索意图，中间勾选列表
 * （每行意图名与适用的条目数，可滚动），下方说明与「清除 · 应用」。勾选先在浮层里改，点「应用」才筛；「清除」去掉意图条件。
 */
export function IntentFilter({
  selected,
  counts,
  onApply,
}: {
  selected: readonly Intent[] | undefined;
  counts: Partial<Record<Intent, number>>;
  onApply: (intents: Intent[] | undefined) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState<Intent[]>([]);
  const shown = intents.filter((intent) => intentLabels[intent].includes(query.trim()));
  const apply = (next: Intent[]) => {
    setOpen(false);
    onApply(next.length > 0 ? next : undefined);
  };
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setDraft([...(selected ?? [])]);
          setQuery('');
        }
      }}
    >
      <PopoverTrigger asChild>
        <ChipFace
          label={FILTERS.intent}
          shown={selected && selected.length > 0 ? INTENT_FILTER.shown(selected) : null}
          active={selected !== undefined && selected.length > 0}
        />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-65 p-0" aria-label={FILTERS.intent}>
        <div className="border-b p-2">
          <label className="flex h-8 items-center gap-2 rounded-md border bg-background px-2.5">
            <Search className="size-3.5 shrink-0 text-subtle-foreground" />
            <input
              autoFocus
              value={query}
              placeholder={INTENT_FILTER.search}
              className="min-w-0 flex-1 bg-transparent text-12 outline-none placeholder:text-placeholder"
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
        </div>
        <ul className="max-h-60 overflow-y-auto py-1">
          {shown.length === 0 && (
            <li className="px-3 py-2 text-12 text-muted-foreground">{INTENT_FILTER.none}</li>
          )}
          {shown.map((intent) => {
            const checked = draft.includes(intent);
            const id = `intent-filter-${intent}`;
            return (
              <li key={intent}>
                <label
                  htmlFor={id}
                  className="flex h-8 cursor-pointer items-center gap-2 px-3 text-13 text-foreground hover:bg-accent"
                >
                  <Checkbox
                    id={id}
                    checked={checked}
                    onCheckedChange={(next) =>
                      setDraft((current) =>
                        next === true
                          ? intents.filter((i) => i === intent || current.includes(i))
                          : current.filter((i) => i !== intent),
                      )
                    }
                  />
                  <span className="min-w-0 flex-1 truncate">{intentLabels[intent]}</span>
                  <span className="text-12 text-subtle-foreground tabular-nums">
                    {counts[intent] ?? 0}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
        <p className="border-t px-3 py-2 text-11 leading-normal text-muted-foreground">
          {INTENT_FILTER.note}
        </p>
        <div className="flex items-center justify-between gap-2 border-t px-3 py-2">
          <Button variant="text-link" size="text" onClick={() => apply([])}>
            {INTENT_FILTER.clear}
          </Button>
          <Button size="sm" onClick={() => apply(draft)}>
            {INTENT_FILTER.apply}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
