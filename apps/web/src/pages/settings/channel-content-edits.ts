import {
  normalizeDomain,
  scopeStoresLabel,
  whitelistDomainError,
  type ChannelContentSave,
  type LinkWhitelistEntry,
} from '@forcome/contracts';
import { CHANGE_LINE } from './p19-copy';

/*
 * K16 链接白名单的未保存修改（合并期待办 12）：「添加域名」与删除先留在页面上，吸底保存栏统一保存（K6，协调者 2026-12-06 定）。
 * 页面上显示的是「已保存的 − 删掉的 + 新加的」；添加时就地校验只填域名、不重复（与服务端同一个 whitelistDomainError）；
 * 保存提交增删（PUT /api/settings/channel-content），服务端按 add.<序号> 报别人刚加过的同一域名。
 */

export interface WhitelistEdits {
  readonly add: readonly LinkWhitelistEntry[];
  readonly remove: readonly string[];
}

export const NO_WHITELIST_EDITS: WhitelistEdits = { add: [], remove: [] };

/** 页面上显示的一个域名：pending 为还没保存的新加项 */
export interface ShownDomain extends LinkWhitelistEntry {
  readonly pending: boolean;
}

export function shownWhitelist(
  saved: readonly LinkWhitelistEntry[],
  edits: WhitelistEdits,
): ShownDomain[] {
  return [
    ...saved
      .filter((entry) => !edits.remove.includes(entry.domain))
      .map((entry) => ({ ...entry, pending: false })),
    ...edits.add.map((entry) => ({ ...entry, pending: true })),
  ];
}

/** 「添加」：校验通过返回新的修改，否则返回行内报错 */
export function addDomain(
  saved: readonly LinkWhitelistEntry[],
  edits: WhitelistEdits,
  input: string,
  storeIds: readonly string[],
): { readonly edits: WhitelistEdits } | { readonly error: string } {
  const existing = shownWhitelist(saved, edits).map((entry) => entry.domain);
  const error = whitelistDomainError(input, existing);
  if (error) return { error };
  const domain = normalizeDomain(input)!;
  // 删掉又加回同一个域名、适用店铺没变：等于没改
  const original = saved.find((entry) => entry.domain === domain);
  if (original && sameStores(original.storeIds, storeIds)) {
    return { edits: { ...edits, remove: edits.remove.filter((d) => d !== domain) } };
  }
  return { edits: { ...edits, add: [...edits.add, { domain, storeIds: [...storeIds] }] } };
}

function sameStores(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id) => b.includes(id));
}

/** 删除一个域名：新加还没保存的直接撤掉，已保存的记为删除 */
export function removeDomain(edits: WhitelistEdits, domain: string): WhitelistEdits {
  if (edits.add.some((entry) => entry.domain === domain)) {
    return { ...edits, add: edits.add.filter((entry) => entry.domain !== domain) };
  }
  return edits.remove.includes(domain) ? edits : { ...edits, remove: [...edits.remove, domain] };
}

/** 未保存的修改有几项 */
export function whitelistEditCount(edits: WhitelistEdits): number {
  return edits.add.length + edits.remove.length;
}

/** 保存栏摘要（每项一句；适用店铺限定时带店铺名） */
export function whitelistChangeLines(
  edits: WhitelistEdits,
  storeNames: ReadonlyMap<string, string>,
): string[] {
  return [
    ...edits.add.map((entry) =>
      CHANGE_LINE.add(
        entry.domain,
        entry.storeIds.length > 0 ? scopeStoresLabel(entry.storeIds, storeNames) : null,
      ),
    ),
    ...edits.remove.map((domain) => CHANGE_LINE.remove(domain)),
  ];
}

/** 保存成功后页面上还剩的修改：去掉已提交的增删，保存途中又改的留着 */
export function whitelistEditsLeft(current: WhitelistEdits, sent: WhitelistEdits): WhitelistEdits {
  if (current === sent) return NO_WHITELIST_EDITS;
  return {
    add: current.add.filter((entry) => !sent.add.includes(entry)),
    remove: current.remove.filter((domain) => !sent.remove.includes(domain)),
  };
}

export function whitelistSaveOf(edits: WhitelistEdits): ChannelContentSave {
  return { add: [...edits.add], remove: [...edits.remove] };
}

/** 保存被拒（400 fields 的 add.<序号>）：按域名列出报错 */
export function whitelistErrorsOf(
  edits: WhitelistEdits,
  fields: Readonly<Record<string, string>>,
): Map<string, string> {
  const errors = new Map<string, string>();
  for (const [key, message] of Object.entries(fields)) {
    const match = /^add\.(\d+)$/.exec(key);
    const entry = match ? edits.add[Number(match[1])] : undefined;
    if (entry) errors.set(entry.domain, message);
  }
  return errors;
}
