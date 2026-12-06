import { scopeStoresLabel, type LinkWhitelistEntry, type StoreOption } from '@forcome/contracts';
import { Plus, X } from 'lucide-react';
import { useId, useState } from 'react';
import { FieldError } from '@/components/form-field';
import { SectionLabel } from '@/components/section-label';
import { Badge, ChannelBadge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { cn } from '@/lib/utils';
import {
  addDomain,
  removeDomain,
  shownWhitelist,
  type WhitelistEdits,
} from './channel-content-edits';
import { CHANNEL_CONTENT, WHITELIST } from './p19-copy';

/*
 * P19「渠道内容能力」页签（K16；PRD 7.10 R-CC、E-22；合并期待办 12）：
 * 上面两行渠道表（邮件 / 亚马逊 × 图片 · 链接 · 草稿与插入），说明是固定的渠道能力（平台层，不另存）；
 * 下面「链接白名单」卡：标题、域名数与说明，右上「添加域名」；域名一枚一枚排开，带 × 删除；点「添加域名」在下方出一行输入
 * （输入框 · 适用店铺 · 添加 · 取消），回车或「添加」加进待保存的修改，格式错误或重复时行内报错（K16 补充小样）。
 * 限定店铺的域名在域名后带店铺名小标（店铺层覆盖，协调者 2026-12-06 定）。增删都在吸底保存栏统一保存（rules-page.tsx）。
 */

const ALL = 'all';

function AddDomainRow({
  saved,
  edits,
  stores,
  onAdd,
  onCancel,
}: {
  saved: readonly LinkWhitelistEntry[];
  edits: WhitelistEdits;
  stores: readonly StoreOption[];
  onAdd: (next: WhitelistEdits) => void;
  onCancel: () => void;
}) {
  const ids = useId();
  const [value, setValue] = useState('');
  const [store, setStore] = useState<string>(ALL);
  const [error, setError] = useState<string | null>(null);

  function submit() {
    const result = addDomain(saved, edits, value, store === ALL ? [] : [store]);
    if ('error' in result) {
      setError(result.error);
      return;
    }
    onAdd(result.edits);
    // 行留着继续加：输入框清空，「适用店铺」回到默认的「全部店铺」，免得下一条误加到上一个店铺（协调者 2026-12-06）
    setValue('');
    setStore(ALL);
    setError(null);
  }

  return (
    <div className="flex flex-col gap-1.5" data-testid="whitelist-add-row">
      <div className="flex items-center gap-2">
        <Input
          id={`${ids}-domain`}
          autoFocus
          autoComplete="off"
          className="w-60"
          aria-label={WHITELIST.inputAria}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${ids}-domain-error` : undefined}
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
            setError(null);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              submit();
            }
            if (event.key === 'Escape') onCancel();
          }}
          data-testid="whitelist-domain-input"
        />
        <Select value={store} onValueChange={(next) => next && setStore(next)}>
          <SelectTrigger
            className="w-40"
            aria-label={WHITELIST.stores}
            data-testid="whitelist-store"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>{WHITELIST.allStores}</SelectItem>
            {stores.map((option) => (
              <SelectItem key={option.id} value={option.id}>
                {option.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button size="sm" onClick={submit} data-testid="whitelist-add">
          {WHITELIST.confirm}
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          {WHITELIST.cancel}
        </Button>
      </div>
      {error && <FieldError id={`${ids}-domain-error`} messages={[error]} />}
    </div>
  );
}

export function ChannelContentTab({
  saved,
  edits,
  errors,
  stores,
  onChange,
}: {
  /** 已保存的白名单；还没取到为 null */
  saved: readonly LinkWhitelistEntry[] | null;
  edits: WhitelistEdits;
  /** 保存被拒时按域名的报错 */
  errors: ReadonlyMap<string, string>;
  stores: readonly StoreOption[];
  onChange: (next: WhitelistEdits) => void;
}) {
  const [adding, setAdding] = useState(false);
  const storeNames = new Map(stores.map((store) => [store.id, store.name]));
  const shown = saved ? shownWhitelist(saved, edits) : null;

  return (
    <div className="flex flex-col gap-4" data-testid="channel-content">
      <section aria-label={CHANNEL_CONTENT.title} className="flex flex-col gap-2.5">
        <div className="flex items-center gap-2.5">
          <SectionLabel>{CHANNEL_CONTENT.title}</SectionLabel>
          <span className="text-12 text-muted-foreground">{CHANNEL_CONTENT.description}</span>
        </div>
        <Table>
          <colgroup>
            <col className="w-62" />
            <col className="w-36" />
            <col className="w-38" />
            <col />
          </colgroup>
          <TableHeader>
            <TableRow>
              <TableHead>{CHANNEL_CONTENT.columns.channel}</TableHead>
              <TableHead>{CHANNEL_CONTENT.columns.image}</TableHead>
              <TableHead>{CHANNEL_CONTENT.columns.link}</TableHead>
              <TableHead>{CHANNEL_CONTENT.columns.draft}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {CHANNEL_CONTENT.rows.map((row) => (
              <TableRow key={row.key}>
                <TableCell className="py-3">
                  <span className="flex items-center gap-2">
                    <ChannelBadge channel={row.key}>{row.badge}</ChannelBadge>
                    <span className="text-12 text-ink-2">{row.note}</span>
                  </span>
                </TableCell>
                <TableCell className="py-3 text-13">{row.image}</TableCell>
                <TableCell className="py-3 text-13">{row.link}</TableCell>
                <TableCell className="py-3 text-13">{row.draft}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </section>

      <Card className="gap-3 px-4 py-3.5" data-testid="whitelist">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="text-13 font-semibold text-foreground">{WHITELIST.title}</span>
            {shown && (
              <span className="text-12 text-muted-foreground">{WHITELIST.count(shown.length)}</span>
            )}
          </div>
          <Button
            variant="outline"
            size="sm"
            disabled={adding || !shown}
            onClick={() => setAdding(true)}
            data-testid="whitelist-open-add"
          >
            <Plus />
            {WHITELIST.add}
          </Button>
        </div>
        {shown ? (
          <div className="flex flex-wrap gap-2">
            {shown.map((entry) => {
              const error = errors.get(entry.domain);
              return (
                <span
                  key={entry.domain}
                  data-testid="whitelist-domain"
                  data-pending={entry.pending || undefined}
                  className={cn(
                    'inline-flex h-7.5 items-center gap-2 rounded-md border bg-card pr-1.5 pl-2.5 text-13 font-semibold text-foreground',
                    entry.pending && 'border-primary-line bg-primary-soft',
                    error && 'border-destructive',
                  )}
                >
                  {entry.domain}
                  {entry.storeIds.length > 0 && (
                    <Badge tone="neutral">{scopeStoresLabel(entry.storeIds, storeNames)}</Badge>
                  )}
                  <button
                    type="button"
                    aria-label={WHITELIST.remove(entry.domain)}
                    className="rounded-sm p-0.5 text-subtle-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => onChange(removeDomain(edits, entry.domain))}
                  >
                    <X className="size-3.25" />
                  </button>
                </span>
              );
            })}
          </div>
        ) : (
          <div className="flex gap-2">
            <Skeleton className="h-7.5 w-28" />
            <Skeleton className="h-7.5 w-28" />
            <Skeleton className="h-7.5 w-28" />
          </div>
        )}
        {errors.size > 0 && <FieldError messages={[...errors.values()]} />}
        {adding && saved && (
          <AddDomainRow
            saved={saved}
            edits={edits}
            stores={stores}
            onAdd={onChange}
            onCancel={() => setAdding(false)}
          />
        )}
      </Card>
    </div>
  );
}
