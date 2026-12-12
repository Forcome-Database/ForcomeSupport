import type { ChatModelUse } from '@forcome/contracts';
import { checkPromptV1, checkSchemaV1 } from './check';
import { checkDraftPromptV1, checkDraftSchemaV1 } from './check-draft';
import { draftPromptV1, draftRewritePromptV1, draftRewriteSchemaV1, draftSchemaV1 } from './draft';
import {
  knowledgeClusterPromptV1,
  knowledgeClusterSchemaV1,
  knowledgeDraftPromptV1,
  knowledgeDraftSchemaV1,
  knowledgeFaqPromptV1,
  knowledgeFaqSchemaV1,
  knowledgeInstructionsPromptV1,
  knowledgeInstructionsSchemaV1,
  knowledgeMergePromptV1,
  knowledgeMergeSchemaV1,
} from './knowledge';
import type { OutputSchema, Prompt } from './registry';
import { summarizePromptV1, summarizeSchemaV1 } from './summarize';
import { triagePromptV1, triageSchemaV1 } from './triage';
import { translatePromptV1, translateSchemaV1 } from './translate';
import {
  backTranslatePromptV1,
  backTranslateSchemaV1,
  translateReplyPromptV1,
  translateReplySchemaV1,
} from './translate-reply';

/*
 * 已登记的提示词与输出模式（规格 4.4，只增不改）：新版本加在这里，跑 `pnpm ai:register-prompts` 登记哈希。
 * P25 / K28 的版本下拉由 promptCatalog 给（经 integration 的端口 ModelPromptCatalog）。
 */

export const PROMPTS: readonly Prompt<string>[] = [
  translatePromptV1,
  translateReplyPromptV1,
  backTranslatePromptV1,
  summarizePromptV1,
  checkPromptV1,
  knowledgeDraftPromptV1,
  knowledgeClusterPromptV1,
  knowledgeFaqPromptV1,
  knowledgeMergePromptV1,
  knowledgeInstructionsPromptV1,
  triagePromptV1,
  draftPromptV1,
  draftRewritePromptV1,
  checkDraftPromptV1,
];
export const OUTPUT_SCHEMAS: readonly OutputSchema<unknown>[] = [
  translateSchemaV1,
  translateReplySchemaV1,
  backTranslateSchemaV1,
  summarizeSchemaV1,
  checkSchemaV1,
  knowledgeDraftSchemaV1,
  knowledgeClusterSchemaV1,
  knowledgeFaqSchemaV1,
  knowledgeMergeSchemaV1,
  knowledgeInstructionsSchemaV1,
  triageSchemaV1,
  draftSchemaV1,
  draftRewriteSchemaV1,
  checkDraftSchemaV1,
];

const byVersion = (a: { version: string }, b: { version: string }) =>
  Number(a.version.slice(1)) - Number(b.version.slice(1));

/** P25 / K28 的版本下拉：某个用途已登记的主提示词版本（带加入日期）与输出模式版本（带说明）；另一组（task）跟主提示词同号，不列 */
export const promptCatalog = {
  versions(use: ChatModelUse) {
    return {
      prompts: PROMPTS.filter((p) => p.use === use && !p.task)
        .sort(byVersion)
        .map((p) => ({ version: p.version, addedAt: p.addedAt })),
      schemas: OUTPUT_SCHEMAS.filter((s) => s.use === use && !s.task)
        .sort(byVersion)
        .map((s) => ({ version: s.version, label: s.label })),
    };
  },
};

/** 在用的版本（integration.model_use 里记的）对应的提示词；没登记的版本是配置错了，报错 */
export function promptOf<P extends string>(
  candidates: readonly Prompt<P>[],
  use: ChatModelUse,
  version: string | null,
): Prompt<P> {
  const prompt = candidates.find((p) => p.use === use && p.version === version);
  if (!prompt) throw new Error(`没有登记 ${use} 的提示词版本 ${version ?? '（空）'}`);
  return prompt;
}

/** 在用的输出模式版本对应的模式 */
export function outputSchemaOf<T>(
  candidates: readonly OutputSchema<T>[],
  use: ChatModelUse,
  version: string | null,
): OutputSchema<T> {
  const schema = candidates.find((s) => s.use === use && s.version === version);
  if (!schema) throw new Error(`没有登记 ${use} 的输出模式版本 ${version ?? '（空）'}`);
  return schema;
}
