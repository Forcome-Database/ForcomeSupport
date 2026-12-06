import {
  normalizeDomain,
  whitelistDomainError,
  type ChannelContentSave,
  type LinkWhitelistEntry,
} from '@forcome/contracts';
import { asc, inArray, sql } from 'drizzle-orm';
import {
  FieldValidationError,
  recordAudit,
  scopeCovers,
  type Actor,
  type DbExecutor,
  type ScopedStore,
  type Tx,
} from '../core';
import { linkWhitelist } from './schema';

/*
 * 链接白名单（PRD 7.10 R-CC、E-22、K16；合并期待办 12）：
 * - linkWhitelistEntries：P19「渠道内容能力」页签的列表（按加入先后）；
 * - whitelistDomainsFor：对一个店铺生效的域名——适用店铺为空（全部店铺）或含这个店铺的。邮件工单插入链接、回复检查、模板保存都按它；
 *   亚马逊不支持链接，由调用方按渠道判（平台层就是渠道内容能力，不另存）；
 * - saveLinkWhitelist：底部统一保存（K6）按增删改、记审计「修改链接白名单」（前后值为整份白名单）；店铺名由调用方给（knowledge 在
 *   channel 下层，不读店铺表），适用店铺里的店铺是否存在也由调用方先核对；
 * - whitelistOverrideCounts：P18 店铺表「覆盖项」的「白名单 N」（限定到这个店铺的域名数）。
 */

/** 白名单（按加入先后） */
export async function linkWhitelistEntries(db: DbExecutor): Promise<LinkWhitelistEntry[]> {
  const rows = await db
    .select({ domain: linkWhitelist.domain, storeIds: linkWhitelist.storeIds })
    .from(linkWhitelist)
    .orderBy(asc(linkWhitelist.createdAt), asc(linkWhitelist.domain));
  return rows;
}

/** 对一个店铺生效的域名（见文件头） */
export async function whitelistDomainsFor(db: DbExecutor, storeId: string): Promise<string[]> {
  const entries = await linkWhitelistEntries(db);
  // 白名单只有店铺层的覆盖：平台不限定
  const store: ScopedStore = { id: storeId, platform: 'shopify' };
  return entries
    .filter((entry) => scopeCovers({ platform: null, storeIds: entry.storeIds }, store))
    .map((entry) => entry.domain);
}

/** 对几个店铺都生效的域名（模板适用几个店铺时，正文里的链接要对每个都生效）；店铺为空（全部店铺）时只有全部店铺的域名 */
export async function whitelistDomainsForAll(
  db: DbExecutor,
  storeIds: readonly string[],
): Promise<string[]> {
  const entries = await linkWhitelistEntries(db);
  return entries
    .filter(
      (entry) =>
        entry.storeIds.length === 0 ||
        (storeIds.length > 0 && storeIds.every((id) => entry.storeIds.includes(id))),
    )
    .map((entry) => entry.domain);
}

/** 审计里一个域名的写法：限定店铺的带店铺名 */
function auditDomain(entry: LinkWhitelistEntry, storeNames: ReadonlyMap<string, string>): string {
  if (entry.storeIds.length === 0) return entry.domain;
  return `${entry.domain}（${entry.storeIds.map((id) => storeNames.get(id) ?? id).join('、')}）`;
}

/**
 * 底部统一保存（见文件头）：先删后加；要加的域名只填域名、不重复（与保存后的白名单比），错误按 add.<序号> 一次列全。
 * 返回保存后的白名单
 */
export async function saveLinkWhitelist(
  tx: Tx,
  actor: Actor,
  changes: ChannelContentSave,
  storeNames: ReadonlyMap<string, string>,
): Promise<LinkWhitelistEntry[]> {
  // 同一时刻只有一个保存在改白名单（读到的「已有」与写入之间不被别人插进来）
  await tx.db.execute(sql`LOCK TABLE knowledge.link_whitelist IN SHARE ROW EXCLUSIVE MODE`);
  const before = await linkWhitelistEntries(tx.db);
  const removed = new Set(
    changes.remove.map((domain) => normalizeDomain(domain) ?? domain.trim().toLowerCase()),
  );
  const kept = before.filter((entry) => !removed.has(entry.domain)).map((entry) => entry.domain);
  const errors: Record<string, string> = {};
  const adding: LinkWhitelistEntry[] = [];
  changes.add.forEach((entry, index) => {
    const error = whitelistDomainError(entry.domain, [
      ...kept,
      ...adding.map((added) => added.domain),
    ]);
    if (error) {
      errors[`add.${index}`] = error;
      return;
    }
    adding.push({ domain: normalizeDomain(entry.domain)!, storeIds: [...new Set(entry.storeIds)] });
  });
  if (Object.keys(errors).length > 0) throw new FieldValidationError(errors);
  if (removed.size > 0) {
    await tx.db.delete(linkWhitelist).where(inArray(linkWhitelist.domain, [...removed]));
  }
  for (const [index, entry] of adding.entries()) {
    await tx.db.insert(linkWhitelist).values({
      domain: entry.domain,
      storeIds: entry.storeIds,
      // 同一次加的几个按提交的先后
      createdAt: new Date(tx.now.getTime() + index),
      createdByName: actor.kind === 'member' ? actor.name : null,
    });
  }
  const after = await linkWhitelistEntries(tx.db);
  const changed =
    before.length !== after.length || before.some((entry, i) => entry.domain !== after[i]?.domain);
  if (changed) {
    await recordAudit(tx, actor, {
      action: 'setting.link_whitelist',
      objectType: 'setting',
      objectId: 'link_whitelist',
      objectLabel: '处理规则 · 链接白名单',
      before: { domains: before.map((entry) => auditDomain(entry, storeNames)) },
      after: { domains: after.map((entry) => auditDomain(entry, storeNames)) },
    });
  }
  return after;
}

/** P18「覆盖项」的「白名单 N」：限定到各店铺的域名数（全部店铺的域名不算覆盖） */
export async function whitelistOverrideCounts(db: DbExecutor): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  for (const entry of await linkWhitelistEntries(db)) {
    for (const storeId of entry.storeIds) counts.set(storeId, (counts.get(storeId) ?? 0) + 1);
  }
  return counts;
}
