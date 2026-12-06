import {
  acknowledgementsNeeded,
  can,
  editLockMessages,
  REPLY_BODY_MAX,
  replyCheckItemKinds,
  replyCheckItemLabels,
  ruleCheckFailed,
  type AssetCard,
  type CurrentMember,
  type EditLock,
  type ReplyCheckModelItem,
  type ReplyCheckResult,
  type ReplyComposer as ReplyComposerState,
  type ReplyContent,
  type ReplyLanguage,
  type ReplyLink,
} from '@forcome/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleX, Loader2, Lock, Pencil, RefreshCw, Send, TriangleAlert } from 'lucide-react';
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { DisabledReason } from '@/components/disabled-reason';
import { Alert } from '@/components/ui/alert';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Textarea } from '@/components/ui/textarea';
import { api, ApiRequestError, NetworkError } from '@/lib/api';
import { avatarText } from '@/lib/avatar';
import { useCurrentMember } from '@/lib/current-member';
import { useEditLock } from '@/lib/edit-lock';
import { replyComposerQuery } from '@/lib/inbox';
import { showError, showNeutral, showSuccess, showWarning } from '@/lib/notify';
import { clearReplyDraft, loadReplyDraft, saveReplyDraft } from '@/lib/reply-draft';
import { TICKETS_QUERY_KEY, useServerNow } from '@/lib/tickets';
import { cn } from '@/lib/utils';
import { AssetPickerDialog } from './asset-picker';
import { AssistToolbar, ChinesePanes, InsertCards, insertsFull } from './reply-assist';
import {
  chineseToggleBlocked,
  contentKey,
  replyContentOf,
  withImage,
  withLink,
} from './reply-assist-state';
import { CHECK, COMPOSER, CONCURRENCY, DRAFT_SAVED, EDIT_LOCK, SENT } from './reply-copy';
import { useReplyTranslation } from './use-reply-translation';
import {
  checkedSendBlock,
  checkSummary,
  clockWords,
  dayClockWords,
  outboundStatusWords,
} from './reply-words';

/*
 * 回复框（合并期待办 10；PRD R-TK-06、E-12、7.5 R-CK 手写回复一段；原型 P02、P03 的回复框与底栏，状态板 I4、I6、I31 ③，G7、G8）。
 * P01–P03 收件箱中栏会话下方与 P05 左栏「全程记录」卡下方（另起一张卡，协调者 2026-12-05）用同一个组件；未关闭的工单才出
 * （已解决照出，已关闭、已合并不出）。第 10 张做回复框本身：正文、字数、发信邮箱、「发送」与回复检查、编辑锁、草稿自动保存；
 * 第 12 张加回复辅助（工具行、用中文写、插入图片与链接，见 reply-assist.tsx）；回复类型（第 14 张）、让 AI 起草与草稿区（第 18、
 * 22 张）、提交审批等按钮由各自的待办加。
 * - 回复辅助：回复内容是正文 + 插入的素材库图片与白名单链接（contracts 的 ReplyContent）；任一变了检查结果作废、点「发送」重新检查。
 *   用中文写时发出去的是对得上当前中文稿的译文；点「发送」时译文过期（或还在生成）先生成并展开回译、不发出，对上了再点一次才检查
 *   并发出（协调者 2026-12-06 定）。中文稿不存本机草稿（只存客户语言的正文）。
 * - 编辑锁（lib/edit-lock.ts）：第一次输入、点「发送」即加锁；别人持着时出 I6 横幅（坐席只有「刷新」，客服主管另有「强制接手」）、
 *   正文只读（浅底）、「发送」置灰写原因、底栏「陈晨 编辑中」；被客服主管强制接手的人看到 G7 横幅，写的内容保留、可复制。
 *   持锁期间编辑期间又来了客户来信：G7 黄色横幅，「查看新消息」滚到会话最新处。
 * - 「发送」先检查（I31 ③）：规则项不通过标出那句、「发送」置灰到改了正文；模型项可疑的列出句子与理由，勾「我已核对这几句」后可发；
 *   15 秒没返回按模型不可用，勾「我确认这封回复没有超出政策」后可发（I4）。都通过的直接发出。检查与发送期间正文只读。
 * - 发出后：浮层「回复已提交 · 正在从 〈进线邮箱〉 发出」或「回复已进入待发队列 · 恢复后按提交顺序自动发出」，底栏一行写这封的
 *   发信状态（时刻 + 09 的状态名）；P01–P03 自动打开下一张（onSent），P05 不打开。没有撤销窗口（PRD D-20 ① 不含「发送」）。
 * - G8：正文随输入存在本机（lib/reply-draft.ts），这次打开改过内容又没发出就离开时弹「草稿已保存」，下次打开恢复。
 */

type CheckState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'checking' }
  | {
      readonly kind: 'checked';
      readonly key: string;
      readonly content: ReplyContent;
      readonly result: ReplyCheckResult;
    };

const IDLE: CheckState = { kind: 'idle' };

/** 会话的滚动容器（P01–P03 的中栏会话、P05 的全程记录）滚到最新处 */
function scrollToLatest() {
  const thread = document.querySelector<HTMLElement>(
    '[data-testid="inbox-thread"], [data-testid="timeline"]',
  );
  thread?.scrollTo({ top: thread.scrollHeight, behavior: 'smooth' });
}

/** 编辑锁相关的横幅：G7 被强制接手 → I6 别人持锁 → G7 编辑期间新来信（只给持锁的人） */
function LockBanner({
  composer,
  held,
  takenOver,
  supervisor,
  now,
  onRefresh,
  onTakeOver,
  takingOver,
  onViewNew,
  newInboundSeen,
}: {
  composer: ReplyComposerState;
  held: EditLock | null;
  takenOver: boolean;
  supervisor: boolean;
  now: Date;
  onRefresh: () => void;
  onTakeOver: () => void;
  takingOver: boolean;
  onViewNew: () => void;
  newInboundSeen: boolean;
}) {
  const refresh = (
    <Button variant="ghost" size="sm" onClick={onRefresh}>
      <RefreshCw />
      {EDIT_LOCK.refresh}
    </Button>
  );
  if (held && takenOver) {
    return (
      <Alert
        tone="info"
        title={CONCURRENCY.takenOverTitle(held.holder.name)}
        description={CONCURRENCY.takenOver(dayClockWords(held.since), held.holder.name)}
        action={refresh}
      />
    );
  }
  if (held) {
    return (
      <Alert
        tone="info"
        title={editLockMessages.heldByOther(held.holder.name)}
        description={EDIT_LOCK.heldDescription(clockWords(held.since, now))}
        action={
          <>
            {supervisor && (
              <Button variant="outline" size="sm" onClick={onTakeOver} disabled={takingOver}>
                {takingOver ? <Loader2 className="animate-spin" /> : <Lock />}
                {EDIT_LOCK.takeOver}
              </Button>
            )}
            {refresh}
          </>
        }
      />
    );
  }
  const fresh = composer.newInbound;
  if (fresh && !newInboundSeen) {
    return (
      <Alert
        tone="warning"
        title={CONCURRENCY.newInboundTitle}
        description={CONCURRENCY.newInbound(
          dayClockWords(fresh.lastAt),
          fresh.customer,
          fresh.count,
        )}
        action={
          <Button variant="outline" size="sm" onClick={onViewNew}>
            {CONCURRENCY.viewNew}
          </Button>
        }
      />
    );
  }
  return null;
}

/** I31 ③：规则项不通过（红叉、标出那句）与模型项可疑、模型不可用时的勾选 */
function CheckPanel({
  result,
  acknowledged,
  onAcknowledge,
  disabled,
}: {
  result: ReplyCheckResult;
  acknowledged: ReadonlySet<ReplyCheckModelItem>;
  onAcknowledge: (item: ReplyCheckModelItem, checked: boolean) => void;
  disabled: boolean;
}) {
  const failed = result.items.filter(
    (item) => replyCheckItemKinds[item.item] === 'rule' && item.status === 'failed',
  );
  if (failed.length > 0) {
    return (
      <div className="flex flex-col gap-2 py-1" data-testid="reply-check-failed">
        {failed.map((item) => (
          <div key={item.item} className="flex items-start gap-2">
            <CircleX className="mt-px size-3.75 shrink-0 text-destructive" strokeWidth={2} />
            <div className="flex min-w-0 flex-col gap-px">
              <div className="text-12 font-semibold text-destructive-text">
                {replyCheckItemLabels[item.item]}
              </div>
              {/* I31 ② 的写法：一处直接写「摘录」理由；不止一处时「n 处未通过：」开头、「；」隔开。正文框里标不了红，摘录用红字 */}
              <div className="text-12 leading-[1.45] text-muted-foreground">
                {item.findings.length > 1 && CHECK.failedCount(item.findings.length)}
                {item.findings.map((finding, index) => (
                  <Fragment key={index}>
                    {index > 0 && CHECK.failedSeparator}「
                    <span className="text-destructive-text">{finding.excerpt}</span>」
                    {finding.reason}
                  </Fragment>
                ))}
              </div>
            </div>
          </div>
        ))}
      </div>
    );
  }
  const needed = acknowledgementsNeeded(result);
  if (needed.length === 0) return null;
  const toggle = (item: ReplyCheckModelItem) => (
    <label className="flex items-center gap-2 text-13 text-foreground">
      <Checkbox
        checked={acknowledged.has(item)}
        disabled={disabled}
        onCheckedChange={(checked) => onAcknowledge(item, checked === true)}
      />
      {result.modelAvailable ? CHECK.acknowledgeSuspicious : CHECK.acknowledgeUnavailable}
    </label>
  );
  if (!result.modelAvailable) {
    return <div data-testid="reply-check-unavailable">{toggle('policy')}</div>;
  }
  return (
    <div className="flex flex-col gap-2" data-testid="reply-check-suspicious">
      {result.items
        .filter((item) => item.status === 'suspicious')
        .map((item) => (
          <div
            key={item.item}
            className="flex flex-col gap-1.5 rounded-lg border border-warning-line bg-warning-card px-3 py-2"
          >
            {item.findings.map((finding) => (
              <div key={finding.excerpt} className="flex items-start gap-1.5">
                <TriangleAlert className="mt-px size-3.5 shrink-0 text-warning" strokeWidth={2} />
                <span className="text-12 font-semibold whitespace-nowrap text-warning-text">
                  {CHECK.suspicious(replyCheckItemLabels[item.item])}
                </span>
                <span className="min-w-0 text-12 text-ink-2">
                  「{finding.excerpt}」{finding.reason}
                </span>
              </div>
            ))}
            {toggle(item.item as ReplyCheckModelItem)}
          </div>
        ))}
    </div>
  );
}

function ComposerCard({
  number,
  composer,
  member,
  autoNext,
  onSent,
  className,
}: {
  number: string;
  composer: ReplyComposerState;
  member: CurrentMember;
  autoNext: boolean;
  onSent?: () => void;
  className?: string;
}) {
  const queryClient = useQueryClient();
  const now = useServerNow(composer.now);
  const lock = useEditLock(number, composer.editLock, member.id);
  const [body, setBody] = useState(() => loadReplyDraft(member.id, number) ?? '');
  const [check, setCheck] = useState<CheckState>(IDLE);
  const [acknowledged, setAcknowledged] = useState<ReadonlySet<ReplyCheckModelItem>>(new Set());
  const [sending, setSending] = useState(false);
  const [takingOver, setTakingOver] = useState(false);
  const [seenInbound, setSeenInbound] = useState<string | null>(null);
  const [language, setLanguage] = useState<ReplyLanguage>(composer.replyLanguage);
  const [chineseMode, setChineseMode] = useState(false);
  /** 模型服务的最近已知状态：最近一次回复检查的 modelAvailable（第 10 张 I4 的同一个信号；没检查过为 null） */
  const [modelAvailable, setModelAvailable] = useState<boolean | null>(null);
  const [chinese, setChinese] = useState('');
  const [backOpen, setBackOpen] = useState(false);
  const [images, setImages] = useState<AssetCard[]>([]);
  const [links, setLinks] = useState<ReplyLink[]>([]);
  const [picking, setPicking] = useState(false);
  /** 同一次检查结果的发送重试带同一个 request_id */
  const attempt = useRef<{ readonly token: string; readonly requestId: string } | null>(null);
  /** 这次打开改过内容（离开时才弹「草稿已保存」） */
  const dirty = useRef(false);
  /** 正文的最新值（在事件里同步写；卸载时与发送重试读它） */
  const bodyRef = useRef(body);

  useEffect(
    () => () => {
      if (dirty.current && bodyRef.current.trim() !== '') showNeutral(DRAFT_SAVED);
    },
    [],
  );

  const held =
    composer.editLock && composer.editLock.holder.id !== member.id ? composer.editLock : null;
  const takenOver = held?.takenOverFrom?.id === member.id;
  const supervisor = can(member.roles, 'ticket.supervise');
  const busy = check.kind === 'checking' || sending;
  const readOnly = held !== null || busy;
  /** 检查或发送被拒：别人持锁、工单已关闭时刷新回复框（横幅或回复框消失说明原因），其余给失败浮层 */
  const refused = (error: unknown) =>
    error instanceof ApiRequestError && (error.status === 409 || error.code === 'ticket_closed');
  const translation = useReplyTranslation({
    number,
    enabled: chineseMode,
    chinese,
    language,
    onError: (error) => {
      if (refused(error)) void lock.refresh();
    },
  });
  const domains = useQuery({
    queryKey: ['inbox', 'tickets', number, 'link-rules'],
    queryFn: () => api.linkDomains(number),
    enabled: !composer.viaAmazon,
  });
  const content = replyContentOf({
    body,
    chineseMode,
    translation: translation.fresh,
    images,
    links,
  });
  const key = contentKey(content);
  const checked = check.kind === 'checked' && check.key === key ? check.result : null;

  const edit = (value: string) => {
    dirty.current = true;
    bodyRef.current = value;
    setBody(value);
    saveReplyDraft(member.id, number, value);
    lock.touch();
  };

  /** 中文稿：改了译文就过期（停输约 1.5 秒或失焦重新生成） */
  const editChinese = (value: string) => {
    setChinese(value);
    lock.touch();
  };

  const submit = async (
    result: ReplyCheckResult,
    ack: ReadonlySet<ReplyCheckModelItem>,
    sentContent: ReplyContent,
  ) => {
    if (attempt.current?.token !== result.token) {
      attempt.current = { token: result.token, requestId: crypto.randomUUID() };
    }
    const { requestId } = attempt.current;
    setSending(true);
    try {
      const sent = await api.sendReply(number, {
        requestId,
        memberId: member.id,
        ...sentContent,
        checkToken: result.token,
        acknowledged: [...ack],
      });
      attempt.current = null;
      dirty.current = false;
      clearReplyDraft(member.id, number);
      bodyRef.current = '';
      setBody('');
      setChinese('');
      translation.reset();
      setBackOpen(false);
      setImages([]);
      setLinks([]);
      setCheck(IDLE);
      setAcknowledged(new Set());
      if (sent.outbox) {
        showWarning({
          id: `reply-outbox-${sent.outboundId}`,
          title: SENT.outboxTitle,
          description: SENT.outbox,
        });
      } else {
        showSuccess({ title: SENT.submittedTitle, description: SENT.submitted(sent.mailbox) });
      }
      void queryClient.invalidateQueries({ queryKey: TICKETS_QUERY_KEY });
      onSent?.();
    } catch (error) {
      if (refused(error)) void lock.refresh();
      // 凭证对不上（正文或检查结果已变、过期）：回到未检查，再点「发送」重新检查
      if (error instanceof ApiRequestError && error.status === 400 && !refused(error)) {
        attempt.current = null;
        setCheck(IDLE);
        setAcknowledged(new Set());
      }
      showError(
        error instanceof NetworkError
          ? {
              id: `reply-send-${number}`,
              action: SENT.failedAction,
              error,
              description: SENT.kept,
              retry: () => submit(result, ack, sentContent),
            }
          : {
              id: `reply-send-${number}`,
              action: SENT.failedAction,
              error,
              description: SENT.kept,
            },
      );
    } finally {
      setSending(false);
    }
  };

  const onSend = async () => {
    lock.touch();
    // 用中文写：译文过期或还在生成时先生成、展开回译，不发出；对上了再点一次才检查并发出
    if (chineseMode && !translation.fresh) {
      setBackOpen(true);
      translation.ensure();
      return;
    }
    if (checked) {
      if (checkedSendBlock(checked, acknowledged) === null) {
        await submit(checked, acknowledged, content);
      }
      return;
    }
    const sentContent = content;
    const sentKey = key;
    setCheck({ kind: 'checking' });
    let result: ReplyCheckResult;
    try {
      result = await api.checkReply(number, sentContent);
    } catch (error) {
      setCheck(IDLE);
      if (refused(error)) {
        void lock.refresh();
        return;
      }
      showError({
        id: `reply-check-${number}`,
        action: SENT.checkFailedAction,
        error,
        description: SENT.kept,
      });
      return;
    }
    setCheck({ kind: 'checked', key: sentKey, content: sentContent, result });
    setModelAvailable(result.modelAvailable);
    setAcknowledged(new Set());
    if (!ruleCheckFailed(result) && acknowledgementsNeeded(result).length === 0) {
      await submit(result, new Set(), sentContent);
    }
  };

  const onTakeOver = async () => {
    setTakingOver(true);
    try {
      await api.takeOverEditLock(number);
    } catch (error) {
      if (!refused(error)) {
        showError({
          id: `take-over-${number}`,
          action: EDIT_LOCK.takeOver,
          error,
          description: SENT.kept,
        });
      }
    } finally {
      setTakingOver(false);
      void lock.refresh();
    }
  };

  let blocked: string | null = null;
  if (held) {
    blocked = supervisor
      ? EDIT_LOCK.sendDisabledLead(held.holder.name)
      : EDIT_LOCK.sendDisabled(held.holder.name);
  } else if (checked) {
    blocked = checkedSendBlock(checked, acknowledged);
  }
  const empty = (chineseMode ? chinese : body).trim() === '';

  let right: ReactNode = null;
  if (held) {
    right = (
      <span className="flex items-center gap-1.5" data-testid="reply-lock-holder">
        <Avatar size="2xs">
          <AvatarFallback>{avatarText(held.holder.name)}</AvatarFallback>
        </Avatar>
        <span className="text-12 whitespace-nowrap text-ink-2">
          {EDIT_LOCK.editing(held.holder.name)}
        </span>
        <Lock className="size-3.5 text-subtle-foreground" />
      </span>
    );
  } else if (checked && !ruleCheckFailed(checked)) {
    right = (
      <span className="text-12 whitespace-nowrap text-muted-foreground">
        {checked.modelAvailable ? checkSummary(checked) : CHECK.unavailableNote}
      </span>
    );
  } else if (autoNext) {
    right = (
      <span className="text-11 whitespace-nowrap text-subtle-foreground">{COMPOSER.autoNext}</span>
    );
  }

  return (
    <div className={cn('flex shrink-0 flex-col gap-2.5', className)} data-testid="reply-composer">
      <LockBanner
        composer={composer}
        held={held}
        takenOver={takenOver}
        supervisor={supervisor}
        now={now}
        onRefresh={() => void lock.refresh()}
        onTakeOver={() => void onTakeOver()}
        takingOver={takingOver}
        newInboundSeen={seenInbound === composer.newInbound?.lastAt}
        onViewNew={() => {
          setSeenInbound(composer.newInbound?.lastAt ?? null);
          scrollToLatest();
        }}
      />
      <Card className="gap-2 px-4 py-2.5">
        <AssistToolbar
          language={language}
          onLanguage={(value) => {
            lock.touch();
            setLanguage(value);
          }}
          chineseMode={chineseMode}
          chineseBlocked={chineseToggleBlocked({ chineseMode, modelAvailable })}
          onChineseMode={(on) => {
            lock.touch();
            setChineseMode(on);
            setBackOpen(false);
          }}
          viaAmazon={composer.viaAmazon}
          locked={held ? (blocked ?? true) : busy}
          imagesFull={insertsFull(images.length)}
          linksFull={insertsFull(links.length)}
          domains={domains.data ?? null}
          onPickImage={() => {
            lock.touch();
            setPicking(true);
          }}
          onInsertLink={(link) => {
            lock.touch();
            setLinks((prev) => withLink(prev, link));
          }}
        />
        {chineseMode ? (
          <ChinesePanes
            chinese={chinese}
            onChinese={editChinese}
            onBlur={translation.ensure}
            readOnly={readOnly}
            language={language}
            status={translation.status}
            translation={translation.translation}
            backOpen={backOpen}
            onToggleBack={() => setBackOpen((open) => !open)}
            onRetry={translation.ensure}
          />
        ) : (
          <div className="relative">
            {held && (
              <div className="pointer-events-none absolute top-2 right-2.5 z-1 flex items-center gap-1 text-11 whitespace-nowrap text-subtle-foreground">
                <Pencil className="size-3" />
                {EDIT_LOCK.readonlyHint(held.holder.name)}
              </div>
            )}
            <Textarea
              aria-label={COMPOSER.ariaLabel}
              value={body}
              readOnly={readOnly}
              rows={4}
              maxLength={REPLY_BODY_MAX}
              counter={COMPOSER.counter(body.length)}
              className={cn(
                'field-sizing-content max-h-[40vh] min-h-27.5 resize-none',
                held && 'bg-muted pt-7',
              )}
              onChange={(event) => edit(event.target.value)}
              onClick={() => {
                if (!readOnly) lock.touch();
              }}
              data-testid="reply-body"
            />
          </div>
        )}
        <InsertCards
          images={images}
          links={links}
          disabled={readOnly}
          onRemoveImage={(id) => {
            lock.touch();
            setImages((prev) => prev.filter((image) => image.id !== id));
          }}
          onRemoveLink={(url) => {
            lock.touch();
            setLinks((prev) => prev.filter((link) => link.url !== url));
          }}
        />
        {checked && (
          <CheckPanel
            result={checked}
            acknowledged={acknowledged}
            disabled={busy}
            onAcknowledge={(item, on) => {
              lock.touch();
              setAcknowledged((prev) => {
                const next = new Set(prev);
                if (on) next.add(item);
                else next.delete(item);
                return next;
              });
            }}
          />
        )}
        {composer.mailbox && (
          <div className="flex justify-end text-11 text-subtle-foreground">
            {composer.viaAmazon
              ? COMPOSER.viaAmazon(composer.storeName)
              : COMPOSER.viaMail(composer.mailbox)}
          </div>
        )}
        <div className="flex items-center gap-2 border-t border-border-soft pt-2">
          <DisabledReason reason={blocked}>
            <Button
              onClick={() => void onSend()}
              disabled={blocked !== null || busy || empty || !composer.mailbox}
              data-testid="reply-send"
            >
              {busy ? <Loader2 className="animate-spin" /> : <Send />}
              {check.kind === 'checking' ? CHECK.checking : sending ? CHECK.sending : COMPOSER.send}
            </Button>
          </DisabledReason>
          {composer.lastOutbound && (
            <span
              className="min-w-0 truncate text-12 text-muted-foreground"
              data-testid="reply-outbound-status"
            >
              {outboundStatusWords(composer.lastOutbound, now)}
            </span>
          )}
          <div className="flex-1" />
          {right}
        </div>
      </Card>
      {!composer.viaAmazon && (
        <AssetPickerDialog
          number={number}
          open={picking}
          onOpenChange={setPicking}
          excluded={images.map((image) => image.id)}
          onInsert={(asset) => {
            lock.touch();
            setImages((prev) => withImage(prev, asset));
          }}
        />
      )}
    </div>
  );
}

/**
 * 回复框（见文件头）。autoNext：P01–P03 底栏写「发送后自动打开下一张」，发出后调 onSent 打开下一张；P05 不写、不打开
 */
export function ReplyComposer({
  number,
  autoNext = false,
  onSent,
  className,
}: {
  number: string;
  autoNext?: boolean;
  onSent?: () => void;
  /** 外框的位置与留白（收件箱中栏接着会话的灰底，P05 在全程记录卡下方） */
  className?: string;
}) {
  const member = useCurrentMember();
  const composer = useQuery(replyComposerQuery(number));
  if (!composer.data?.open) return null;
  return (
    <ComposerCard
      key={number}
      number={number}
      composer={composer.data}
      member={member}
      autoNext={autoNext}
      onSent={onSent}
      className={className}
    />
  );
}
