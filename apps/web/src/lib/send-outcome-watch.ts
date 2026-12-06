import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { useEffect, useSyncExternalStore } from 'react';
import { SEND_FAILURE, SEND_OUTCOME_TOAST } from '@/pages/inbox/reply-copy';
import { sendOutcomeToast } from '@/pages/inbox/reply-words';
import { api } from './api';
import { dismissToast, showSendOutcome } from './notify';
import { pages, ticketDetailPath } from './pages';
import { TICKETS_QUERY_KEY } from './tickets';

/*
 * 离开页面后的发送结果浮层（I5「停留在本页时只在底栏行内提示，不弹右上浮层；离开页面时才弹浮层（不自动消失，带「立即重试」与
 * 「回到工单」）」，待办 11，协调者 2026-12-06 定）：只盯自己这次（这个页面会话里）提交、还没有结果的回复——「发送」「重新发送」
 * 「立即重试」成功后登记（watchOutbound）。有登记时低频轮询已有的发信状态接口（GET /api/inbox/outbounds?ids=，后台请求、
 * 不续期会话），没有推送通道。
 * - 已发出：撤掉浮层、不再盯；
 * - ① 失败等自动重试、③ 失败、④ 结果不明、⑤ 未发出 · 客户又来信：不在这张工单的页面（P05 /tickets/<号>，或收件箱选中了它）时弹
 *   浮层，同一种情形（① 按第几次尝试）只弹一次；③④⑤ 不会再变，弹过就不再盯。还停在这张工单上的不弹（底栏行内已经写了），离开时
 *   下一次检查就弹；
 * - 接口不再返回的（换了成员、不在店铺范围内）不再盯。
 */

/** 轮询间隔（低频：失败最早 1 分钟后才自动重试，浮层晚十几秒出来没关系） */
export const SEND_OUTCOME_POLL_MS = 15_000;

/** 最多盯几封（接口一次最多查 20 封）：超过时丢掉最早登记的 */
export const SEND_OUTCOME_WATCH_LIMIT = 20;

interface Watched {
  readonly memberId: string;
  readonly number: string;
  /** 已经弹过的情形（sendOutcomeToast 的 key） */
  shown: string | null;
}

const watched = new Map<string, Watched>();
const listeners = new Set<() => void>();
let version = 0;

function changed(): void {
  version += 1;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const toastId = (outboundId: string) => `send-outcome-${outboundId}`;

/** 登记自己提交的一封回复（发送、重新发送、立即重试成功后） */
export function watchOutbound(memberId: string, outboundId: string, number: string): void {
  watched.delete(outboundId);
  watched.set(outboundId, { memberId, number, shown: null });
  for (const id of watched.keys()) {
    if (watched.size <= SEND_OUTCOME_WATCH_LIMIT) break;
    watched.delete(id);
  }
  dismissToast(toastId(outboundId));
  changed();
}

/** 现在是不是正停在这张工单上（P05，或收件箱选中了它） */
function onTicketPage(location: { pathname: string; search: unknown }, number: string): boolean {
  if (location.pathname === `/tickets/${number}`) return true;
  const search = location.search as { ticket?: unknown } | undefined;
  return location.pathname === pages.inbox.path && search?.ticket === number;
}

/** 挂在登录后的外壳上 */
export function useSendOutcomeToasts(memberId: string): void {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useRouterState({ select: (state) => state.location });
  useSyncExternalStore(subscribe, () => version);
  const ids = [...watched.entries()]
    .filter(([, entry]) => entry.memberId === memberId)
    .map(([id]) => id);

  const query = useQuery({
    queryKey: ['send-outcomes', ids],
    queryFn: async () => ({ ids, ...(await api.myOutbounds(ids)) }),
    enabled: ids.length > 0,
    refetchInterval: SEND_OUTCOME_POLL_MS,
    retry: false,
  });

  useEffect(() => {
    const data = query.data;
    if (!data) return;
    let dropped = false;
    const drop = (id: string) => {
      watched.delete(id);
      dropped = true;
    };
    const returned = new Set(data.outbounds.map((outbound) => outbound.id));
    for (const id of data.ids) {
      if (!returned.has(id) && watched.has(id)) drop(id);
    }
    for (const outbound of data.outbounds) {
      const entry = watched.get(outbound.id);
      if (!entry) continue;
      if (outbound.status === 'sent') {
        dismissToast(toastId(outbound.id));
        drop(outbound.id);
        continue;
      }
      const toast = sendOutcomeToast(outbound);
      if (!toast || entry.shown === toast.key) continue;
      if (onTicketPage(location, outbound.ticketNumber)) continue;
      entry.shown = toast.key;
      const number = outbound.ticketNumber;
      showSendOutcome({
        id: toastId(outbound.id),
        tone: toast.tone,
        title: toast.title,
        description: toast.description,
        retry: toast.retry
          ? {
              label: SEND_OUTCOME_TOAST.retryNow,
              action: SEND_FAILURE.retryAction,
              run: async () => {
                await api.retrySend(number, outbound.id, {
                  requestId: crypto.randomUUID(),
                  memberId,
                });
                watchOutbound(memberId, outbound.id, number);
                void queryClient.invalidateQueries({ queryKey: TICKETS_QUERY_KEY });
              },
            }
          : undefined,
        back: {
          label: SEND_OUTCOME_TOAST.back,
          open: () => void navigate({ to: ticketDetailPath, params: { number } }),
        },
      });
      if (toast.terminal) drop(outbound.id);
    }
    if (dropped) changed();
  }, [query.data, location, memberId, navigate, queryClient]);
}
