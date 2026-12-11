import {
  intentSchema,
  knowledgeChannelSchema,
  knowledgeLayerSchema,
  knowledgeStateSchema,
  replyLanguageSchema,
  type Intent,
  type KnowledgeChannel,
  type KnowledgeLayer,
  type KnowledgeState,
  type KnowledgeTab,
  type ReplyLanguage,
} from '@forcome/contracts';
import { z } from 'zod';

/** P16 的页签（原型 KnowledgeBase：条目 · 素材库 · 待审核 · 知识缺口）；默认的「条目」不写进地址栏 */
export const knowledgeTabs = ['assets', 'review', 'gaps'] as const;

/**
 * P16 知识库（`/knowledge`，合并期待办 20）地址栏里的条件：页签；打开即选中的知识条目（entry，「知识条目 7 天后过期」的通知落点，
 * 第 59 张定）；条目表的分类、搜索、店铺、语言、渠道、意图（多选）、状态与页码；待审核里选中的一条（review）。
 * 店铺（store）在「素材库」页签按店铺筛素材（P18 店铺表「素材 N」跳过来）。写错的条件丢掉
 */
export const knowledgeSearchSchema = z.object({
  tab: z.enum(knowledgeTabs).optional().catch(undefined),
  entry: z.string().min(1).optional().catch(undefined),
  layer: knowledgeLayerSchema.optional().catch(undefined),
  q: z.string().trim().min(1).max(100).optional().catch(undefined),
  store: z.uuid().optional().catch(undefined),
  language: replyLanguageSchema.optional().catch(undefined),
  channel: knowledgeChannelSchema.optional().catch(undefined),
  intents: z.array(intentSchema).min(1).optional().catch(undefined),
  state: knowledgeStateSchema.optional().catch(undefined),
  page: z.coerce.number().int().min(2).optional().catch(undefined),
  review: z.uuid().optional().catch(undefined),
});
export type KnowledgeSearch = z.infer<typeof knowledgeSearchSchema>;

/** 地址栏的页签 → 页签（默认「条目」） */
export function tabOf(search: KnowledgeSearch): KnowledgeTab {
  return search.tab ?? 'entries';
}

/** 条目表的查询条件（交给 /api/knowledge/entries；多选用数组，api.ts 写成逗号相连） */
export interface KnowledgeEntriesFilter {
  readonly layer?: KnowledgeLayer;
  readonly q?: string;
  readonly stores?: readonly string[];
  readonly languages?: readonly ReplyLanguage[];
  readonly channels?: readonly KnowledgeChannel[];
  readonly intents?: readonly Intent[];
  readonly states?: readonly KnowledgeState[];
  readonly page?: number;
}

const one = <T>(value: T | undefined): readonly T[] | undefined =>
  value === undefined ? undefined : [value];

export function entriesFilterOf(search: KnowledgeSearch): KnowledgeEntriesFilter {
  return {
    layer: search.layer,
    q: search.q,
    stores: one(search.store),
    languages: one(search.language),
    channels: one(search.channel),
    intents: search.intents,
    states: one(search.state),
    page: search.page,
  };
}

/** 条目表的筛选（分类与「有效期」之外）有没有选：有的话空状态给「清除筛选」 */
export function hasEntryFilters(search: KnowledgeSearch): boolean {
  return (
    search.q !== undefined ||
    search.store !== undefined ||
    search.language !== undefined ||
    search.channel !== undefined ||
    search.intents !== undefined ||
    search.state !== undefined
  );
}

/** 换了筛选：回到第 1 页、取消选中（选中的那条可能已不在结果里），其余照旧 */
export function withFilter(
  search: KnowledgeSearch,
  next: Partial<KnowledgeSearch>,
): KnowledgeSearch {
  return { ...search, ...next, page: undefined, entry: undefined };
}

/** 清除条目表的筛选（保留分类与页签） */
export function withoutFilters(search: KnowledgeSearch): KnowledgeSearch {
  return {
    tab: search.tab,
    layer: search.layer,
  };
}
