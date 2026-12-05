import { asc, getTableColumns, inArray, type SQL } from 'drizzle-orm';
import type { AnyPgColumn, PgTable } from 'drizzle-orm/pg-core';
import type { AppEnv } from './config';
import { txState, type LockOrderViolation, type Tx } from './runtime';

/*
 * 加锁顺序（规格 1.2 C-02，ADR 0008 第四批修订「事务与加锁顺序」；协调者 2026-12-05：做进加锁函数）：
 * 一个事务里要锁几个对象时，一律按「工单 → 售后单 → 审批单 → 草稿」的顺序 SELECT … FOR UPDATE，同类多行按 id 升序。
 * 对象行一律经 lockForUpdate 加锁，不再手写 FOR UPDATE：它按 id 升序锁、记下本事务已锁的种类与 id，违反顺序时开发与测试环境
 * 当场抛错，生产只记错误日志（运行时的 lockOrderViolation）。
 * 配置行（动作分级的格、发送配置）不在这条链上，用 lockConfigRow：降回、熔断与暂停 FOR UPDATE，一步确认的「确认」FOR SHARE，
 * 不登记顺序（流水线提交段与到点核对读配置不加锁，见规格 1.2）。
 */

/** 对象行的加锁顺序 */
export const LOCK_ORDER = ['ticket', 'aftersales', 'approval', 'draft'] as const;
export type LockedObject = (typeof LOCK_ORDER)[number];

const LOCK_NAMES: Record<LockedObject, string> = {
  ticket: '工单',
  aftersales: '售后单',
  approval: '审批单',
  draft: '草稿',
};

/** 加锁顺序不对（开发与测试环境抛出） */
export class LockOrderError extends Error {
  override readonly name = 'LockOrderError';
}

/** 运行环境对应的处理：生产只记日志，其余当场抛错 */
export function lockOrderViolationFor(appEnv: AppEnv): LockOrderViolation {
  return appEnv === 'production' ? 'log' : 'throw';
}

/** 核对并登记这次要锁的对象：已锁过的 id 不再算（重锁同一行不会等） */
function register(tx: Tx, kind: LockedObject, ids: readonly string[]): void {
  const state = txState(tx);
  const held = state.locked.get(kind) ?? new Set<string>();
  const fresh = ids.filter((id) => !held.has(id));
  if (fresh.length === 0) return;
  const problems: string[] = [];
  const later = LOCK_ORDER.slice(LOCK_ORDER.indexOf(kind) + 1).filter(
    (other) => (state.locked.get(other)?.size ?? 0) > 0,
  );
  if (later.length > 0) {
    problems.push(
      `已锁了${later.map((k) => LOCK_NAMES[k]).join('、')}，又锁${LOCK_NAMES[kind]}（顺序是工单 → 售后单 → 审批单 → 草稿）`,
    );
  }
  const highest = [...held].sort().at(-1);
  if (highest !== undefined && fresh[0]! < highest) {
    problems.push(`${LOCK_NAMES[kind]}没按 id 升序锁：已锁 ${highest}，又锁 ${fresh[0]}`);
  }
  for (const id of fresh) held.add(id);
  state.locked.set(kind, held);
  if (problems.length === 0) return;
  const message = `加锁顺序不对：${problems.join('；')}`;
  if (state.runtime.lockOrderViolation === 'throw') throw new LockOrderError(message);
  state.runtime.logger.error({ kind, ids: fresh }, message);
}

function idColumn(table: PgTable): AnyPgColumn {
  const column = (getTableColumns(table) as Record<string, AnyPgColumn>).id;
  if (!column) throw new Error('加锁的表要有 id 列');
  return column;
}

/**
 * 锁对象行（SELECT … WHERE id IN (…) ORDER BY id FOR UPDATE），返回锁住时读到的行（按 id 升序；不存在的 id 没有行）。
 * 同类多行按 id 升序锁；先核对并登记本事务的加锁顺序。对象行一律经它加锁
 */
export async function lockForUpdate<T extends PgTable>(
  tx: Tx,
  kind: LockedObject,
  table: T,
  ids: string | readonly string[],
): Promise<T['$inferSelect'][]> {
  const sorted = [...new Set(typeof ids === 'string' ? [ids] : ids)].sort();
  if (sorted.length === 0) return [];
  register(tx, kind, sorted);
  const id = idColumn(table);
  const source: PgTable = table;
  const rows: unknown = await tx.db
    .select()
    .from(source)
    .where(inArray(id, sorted))
    .orderBy(asc(id))
    .for('update');
  return rows as T['$inferSelect'][];
}

/**
 * 锁配置行（格、发送配置）：不在对象行的加锁链上、不登记顺序。降回、熔断与暂停用 update；一步确认的「确认」用 share（规格 5.2）
 */
export async function lockConfigRow<T extends PgTable>(
  tx: Tx,
  table: T,
  where: SQL,
  mode: 'update' | 'share',
): Promise<T['$inferSelect'][]> {
  const source: PgTable = table;
  const rows: unknown = await tx.db
    .select()
    .from(source)
    .where(where)
    .for(mode === 'update' ? 'update' : 'share');
  return rows as T['$inferSelect'][];
}
