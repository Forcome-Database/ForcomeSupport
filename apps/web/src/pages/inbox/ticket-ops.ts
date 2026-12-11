import {
  TICKET_OPS_UNDO_SECONDS,
  type InboxTicket,
  type Intent,
  type OwnerChangeResult,
} from '@forcome/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { api } from '@/lib/api';
import { dismissToast, showUndo } from '@/lib/notify';
import { inboxTicketQuery, replyComposerQuery } from '@/lib/inbox';
import { TICKETS_QUERY_KEY } from '@/lib/tickets';
import { showFailure } from '@/pages/tickets/no-reply';
import { dayClockOf } from '@/pages/tickets/p05-words';
import { ANALYSIS } from './analysis-copy';
import { MORE, OWNER, OWNER_RESULT, RESOLVE_RESULT } from './ops-copy';
import { HEAD } from './p01-copy';
import { holding, type SelectionHold } from './selection-hold';

/*
 * 工单操作（合并期待办 14；PRD P01 操作表与「工单「更多」菜单」、I22、I23 ①）：认领、改派、转客服主管、标记解决、强制接手。
 * - 认领：负责人为自己，没有浮层（按钮消失即反馈，I22 ②）；
 * - 改派与转客服主管：点了即生效，浮层「已改派 T-…」「负责人：李婷 → 陈晨，已记入审计日志。」带 5 秒撤销（I22 ③；转客服主管同改派，协调者定）；
 * - 标记解决：浮层「已标记解决」「7 天无来信将于 09-16 17:20 自动关闭」带 5 秒撤销（I23 ①）；
 * - 失败同 P05 标记无需回复（no-reply.ts）：被拒的（400、403、404、409）不重试，「已刷新为最新内容。」并重新拉取；断网、服务器出错可重试；
 *   会话失效按会话结束处理。成功后先把服务端确认的结果（新负责人、已解决）写进中栏这张，浮层出现时标题区已是新的（I22 ③、I23 ①），
 *   再重新拉取工单这一组（队列、中栏、右栏、P04）。
 * - 改意图（I26 ③，合并期待办 18）：选了立即提交，没有浮层（AI 分析卡的意图与标题区立即换成新值即反馈）；失败同上。
 * - 改派、转客服主管与标记解决会让工单离开当前分段：提交前留住中栏这张（hold，见 selection-hold.ts），重新拉取之后才结束，
 *   中栏不跳到第一行（协调者定 B）；认领与强制接手不改分段，不留。
 */

type Pending = 'claim' | 'owner' | 'resolve' | 'take-over' | 'intent';

/**
 * 认领、改派、转客服主管、标记解决与强制接手：返回各操作与正在提交的那一项（按钮显示处理中、防重复点击）
 * @param hold 收件箱的选中留住（自己的操作不跳）
 */
export function useTicketOps(number: string, hold?: SelectionHold) {
  const queryClient = useQueryClient();
  const [pending, setPending] = useState<Pending | null>(null);
  // 防重复点击：同一帧里连点两次时 state 还没更新，另用 ref 记
  const submitting = useRef(false);
  const refetch = () => queryClient.invalidateQueries({ queryKey: TICKETS_QUERY_KEY });
  const refresh = () => {
    void refetch();
  };

  /** 把服务端已确认的结果先写进中栏这张的缓存（没打开这张时不动），随后整组重新拉取覆盖 */
  function applyToDetail(patch: (detail: InboxTicket) => InboxTicket) {
    queryClient.setQueryData(inboxTicketQuery(number).queryKey, (detail) =>
      detail ? patch(detail) : detail,
    );
  }

  async function once(kind: Pending, work: () => Promise<void>): Promise<void> {
    if (submitting.current) return;
    submitting.current = true;
    setPending(kind);
    try {
      await work();
    } finally {
      submitting.current = false;
      setPending(null);
    }
  }

  /** 失败浮层（同一件事一个 id）：被拒的刷新、不重试；其余可重试 */
  function fail(id: string, action: string, error: unknown, retry: () => Promise<unknown>) {
    showFailure(queryClient, refresh, { id, action, error, retry });
  }

  async function claimOnce() {
    await api.claimTicket(number);
    dismissToast(`claim-failed-${number}`);
    refresh();
  }

  async function undoOwnerOnce(changeId: string) {
    await api.undoOwnerChange(number, changeId);
    dismissToast(`owner-undo-failed-${number}`);
    refresh();
  }

  function ownerUndoToast(result: OwnerChangeResult) {
    showUndo({
      id: `owner-undo-${number}`,
      title: OWNER_RESULT.done(number),
      description: OWNER_RESULT.change(
        result.from?.name ?? HEAD.unassigned,
        result.to?.name ?? HEAD.unassigned,
      ),
      seconds: TICKET_OPS_UNDO_SECONDS,
      onUndo: async () => {
        try {
          await undoOwnerOnce(result.changeId);
        } catch (error) {
          fail(`owner-undo-failed-${number}`, OWNER_RESULT.undoFailedAction, error, () =>
            undoOwnerOnce(result.changeId),
          );
        }
      },
    });
  }

  function reassignOnce(ownerId: string, toSupervisor: boolean) {
    return holding(hold, number, async () => {
      const result = await api.reassignTicket(number, ownerId, toSupervisor);
      dismissToast(`owner-failed-${number}`);
      applyToDetail((detail) => ({ ...detail, head: { ...detail.head, owner: result.to } }));
      const refetched = refetch();
      ownerUndoToast(result);
      await refetched;
    });
  }

  async function undoResolveOnce() {
    await api.undoMarkResolved(number);
    dismissToast(`resolve-undo-failed-${number}`);
    refresh();
  }

  function resolveOnce() {
    return holding(hold, number, async () => {
      const result = await api.markResolved(number);
      dismissToast(`resolve-failed-${number}`);
      applyToDetail((detail) => ({
        ...detail,
        ticket: { ...detail.ticket, status: 'resolved', waiting: null },
      }));
      const refetched = refetch();
      resolveUndoToast(result.autoCloseAt);
      await refetched;
    });
  }

  function resolveUndoToast(autoCloseAt: string) {
    showUndo({
      id: `resolve-undo-${number}`,
      title: RESOLVE_RESULT.done,
      description: RESOLVE_RESULT.autoClose(dayClockOf(autoCloseAt)),
      seconds: TICKET_OPS_UNDO_SECONDS,
      onUndo: async () => {
        try {
          await undoResolveOnce();
        } catch (error) {
          fail(`resolve-undo-failed-${number}`, RESOLVE_RESULT.undoFailedAction, error, () =>
            undoResolveOnce(),
          );
        }
      },
    });
  }

  async function changeIntentOnce(messageId: string, intent: Intent) {
    const detail = await api.changeIntent(number, messageId, intent);
    dismissToast(`intent-failed-${number}`);
    queryClient.setQueryData(inboxTicketQuery(number).queryKey, detail);
    refresh();
  }

  async function takeOverOnce() {
    await api.takeOverEditLock(number);
    dismissToast(`take-over-failed-${number}`);
    void queryClient.invalidateQueries({ queryKey: replyComposerQuery(number).queryKey });
  }

  return {
    pending,
    claim: () =>
      once('claim', async () => {
        try {
          await claimOnce();
        } catch (error) {
          fail(`claim-failed-${number}`, OWNER.claimFailedAction, error, () => claimOnce());
        }
      }),
    /** 改派（客服主管）或转客服主管（toSupervisor） */
    reassign: (ownerId: string, toSupervisor: boolean) =>
      once('owner', async () => {
        try {
          await reassignOnce(ownerId, toSupervisor);
        } catch (error) {
          fail(
            `owner-failed-${number}`,
            toSupervisor ? MORE.toSupervisor : OWNER_RESULT.failedAction,
            error,
            () => reassignOnce(ownerId, toSupervisor),
          );
        }
      }),
    markResolved: () =>
      once('resolve', async () => {
        try {
          await resolveOnce();
        } catch (error) {
          fail(`resolve-failed-${number}`, RESOLVE_RESULT.failedAction, error, () => resolveOnce());
        }
      }),
    /** 改意图（I26 ③）：改最近一封客户来信的意图 */
    changeIntent: (messageId: string, intent: Intent) =>
      once('intent', async () => {
        try {
          await changeIntentOnce(messageId, intent);
        } catch (error) {
          fail(`intent-failed-${number}`, ANALYSIS.failedAction, error, () =>
            changeIntentOnce(messageId, intent),
          );
        }
      }),
    /** 强制接手（客服主管，他人编辑中时；I6 ②）：接手后回复框刷新为自己持锁 */
    takeOver: () =>
      once('take-over', async () => {
        try {
          await takeOverOnce();
        } catch (error) {
          fail(`take-over-failed-${number}`, MORE.takeOver, error, () => takeOverOnce());
        }
      }),
  };
}
