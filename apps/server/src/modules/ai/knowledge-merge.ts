import {
  intentLabels,
  intents,
  knowledgeLayerLabels,
  type KnowledgeDraft,
} from '@forcome/contracts';
import type { Logger } from '../core';
import type { CallModelOptions, ModelGateway } from '../integration';
import type { SimilarEntry } from '../knowledge';
import { promptFrom } from './model-jobs';
import { knowledgeMergePromptV1, knowledgeMergeSchemaV1 } from './prompts/knowledge';

/*
 * ✦ 起草的内容与已有条目相近（0.88，R-KB-02）时不新建，并进已有条目成为「建议修改」（合并期待办 20）：knowledge 用途的 merge 组
 * 把新内容并进已有条目的正文；模型没返回时退回「原文 + 追加」，照样交审核人看（K12「现有 vs 建议」对照、改动处高亮）。
 */

/** 提示词里的意图清单：键与中文名 */
export const INTENT_CHOICES = intents.map((key) => `${key} ${intentLabels[key]}`).join('、');

/** 模型没返回时追加在原文后面的那一段的开头 */
export const MERGE_FALLBACK_HEADING = '（以下为 ✦ 新起草的内容，请审核人并进上文）';

/** 并进已有条目后的内容：适用范围、负责人、有效期照已有条目，标题与正文是合并后的 */
export async function mergeIntoExisting(
  gateway: ModelGateway,
  logger: Logger,
  existing: SimilarEntry,
  draft: Pick<KnowledgeDraft, 'title' | 'body'>,
  call: Pick<
    CallModelOptions<unknown>,
    'attempt' | 'signal' | 'tier' | 'timeoutMs' | 'context' | 'stream'
  >,
): Promise<KnowledgeDraft> {
  const outcome = await gateway.callModel('knowledge', {
    ...call,
    prompt: (versions) =>
      promptFrom(
        [knowledgeMergePromptV1],
        [knowledgeMergeSchemaV1],
        'knowledge',
        versions,
        (tool) => ({
          tool,
          existing: JSON.stringify({
            layer: knowledgeLayerLabels[existing.content.layer],
            title: existing.content.title,
            body: existing.content.body,
          }),
          draft: JSON.stringify({ title: draft.title, body: draft.body }),
        }),
      ),
  });
  if (outcome.ok) {
    return { ...existing.content, title: outcome.output.title, body: outcome.output.body };
  }
  logger.warn(
    { entryId: existing.id, reason: outcome.reason },
    '合并成建议修改时模型没有返回，按原文加追加的写法交审核',
  );
  return {
    ...existing.content,
    body: `${existing.content.body.trimEnd()}\n\n${MERGE_FALLBACK_HEADING}\n${draft.body.trim()}`,
  };
}
