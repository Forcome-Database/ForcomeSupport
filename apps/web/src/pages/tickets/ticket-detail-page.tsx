import { can, contactAdmins, type TicketDetail } from '@forcome/contracts';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Search } from 'lucide-react';
import { Fragment, Suspense, type ReactNode } from 'react';
import { DataScopeBanner } from '@/components/data-scope-banner';
import { DATA_SCOPE } from '@/components/data-scope-copy';
import { EmptyState } from '@/components/empty-state';
import { Forbidden } from '@/components/forbidden';
import { LoadError } from '@/components/load-error';
import { SystemTagChips } from '@/components/system-tag';
import { TicketChannelStore, TicketStatusBadge } from '@/components/ticket-badges';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { ApiRequestError, OutOfScopeError } from '@/lib/api';
import { useCurrentMember } from '@/lib/current-member';
import { pages } from '@/lib/pages';
import { ReplyComposer } from '@/pages/inbox/reply-composer';
import { TicketMoreMenu } from '@/pages/inbox/ticket-more-menu';
import { useTicketOps } from '@/pages/inbox/ticket-ops';
import { adminContactsQuery } from '@/lib/session';
import { ticketDetailQuery } from '@/lib/tickets';
import { useMarkNoReply } from './no-reply';
import { META, MISSING } from './p05-copy';
import { autoCloseWords } from './p05-words';
import { TicketSide } from './ticket-side';
import { TicketTimeline } from './ticket-timeline';

/*
 * P05 工单详情（第一期做的只读版，PRD 17 节、待办 17；合并期待办 10 起可回复，第一阶段过渡板 I18 随之删掉）：
 * 标题区的重新打开、合并、内部备注、导出记录、添加标签与负责人由合并期各自的待办加（14、41、55 等），客户名不是链接；
 * 来信卡上的「标记无需回复」（坐席、客服主管）。回复框（待办 10，协调者 2026-12-05）：左栏「全程记录」卡下方另起一张卡，
 * 与收件箱同一个组件（pages/inbox/reply-composer.tsx），有「处理工单」能力的成员在未关闭的工单上才出（已解决照出），发出后不自动
 * 打开下一张。布局：标题区（主题 · 状态 · 渠道与店铺；元信息「编号 · 客户 · 订单 · 自动关闭」）+ 左边全程记录（卡片内滚动）、
 * 右边 380 的四张卡（页头与右栏不随全程记录滚动）。加载骨架；其他店铺的工单 G7 数据范围横幅（合并期待办 05 起，原为 G2），
 * 不存在的 G3（只有「返回工单列表」）。
 * 标题区最右的「⋯」是收件箱同一个「更多」菜单（合并期待办 20 加，为了已解决工单的「标记为 FAQ 候选」，K29 ⑤）；它左边的
 * 重新打开、内部备注、导出记录由各自的待办加。
 */

/** 标题区（原型 ui.detail_head()）：20 / 600 主题 + 状态与渠道徽标；下一行 12 号元信息，用「·」隔开；右侧操作按钮靠下对齐 */
function DetailHead({
  detail,
  canSupervise,
  actions,
}: {
  detail: TicketDetail;
  canSupervise: boolean;
  actions?: ReactNode;
}) {
  const { ticket } = detail;
  const meta = [
    ticket.number,
    META.customer(ticket.customer.name),
    ...(ticket.orderNumber ? [META.order(ticket.orderNumber)] : []),
    autoCloseWords(detail),
  ].filter((part): part is string => Boolean(part));
  return (
    <div className="flex shrink-0 items-end justify-between gap-4 px-6 pt-3.5 pb-1">
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="text-20 leading-[1.2] font-semibold tracking-[-0.015em] text-foreground">
            {ticket.subject}
          </h1>
          <TicketStatusBadge status={ticket.status} />
          <TicketChannelStore
            channel={ticket.channel}
            site={ticket.site}
            store={ticket.store.name}
          />
          <SystemTagChips
            number={ticket.number}
            tags={detail.systemTags}
            canRemove={canSupervise}
          />
        </div>
        <div
          className="flex flex-wrap items-center gap-3 text-12 text-muted-foreground"
          data-testid="ticket-meta"
        >
          {meta.map((part, i) => (
            <Fragment key={part}>
              {i > 0 && <span className="text-subtle-foreground">·</span>}
              <span className="whitespace-nowrap">{part}</span>
            </Fragment>
          ))}
        </div>
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
  );
}

function DetailLayout({
  head,
  left,
  right,
}: {
  head: ReactNode;
  left: ReactNode;
  right: ReactNode;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {head}
      <div className="flex min-h-0 flex-1 gap-4 px-6 pt-3.5 pb-4">
        <div className="flex min-w-0 flex-1 flex-col">{left}</div>
        {right}
      </div>
    </div>
  );
}

/** 加载骨架（P05「状态」：加载骨架；同 G1 的写法） */
function DetailSkeleton() {
  return (
    <DetailLayout
      head={
        <div className="flex shrink-0 flex-col gap-2 px-6 pt-3.5 pb-1" aria-busy>
          <Skeleton className="h-5 w-80 rounded-sm" />
          <Skeleton className="h-3 w-120 rounded-sm" />
        </div>
      }
      left={
        <Card className="min-h-0 flex-1 gap-3 px-4.5 py-3.5">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-16 rounded-lg" />
          ))}
        </Card>
      }
      right={
        <div className="flex w-95 shrink-0 flex-col gap-3">
          {[120, 160, 100, 180].map((h) => (
            <Skeleton key={h} className="rounded-lg" style={{ height: h }} />
          ))}
        </div>
      }
    />
  );
}

/**
 * G7 数据范围：其他店铺的工单（合并期待办 05，协调者定；第一期是 G2 卡片）——内容区顶部一条信息色横幅，写工单所属店铺与找谁开通，
 * 右侧「联系管理员」；不出工单的任何内容，导航与顶栏照常，不当作错误。管理员取到了（取不到时按钮置灰）再显示，等的时候是骨架
 */
function TicketOutOfScope({ storeName }: { storeName: string }) {
  const admins = useQuery(adminContactsQuery);
  if (admins.isPending) return <DetailSkeleton />;
  const list = admins.data?.admins ?? null;
  return (
    <div className="shrink-0 px-6 pt-3.5" data-testid="ticket-out-of-scope">
      <DataScopeBanner
        title={DATA_SCOPE.ticket.title}
        description={DATA_SCOPE.ticket.description(
          storeName,
          contactAdmins((list ?? []).map((admin) => admin.name)),
        )}
        admins={list}
      />
    </div>
  );
}

/** 没有「查看工单」能力的 403（路由守卫已拦在前面，这里兜底）：G2 照角色写 */
function TicketForbidden() {
  const member = useCurrentMember();
  return <Forbidden page={pages.tickets} member={member} />;
}

/** G3：找不到这张工单（第一阶段没有全局搜索，只有「返回工单列表」） */
function TicketNotFound({ number }: { number: string }) {
  return (
    <div className="flex flex-1 items-center justify-center">
      <Card className="px-6 py-2">
        <EmptyState
          icon={Search}
          title={MISSING.notFoundTitle}
          description={MISSING.notFound(number)}
          action={
            <Button asChild>
              <Link to={pages.tickets.path}>{MISSING.backToList}</Link>
            </Button>
          }
        />
      </Card>
    </div>
  );
}

function TicketDetailView({ detail }: { detail: TicketDetail }) {
  const member = useCurrentMember();
  const { mark, pending } = useMarkNoReply(detail.ticket.number);
  const ops = useTicketOps(detail.ticket.number);
  return (
    <DetailLayout
      head={
        <DetailHead
          detail={detail}
          canSupervise={can(member.roles, 'ticket.supervise')}
          actions={
            <TicketMoreMenu
              number={detail.ticket.number}
              status={detail.ticket.status}
              storeName={detail.ticket.store.name}
              ops={ops}
            />
          }
        />
      }
      left={
        <>
          <TicketTimeline
            detail={detail}
            canMark={can(member.roles, 'ticket.mark_no_reply')}
            marking={pending}
            onMark={(message) => void mark(message, detail.ticket.status)}
          />
          {can(member.roles, 'ticket.handle') && (
            <ReplyComposer number={detail.ticket.number} className="mt-3" />
          )}
        </>
      }
      right={<TicketSide detail={detail} />}
    />
  );
}

export function TicketDetailPage({ number }: { number: string }) {
  const detail = useQuery(ticketDetailQuery(number));
  if (detail.isPending) return <DetailSkeleton />;
  if (detail.isError) {
    if (detail.error instanceof OutOfScopeError) {
      return <TicketOutOfScope storeName={detail.error.storeName} />;
    }
    const status = detail.error instanceof ApiRequestError ? detail.error.status : null;
    // G2 要等管理员：就近的 Suspense 兜住（路由没有 pending 组件，不然整个外壳会挂起）
    if (status === 403) {
      return (
        <Suspense fallback={<DetailSkeleton />}>
          <TicketForbidden />
        </Suspense>
      );
    }
    // 编号格式不对（400）与没有这张工单都按找不到
    if (status === 404 || status === 400) return <TicketNotFound number={number} />;
    return (
      <div className="flex flex-1 items-center justify-center">
        <LoadError onRetry={() => void detail.refetch()} />
      </div>
    );
  }
  return <TicketDetailView detail={detail.data} />;
}
