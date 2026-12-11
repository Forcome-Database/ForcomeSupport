import type { QueryClient } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import { api } from '@/lib/api';
import { deferredSubmits, type DeferredRequest, type SubmitOutcome } from '@/lib/deferred-submit';
import { KNOWLEDGE_QUERY_KEY } from '@/lib/knowledge';
import { dismissToast, showError, showUndo } from '@/lib/notify';
import { endSessionIfUnauthenticated } from '@/lib/session';
import { GAPS } from './p16-copy';

/*
 * K13 缺口簇的「无需处理」（K29 ④「已标记无需处理 · … 4s 撤销」，PRD P16「无需处理（5 秒撤销）」）：不留痕迹的撤销窗口——点了这一簇
 * 立即移出列表、弹 5 秒撤销浮层，窗口结束后才提交；窗口内点「撤销」什么都不提交。走应用级的待提交队列（lib/deferred-submit.ts，
 * 规格 1.3），写法同 P04「恢复成工单」（pages/tickets/archived-mail.ts）。提交失败按 G5：断网、服务器出错可重试，簇回到列表。
 */

const OPERATION = 'knowledge.dismiss_gap_cluster';
export const DISMISS_UNDO_SECONDS = 5;

interface DismissParams {
  readonly clusterId: string;
  readonly name: string;
}

let snapshot: ReadonlySet<string> = new Set();
let snapshotVersion = -1;

function pendingSnapshot(): ReadonlySet<string> {
  const version = deferredSubmits.version();
  if (version !== snapshotVersion) {
    snapshot = deferredSubmits.pendingKeys(OPERATION);
    snapshotVersion = version;
  }
  return snapshot;
}

/** 正在撤销窗口里或正在提交的簇：列表里不显示 */
export function usePendingDismissals(): ReadonlySet<string> {
  return useSyncExternalStore(deferredSubmits.subscribe, pendingSnapshot);
}

const toastId = (clusterId: string) => `gap-dismiss-${clusterId}`;
const undoToastId = (clusterId: string) => `gap-dismiss-undo-${clusterId}`;

function settled(
  queryClient: QueryClient,
  request: DeferredRequest<DismissParams>,
  outcome: SubmitOutcome,
  retrying: boolean,
): void {
  const { clusterId } = request.params;
  const refresh = () => void queryClient.invalidateQueries({ queryKey: KNOWLEDGE_QUERY_KEY });
  switch (outcome.kind) {
    case 'submitted':
      dismissToast(toastId(clusterId));
      refresh();
      return;
    case 'refused':
      showError({
        id: toastId(clusterId),
        action: GAPS.dismissFailed,
        error: outcome.error,
        description: GAPS.dismissFailedDescription,
      });
      refresh();
      return;
    case 'unauthenticated':
      endSessionIfUnauthenticated(queryClient, outcome.error);
      return;
    case 'failed':
      if (retrying) return;
      showError({
        id: toastId(clusterId),
        action: GAPS.dismissFailed,
        error: outcome.error,
        description: GAPS.dismissFailedDescription,
        retry: async () => {
          const next = await outcome.retry();
          if (next.kind === 'failed') throw next.error;
        },
      });
  }
}

/** 把「无需处理」登记到应用的待提交队列（入口 main.tsx 调一次） */
export function registerGapDismissSubmits(queryClient: QueryClient): void {
  deferredSubmits.register<DismissParams>({
    name: OPERATION,
    send: (request, keepalive) => {
      dismissToast(undoToastId(request.params.clusterId));
      return api.dismissGapCluster(
        request.params.clusterId,
        { requestId: request.requestId, memberId: request.memberId },
        { keepalive },
      );
    },
    settled: (request, outcome, attempt) =>
      settled(queryClient, request, outcome, attempt === 'retry'),
  });
}

/** 点「无需处理」：这一簇立即移出，弹撤销浮层；窗口结束后才提交 */
export function dismissWithUndo(cluster: { id: string; name: string }, memberId: string): void {
  const scheduled = deferredSubmits.schedule(
    OPERATION,
    cluster.id,
    { clusterId: cluster.id, name: cluster.name } satisfies DismissParams,
    memberId,
    DISMISS_UNDO_SECONDS * 1000,
  );
  if (!scheduled) return;
  showUndo({
    id: undoToastId(cluster.id),
    title: GAPS.dismissed(cluster.name),
    description: GAPS.dismissedDescription,
    seconds: DISMISS_UNDO_SECONDS,
    onUndo: () => {
      deferredSubmits.undo(OPERATION, cluster.id);
      return Promise.resolve();
    },
  });
}
