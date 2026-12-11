import { KNOWLEDGE_DEFAULT_VALID_YEARS } from '@forcome/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CalendarDays } from 'lucide-react';
import { useState } from 'react';
import { toDate, toValue } from '@/components/date-field';
import { Button } from '@/components/ui/button';
import { Calendar } from '@/components/ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { api, ApiRequestError } from '@/lib/api';
import { KNOWLEDGE_QUERY_KEY } from '@/lib/knowledge';
import { dismissToast, showError, showSuccess } from '@/lib/notify';
import { endSessionIfUnauthenticated } from '@/lib/session';
import { RENEW, TOGGLE } from './p16-copy';

/*
 * 条目的续期、停用与重新启用（P16 即将过期横幅、右栏预览；PRD P16「续期在即将过期横幅与有效期筛选里操作」「停用（危险描边，
 * 停用后不参与检索，可重新启用）」）：成功浮层、失败按 G5（断网与服务器出错可重试）；期间有人改过（409）刷新后写明。
 * 原型没画续期选日期的样子与结果浮层，为代理自拟（docs/agents/prototype.md）。
 */

/** 被操作的条目：id、标题、版本与到期日 */
export interface EntryTarget {
  readonly id: string;
  readonly title: string;
  readonly version: number;
  readonly validUntil: string | null;
}

/** 续期默认到原到期日（没有或已过则今天）之后 1 年；2-29 落到 2-28 */
export function renewDefault(validUntil: string | null, today: string): string {
  const base = validUntil && validUntil > today ? validUntil : today;
  const [year, month, day] = base.split('-');
  const leap = month === '02' && day === '29';
  return `${Number(year) + KNOWLEDGE_DEFAULT_VALID_YEARS}-${month}-${leap ? '28' : day}`;
}

export function useEntryActions() {
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: KNOWLEDGE_QUERY_KEY });

  function failed(id: string, action: string, error: unknown, retry: () => Promise<unknown>) {
    if (endSessionIfUnauthenticated(queryClient, error)) return;
    if (error instanceof ApiRequestError && error.status < 500) {
      void refresh();
      showError({
        id,
        action,
        error,
        description: error.status === 409 ? TOGGLE.stale : TOGGLE.refreshed,
      });
      return;
    }
    showError({ id, action, error, retry });
  }

  const toggle = useMutation({
    mutationFn: ({ entry, action }: { entry: EntryTarget; action: 'archive' | 'restore' }) =>
      api.toggleKnowledgeEntry(entry.id, action, entry.version),
  });
  const renew = useMutation({
    mutationFn: ({ entry, validUntil }: { entry: EntryTarget; validUntil: string }) =>
      api.renewKnowledgeEntry(entry.id, { version: entry.version, validUntil }),
  });

  async function runToggle(entry: EntryTarget, action: 'archive' | 'restore') {
    const id = `knowledge-${action}-${entry.id}`;
    const attempt = async () => {
      await toggle.mutateAsync({ entry, action });
      dismissToast(id);
      await refresh();
      if (action === 'archive') {
        showSuccess({
          title: TOGGLE.archived(entry.title),
          description: TOGGLE.archivedDescription,
        });
      } else {
        showSuccess({ title: TOGGLE.restored(entry.title) });
      }
    };
    try {
      await attempt();
    } catch (error) {
      failed(
        id,
        action === 'archive' ? TOGGLE.archiveFailed : TOGGLE.restoreFailed,
        error,
        attempt,
      );
    }
  }

  async function runRenew(entry: EntryTarget, validUntil: string) {
    const id = `knowledge-renew-${entry.id}`;
    const attempt = async () => {
      const result = await renew.mutateAsync({ entry, validUntil });
      dismissToast(id);
      await refresh();
      if (result.outcome === 'submitted') {
        showSuccess({ title: TOGGLE.submitted, description: TOGGLE.submittedDescription });
      } else {
        showSuccess({ title: TOGGLE.renewed(entry.title, validUntil) });
      }
    };
    try {
      await attempt();
    } catch (error) {
      failed(id, TOGGLE.renewFailed, error, attempt);
    }
  }

  return {
    archive: (entry: EntryTarget) => runToggle(entry, 'archive'),
    restore: (entry: EntryTarget) => runToggle(entry, 'restore'),
    renew: runRenew,
    pending: toggle.isPending || renew.isPending,
  };
}

/** 「续期」按钮：点开选新的到期日（默认原到期日后 1 年），确认后续期 */
export function RenewButton({
  entry,
  today,
  onRenew,
  size = 'sm',
}: {
  entry: EntryTarget;
  today: string;
  onRenew: (validUntil: string) => void;
  size?: 'sm' | 'default';
}) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState(() => renewDefault(entry.validUntil, today));
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setPicked(renewDefault(entry.validUntil, today));
      }}
    >
      <PopoverTrigger asChild>
        <Button variant="outline" size={size}>
          <CalendarDays />
          {RENEW.confirm}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="flex w-auto flex-col gap-2 p-3">
        <div className="text-12 font-semibold text-ink-2">
          {RENEW.title} <span className="tabular-nums">{picked}</span>
        </div>
        <Calendar
          mode="single"
          today={toDate(today)}
          defaultMonth={toDate(picked)}
          selected={toDate(picked)}
          disabled={{ before: toDate(today) }}
          onSelect={(date) => {
            if (date) setPicked(toValue(date));
          }}
        />
        <div className="flex justify-end gap-2">
          <Button variant="outline" size="sm" onClick={() => setOpen(false)}>
            {RENEW.cancel}
          </Button>
          <Button
            size="sm"
            onClick={() => {
              setOpen(false);
              onRenew(picked);
            }}
          >
            {RENEW.confirm}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
