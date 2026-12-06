import { RESTORE_UNDO_SECONDS, type ArchivedMail } from '@forcome/contracts';
import { queryOptions, type QueryClient } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import { ARCHIVED } from './p04-copy';
import { api, ApiRequestError } from '@/lib/api';
import { isBackgroundFetch } from '@/lib/background-fetch';
import { deferredSubmits, type DeferredRequest, type SubmitOutcome } from '@/lib/deferred-submit';
import { dismissToast, showError, showUndo } from '@/lib/notify';
import { endSessionIfUnauthenticated } from '@/lib/session';
import { ARCHIVED_MAIL_QUERY_KEY, TICKETS_QUERY_KEY } from '@/lib/tickets';

/*
 * P04 快捷视图「已归档来信」（I33 ②，合并期待办 15）：列表的查询，与「恢复成工单」的撤销窗口——点了该行立即移出、弹 5 秒撤销浮层
 * 「已恢复成工单」，窗口结束后才提交；窗口内点「撤销」什么都不提交，行回到列表。写法同「指定店铺」（unassigned-mail.ts）：
 * 走应用级的待提交队列（lib/deferred-submit.ts，规格 1.3 不留痕迹一类，第 04 张），离开页面时 keepalive 立即发出、下次打开补交；
 * 请求带点下时的成员 id（另一个标签页换了人登录时 403 member_mismatch）。
 * 浮层标题不带工单号（协调者 2026-12-06 定）：恢复是把来信交回归并，归并是异步的，提交返回时还没有工单号；撤销浮层在开始提交时就撤掉，
 * 不在提交后再改写同一个浮层补号（待办 15 Comments）。
 * 提交失败：已不在列表里（别人已恢复、已归档超过 30 天，409）——浮层写明、不带重试，行随刷新移出；断网、服务器出错——行回到列表，
 * 浮层写「来信仍在『已归档来信』里」，「立即重试」带同一个 request_id；被拒（403）同样写仍在列表里，不给重试；会话失效（401）按会话结束处理。
 */

/** 队列里这项操作的名字（同服务端的幂等键） */
const OPERATION = 'channel.restore_archived';

interface RestoreParams {
  readonly mailId: string;
}

/** 已归档来信（有「查看与恢复已归档来信」权限的客服主管与坐席查） */
export const archivedMailQuery = queryOptions({
  queryKey: ARCHIVED_MAIL_QUERY_KEY,
  queryFn: ({ queryKey }) => api.archivedMail({ background: isBackgroundFetch(queryKey) }),
});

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

/** 正在撤销窗口里或正在提交的来信：列表里不显示这些行（失败等重试的回到原处） */
export function usePendingRestores(): ReadonlySet<string> {
  return useSyncExternalStore(deferredSubmits.subscribe, pendingSnapshot);
}

const toastId = (mailId: string) => `restore-archived-${mailId}`;
const undoToastId = (mailId: string) => `restore-archived-undo-${mailId}`;

/** 列表与工单列表都重新拉取（恢复后来信移出列表，归并成的工单出现在工单列表里） */
async function refresh(queryClient: QueryClient): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ARCHIVED_MAIL_QUERY_KEY }),
    queryClient.invalidateQueries({ queryKey: TICKETS_QUERY_KEY }),
  ]);
}

/** 被拒、重试也不会成功的（403）：浮层写仍在列表里，不带重试 */
function showRefused(id: string, error: unknown): void {
  showError({ id, action: ARCHIVED.failedAction, error, description: ARCHIVED.stillArchived });
}

/** 已不在列表里（409）：不带重试 */
function showGone(mailId: string, error: ApiRequestError): void {
  showError({
    id: `${toastId(mailId)}-gone`,
    action: ARCHIVED.failedAction,
    error: new ApiRequestError(409, error.code, ARCHIVED.gone),
    description: ARCHIVED.goneNext,
  });
}

function settled(
  queryClient: QueryClient,
  request: DeferredRequest<RestoreParams>,
  outcome: SubmitOutcome,
  retrying: boolean,
): void {
  const mailId = request.params.mailId;
  switch (outcome.kind) {
    case 'submitted':
      dismissToast(toastId(mailId));
      void refresh(queryClient);
      return;
    case 'refused':
      if (outcome.error.status === 409) showGone(mailId, outcome.error);
      else showRefused(retrying ? `${toastId(mailId)}-refused` : toastId(mailId), outcome.error);
      void refresh(queryClient);
      return;
    case 'unauthenticated':
      endSessionIfUnauthenticated(queryClient, outcome.error);
      showRefused(`${toastId(mailId)}-signed-out`, outcome.error);
      return;
    case 'failed':
      if (retrying) return;
      showError({
        id: toastId(mailId),
        action: ARCHIVED.failedAction,
        error: outcome.error,
        description: ARCHIVED.stillArchived,
        retry: async () => {
          const next = await outcome.retry();
          if (next.kind === 'failed') throw next.error;
        },
      });
  }
}

/** 把「恢复成工单」登记到应用的待提交队列（入口 main.tsx 调一次） */
export function registerRestoreArchivedSubmits(queryClient: QueryClient): void {
  deferredSubmits.register<RestoreParams>({
    name: OPERATION,
    send: (request, keepalive) => {
      dismissToast(undoToastId(request.params.mailId));
      return api.restoreArchived(
        request.params.mailId,
        { requestId: request.requestId, memberId: request.memberId },
        { keepalive },
      );
    },
    settled: (request, outcome, attempt) =>
      settled(queryClient, request, outcome, attempt === 'retry'),
  });
}

/** 点「恢复成工单」：行立即移出，弹撤销浮层「已恢复成工单」；窗口结束后才提交，窗口内点「撤销」什么都不提交 */
export function restoreWithUndo(mail: ArchivedMail, memberId: string): void {
  const scheduled = deferredSubmits.schedule(
    OPERATION,
    mail.id,
    { mailId: mail.id } satisfies RestoreParams,
    memberId,
    RESTORE_UNDO_SECONDS * 1000,
  );
  if (!scheduled) return;
  showUndo({
    id: undoToastId(mail.id),
    title: ARCHIVED.undoTitle,
    description: ARCHIVED.undoDescription,
    seconds: RESTORE_UNDO_SECONDS,
    onUndo: () => {
      deferredSubmits.undo(OPERATION, mail.id);
      return Promise.resolve();
    },
  });
}
