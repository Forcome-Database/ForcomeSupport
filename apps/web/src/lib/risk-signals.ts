import { queryOptions } from '@tanstack/react-query';
import { api } from './api';

/** P19「风险信号」页签（K15，合并期待办 16）的查询 */
export const riskSignalSettingsQuery = queryOptions({
  queryKey: ['settings', 'rules', 'risk-signals'],
  queryFn: api.riskSignalSettings,
});
