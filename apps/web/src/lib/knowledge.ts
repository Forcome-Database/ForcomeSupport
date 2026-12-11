import { queryOptions } from '@tanstack/react-query';
import type { KnowledgeEntriesFilter } from '@/pages/knowledge/knowledge-search';
import { api } from './api';
import { isBackgroundFetch } from './background-fetch';

/** 知识库的查询（P16）；数据变化后整组失效（实时推送「知识库变了」时在后台重新拉取，lib/live-updates.ts） */
export const KNOWLEDGE_QUERY_KEY = ['knowledge'] as const;

/** 总览：分类与有效期的计数、即将过期、待审核与缺口的数、店铺与负责人 */
export const knowledgeOverviewQuery = queryOptions({
  queryKey: [...KNOWLEDGE_QUERY_KEY, 'overview'],
  queryFn: ({ queryKey }) => api.knowledgeOverview({ background: isBackgroundFetch(queryKey) }),
});

/** 条目表的一页 */
export const knowledgeEntriesQuery = (filter: KnowledgeEntriesFilter) =>
  queryOptions({
    queryKey: [...KNOWLEDGE_QUERY_KEY, 'entries', filter],
    queryFn: ({ queryKey }) =>
      api.knowledgeEntries(filter, { background: isBackgroundFetch(queryKey) }),
  });

/** 一条条目（预览与编辑） */
export const knowledgeEntryQuery = (id: string) =>
  queryOptions({
    queryKey: [...KNOWLEDGE_QUERY_KEY, 'entry', id],
    queryFn: ({ queryKey }) => api.knowledgeEntry(id, { background: isBackgroundFetch(queryKey) }),
  });

/** 分给我的待审核 */
export const knowledgeReviewsQuery = queryOptions({
  queryKey: [...KNOWLEDGE_QUERY_KEY, 'reviews'],
  queryFn: ({ queryKey }) => api.knowledgeReviews({ background: isBackgroundFetch(queryKey) }),
});

/** 知识缺口 */
export const knowledgeGapsQuery = queryOptions({
  queryKey: [...KNOWLEDGE_QUERY_KEY, 'gaps'],
  queryFn: ({ queryKey }) => api.knowledgeGaps({ background: isBackgroundFetch(queryKey) }),
});

/** 素材库 */
export const libraryAssetsQuery = queryOptions({
  queryKey: [...KNOWLEDGE_QUERY_KEY, 'assets'],
  queryFn: ({ queryKey }) => api.libraryAssets({ background: isBackgroundFetch(queryKey) }),
});
