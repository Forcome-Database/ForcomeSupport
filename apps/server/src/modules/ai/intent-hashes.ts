import { createHash } from 'node:crypto';
import { draftActionLabels, intents, type Intent } from '@forcome/contracts';
import { ACTION_META, INTENT_FLOWS, ORDER_BOUND_ACTIONS, PRECONDITION_TEXT } from './intent-flow';
import { INTENT_GUIDES, INTENT_PRECEDENCE } from './intent-guide';
import { INTENT_LAYER_FORMAT, initialInstructions } from './instructions';
import { checkDraftPromptV1, checkDraftSchemaV1 } from './prompts/check-draft';
import {
  draftPromptV1,
  draftRewritePromptV1,
  draftRewriteSchemaV1,
  draftSchemaV1,
} from './prompts/draft';
import { stableJson } from './prompts/registry';
import { triagePromptV1, triageSchemaV1 } from './prompts/triage';

/*
 * 意图的哈希（规格 4.4「发版后按哈希判断」、M-10；合并期待办 43）：每个意图一个 = 该意图的结构化部分 + 分诊与起草用到的提示词与
 * 输出模式的内容哈希。结构化部分在代码里、随发版改：定义、需要的信息、允许的动作（组、谁做、会不会产生现金支出、前置条件的写法、
 * 是否依赖订单）、能不能放开自动发送、意图之间的先后、意图层的拼法版本，以及还没发布过时用的初稿（INTENT_GUIDES、方案）。
 * 处理说明的发布版本在库里、不进哈希（它的发布另走发布门）。
 * 构建产物 intent-hashes.json 随代码提交（`pnpm ai:intent-hashes` 重算），intent-hashes.test.ts 核对文件与代码一致；
 * worker 启动时与库里 ai.release_hash 比对、变了的意图暂停，在第 45 张。
 */

/** 分诊与起草（含检查、改写）在用的提示词与输出模式：流水线调用的版本（triage-step.ts、draft-compute.ts） */
export const PIPELINE_PROMPTS = [
  triagePromptV1,
  draftPromptV1,
  draftRewritePromptV1,
  checkDraftPromptV1,
];
export const PIPELINE_SCHEMAS = [
  triageSchemaV1,
  draftSchemaV1,
  draftRewriteSchemaV1,
  checkDraftSchemaV1,
];

/** 一个意图的结构化部分（进哈希的全部内容） */
export function intentStructure(intent: Intent) {
  const flow = INTENT_FLOWS[intent];
  return {
    intent,
    definition: INTENT_GUIDES[intent].definition,
    needs: flow.needs,
    actions: flow.actions.map((action) => ({
      action,
      label: draftActionLabels[action],
      ...ACTION_META[action],
      precondition: PRECONDITION_TEXT[action],
      orderBound: ORDER_BOUND_ACTIONS.includes(action),
    })),
    autoSendLocked: flow.autoSendLocked,
    precedence: INTENT_PRECEDENCE,
    layerFormat: INTENT_LAYER_FORMAT,
    initial: initialInstructions(intent),
  };
}

export interface IntentHash {
  /** 结构化部分的哈希 */
  readonly structured: string;
  /** 结构化部分 + 提示词与输出模式的哈希：变了的意图发版后暂停（第 45 张） */
  readonly hash: string;
}

export interface IntentHashes {
  /** 用到的提示词与输出模式：键（提示词写 use@版本，输出模式加 schema: 前缀）→ 内容哈希 */
  readonly prompts: Readonly<Record<string, string>>;
  readonly intents: Readonly<Record<Intent, IntentHash>>;
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** 由结构化部分与提示词哈希算一个意图的哈希（纯函数；测试改一项看它变） */
export function intentHashOf(
  structure: unknown,
  prompts: Readonly<Record<string, string>>,
): IntentHash {
  const structured = sha256(stableJson(structure));
  return { structured, hash: sha256(stableJson({ structured, prompts })) };
}

/** 按代码算全部意图的哈希（intent-hashes.json 的内容） */
export function computeIntentHashes(): IntentHashes {
  const prompts: Record<string, string> = Object.fromEntries(
    [
      ...PIPELINE_PROMPTS.map((p) => [p.key, p.hash] as const),
      ...PIPELINE_SCHEMAS.map((s) => [`schema:${s.key}`, s.hash] as const),
    ].sort(([a], [b]) => a.localeCompare(b)),
  );
  return {
    prompts,
    intents: Object.fromEntries(
      intents.map((intent) => [intent, intentHashOf(intentStructure(intent), prompts)]),
    ) as Record<Intent, IntentHash>,
  };
}

/** intent-hashes.json 的写法（两格缩进、末尾换行） */
export function intentHashesJson(hashes: IntentHashes = computeIntentHashes()): string {
  return `${JSON.stringify(hashes, null, 2)}\n`;
}
