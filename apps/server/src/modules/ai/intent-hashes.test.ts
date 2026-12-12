import { readFileSync } from 'node:fs';
import { intents } from '@forcome/contracts';
import { describe, expect, it } from 'vitest';
import {
  computeIntentHashes,
  intentHashesJson,
  intentHashOf,
  intentStructure,
  type IntentHashes,
} from './intent-hashes';

/*
 * 意图的哈希（规格 4.4、M-10；合并期待办 43 验收「结构化部分的哈希可重算」）：intent-hashes.json 随代码提交，与代码算出的一致；
 * 结构化部分或用到的提示词变了，变的只是那个（或那些）意图的哈希。不一致时跑 `pnpm ai:intent-hashes` 重算后提交
 */

const file = new URL('./intent-hashes.json', import.meta.url);

describe('intent-hashes.json', () => {
  it('仓库里的文件与代码算出的一致（改了结构化部分、提示词或初稿后要重算提交）', () => {
    expect(readFileSync(file, 'utf8').replace(/\r\n/g, '\n')).toBe(intentHashesJson());
  });

  it('可重算：同一份代码算两次一样；12 个意图各一个，提示词四个用途连同输出模式都在', () => {
    const a = computeIntentHashes();
    expect(computeIntentHashes()).toEqual(a);
    expect(Object.keys(a.intents)).toEqual([...intents]);
    expect(Object.keys(a.prompts)).toEqual([
      'check.draft@v1',
      'draft.rewrite@v1',
      'draft@v1',
      'schema:check.draft@v1',
      'schema:draft.rewrite@v1',
      'schema:draft@v1',
      'schema:triage@v1',
      'triage@v1',
    ]);
    const stored = JSON.parse(readFileSync(file, 'utf8')) as IntentHashes;
    expect(stored.intents.not_received.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('结构化部分改一项（如允许的动作少一个）只有这个意图的哈希变', () => {
    const { prompts } = computeIntentHashes();
    const structure = intentStructure('not_received');
    const before = intentHashOf(structure, prompts);
    const after = intentHashOf({ ...structure, actions: structure.actions.slice(1) }, prompts);
    expect(after.structured).not.toBe(before.structured);
    expect(after.hash).not.toBe(before.hash);
    expect(intentHashOf(intentStructure('order_status'), prompts)).toEqual(
      computeIntentHashes().intents.order_status,
    );
  });

  it('提示词或输出模式的内容哈希变了，意图的哈希跟着变（结构化部分的不变）', () => {
    const { prompts } = computeIntentHashes();
    const structure = intentStructure('order_change');
    const before = intentHashOf(structure, prompts);
    const after = intentHashOf(structure, { ...prompts, 'draft@v1': '0'.repeat(64) });
    expect(after.structured).toBe(before.structured);
    expect(after.hash).not.toBe(before.hash);
  });
});
