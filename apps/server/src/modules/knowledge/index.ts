// knowledge：知识条目、素材（ADR 0005；第三期）。合并期待办 12 起：素材库（knowledge.asset）的读接口与链接白名单。
// 其他模块只能经本文件调用本模块，不能引用内部文件或读写本模块的表。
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
export { knowledgeAssetsFixtureStep } from './fixtures';
export { createKnowledgeRoutes } from './routes';
export {
  linkWhitelistEntries,
  saveLinkWhitelist,
  whitelistDomainsFor,
  whitelistDomainsForAll,
  whitelistOverrideCounts,
} from './whitelist';
