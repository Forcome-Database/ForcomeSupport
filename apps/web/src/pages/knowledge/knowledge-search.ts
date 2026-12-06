import { z } from 'zod';

/** P16 的页签（原型 KnowledgeBase：四层知识 · 素材库 · 待审核 · 知识缺口）；默认的「四层知识」不写进地址栏 */
export const knowledgeTabs = ['assets', 'review', 'gaps'] as const;

/**
 * P16 知识库（`/knowledge`，页面由第 20 张实现）地址栏里的条件，第 59 张先定通知落点要用的几项：页签，与打开即选中的
 * 知识条目（entry，「知识条目 7 天后过期」）。写错的条件丢掉
 */
export const knowledgeSearchSchema = z.object({
  tab: z.enum(knowledgeTabs).optional().catch(undefined),
  entry: z.string().min(1).optional().catch(undefined),
});
export type KnowledgeSearch = z.infer<typeof knowledgeSearchSchema>;
