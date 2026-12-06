import { queryOptions } from '@tanstack/react-query';
import { api } from './api';

/** P25 模型与 P26 模型熔断卡的查询（合并期待办 07）：P25 保存后用接口返回的配置更新缓存，P26 的卡与 P25 共用一个前缀 */
export const MODELS_QUERY_KEY = ['models'] as const;

/** P25 的 11 个用途 */
export const modelSettingsQuery = queryOptions({
  queryKey: [...MODELS_QUERY_KEY, 'settings'],
  queryFn: api.modelSettings,
});

/** P26 模型熔断卡 */
export const modelBreakersQuery = queryOptions({
  queryKey: [...MODELS_QUERY_KEY, 'breakers'],
  queryFn: api.modelBreakers,
});
