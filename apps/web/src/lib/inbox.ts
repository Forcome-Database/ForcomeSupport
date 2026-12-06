import type { InboxQueueQuery } from '@forcome/contracts';
import { queryOptions } from '@tanstack/react-query';
import { api, ApiRequestError } from './api';
import { isBackgroundFetch } from './background-fetch';
import { TICKETS_QUERY_KEY } from './tickets';

/*
 * 收件箱 P01–P03 的查询（待办 06）：挂在工单这一组下（TICKETS_QUERY_KEY），工单变了（实时推送）时在后台重新拉取，
 * 队列与分段计数随之更新。
 */

/** 4xx 是确定的结果（403 为 G2 / G7、404 为找不到，401 按会话结束处理），不重试 */
const retryUnless4xx = (count: number, error: Error) =>
  !(error instanceof ApiRequestError && error.status >= 400 && error.status < 500) && count < 3;

/** 左栏队列：分段、只看我的与顶栏店铺范围 */
export function inboxQueueQuery(query: InboxQueueQuery) {
  return queryOptions({
    queryKey: [...TICKETS_QUERY_KEY, 'inbox', 'queue', query],
    queryFn: ({ queryKey }) => api.inboxQueue(query, { background: isBackgroundFetch(queryKey) }),
    retry: retryUnless4xx,
  });
}

/** 中栏与右栏的工单（只读取：不加编辑锁、不记查看审计，自动选中时取它也没有副作用） */
export function inboxTicketQuery(number: string) {
  return queryOptions({
    queryKey: [...TICKETS_QUERY_KEY, 'inbox', 'ticket', number],
    queryFn: ({ queryKey }) => api.inboxTicket(number, { background: isBackgroundFetch(queryKey) }),
    retry: retryUnless4xx,
  });
}

/**
 * 回复框的状态（待办 10；P01–P03 与 P05 同一个组件）：挂在工单这一组下，编辑锁、发信状态变了（实时推送）时在后台重新拉取。
 * 只读取，没有副作用：自动选中时取它也不加锁
 */
export function replyComposerQuery(number: string) {
  return queryOptions({
    queryKey: [...TICKETS_QUERY_KEY, 'reply', number],
    queryFn: ({ queryKey }) =>
      api.replyComposer(number, { background: isBackgroundFetch(queryKey) }),
    retry: retryUnless4xx,
  });
}
