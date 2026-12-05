import { ASSIGN_UNDO_SECONDS, type StoreOption, type UnassignedMail } from '@forcome/contracts';
import { queryOptions, type QueryClient } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import { UNASSIGNED } from './p04-copy';
import { api, ApiRequestError } from '@/lib/api';
import { isBackgroundFetch } from '@/lib/background-fetch';
import { deferredSubmits, type DeferredRequest, type SubmitOutcome } from '@/lib/deferred-submit';
import { dismissToast, showError, showUndo } from '@/lib/notify';
import { endSessionIfUnauthenticated } from '@/lib/session';
import { TICKETS_QUERY_KEY, UNASSIGNED_MAIL_QUERY_KEY } from '@/lib/tickets';

/*
 * P04 未归属店铺来信队列（I17，待办 15）：队列的查询，与「指定店铺」的撤销窗口——点「指定」后该行立即移出、弹 5 秒撤销浮层，
 * 窗口结束后才提交（D-24、AC-P1-15）；窗口内点「撤销」什么都不提交，行回到队列。
 * 撤销窗口走应用级的待提交队列（lib/deferred-submit.ts，规格 1.3 不留痕迹一类，合并期待办 04 改造第一期）：应用内切页照常到点提交；
 * 刷新、关标签、跳到站外时立即用 keepalive 发出，下次打开用同一个 request_id 补交；请求带点下时的成员 id，另一个标签页换了人登录时
 * 服务端拒绝（403 member_mismatch，第一期在前端先查 /api/me、换了人就当撤销的写法随之去掉）；退出登录前先提交完。
 * 提交失败分几种（协调者 2026-10-07 决定 Q8）：别人已先指定或已自动归位（409）——浮层写已归入哪个店铺、不带重试，这一行随刷新移出；
 * 断网、服务器出错——行回到队列，浮层写「来信仍在未归属店铺队列里」，「立即重试」带同一个 request_id；被拒（400 没有这个店铺、
 * 403 店铺不在范围内或登录的成员已更换）同样写仍在队列里，但不给重试；会话失效（401）按会话结束处理，浮层写明没有提交。
 */

/** 队列里这项操作的名字（同服务端的幂等键） */
const OPERATION = 'channel.assign_store';

interface AssignParams {
  readonly mailId: string;
  readonly store: { readonly id: string; readonly name: string };
}

/** 队列（只给有「指定店铺」能力的客服主管查） */
export const unassignedMailQuery = queryOptions({
  queryKey: UNASSIGNED_MAIL_QUERY_KEY,
  queryFn: ({ queryKey }) => api.unassignedMail({ background: isBackgroundFetch(queryKey) }),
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

/** 正在撤销窗口里或正在提交的来信：队列里不显示这些行（失败等重试的回到原处） */
export function usePendingAssignments(): ReadonlySet<string> {
  return useSyncExternalStore(deferredSubmits.subscribe, pendingSnapshot);
}

/** 失败浮层的 id（撤销浮层另用 undoToastId：提交开始时撤掉它，不与失败浮层混在一起） */
const toastId = (mailId: string) => `assign-store-${mailId}`;
const undoToastId = (mailId: string) => `assign-store-undo-${mailId}`;

/** 队列与工单列表都重新拉取（提交后来信移出队列，归并成的工单出现在列表里） */
async function refresh(queryClient: QueryClient): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: UNASSIGNED_MAIL_QUERY_KEY }),
    queryClient.invalidateQueries({ queryKey: TICKETS_QUERY_KEY }),
  ]);
}

/** 被拒、重试也不会成功的（400 没有这个店铺、403 店铺不在范围内或登录的成员已更换）：浮层写仍在队列里，不带重试 */
function showRefused(id: string, error: unknown): void {
  showError({ id, action: UNASSIGNED.failedAction, error, description: UNASSIGNED.stillQueued });
}

/** 别人已先指定或已自动归位（409）：失败浮层写已归入的店铺（后端的说明），不带重试 */
function showTaken(mailId: string, error: ApiRequestError): void {
  showError({
    // 另用一个 id：重试时才发现被抢先，重试的浮层随重试结束消失，这一条要留下
    id: `${toastId(mailId)}-taken`,
    action: UNASSIGNED.failedAction,
    error: new ApiRequestError(409, error.code, UNASSIGNED.taken),
    description: error.message,
  });
}

/**
 * 提交的结果（第一次到点、离开页面后补交的残留项、失败浮层的重试都走这里）：成功或 409 后刷新（行随之移出）；被拒的行回到队列；
 * 断网、出错时给可重试的失败浮层（重试再失败由那条浮层自己换成「仍失败」）
 */
function settled(
  queryClient: QueryClient,
  request: DeferredRequest<AssignParams>,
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
      if (outcome.error.status === 409) showTaken(mailId, outcome.error);
      else showRefused(retrying ? `${toastId(mailId)}-refused` : toastId(mailId), outcome.error);
      void refresh(queryClient);
      return;
    case 'unauthenticated':
      // 会话已结束：外壳换成登录入口、浮层撤掉，再写明这一项没有提交
      endSessionIfUnauthenticated(queryClient, outcome.error);
      showRefused(`${toastId(mailId)}-signed-out`, outcome.error);
      return;
    case 'failed':
      if (retrying) return;
      showError({
        id: toastId(mailId),
        action: UNASSIGNED.failedAction,
        error: outcome.error,
        description: UNASSIGNED.stillQueued,
        retry: async () => {
          const next = await outcome.retry();
          if (next.kind === 'failed') throw next.error;
        },
      });
  }
}

/**
 * 把「指定店铺」登记到应用的待提交队列（入口 main.tsx 调一次）：到点、离开页面、补交、重试都经这里发请求与提示结果
 */
export function registerAssignStoreSubmits(queryClient: QueryClient): void {
  deferredSubmits.register<AssignParams>({
    name: OPERATION,
    send: (request, keepalive) => {
      // 撤销浮层的倒计时与提交的计时器各走各的，可能还差一点没到 0：开始提交就撤掉它，不留一个已经撤销不了的「撤销」
      dismissToast(undoToastId(request.params.mailId));
      return api.assignStore(
        request.params.mailId,
        {
          storeId: request.params.store.id,
          requestId: request.requestId,
          memberId: request.memberId,
        },
        { keepalive },
      );
    },
    settled: (request, outcome, attempt) =>
      settled(queryClient, request, outcome, attempt === 'retry'),
  });
}

/**
 * 点「指定」：行立即移出，弹撤销浮层「已归入 <店铺> · 5 秒后归并成工单」；窗口结束后才提交，窗口内点「撤销」什么都不提交
 */
export function assignWithUndo(mail: UnassignedMail, store: StoreOption, memberId: string): void {
  const params: AssignParams = { mailId: mail.id, store: { id: store.id, name: store.name } };
  const scheduled = deferredSubmits.schedule(
    OPERATION,
    mail.id,
    params,
    memberId,
    ASSIGN_UNDO_SECONDS * 1000,
  );
  if (!scheduled) return;
  showUndo({
    id: undoToastId(mail.id),
    title: UNASSIGNED.undoTitle(store.name),
    description: UNASSIGNED.undoDescription,
    seconds: ASSIGN_UNDO_SECONDS,
    onUndo: () => {
      // 提交开始时撤销浮层已撤掉；这里只剩窗口内的撤销
      deferredSubmits.undo(OPERATION, mail.id);
      return Promise.resolve();
    },
  });
}
