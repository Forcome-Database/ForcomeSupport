import {
  can,
  markResolvedMessages,
  ownerChangeMessages,
  type OwnerCandidate,
  type TicketStatus,
} from '@forcome/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen, ChevronRight, CircleCheck, Ellipsis, Lock, User, Users } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { DisabledReason } from '@/components/disabled-reason';
import { BlockedItem } from '@/components/row-menu';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useCurrentMember } from '@/lib/current-member';
import { ownerCandidatesQuery, replyComposerQuery } from '@/lib/inbox';
import { FaqCandidateDrawer } from '@/pages/knowledge/faq-candidate-drawer';
import { FAQ_DRAWER } from '@/pages/knowledge/p16-copy';
import { MORE } from './ops-copy';
import type { useTicketOps } from './ticket-ops';

/*
 * 工单「更多」菜单（合并期待办 14；PRD P01「工单「更多」菜单」、I22 ①③；收件箱 P01–P03 共用，D-31 ④）：
 * 坐席与客服主管：转客服主管 · 标记解决；客服主管另加（分隔线后）改派 · 强制接手。转人工（第 22 张）、合并（第 54 张）、关闭工单与
 * 调整优先级（第 55 张）由各自的待办按原型位置插进来，这里不留占位（协调者 ②）。
 * - 转客服主管：店铺范围里只有一位（除自己与现负责人外）在职客服主管时点了直接改派给他；不止一位时展开子菜单只列客服主管（协调者 ③）；
 * - 改派：展开子菜单，每人一行「姓名（角色）」，右侧未结工单数，底部范围说明（I22 ③）；点了即改派，不弹确认；
 * - 不能用的项置灰，悬停写原因：标记解决（状态不对）、强制接手「没有其他人在编辑这张工单」、没有可选的人、工单已关闭。
 * 候选在打开菜单（或指针移到按钮上）时取。没有处理工单能力（ticket.handle）的成员不出菜单。
 * 已解决、已关闭的工单在最后（分隔线后）另有「标记为 FAQ 候选」（合并期待办 20，K29 ⑤），点了打开 FaqCandidateDrawer。
 * P05 工单详情页头最右的「⋯」也是这个菜单（PRD P05「「更多」菜单同 P01」）。
 * 转人工工单（P03）的回复框底栏另有「转客服主管」按钮（原型 TicketEscalated 底栏、PRD P03 操作表「转客服主管 · 改派给周敏 · 浮层提示」）：
 * 做法同菜单里的这一项——只有一位客服主管时点了直接转，不止一位时按钮下拉列客服主管，没有时置灰、悬停写原因（ToSupervisorButton）。
 */

/** 标记解决可用的状态（6.1；服务端以 markResolvedMessages.notAllowed 拒绝其余状态） */
const RESOLVABLE: ReadonlySet<TicketStatus> = new Set([
  'handoff',
  'awaiting_customer',
  'awaiting_internal',
  'awaiting_external',
]);

/** 已关闭、已合并的工单不改负责人 */
const TERMINAL: ReadonlySet<TicketStatus> = new Set(['closed', 'merged']);

/** 能标记为 FAQ 候选的状态（PRD P05：已解决、已关闭；服务端以 faqMessages.notResolved 拒绝其余状态） */
const FAQ_MARKABLE: ReadonlySet<TicketStatus> = new Set(['resolved', 'closed']);

type Ops = ReturnType<typeof useTicketOps>;

/** 子菜单里的候选人一行：「陈晨（坐席）」 · 右侧「3 张未结」 */
function CandidateItem({
  candidate,
  onSelect,
}: {
  candidate: OwnerCandidate;
  onSelect: () => void;
}) {
  return (
    <DropdownMenuItem onSelect={onSelect} data-testid="owner-candidate">
      <span className="min-w-0 truncate">{MORE.candidate(candidate.name, candidate.role)}</span>
      <span className="ml-auto pl-2 text-12 whitespace-nowrap text-subtle-foreground">
        {MORE.openTickets(candidate.openTickets)}
      </span>
    </DropdownMenuItem>
  );
}

/** 候选人列表（子菜单与底栏按钮的下拉共用）：每人一行，分隔线下灰字写范围；还在取、取失败时一行说明 */
function PeopleList({
  people,
  state,
  scope,
  onPick,
}: {
  people: readonly OwnerCandidate[];
  state: 'pending' | 'error' | 'success';
  scope: string | null;
  onPick: (candidate: OwnerCandidate) => void;
}) {
  return (
    <>
      {state === 'success' ? (
        people.map((candidate) => (
          <CandidateItem
            key={candidate.id}
            candidate={candidate}
            onSelect={() => onPick(candidate)}
          />
        ))
      ) : (
        <DropdownMenuItem disabled>
          {state === 'pending' ? MORE.loading : MORE.loadFailed}
        </DropdownMenuItem>
      )}
      {scope && (
        <>
          <DropdownMenuSeparator />
          <div className="px-2.5 pt-1 pb-1.25 text-11 leading-normal text-subtle-foreground">
            {scope}
          </div>
        </>
      )}
    </>
  );
}

/** 子菜单（I22 ③，宽 264） */
function PeopleSub({
  icon,
  label,
  people,
  state,
  scope,
  onPick,
  testId,
}: {
  icon: ReactNode;
  label: string;
  people: readonly OwnerCandidate[];
  state: 'pending' | 'error' | 'success';
  scope: string | null;
  onPick: (candidate: OwnerCandidate) => void;
  testId: string;
}) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger data-testid={testId}>
        {icon}
        {label}
        <ChevronRight aria-hidden className="ml-auto size-3.5 text-subtle-foreground" />
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="w-66" sideOffset={6}>
        <PeopleList people={people} state={state} scope={scope} onPick={onPick} />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

export function TicketMoreMenu({
  number,
  status,
  storeName,
  ops,
}: {
  number: string;
  status: TicketStatus;
  storeName: string;
  ops: Ops;
}) {
  const member = useCurrentMember();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [faqOpen, setFaqOpen] = useState(false);
  const handles = can(member.roles, 'ticket.handle');
  const supervises = can(member.roles, 'ticket.supervise');
  const candidates = useQuery({ ...ownerCandidatesQuery(number), enabled: open && handles });
  const composer = useQuery({ ...replyComposerQuery(number), enabled: handles });
  if (!handles) return null;

  const closed = TERMINAL.has(status);
  const people = candidates.data?.candidates ?? [];
  const supervisors = people.filter((c) => c.role === 'supervisor' && c.id !== member.id);
  const store = candidates.data?.store.name ?? storeName;
  const lock = composer.data?.editLock ?? null;
  const someoneEditing = lock !== null && lock.holder.id !== member.id;

  let toSupervisor: ReactNode;
  if (closed) {
    toSupervisor = (
      <BlockedItem icon={<User />} label={MORE.toSupervisor} reason={ownerChangeMessages.closed} />
    );
  } else if (candidates.status === 'success' && supervisors.length === 0) {
    toSupervisor = (
      <BlockedItem icon={<User />} label={MORE.toSupervisor} reason={MORE.noSupervisor(store)} />
    );
  } else if (candidates.status === 'success' && supervisors.length === 1) {
    const only = supervisors[0]!;
    toSupervisor = (
      <DropdownMenuItem
        onSelect={() => void ops.reassign(only.id, true)}
        data-testid="to-supervisor"
      >
        <User />
        {MORE.toSupervisor}
      </DropdownMenuItem>
    );
  } else {
    toSupervisor = (
      <PeopleSub
        icon={<User />}
        label={MORE.toSupervisor}
        people={supervisors}
        state={candidates.status}
        scope={candidates.status === 'success' ? MORE.supervisorScope(store) : null}
        onPick={(candidate) => void ops.reassign(candidate.id, true)}
        testId="to-supervisor"
      />
    );
  }

  let reassign: ReactNode = null;
  if (supervises) {
    if (closed) {
      reassign = (
        <BlockedItem icon={<Users />} label={MORE.reassign} reason={ownerChangeMessages.closed} />
      );
    } else if (candidates.status === 'success' && people.length === 0) {
      reassign = (
        <BlockedItem icon={<Users />} label={MORE.reassign} reason={MORE.noCandidate(store)} />
      );
    } else {
      reassign = (
        <PeopleSub
          icon={<Users />}
          label={MORE.reassign}
          people={people}
          state={candidates.status}
          scope={candidates.status === 'success' ? MORE.scope(store) : null}
          onPick={(candidate) => void ops.reassign(candidate.id, false)}
          testId="reassign"
        />
      );
    }
  }

  return (
    <>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="outline"
            size="sm"
            aria-label={MORE.trigger}
            className="w-7 px-0 data-[state=open]:border-primary-line data-[state=open]:bg-primary-soft data-[state=open]:text-primary-text"
            onPointerEnter={() => void queryClient.prefetchQuery(ownerCandidatesQuery(number))}
            data-testid="ticket-more"
          >
            <Ellipsis />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent className="w-52" data-testid="ticket-more-menu">
          {toSupervisor}
          {RESOLVABLE.has(status) ? (
            <DropdownMenuItem onSelect={() => void ops.markResolved()} data-testid="mark-resolved">
              <CircleCheck />
              {MORE.markResolved}
            </DropdownMenuItem>
          ) : (
            <BlockedItem
              icon={<CircleCheck />}
              label={MORE.markResolved}
              reason={markResolvedMessages.notAllowed(status)}
            />
          )}
          {supervises && (
            <>
              <DropdownMenuSeparator />
              {reassign}
              {someoneEditing ? (
                <DropdownMenuItem onSelect={() => void ops.takeOver()} data-testid="take-over">
                  <Lock />
                  {MORE.takeOver}
                </DropdownMenuItem>
              ) : (
                <BlockedItem icon={<Lock />} label={MORE.takeOver} reason={MORE.takeOverNone} />
              )}
            </>
          )}
          {FAQ_MARKABLE.has(status) && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => setFaqOpen(true)} data-testid="mark-faq">
                <BookOpen />
                {FAQ_DRAWER.menu}
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <FaqCandidateDrawer number={number} open={faqOpen} onClose={() => setFaqOpen(false)} />
    </>
  );
}

/**
 * 转人工工单（P03）回复框底栏的「转客服主管」（见文件头）：候选随按钮出现时取；只有一位客服主管时点了直接转，
 * 不止一位时下拉列客服主管与范围说明，没有时置灰、悬停写原因
 */
export function ToSupervisorButton({
  number,
  storeName,
  ops,
}: {
  number: string;
  storeName: string;
  ops: Ops;
}) {
  const member = useCurrentMember();
  const candidates = useQuery(ownerCandidatesQuery(number));
  const supervisors = (candidates.data?.candidates ?? []).filter(
    (c) => c.role === 'supervisor' && c.id !== member.id,
  );
  const store = candidates.data?.store.name ?? storeName;
  const busy = ops.pending === 'owner';
  const button = (props: { disabled?: boolean; onClick?: () => void }) => (
    <Button
      variant="outline"
      loading={busy}
      disabled={props.disabled}
      onClick={props.onClick}
      data-testid="composer-to-supervisor"
    >
      {!busy && <User />}
      {MORE.toSupervisor}
    </Button>
  );

  if (candidates.status === 'success' && supervisors.length === 0) {
    return (
      <DisabledReason reason={MORE.noSupervisor(store)}>
        {button({ disabled: true })}
      </DisabledReason>
    );
  }
  if (candidates.status === 'success' && supervisors.length === 1) {
    const only = supervisors[0]!;
    return button({ onClick: () => void ops.reassign(only.id, true) });
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{button({})}</DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-66">
        <PeopleList
          people={supervisors}
          state={candidates.status}
          scope={candidates.status === 'success' ? MORE.supervisorScope(store) : null}
          onPick={(candidate) => void ops.reassign(candidate.id, true)}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
