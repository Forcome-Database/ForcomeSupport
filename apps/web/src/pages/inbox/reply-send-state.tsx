import type { ComposerOutbound } from '@forcome/contracts';
import { Check, Clock, Copy, Inbox, Pencil, RefreshCw, Send, TriangleAlert } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { DisabledReason } from '@/components/disabled-reason';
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
import { Card } from '@/components/ui/card';
import { cn } from '@/lib/utils';
import { SEND_FAILURE } from './reply-copy';
import {
  clockWords,
  outboxReason,
  secondsUntil,
  type SendStateKind,
  type SendStatusBox,
} from './reply-words';

/*
 * 回复框的 I5 发送失败（待办 11；StatesInbox I5 ①–⑤，原型 build_states_inbox.py 的 send_status、i5_*）：
 * - ①–④ 停留在本页时只在底栏行内显示：左边按情形换按钮（① 置灰的倒计时 +「立即重试」，② 置灰的「邮箱恢复后自动发出」，③「立即重试」，
 *   ④「已发出」「重新发送」），都带「复制草稿」；右边是状态框（色调：失败红、待发队列与结果不明黄），放不下时换到按钮上方。④ 卡片下方
 *   另有一行下注；「重新发送」先二次确认（默认焦点在「取消」）。③ 里不可重试的失败（failed_permanent）不给「立即重试」：草稿也留在
 *   回复框里，但可以改、「发送」照常可用（原因修好后再点「发送」），底栏「发送」旁加「复制草稿」，状态框第二行写怎么办。
 * - ⑤ 未发出 · 客户又来信：回复框上方一张警示卡片（只给发送人），写明没发出与原因，正文只读保留，「填回回复框」「查看新来信」「复制」。
 * 回复框本身（正文只读、按钮可不可点、调接口）在 reply-composer.tsx。
 */

/** 复制正文（复制后图标短暂变成勾，同 P18 平台标识的复制） */
export function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <Button
      variant="ghost"
      onClick={() => void navigator.clipboard?.writeText(text).then(() => setCopied(true))}
    >
      {copied ? <Check className="text-success" /> : <Copy />}
      {label}
    </Button>
  );
}

/**
 * 底栏右侧的状态框（原型 send_status：浅底、1px 边线、8 圆角，图标 15，标题 12 / 600，第二行 11 次要色）。不截断：失败原因与
 * 「SLA 继续计时」是坐席要看的，中栏放不下时由底栏把它换到按钮上方独占一行，独占一行仍放不下时折行（待办 11 验收）
 */
export function SendStatusBoxView({ box }: { box: SendStatusBox }) {
  const bad = box.tone === 'bad';
  const Icon = box.tone === 'warn' ? Clock : TriangleAlert;
  return (
    <div
      className={cn(
        'flex min-w-0 items-center gap-2 rounded-lg border px-2.5 py-1.5',
        bad ? 'border-destructive-line bg-destructive-soft' : 'border-warning-line bg-warning-soft',
      )}
      data-testid="reply-send-status"
    >
      <Icon
        className={cn('size-3.75 shrink-0', bad ? 'text-destructive-text' : 'text-warning-text')}
        strokeWidth={2}
      />
      <div className="flex min-w-0 flex-col gap-px">
        <div
          className={cn(
            'text-12 font-semibold',
            bad ? 'text-destructive-text' : 'text-warning-text',
          )}
        >
          {box.title}
        </div>
        <div className="text-11 text-muted-foreground">{box.detail}</div>
      </div>
    </div>
  );
}

/** ①–④ 底栏左侧的按钮；lockReason 为别人持编辑锁时的置灰原因（I6）。不可重试的失败不在这里（正文留在回复框里可以改、「发送」照常，见 reply-composer.tsx） */
export function SendStateButtons({
  kind,
  last,
  now,
  lockReason,
  acting,
  onRetry,
  onConfirmSent,
  onResend,
}: {
  kind: Exclude<SendStateKind, 'held' | 'permanent'>;
  last: ComposerOutbound;
  now: Date;
  lockReason: string | null;
  acting: boolean;
  onRetry: () => void;
  onConfirmSent: () => void;
  onResend: () => void;
}) {
  const disabled = lockReason !== null || acting;
  const locked = (button: ReactNode) => (
    <DisabledReason reason={lockReason}>{button}</DisabledReason>
  );
  const copy = <CopyButton text={last.body ?? ''} label={SEND_FAILURE.copyDraft} />;
  switch (kind) {
    case 'retrying': {
      const seconds = secondsUntil(last.nextAttemptAt, now);
      return (
        <>
          <DisabledReason reason={SEND_FAILURE.countdownReason(seconds)}>
            <Button disabled data-testid="reply-countdown">
              <RefreshCw />
              {SEND_FAILURE.countdown(seconds)}
            </Button>
          </DisabledReason>
          {locked(
            <Button variant="outline" onClick={onRetry} disabled={disabled} loading={acting}>
              {!acting && <Send />}
              {SEND_FAILURE.retryNow}
            </Button>,
          )}
          {copy}
        </>
      );
    }
    case 'outbox':
      return (
        <>
          <DisabledReason reason={outboxReason(last, now)}>
            <Button disabled>
              <Clock />
              {SEND_FAILURE.outboxButton}
            </Button>
          </DisabledReason>
          {copy}
        </>
      );
    case 'failed':
      return (
        <>
          {locked(
            <Button onClick={onRetry} disabled={disabled} loading={acting}>
              {!acting && <Send />}
              {SEND_FAILURE.retryNow}
            </Button>,
          )}
          {copy}
        </>
      );
    case 'unknown':
      return (
        <>
          {locked(
            <Button variant="outline" onClick={onConfirmSent} disabled={disabled}>
              <Check />
              {SEND_FAILURE.confirmSent}
            </Button>,
          )}
          {locked(
            <Button variant="outline" onClick={onResend} disabled={disabled}>
              <Send />
              {SEND_FAILURE.resend}
            </Button>,
          )}
          {copy}
        </>
      );
  }
}

/** ④ 卡片下方的下注（去「已发送」核对与两个按钮的结果） */
export function UnknownNote({ mailbox, status }: { mailbox: string; status: string }) {
  return (
    <div className="flex items-start gap-1.5 text-12 text-muted-foreground">
      <TriangleAlert className="mt-0.5 size-3.25 shrink-0 text-subtle-foreground" />
      <span>{SEND_FAILURE.unknownNote(mailbox, status)}</span>
    </div>
  );
}

/** ④「重新发送」的二次确认：写明客户可能收到两封，默认焦点在「取消」（AlertDialog 打开时聚焦取消） */
export function ResendDialog({
  open,
  last,
  now,
  pending,
  onOpenChange,
  onConfirm,
}: {
  open: boolean;
  last: ComposerOutbound;
  now: Date;
  pending: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}) {
  const firstAt = clockWords(last.resultUnknownAt ?? last.submittedAt, now);
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent className="w-115" data-testid="reply-resend-dialog">
        <AlertDialogHeader
          tone="warning"
          title={SEND_FAILURE.resendTitle}
          description={SEND_FAILURE.resendMeta(last.customer, firstAt)}
        />
        <AlertDialogBody className="text-13 leading-[1.55]">
          {SEND_FAILURE.resendBody(last.customer, last.mailbox)}
        </AlertDialogBody>
        <AlertDialogFooter>
          <AlertDialogCancel>
            <Button type="button" variant="outline">
              {SEND_FAILURE.cancel}
            </Button>
          </AlertDialogCancel>
          <Button type="button" onClick={onConfirm} loading={pending}>
            {!pending && <Send />}
            {SEND_FAILURE.resend}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/**
 * ⑤ 未发出 · 客户又来信（只给发送人）：标题行（警示图标、「你 10:21 发送的回复没有发出」、标签「未发出 · 客户又来信」，右侧
 * 「李婷 10:21 点发送」）、原因一段、只读的正文、底栏「填回回复框」「查看新来信」「复制」与一句提示
 */
export function HeldCard({
  last,
  triage,
  now,
  onFillBack,
  onViewNew,
}: {
  last: ComposerOutbound;
  triage: boolean;
  now: Date;
  onFillBack: () => void;
  onViewNew: () => void;
}) {
  const sentAt = clockWords(last.submittedAt, now);
  const newAt = last.heldBy ? clockWords(last.heldBy.receivedAt, now) : '';
  return (
    <Card
      className="gap-2.5 border-warning-line bg-warning-card px-4 py-3.5"
      data-testid="reply-held-card"
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <TriangleAlert className="size-4 shrink-0 text-warning" strokeWidth={2} />
          <span className="truncate text-14 font-bold text-foreground">
            {SEND_FAILURE.heldTitle(sentAt)}
          </span>
          <Badge tone="warning">{SEND_FAILURE.heldChip}</Badge>
        </div>
        {last.sender && (
          <span className="shrink-0 text-12 whitespace-nowrap text-muted-foreground">
            {SEND_FAILURE.heldMeta(last.sender.name, sentAt)}
          </span>
        )}
      </div>
      <div className="text-13 text-ink-2">
        {SEND_FAILURE.heldReason(last.customer, newAt, triage)}
      </div>
      <div className="rounded-lg border bg-muted px-3.5 py-2.5 text-13 leading-[1.6] whitespace-pre-wrap text-foreground">
        {last.body}
      </div>
      <div className="flex items-center gap-2 border-t border-border-soft pt-2.5">
        <Button onClick={onFillBack}>
          <Pencil />
          {SEND_FAILURE.fillBack}
        </Button>
        <Button variant="outline" onClick={onViewNew}>
          <Inbox />
          {SEND_FAILURE.viewNew}
        </Button>
        <CopyButton text={last.body ?? ''} label={SEND_FAILURE.copy} />
        <div className="flex-1" />
        <span className="truncate text-12 text-muted-foreground">{SEND_FAILURE.fillHint}</span>
      </div>
    </Card>
  );
}
