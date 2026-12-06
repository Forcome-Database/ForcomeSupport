import {
  removeSafetyTagRequestSchema,
  systemTagLabels,
  type InboxTicket,
  type SystemTagCode,
} from '@forcome/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Lock, X } from 'lucide-react';
import { useId, useState } from 'react';
import { FormField } from '@/components/form-field';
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
import { Textarea } from '@/components/ui/textarea';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { api } from '@/lib/api';
import { dismissToast, showError, showSuccess } from '@/lib/notify';
import { endSessionIfUnauthenticated } from '@/lib/session';
import { TICKETS_QUERY_KEY } from '@/lib/tickets';
import { SYSTEM_TAG } from './system-tag-copy';

/*
 * 系统标签「安全事故」（PRD 18-7、AC-AI-35、36，合并期待办 16；协调者 2026-12-06 定写法）：命中安全事故时系统打上，不占 5 个名额。
 * 在 P03 标题区第三行（标签行）与 P05 标题行的徽标之后，危险色。坐席看到的带锁（悬停写原因），不能去掉；客服主管（改派、强制接手
 * 能力）看到的带 ×，点了二次确认「去掉系统标签「安全事故」？」，原因必填，去掉后记审计、工单重新取。
 */

const REMOVE_TOAST = 'remove-safety-tag';

export function SystemTagChips({
  number,
  tags,
  canRemove,
}: {
  number: string;
  tags: readonly SystemTagCode[];
  /** 客服主管（ticket.supervise）才能去掉 */
  canRemove: boolean;
}) {
  const [removing, setRemoving] = useState<SystemTagCode | null>(null);
  if (tags.length === 0) return null;
  return (
    <>
      {tags.map((code) => (
        <Badge key={code} tone="danger" data-testid="system-tag" data-code={code}>
          {systemTagLabels[code]}
          {canRemove ? (
            <button
              type="button"
              aria-label={SYSTEM_TAG.remove(systemTagLabels[code])}
              onClick={() => setRemoving(code)}
              className="-mr-0.5 inline-flex rounded-xs outline-none hover:text-destructive focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X aria-hidden className="size-3" strokeWidth={2.25} />
            </button>
          ) : (
            <Tooltip>
              <TooltipTrigger asChild>
                <span
                  tabIndex={0}
                  role="img"
                  aria-label={SYSTEM_TAG.locked}
                  className="-mr-0.5 inline-flex rounded-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <Lock aria-hidden className="size-3" strokeWidth={2.25} />
                </span>
              </TooltipTrigger>
              <TooltipContent>{SYSTEM_TAG.locked}</TooltipContent>
            </Tooltip>
          )}
        </Badge>
      ))}
      {removing && <RemoveSafetyTagDialog number={number} onClose={() => setRemoving(null)} />}
    </>
  );
}

function RemoveSafetyTagDialog({ number, onClose }: { number: string; onClose: () => void }) {
  const queryClient = useQueryClient();
  const id = useId();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const remove = useMutation({
    mutationFn: (text: string) => api.removeSafetyTag(number, text),
  });

  async function submit() {
    const parsed = removeSafetyTagRequestSchema.safeParse({ reason });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? SYSTEM_TAG.dialog.reasonRequired);
      return;
    }
    try {
      const latest: InboxTicket = await remove.mutateAsync(parsed.data.reason);
      dismissToast(REMOVE_TOAST);
      queryClient.setQueryData([...TICKETS_QUERY_KEY, 'inbox', 'ticket', number], latest);
      await queryClient.invalidateQueries({ queryKey: TICKETS_QUERY_KEY });
      showSuccess({ title: SYSTEM_TAG.removed });
      onClose();
    } catch (failure) {
      if (endSessionIfUnauthenticated(queryClient, failure)) return;
      showError({
        id: REMOVE_TOAST,
        action: SYSTEM_TAG.dialog.action,
        error: failure,
        retry: () => submit(),
      });
    }
  }

  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <AlertDialogContent className="w-110">
        <AlertDialogHeader tone="danger" title={SYSTEM_TAG.dialog.title} />
        <AlertDialogBody className="flex flex-col gap-3">
          <p className="text-13 leading-normal text-muted-foreground">
            {SYSTEM_TAG.dialog.description}
          </p>
          <FormField
            label={SYSTEM_TAG.dialog.reason}
            htmlFor={id}
            required
            error={error ?? undefined}
          >
            <Textarea
              id={id}
              rows={3}
              value={reason}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `${id}-error` : undefined}
              onChange={(event) => {
                setReason(event.target.value);
                if (error) setError(null);
              }}
            />
          </FormField>
        </AlertDialogBody>
        <AlertDialogFooter>
          <AlertDialogCancel>
            <Button type="button" variant="outline">
              {SYSTEM_TAG.dialog.cancel}
            </Button>
          </AlertDialogCancel>
          <Button
            type="button"
            variant="destructive"
            loading={remove.isPending}
            onClick={() => void submit()}
          >
            {SYSTEM_TAG.dialog.confirm}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
