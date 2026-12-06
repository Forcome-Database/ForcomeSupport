import { z } from 'zod';

/**
 * P14 内部结算（`/aftersales/settlement`，页面由第 41 张实现）地址栏里的条件：batch 打开即选中这个结算批次
 * （「生产厂对结算批次有异议」的通知点进来带它，第 59 张）。写错的条件丢掉
 */
export const settlementSearchSchema = z.object({
  batch: z.string().min(1).optional().catch(undefined),
});
export type SettlementSearch = z.infer<typeof settlementSearchSchema>;
