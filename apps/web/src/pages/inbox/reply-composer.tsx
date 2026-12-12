import {
  acknowledgementsNeeded,
  can,
  DEFAULT_HANDWRITTEN_REPLY_TYPE,
  editLockMessages,
  REPLY_BODY_MAX,
  replyCheckItemKinds,
  replyCheckItemLabels,
  replyTypeLabels,
  replyTypes,
  ruleCheckFailed,
  type AssetCard,
  ticketStatusLabels,
  ticketWaitingOn,
  ticketWaitingOnLabels,
  type CurrentMember,
  type EditLock,
  type ReplyCheckModelItem,
  type ReplyCheckResult,
  type ReplyComposer as ReplyComposerState,
  type ReplyContent,
  type ReplyLanguage,
  type ReplyLink,
  type ReplyType,
  type TicketWaitingOn,
} from '@forcome/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleX, Info, Loader2, Lock, Pencil, RefreshCw, Send, TriangleAlert } from 'lucide-react';
import {
  Fragment,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from 'react';
import { DisabledReason } from '@/components/disabled-reason';
import { Alert } from '@/components/ui/alert';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { api, ApiRequestError, NetworkError } from '@/lib/api';
import { avatarText } from '@/lib/avatar';
import { invalidateInBackground } from '@/lib/background-fetch';
import { useCurrentMember } from '@/lib/current-member';
import { useEditLock } from '@/lib/edit-lock';
import { replyComposerQuery } from '@/lib/inbox';
import { showError, showNeutral, showSuccess, showWarning } from '@/lib/notify';
import { clearReplyDraft, loadReplyDraft, saveReplyDraft } from '@/lib/reply-draft';
import { watchOutbound } from '@/lib/send-outcome-watch';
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
import { REPLY_TYPE } from './ops-copy';
import {
  CHECK,
  COMPOSER,
  CONCURRENCY,
  DRAFT_SAVED,
  EDIT_LOCK,
  SEND_FAILURE,
  SENT,
} from './reply-copy';
import {
  CopyButton,
  HeldCard,
  ResendDialog,
  SendStateButtons,
  SendStatusBoxView,
  UnknownNote,
} from './reply-send-state';
import { useReplyTranslation } from './use-reply-translation';
import {
  checkedSendBlock,
  checkSummary,
  clockWords,
  dayClockWords,
  outboundStatusWords,
  sendStateOf,
  sendStatusBox,
  type SendStateKind,
} from './reply-words';

/*
 * 回复框（合并期待办 10；PRD R-TK-06、E-12、7.5 R-CK 手写回复一段；原型 P02、P03 的回复框与底栏，状态板 I4、I6、I31 ③，G7、G8）。
 * P01–P03 收件箱中栏会话下方与 P05 左栏「全程记录」卡下方（另起一张卡，协调者 2026-12-05）用同一个组件；未关闭的工单才出
 * （已解决照出，已关闭、已合并不出）。第 10 张做回复框本身：正文、字数、发信邮箱、「发送」与回复检查、编辑锁、草稿自动保存；
 * 第 12 张加回复辅助（工具行、用中文写、插入图片与链接，见 reply-assist.tsx）；第 14 张加回复类型与「发送后转『等外部』」；让 AI 起草
 * 与草稿区（第 18、22 张）、提交审批等按钮由各自的待办加。
 * - 回复辅助：回复内容是正文 + 插入的素材库图片与白名单链接（contracts 的 ReplyContent）；任一变了检查结果作废、点「发送」重新检查。
 *   用中文写时发出去的是对得上当前中文稿的译文；点「发送」时译文过期（或还在生成）先生成并展开回译、不发出，对上了再点一次才检查
 *   并发出（协调者 2026-12-06 定）。中文稿不存本机草稿（只存客户语言的正文）。
 * - 回复类型（第 14 张，R-TK-03；原型 reply_type_row()）：正文下方一行（插入卡与检查结果之后），左「回复类型」下拉（默认结论性回复，
 *   每项一句对重复联系计数的影响）与当前项的说明，右侧发信邮箱说明；底栏「发送」右侧勾「发送后转『等外部』」并选在等谁（I24 ②，
 *   6.1 补充说明 5；不勾按 6.1 转等客户或等内部）。原型「在等谁」是输入框，这里用下拉列 contracts 的四个枚举（承运商查件 · 平台申诉 ·
 *   易仓 · 客户退货），后端只认这四个。
 * - 编辑锁（lib/edit-lock.ts）：第一次输入、点「发送」即加锁；别人持着时出 I6 横幅（坐席只有「刷新」，客服主管另有「强制接手」）、
 *   正文只读（浅底）、「发送」置灰写原因、底栏「陈晨 编辑中」；被客服主管强制接手的人看到 G7 横幅，写的内容保留、可复制。
 *   持锁期间编辑期间又来了客户来信：G7 黄色横幅，「查看新消息」滚到会话最新处。
 * - 「发送」先检查（I31 ③）：规则项不通过标出那句、「发送」置灰到改了正文；模型项可疑的列出句子与理由，勾「我已核对这几句」后可发；
 *   15 秒没返回按模型不可用，勾「我确认这封回复没有超出政策」后可发（I4）。都通过的直接发出。检查与发送期间正文只读。
 * - 发出后：浮层「回复已提交 · 正在从 〈进线邮箱〉 发出」或「回复已进入待发队列 · 恢复后按提交顺序自动发出」，底栏一行写这封的
 *   发信状态（时刻 + 09 的状态名）；P01–P03 自动打开下一张（onSent），P05 不打开。没有撤销窗口（PRD D-20 ① 不含「发送」）。
 * - I5 发送失败（待办 11，reply-send-state.tsx）：① 失败等自动重试、② 待发队列、③ 失败、④ 结果不明时正文框显示保留的那封（只读），
 *   底栏换成那种情形的按钮与状态框；⑤ 未发出 · 客户又来信在回复框上方出卡片（只给发送人，别人底栏写「未发出 · 客户又来信」）。
 *   那封还在排队、发送中时每 5 秒在后台重新取一次回复框（发信状态没有推送）；① 的倒计时每秒走。离开页面后的浮层见
 *   lib/send-outcome-watch.ts（发送、重新发送、立即重试成功后登记）。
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

/** 发信状态还会变（排队、发送中）时多久在后台重新取一次回复框 */
const OUTBOUND_POLL_MS = 5_000;

/** I5 ⑤「查看新来信」：会话里那封来信滚到可见处（找不到时滚到最新处） */
function scrollToMessage(messageId: string) {
  const letter = document.querySelector<HTMLElement>(
    `[data-message-id="${CSS.escape(messageId)}"]`,
  );
  if (letter) letter.scrollIntoView({ behavior: 'smooth', block: 'center' });
  else scrollToLatest();
}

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

/** 回复类型一行（原型 reply_type_row()）：左「回复类型」+ 116 宽的下拉 + 当前项的说明；右侧发信邮箱说明 */
function ReplyTypeRow({
  value,
  onChange,
  disabled,
  right,
}: {
  value: ReplyType;
  onChange: (value: ReplyType) => void;
  disabled: boolean;
  right: ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-3" data-testid="reply-type-row">
      <div className="flex min-w-0 items-center gap-2">
        <span className="text-12 whitespace-nowrap text-muted-foreground">{REPLY_TYPE.label}</span>
        <Select value={value} onValueChange={(v) => onChange(v as ReplyType)} disabled={disabled}>
          <SelectTrigger
            className="h-7 w-29"
            aria-label={REPLY_TYPE.label}
            data-testid="reply-type"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent className="w-80">
            {replyTypes.map((type) => (
              <SelectItem key={type} value={type} description={REPLY_TYPE.notes[type]}>
                {replyTypeLabels[type]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className="flex min-w-0 items-center gap-1">
          <Info aria-hidden className="size-3.25 shrink-0 text-subtle-foreground" />
          <span className="truncate text-11 text-muted-foreground">{REPLY_TYPE.notes[value]}</span>
        </span>
      </div>
      {right}
    </div>
  );
}

/** 发送后转「等外部」（I24 ②）：勾选后选在等谁，不勾不出下拉 */
function ToExternal({
  waitingOn,
  onChange,
  disabled,
}: {
  waitingOn: TicketWaitingOn | null;
  onChange: (value: TicketWaitingOn | null) => void;
  disabled: boolean;
}) {
  return (
    <div className="flex items-center gap-2" data-testid="reply-to-external">
      <label className="flex items-center gap-2 text-13 whitespace-nowrap text-foreground">
        <Checkbox
          checked={waitingOn !== null}
          disabled={disabled}
          onCheckedChange={(checked) => onChange(checked === true ? ticketWaitingOn[0] : null)}
        />
        {REPLY_TYPE.toExternal}
      </label>
      {waitingOn !== null && (
        <>
          <span className="text-12 whitespace-nowrap text-muted-foreground">
            {REPLY_TYPE.waitingOn}
          </span>
          <Select
            value={waitingOn}
            onValueChange={(v) => onChange(v as TicketWaitingOn)}
            disabled={disabled}
          >
            <SelectTrigger className="h-7 w-30" aria-label={REPLY_TYPE.waitingOn}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ticketWaitingOn.map((on) => (
                <SelectItem key={on} value={on}>
                  {ticketWaitingOnLabels[on]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </>
      )}
    </div>
  );
}

/** 从别处填进回复框的一稿（「采用到回复框」：风险工单参考草稿 I29 ②，合并期待办 21）：正文与回复语言 */
export interface ComposerAdopt {
  readonly body: string;
  readonly language: ReplyLanguage;
}

/**
 * 回复框给调用方的把手（经 ref）：adopt 在点「采用到回复框」时调，照坐席输入一样填进去（加编辑锁、存本机草稿、聚焦），之后照常编辑、
 * 检查、发出；别人在写、正在检查或发送、保留着那封时回复框只读，不填。采用是一次点击，不是状态：不经 props 传、也就不会在回复框重新挂上时再填一次
 */
export interface ComposerHandle {
  adopt: (next: ComposerAdopt) => void;
}

function ComposerCard({
  number,
  composer,
  member,
  autoNext,
  onSent,
  actions,
  ref,
  className,
}: {
  number: string;
  composer: ReplyComposerState;
  member: CurrentMember;
  autoNext: boolean;
  onSent?: () => void;
  actions?: ReactNode;
  ref?: Ref<ComposerHandle>;
  className?: string;
}) {
  const queryClient = useQueryClient();
  const last = composer.lastOutbound;
  const sendState = sendStateOf(last, member.id);
  // ① 的倒计时每秒走
  const now = useServerNow(composer.now, sendState === 'retrying' ? 1000 : undefined);
  const lock = useEditLock(number, composer.editLock, member.id);
  const [body, setBody] = useState(
    () =>
      loadReplyDraft(member.id, number) ?? (sendState === 'permanent' ? last?.body : null) ?? '',
  );
  /** 不可重试的失败：正文已填进回复框的是哪一封（每封只填一次） */
  const [prefilledFrom, setPrefilledFrom] = useState(() =>
    sendState === 'permanent' ? (last?.id ?? null) : null,
  );
  const [check, setCheck] = useState<CheckState>(IDLE);
  const [acknowledged, setAcknowledged] = useState<ReadonlySet<ReplyCheckModelItem>>(new Set());
  const [sending, setSending] = useState(false);
  const [takingOver, setTakingOver] = useState(false);
  const [replyType, setReplyType] = useState<ReplyType>(DEFAULT_HANDWRITTEN_REPLY_TYPE);
  const [waitingOn, setWaitingOn] = useState<TicketWaitingOn | null>(null);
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
  /** I5 的动作进行中（立即重试、已发出、重新发送） */
  const [acting, setActing] = useState<'retry' | 'confirm' | 'resend' | null>(null);
  const [resendOpen, setResendOpen] = useState(false);
  /** 同一封、同一种动作的重试带同一个 request_id */
  const action = useRef<{ readonly key: string; readonly requestId: string } | null>(null);
  /** 同一次检查结果的发送重试带同一个 request_id */
  const attempt = useRef<{ readonly token: string; readonly requestId: string } | null>(null);
  /** 这次打开改过内容（离开时才弹「草稿已保存」） */
  const dirty = useRef(false);
  /** 正文的最新值（在事件里同步写；卸载时与发送重试读它） */
  const bodyRef = useRef(body);
  // 不是坐席输入改的正文（不可重试的失败填回那封）也跟上
  useEffect(() => {
    bodyRef.current = body;
  }, [body]);

  useEffect(
    () => () => {
      if (dirty.current && bodyRef.current.trim() !== '') showNeutral(DRAFT_SAVED);
    },
    [],
  );

  // 那封还在排队、发送中：发信状态没有推送，定时在后台重新取（不续期会话）
  const settling = last !== null && (last.status === 'queued' || last.status === 'sending');
  useEffect(() => {
    if (!settling) return;
    const { queryKey } = replyComposerQuery(number);
    const timer = setInterval(
      () => void invalidateInBackground(queryClient, queryKey),
      OUTBOUND_POLL_MS,
    );
    return () => clearInterval(timer);
  }, [settling, number, queryClient]);

  const held =
    composer.editLock && composer.editLock.holder.id !== member.id ? composer.editLock : null;
  const takenOver = held?.takenOverFrom?.id === member.id;
  const supervisor = can(member.roles, 'ticket.supervise');
  const busy = check.kind === 'checking' || sending;
  // ①–④：正文框显示保留的那封（只读），底栏换成那种情形的按钮与状态框。不可重试的失败也把草稿留在回复框里（I5「草稿原样保留」），
  // 但可以改、「发送」照常：原因修好后再点「发送」；底栏「发送」旁加「复制草稿」，状态框写原因与怎么办，没有「立即重试」
  const kept =
    last !== null && sendState !== null && sendState !== 'held' && sendState !== 'permanent'
      ? last
      : null;
  const keptKind = kept ? (sendState as Exclude<SendStateKind, 'held' | 'permanent'>) : null;
  const permanent = sendState === 'permanent' ? last : null;
  const readOnly = held !== null || busy || kept !== null;
  const shownBody = kept ? (kept.body ?? '') : body;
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

  // 不可重试的失败：那封正文填进回复框。像恢复本机草稿一样只是显示——不加锁（改正文或点「发送」时才加）、不算改过（离开不弹
  // 「草稿已保存」）；本机存着别的草稿时不覆盖。这次打开里每封只填一次：坐席清空后不再填回
  if (permanent && permanent.id !== prefilledFrom) {
    setPrefilledFrom(permanent.id);
    if (body.trim() === '' && permanent.body !== null) {
      setBody(permanent.body);
      // 用中文写发出的：填进来的是发出去的译文，回到直接写才看得到（发出后中文稿已清空）
      setChineseMode(false);
    }
  }

  const edit = (value: string) => {
    dirty.current = true;
    bodyRef.current = value;
    setBody(value);
    saveReplyDraft(member.id, number, value);
    lock.touch();
  };

  /** 「采用到回复框」（见 ComposerHandle） */
  const bodyField = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(ref, () => ({
    adopt(next) {
      if (readOnly) return;
      setChineseMode(false);
      setLanguage(next.language);
      edit(next.body);
      bodyField.current?.focus();
    },
  }));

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
        replyType,
        waitingOn,
      });
      attempt.current = null;
      watchOutbound(member.id, sent.outboundId, number);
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
      setReplyType(DEFAULT_HANDWRITTEN_REPLY_TYPE);
      setWaitingOn(null);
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

  /** I5 的动作：同一封、同一种动作的重试带同一个 request_id；成功后重新取回复框 */
  const act = async (
    kind: 'retry' | 'confirm' | 'resend',
    outbound: NonNullable<typeof last>,
    run: (requestId: string) => Promise<unknown>,
  ) => {
    const key = `${kind}:${outbound.id}`;
    if (action.current?.key !== key) {
      action.current = { key, requestId: crypto.randomUUID() };
    }
    const { requestId } = action.current;
    setActing(kind);
    try {
      await run(requestId);
      action.current = null;
      setResendOpen(false);
    } catch (error) {
      if (refused(error)) {
        // 别人持锁、工单已关闭、这封已经变了（别人已选「已发出」或重新发送）：刷新后横幅或底栏说明原因
        action.current = null;
        setResendOpen(false);
        void lock.refresh();
      }
      const name =
        kind === 'retry'
          ? SEND_FAILURE.retryAction
          : kind === 'confirm'
            ? SEND_FAILURE.confirmAction
            : SEND_FAILURE.resendAction;
      showError({ id: `reply-${kind}-${number}`, action: name, error, description: SENT.kept });
    } finally {
      setActing(null);
      void queryClient.invalidateQueries({ queryKey: TICKETS_QUERY_KEY });
    }
  };

  const onRetry = (outbound: NonNullable<typeof last>) =>
    act('retry', outbound, async (requestId) => {
      await api.retrySend(number, outbound.id, { requestId, memberId: member.id });
      watchOutbound(member.id, outbound.id, number);
    });

  const onConfirmSent = (outbound: NonNullable<typeof last>) =>
    act('confirm', outbound, (requestId) =>
      api.confirmSent(number, outbound.id, { requestId, memberId: member.id }),
    );

  const onResend = (outbound: NonNullable<typeof last>) =>
    act('resend', outbound, async (requestId) => {
      const sent = await api.resendReply(number, outbound.id, {
        requestId,
        memberId: member.id,
        confirmedResend: true,
      });
      watchOutbound(member.id, sent.outboundId, number);
      if (sent.outbox) {
        showWarning({
          id: `reply-outbox-${sent.outboundId}`,
          title: SENT.outboxTitle,
          description: SENT.outbox,
        });
      } else {
        showSuccess({ title: SENT.submittedTitle, description: SENT.submitted(sent.mailbox) });
      }
    });

  /** ⑤「填回回复框」：正文填回（同输入一样存草稿、加锁），别人持锁时不填 */
  const onFillBack = (outbound: NonNullable<typeof last>) => {
    if (held || outbound.body === null) return;
    edit(outbound.body);
    // 填回的是发出去的正文（用中文写时是译文）：回到直接写
    setChineseMode(false);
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

  const box =
    kept && keptKind
      ? sendStatusBox(keptKind, kept, composer.ticketStatus, now)
      : permanent
        ? sendStatusBox('permanent', permanent, composer.ticketStatus, now)
        : null;
  let right: ReactNode = null;
  if (box) {
    right = <SendStatusBoxView box={box} />;
  } else if (held) {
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

  const controls =
    kept && keptKind ? (
      <SendStateButtons
        kind={keptKind}
        last={kept}
        now={now}
        lockReason={held ? blocked : null}
        acting={acting !== null}
        onRetry={() => void onRetry(kept)}
        onConfirmSent={() => void onConfirmSent(kept)}
        onResend={() => setResendOpen(true)}
      />
    ) : (
      <>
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
        {permanent && <CopyButton text={permanent.body ?? ''} label={SEND_FAILURE.copyDraft} />}
        {/* 底栏的工单操作（P03「转客服主管」）与「发送后转『等外部』」只跟着「发送」：发信状态框（I5 ①–④）显示时不出（待办 14） */}
        {actions}
        <ToExternal waitingOn={waitingOn} onChange={setWaitingOn} disabled={readOnly} />
      </>
    );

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
      {sendState === 'held' && last && (
        <HeldCard
          last={last}
          triage={composer.ticketStatus === 'triage'}
          now={now}
          onFillBack={() => onFillBack(last)}
          onViewNew={() => {
            if (last.heldBy) scrollToMessage(last.heldBy.messageId);
          }}
        />
      )}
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
          locked={held ? (blocked ?? true) : busy || kept !== null}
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
        {chineseMode && !kept ? (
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
              ref={bodyField}
              aria-label={COMPOSER.ariaLabel}
              value={shownBody}
              readOnly={readOnly}
              rows={4}
              maxLength={REPLY_BODY_MAX}
              counter={COMPOSER.counter(shownBody.length)}
              className={cn(
                'field-sizing-content max-h-[40vh] min-h-27.5 resize-none',
                held && 'bg-muted pt-7',
                kept && 'bg-muted',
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
        {checked && !kept && (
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
        <ReplyTypeRow
          value={replyType}
          onChange={setReplyType}
          disabled={readOnly}
          right={
            composer.mailbox && (
              <span className="truncate text-11 text-subtle-foreground">
                {composer.viaAmazon
                  ? COMPOSER.viaAmazon(composer.storeName)
                  : COMPOSER.viaMail(composer.mailbox)}
              </span>
            )
          }
        />
        {/* 有状态框时（I5 ①–④、不可重试的失败）按钮一组、状态框一组：放得下同一行（状态框靠右），放不下时状态框换到按钮上方独占一行 */}
        <div
          className={cn(
            'flex items-center gap-2 border-t border-border-soft pt-2',
            box && 'flex-wrap-reverse justify-between',
          )}
          data-testid="reply-footer"
        >
          {box ? (
            <>
              <div className="flex items-center gap-2">{controls}</div>
              {right}
            </>
          ) : (
            <>
              {controls}
              {last && sendState !== 'held' && (
                <span
                  className="min-w-0 truncate text-12 text-muted-foreground"
                  data-testid="reply-outbound-status"
                >
                  {outboundStatusWords(last, now)}
                </span>
              )}
              <div className="flex-1" />
              {right}
            </>
          )}
        </div>
      </Card>
      {kept && keptKind === 'unknown' && (
        <>
          <UnknownNote mailbox={kept.mailbox} status={ticketStatusLabels[composer.ticketStatus]} />
          <ResendDialog
            open={resendOpen}
            last={kept}
            now={now}
            pending={acting === 'resend'}
            onOpenChange={setResendOpen}
            onConfirm={() => void onResend(kept)}
          />
        </>
      )}
      {!composer.viaAmazon && (
        <AssetPickerDialog
          number={number}
          open={picking}
          onOpenChange={setPicking}
          inserted={images}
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
 * 回复框（见文件头）。autoNext：P01–P03 底栏写「发送后自动打开下一张」，发出后调 onSent 打开下一张；P05 不写、不打开。
 * actions：底栏发送按钮后面的工单操作（P03 转人工工单的「转客服主管」，待办 14）
 */
export function ReplyComposer({
  number,
  autoNext = false,
  onSent,
  actions,
  ref,
  className,
}: {
  number: string;
  autoNext?: boolean;
  onSent?: () => void;
  actions?: ReactNode;
  /** 「采用到回复框」的把手（P03 风险工单参考草稿，待办 21；见 ComposerHandle） */
  ref?: Ref<ComposerHandle>;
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
      actions={actions}
      ref={ref}
      className={className}
    />
  );
}
