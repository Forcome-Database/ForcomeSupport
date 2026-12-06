import { can, contactAdmins, DEFAULT_INBOX_SEGMENT, type InboxSegment } from '@forcome/contracts';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { Inbox, Search } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { DataScopeBanner } from '@/components/data-scope-banner';
import { DATA_SCOPE } from '@/components/data-scope-copy';
import { EmptyState } from '@/components/empty-state';
import { LoadError } from '@/components/load-error';
import { Skeleton } from '@/components/ui/skeleton';
import { ApiRequestError, OutOfScopeError } from '@/lib/api';
import { useCurrentMember } from '@/lib/current-member';
import { inboxQueueQuery, inboxTicketQuery } from '@/lib/inbox';
import { purgeExpiredReplyDrafts } from '@/lib/reply-draft';
import { pages } from '@/lib/pages';
import { adminContactsQuery } from '@/lib/session';
import { useServerNow } from '@/lib/tickets';
import { useTopbarScope } from '@/lib/topbar-store';
import { useWaiting } from '@/lib/use-waiting';
import { MISSING } from '@/pages/tickets/p05-copy';
import { InboxContextPanel } from './inbox-context';
import { InboxQueuePanel } from './inbox-queue';
import { inboxSearchSchema, nextSelection, queueQueryOf, segmentOf } from './inbox-search';
import { InboxTicketPanel } from './inbox-ticket';
import { NO_SELECTION } from './p01-copy';
import { ReplyComposer } from './reply-composer';

/*
 * 收件箱 P01–P03（PRD P01–P03，原型 Main、TicketEmail、TicketEscalated 与状态板 I1、I2、I9；合并期规格第 5 片，待办 06）：
 * 三栏浮动面板——左栏工单队列 308、中栏会话、右栏工单上下文 332。分段、「只看我的」与选中的工单写在地址栏（inbox-search.ts），
 * 顶栏店铺范围照顶栏；队列挂在工单这一组查询下，工单变了（实时推送）时在后台重新拉取。
 *
 * 选中（协调者 2026-12-05）：进来时自动选当前分段的第一行；选中按工单号保持，列表刷新、重新排序时不跳，只有选中的离开了当前分段才改选
 * 这时的第一行（nextSelection）。
 * 自动选中不能有副作用：自动选中只改地址栏（replace）、按工单号读取工单（GET /api/inbox/tickets/{number} 只读），不加编辑锁、
 * 不记「查看」类的审计、不改已读状态。这些只在用户自己点开或开始操作时发生——接手的第 9 片编辑锁（待办 10）与工单操作（待办 14）
 * 照这条做：挂在用户的点击与输入上，不挂在「选中的工单变了」上。
 *
 * 加载（I1）：超过 300ms 三栏出骨架，超过 10 秒转加载失败（原因 + 重试）。需处理为空（I2）：左栏空状态与出口，中栏「未选择工单」，
 * 没有右栏。其他店铺的工单（分享来的链接）：中栏 G7 数据范围横幅；找不到的工单：中栏 G3。
 * 回复框（待办 10）在中栏会话下方（slots.composer）：开始输入才加编辑锁；发出后自动打开当前分段的下一张。
 */

/** 中栏的外框（原型：白底、16 圆角、描边与 xs 阴影） */
function MiddleFrame({ children }: { children: ReactNode }) {
  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl border bg-card shadow-xs"
      data-testid="inbox-middle"
    >
      {children}
    </div>
  );
}

/** I1：中栏骨架（标题区三行 + 会话两块） */
function MiddleSkeleton() {
  return (
    <MiddleFrame>
      <div aria-busy className="flex flex-col gap-2.5 border-b border-border-soft px-5 py-3.5">
        <Skeleton className="h-4 w-[46%]" />
        <Skeleton className="h-2.5 w-[72%]" />
        <Skeleton className="h-2.5 w-[38%]" />
      </div>
      <div className="flex flex-col gap-3 px-5 py-3.5">
        <Skeleton className="h-14 rounded-md" />
        <Skeleton className="h-23 rounded-md" />
      </div>
    </MiddleFrame>
  );
}

/** I1：右栏骨架（三组：小标题 + 三行，之间分隔线） */
function ContextSkeleton() {
  return (
    <aside
      aria-busy
      className="flex w-83 shrink-0 flex-col gap-4 rounded-xl border bg-card px-4.5 py-4 shadow-xs"
    >
      {[0, 1, 2].map((group) => (
        <div key={group} className="flex flex-col gap-4">
          {group > 0 && <div className="h-px bg-border-soft" />}
          <div className="flex flex-col gap-2">
            <Skeleton className="h-2.5 w-[30%]" />
            <Skeleton className="h-3 w-full" />
            <Skeleton className="h-3 w-[80%]" />
            <Skeleton className="h-3 w-[90%]" />
          </div>
        </div>
      ))}
    </aside>
  );
}

/** 中栏居中的一块（未选择、找不到、加载失败） */
function MiddleMessage({ children }: { children: ReactNode }) {
  return (
    <MiddleFrame>
      <div className="flex flex-1 items-center justify-center">{children}</div>
    </MiddleFrame>
  );
}

/** G7：其他店铺的工单——中栏顶部数据范围横幅，不出工单内容（与 P05 同一写法，待办 05） */
function OutOfScope({ storeName }: { storeName: string }) {
  const admins = useQuery(adminContactsQuery);
  if (admins.isPending) return <MiddleSkeleton />;
  const list = admins.data?.admins ?? null;
  return (
    <MiddleFrame>
      <div className="p-4" data-testid="inbox-out-of-scope">
        <DataScopeBanner
          title={DATA_SCOPE.ticket.title}
          description={DATA_SCOPE.ticket.description(
            storeName,
            contactAdmins((list ?? []).map((admin) => admin.name)),
          )}
          admins={list}
        />
      </div>
    </MiddleFrame>
  );
}

/** 中栏与右栏：选中的工单；onSent 为回复发出后打开下一张（待办 10） */
function SelectedTicket({
  number,
  now,
  onSent,
}: {
  number: string;
  now: Date;
  onSent: () => void;
}) {
  const member = useCurrentMember();
  const ticket = useQuery(inboxTicketQuery(number));
  const [attempt, setAttempt] = useState(0);
  const { slow, failed } = useWaiting(ticket.isPending, `${number}#${attempt}`);
  if (ticket.isError && !ticket.data) {
    const error = ticket.error;
    if (error instanceof OutOfScopeError) return <OutOfScope storeName={error.storeName} />;
    const status = error instanceof ApiRequestError ? error.status : null;
    if (status === 404 || status === 400) {
      return (
        <MiddleMessage>
          <EmptyState
            compact
            icon={Search}
            title={MISSING.notFoundTitle}
            description={MISSING.notFound(number)}
          />
        </MiddleMessage>
      );
    }
  }
  if ((ticket.isError && !ticket.data) || failed) {
    return (
      <MiddleMessage>
        <LoadError
          onRetry={() => {
            setAttempt((n) => n + 1);
            void ticket.refetch();
          }}
        />
      </MiddleMessage>
    );
  }
  if (!ticket.data) {
    return slow ? (
      <>
        <MiddleSkeleton />
        <ContextSkeleton />
      </>
    ) : (
      <MiddleFrame>{null}</MiddleFrame>
    );
  }
  return (
    <>
      <MiddleFrame>
        <InboxTicketPanel
          detail={ticket.data}
          now={now}
          canSupervise={can(member.roles, 'ticket.supervise')}
          slots={{
            composer: (
              <ReplyComposer
                number={number}
                autoNext
                onSent={onSent}
                className="bg-muted px-5 pt-1.5 pb-3"
              />
            ),
          }}
        />
      </MiddleFrame>
      <InboxContextPanel detail={ticket.data} />
    </>
  );
}

export function InboxPage() {
  const navigate = useNavigate();
  const search = inboxSearchSchema.parse(useSearch({ strict: false }));
  const { store } = useTopbarScope();
  const segment = segmentOf(search);
  const query = queueQueryOf(search, store);
  const queue = useQuery({ ...inboxQueueQuery(query), placeholderData: keepPreviousData });
  const [attempt, setAttempt] = useState(0);
  // 换了条件、新的还没返回时 data 是上一次条件的：分段计数照旧，列表按加载中
  const list = queue.isPlaceholderData ? undefined : queue.data;
  const queueWaiting = !list && !queue.isError;
  const queueTimer = useWaiting(queueWaiting, `${JSON.stringify(query)}#${attempt}`);
  const queueFailed = (queue.isError && !list) || queueTimer.failed;
  const now = useServerNow(queue.data?.now ?? null);

  // 选中：见文件头。上一次显示的队列用来判断选中的工单是不是离开了当前分段
  const previous = useRef<readonly string[] | null>(null);
  useEffect(() => {
    if (!list) return;
    const numbers = list.items.map((item) => item.number);
    const next = nextSelection(search.ticket, numbers, previous.current);
    previous.current = numbers;
    if (next !== search.ticket) {
      void navigate({
        to: pages.inbox.path,
        search: (prev) => ({ ...prev, ticket: next }),
        replace: true,
      });
    }
  }, [list, search.ticket, navigate]);

  // G8：本机存的回复草稿过了 7 天的，打开收件箱时清掉
  useEffect(() => purgeExpiredReplyDrafts(), []);

  // 回复发出后自动打开下一张（P01–P03 底栏「发送后自动打开下一张」）：当前分段里这一张的下一行，没有下一行取第一行；只有这一张时不动
  const openNext = () => {
    const numbers = (list ?? queue.data)?.items.map((item) => item.number) ?? [];
    const at = numbers.indexOf(search.ticket ?? '');
    const next = numbers[at + 1] ?? numbers.find((n) => n !== search.ticket);
    if (!next) return;
    void navigate({ to: pages.inbox.path, search: (prev) => ({ ...prev, ticket: next }) });
  };

  const changeView = (change: { segment?: InboxSegment; mine?: boolean }) =>
    void navigate({
      to: pages.inbox.path,
      search: (prev) => ({
        ...prev,
        ...('segment' in change
          ? { segment: change.segment === DEFAULT_INBOX_SEGMENT ? undefined : change.segment }
          : {}),
        ...('mine' in change ? { mine: change.mine ? 1 : undefined } : {}),
        // 切了分段或「只看我的」：重新从第一行选起
        ticket: undefined,
      }),
    });

  let rest: ReactNode;
  if (search.ticket) {
    rest = (
      <SelectedTicket key={search.ticket} number={search.ticket} now={now} onSent={openNext} />
    );
  } else if (list) {
    rest = (
      <MiddleMessage>
        <EmptyState
          compact
          icon={Inbox}
          title={NO_SELECTION.title}
          description={NO_SELECTION.description}
        />
      </MiddleMessage>
    );
  } else if (queueTimer.slow && !queueFailed) {
    rest = (
      <>
        <MiddleSkeleton />
        <ContextSkeleton />
      </>
    );
  } else {
    rest = <MiddleFrame>{null}</MiddleFrame>;
  }

  return (
    <div className="flex min-h-0 flex-1 gap-3 px-3.5 pt-2.5 pb-3" data-testid="inbox-page">
      <InboxQueuePanel
        segment={segment}
        mine={search.mine === 1}
        queue={queue.data}
        stale={queue.isPlaceholderData}
        slow={queueTimer.slow}
        failed={queueFailed}
        now={now}
        selected={search.ticket}
        onRetry={() => {
          setAttempt((n) => n + 1);
          void queue.refetch();
        }}
        onSegment={(next) => changeView({ segment: next })}
        onMine={(mine) => changeView({ mine })}
        onSelect={(number) =>
          void navigate({ to: pages.inbox.path, search: (prev) => ({ ...prev, ticket: number }) })
        }
      />
      {rest}
    </div>
  );
}
