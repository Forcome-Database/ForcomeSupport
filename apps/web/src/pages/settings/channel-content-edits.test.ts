import { linkMessages, type LinkWhitelistEntry } from '@forcome/contracts';
import { describe, expect, it } from 'vitest';
import {
  addDomain,
  NO_WHITELIST_EDITS,
  removeDomain,
  shownWhitelist,
  whitelistChangeLines,
  whitelistEditCount,
  whitelistEditsLeft,
  whitelistErrorsOf,
  whitelistSaveOf,
  type WhitelistEdits,
} from './channel-content-edits';

/* K16 链接白名单的未保存修改（PRD 7.10 R-CC、E-22；合并期待办 12） */

const COM = '00000000-0000-4000-8000-000000000001';
const SAVED: LinkWhitelistEntry[] = [
  { domain: 'forcome.com', storeIds: [] },
  { domain: 'ups.com', storeIds: [] },
];

function added(result: ReturnType<typeof addDomain>): WhitelistEdits {
  if ('error' in result) throw new Error(result.error);
  return result.edits;
}

describe('添加域名', () => {
  it('只收域名：带协议、路径的报「请只填域名」（K16 补充小样）', () => {
    expect(addDomain(SAVED, NO_WHITELIST_EDITS, 'forcome.com/support', [])).toEqual({
      error: linkMessages.domainOnly,
    });
  });

  it('重复的报「已在白名单里」，含刚加还没保存的', () => {
    expect(addDomain(SAVED, NO_WHITELIST_EDITS, 'UPS.com', [])).toEqual({
      error: linkMessages.duplicate('ups.com'),
    });
    const edits = added(addDomain(SAVED, NO_WHITELIST_EDITS, 'youtube.com', []));
    expect(addDomain(SAVED, edits, 'youtube.com', [])).toEqual({
      error: linkMessages.duplicate('youtube.com'),
    });
  });

  it('加进待保存的修改：规范成小写域名，带适用店铺；页面上排在已保存的后面', () => {
    const edits = added(addDomain(SAVED, NO_WHITELIST_EDITS, ' Manuals.Example.com ', [COM]));
    expect(edits.add).toEqual([{ domain: 'manuals.example.com', storeIds: [COM] }]);
    expect(shownWhitelist(SAVED, edits).map((entry) => [entry.domain, entry.pending])).toEqual([
      ['forcome.com', false],
      ['ups.com', false],
      ['manuals.example.com', true],
    ]);
    expect(whitelistChangeLines(edits, new Map([[COM, 'forcome.com']]))).toEqual([
      '链接白名单 · 添加 manuals.example.com（forcome.com）',
    ]);
  });
});

describe('删除与保存', () => {
  it('删掉已保存的记为删除；删掉刚加的直接撤掉', () => {
    let edits = removeDomain(NO_WHITELIST_EDITS, 'ups.com');
    expect(edits.remove).toEqual(['ups.com']);
    expect(shownWhitelist(SAVED, edits).map((entry) => entry.domain)).toEqual(['forcome.com']);
    edits = added(addDomain(SAVED, edits, 'youtube.com', []));
    edits = removeDomain(edits, 'youtube.com');
    expect(edits.add).toEqual([]);
    expect(whitelistEditCount(edits)).toBe(1);
    expect(whitelistSaveOf(edits)).toEqual({ add: [], remove: ['ups.com'] });
    expect(whitelistChangeLines(edits, new Map())).toEqual(['链接白名单 · 删除 ups.com']);
  });

  it('删了又原样加回等于没改', () => {
    const edits = added(
      addDomain(SAVED, removeDomain(NO_WHITELIST_EDITS, 'ups.com'), 'ups.com', []),
    );
    expect(whitelistEditCount(edits)).toBe(0);
  });

  it('保存被拒的 add.<序号> 按域名列出', () => {
    const edits = added(addDomain(SAVED, NO_WHITELIST_EDITS, 'youtube.com', []));
    expect(whitelistErrorsOf(edits, { 'add.0': linkMessages.duplicate('youtube.com') })).toEqual(
      new Map([['youtube.com', linkMessages.duplicate('youtube.com')]]),
    );
  });
});

describe('保存之后', () => {
  it('保存途中没再改：修改清空', () => {
    const sent = added(addDomain(SAVED, NO_WHITELIST_EDITS, 'youtube.com', []));
    expect(whitelistEditsLeft(sent, sent)).toEqual(NO_WHITELIST_EDITS);
  });

  it('保存途中又加、又删的留着，已提交的去掉（与风险信号一起保存时，两次请求之间还能改）', () => {
    const sent = added(addDomain(SAVED, removeDomain(NO_WHITELIST_EDITS, 'ups.com'), 'a.com', []));
    const current = removeDomain(added(addDomain(SAVED, sent, 'b.com', [COM])), 'forcome.com');
    expect(whitelistEditsLeft(current, sent)).toEqual({
      add: [{ domain: 'b.com', storeIds: [COM] }],
      remove: ['forcome.com'],
    });
  });
});
