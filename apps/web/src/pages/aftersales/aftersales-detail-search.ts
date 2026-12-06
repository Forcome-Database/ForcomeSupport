import { z } from 'zod';

/**
 * 售后单详情（`/aftersales/$number`，页面由第 29 张实现）地址栏里的条件：view=negotiation 打开即展开比例协商（P12，由第 40 张实现）。
 * 协商类通知（协商待升级与到期、生产厂的比例答复与还价）点进来带它，不用再点一次「查看协商」（第 59 张，协调者 2026-12-05 定）。
 * 写错的条件丢掉
 */
export const aftersalesDetailSearchSchema = z.object({
  view: z.literal('negotiation').optional().catch(undefined),
});
export type AftersalesDetailSearch = z.infer<typeof aftersalesDetailSearchSchema>;
