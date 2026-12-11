// knowledge：知识条目、素材（ADR 0005、0012、0014；合并期待办 12 的素材库读接口与链接白名单，待办 20 的条目、待审核、检索、知识缺口与
// 素材管理）。其他模块只能经本文件调用本模块，不能引用内部文件或读写本模块的表。
export {
  assetBytes,
  assetImage,
  assetImageUrl,
  assetOverrideCounts,
  assetPicker,
  assetsByIds,
  insertableImage,
  type AssetHints,
  type AssetRecord,
} from './assets';
export { CITATION_WINDOW_DAYS, recordCitations, ticketHasCitation } from './citations';
export { cosineSimilarity, embeddingText, embedTexts, type EntryEmbedding } from './embedding';
export { knowledgeEntryPublishedEvent } from './events';
export { knowledgeAssetsFixtureStep, knowledgeEntriesFixtureStep } from './fixtures';
export {
  beginClusterDraft,
  clusteringOf,
  clusterMaterial,
  failClusterDraft,
  finishClusterDraft,
  gapExcerpt,
  gapsToCluster,
  markWeekNotified,
  newClusters,
  openClusters,
  recordGap,
  saveClustering,
  withdrawGap,
  type ClusterAssignment,
  type ClusterMaterial,
  type GapInput,
  type NewCluster,
  type OpenCluster,
  type OpenGap,
} from './gaps';
export { submitByMember } from './entries';
export {
  formatKnowledgeImportReport,
  importKnowledge,
  KNOWLEDGE_IMPORT_COLUMNS,
  KnowledgeImportError,
  type KnowledgeImportReferences,
  type KnowledgeImportReport,
  type KnowledgeImportSheet,
} from './import';
export { embedEntriesJob, expiryRemindersJob, reviewDigestJob } from './job-definitions';
export { createKnowledgeJobHandlers } from './jobs';
export {
  closePendingReviews,
  hasPendingReviewOf,
  submitReview,
  type ReviewSubmission,
  type SubmittedReview,
} from './review-queue';
export { createKnowledgeRoutes, type KnowledgeRouteDeps } from './routes';
export type { ReviewAiDraft } from './review-ai';
export {
  KNOWLEDGE_CONTEXT_MAX_CHARS,
  KNOWLEDGE_RECALL,
  KNOWLEDGE_TOP_K,
  knowledgeManifest,
  searchKnowledge,
  type KnowledgeHit,
  type KnowledgeSearchInput,
  type KnowledgeSearchResult,
} from './search';
export {
  coveringEntry,
  embedDraft,
  KNOWLEDGE_MERGE_SIMILARITY,
  similarEntry,
  similarPending,
  type SimilarEntry,
} from './similar';
export {
  linkWhitelistEntries,
  saveLinkWhitelist,
  whitelistDomainsFor,
  whitelistDomainsForAll,
  whitelistOverrideCounts,
} from './whitelist';
