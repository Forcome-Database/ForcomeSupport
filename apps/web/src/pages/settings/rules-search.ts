import { z } from 'zod';

/**
 * P19 的页签（原型 SettingsRules：发送方式与阈值 · 风险信号 · 渠道内容能力 · 处理说明 · 动作分级）；
 * 默认的「发送方式与阈值」不写进地址栏
 */
export const rulesTabs = [
  'risk_signals',
  'channel_content',
  'instructions',
  'action_tiers',
] as const;

/**
 * P19 处理规则（`/settings/rules`，页签由第 16、43、47、51 张接上）地址栏里的条件，第 59 张先定通知落点要用的两项：
 * 页签，与打开即选中的意图（intent，意图键；意图类通知点进来带它）；第 43 张加「处理说明」页签所选的店铺（store）。写错的条件丢掉
 */
export const rulesSearchSchema = z.object({
  tab: z.enum(rulesTabs).optional().catch(undefined),
  intent: z.string().min(1).optional().catch(undefined),
  /** 「处理说明」页签所选的店铺（P18「覆盖项」的「处理说明 N」点进来带它，合并期待办 43）；不写为全部店铺 */
  store: z.uuid().optional().catch(undefined),
});
export type RulesSearch = z.infer<typeof rulesSearchSchema>;
