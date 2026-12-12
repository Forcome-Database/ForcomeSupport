import type { Intent } from '@forcome/contracts';
import { queryOptions } from '@tanstack/react-query';
import { api } from './api';

/** P19「处理说明」页签（K21，合并期待办 43）的查询；存草稿、发布、回滚、处置建议后整组失效 */
export const INSTRUCTIONS_QUERY_KEY = ['settings', 'rules', 'instructions'] as const;

export const instructionIntentsQuery = queryOptions({
  queryKey: [...INSTRUCTIONS_QUERY_KEY, 'intents'],
  queryFn: api.instructionIntents,
});

export const instructionDetailQuery = (intent: Intent, storeId: string | null) =>
  queryOptions({
    queryKey: [...INSTRUCTIONS_QUERY_KEY, 'detail', intent, storeId],
    queryFn: () => api.instructionDetail(intent, storeId),
  });

export const instructionVersionsQuery = (intent: Intent, storeId: string | null) =>
  queryOptions({
    queryKey: [...INSTRUCTIONS_QUERY_KEY, 'versions', intent, storeId],
    queryFn: () => api.instructionVersions(intent, storeId),
  });

/** 发布门的判定（发布按钮能不能点、发布确认弹窗）：草稿每存一次 version 变，跟着重新核对 */
export const instructionPublishCheckQuery = (
  intent: Intent,
  storeId: string | null,
  target: { readonly versionId?: string; readonly draftVersion?: number },
) =>
  queryOptions({
    queryKey: [...INSTRUCTIONS_QUERY_KEY, 'publish-check', intent, storeId, target],
    queryFn: () => api.instructionPublishCheck(intent, storeId, target.versionId),
  });

export const instructionSuggestionsQuery = (intent: Intent) =>
  queryOptions({
    queryKey: [...INSTRUCTIONS_QUERY_KEY, 'suggestions', intent],
    queryFn: () => api.instructionSuggestions(intent),
  });
