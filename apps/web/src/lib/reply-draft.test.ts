import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearReplyDraft,
  loadReplyDraft,
  purgeExpiredReplyDrafts,
  REPLY_DRAFT_TTL_MS,
  replyDraftKey,
  saveReplyDraft,
} from './reply-draft';

/*
 * G8 回复框草稿自动保存（合并期待办 10）：按成员与工单存在本机，离开后保留 7 天，下次打开这张工单时恢复；空白的不存。
 */

const LI_TING = 'a1b2c3d4-0000-4000-8000-000000000001';
const CHEN_CHEN = 'a1b2c3d4-0000-4000-8000-000000000002';
const NOW = Date.parse('2026-09-11T02:00:00Z');

/** 假 localStorage（单元测试没有浏览器环境） */
function fakeStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    key: (index: number) => [...map.keys()][index] ?? null,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
    clear: () => map.clear(),
  };
}

let localStorage: Storage;

describe('回复框草稿（G8）', () => {
  beforeEach(() => {
    localStorage = fakeStorage();
    vi.stubGlobal('window', { localStorage });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('按成员与工单分开保存，下次打开时恢复', () => {
    saveReplyDraft(LI_TING, 'T-20260911-0031', 'Hi Olivia,', NOW);
    expect(loadReplyDraft(LI_TING, 'T-20260911-0031', NOW + 1000)).toBe('Hi Olivia,');
    expect(loadReplyDraft(CHEN_CHEN, 'T-20260911-0031', NOW)).toBeNull();
    expect(loadReplyDraft(LI_TING, 'T-20260910-0192', NOW)).toBeNull();
  });

  it('保留 7 天：满 7 天按没有并删掉', () => {
    saveReplyDraft(LI_TING, 'T-20260911-0031', 'Hi Olivia,', NOW);
    expect(loadReplyDraft(LI_TING, 'T-20260911-0031', NOW + REPLY_DRAFT_TTL_MS - 1)).toBe(
      'Hi Olivia,',
    );
    expect(loadReplyDraft(LI_TING, 'T-20260911-0031', NOW + REPLY_DRAFT_TTL_MS)).toBeNull();
    expect(localStorage.getItem(replyDraftKey(LI_TING, 'T-20260911-0031'))).toBeNull();
  });

  it('写空了、发出后清掉', () => {
    saveReplyDraft(LI_TING, 'T-1', 'x', NOW);
    saveReplyDraft(LI_TING, 'T-1', '   ', NOW);
    expect(loadReplyDraft(LI_TING, 'T-1', NOW)).toBeNull();
    saveReplyDraft(LI_TING, 'T-2', 'y', NOW);
    clearReplyDraft(LI_TING, 'T-2');
    expect(loadReplyDraft(LI_TING, 'T-2', NOW)).toBeNull();
  });

  it('打开收件箱时清掉所有过期的草稿，不动别的键', () => {
    saveReplyDraft(LI_TING, 'T-old', 'old', NOW - REPLY_DRAFT_TTL_MS);
    saveReplyDraft(LI_TING, 'T-new', 'new', NOW);
    localStorage.setItem('other-key', 'keep');
    purgeExpiredReplyDrafts(NOW);
    expect(localStorage.getItem(replyDraftKey(LI_TING, 'T-old'))).toBeNull();
    expect(loadReplyDraft(LI_TING, 'T-new', NOW)).toBe('new');
    expect(localStorage.getItem('other-key')).toBe('keep');
  });
});
