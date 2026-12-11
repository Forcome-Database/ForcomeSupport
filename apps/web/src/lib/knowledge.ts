/** 知识库的查询（P16）；数据变化后整组失效（实时推送「知识库变了」时在后台重新拉取，lib/live-updates.ts） */
export const KNOWLEDGE_QUERY_KEY = ['knowledge'] as const;
