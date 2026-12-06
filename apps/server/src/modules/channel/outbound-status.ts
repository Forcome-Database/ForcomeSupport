import type { OutboundStatus } from '@forcome/contracts';
import { and, desc, eq, gte } from 'drizzle-orm';
import type { DbExecutor } from '../core';
import { outbound } from './schema';

/*
 * 发信记录的状态（合并期待办 10：回复框底栏的状态行与发送后的浮层）：排队且没有下次尝试时刻的是 E-02 待发队列（邮箱连接异常，
 * 恢复后按提交顺序自动发出）；发出后被退信的另标出。状态的写法照 09（K7、G4）。
 */

export interface OutboundState {
  readonly id: string;
  readonly status: OutboundStatus;
  readonly mailbox: string;
  /** 提交时刻（发信记录建立的时刻） */
  readonly submittedAt: Date;
  /** 在待发队列 */
  readonly outbox: boolean;
  /** 发出后被退信 */
  readonly bounced: boolean;
}

const columns = {
  id: outbound.id,
  status: outbound.status,
  mailbox: outbound.mailbox,
  createdAt: outbound.createdAt,
  nextAttemptAt: outbound.nextAttemptAt,
  bouncedAt: outbound.bouncedAt,
};

function stateOf(row: {
  id: string;
  status: OutboundStatus;
  mailbox: string;
  createdAt: Date;
  nextAttemptAt: Date | null;
  bouncedAt: Date | null;
}): OutboundState {
  return {
    id: row.id,
    status: row.status,
    mailbox: row.mailbox,
    submittedAt: row.createdAt,
    outbox: row.status === 'queued' && row.nextAttemptAt === null,
    bounced: row.bouncedAt !== null,
  };
}

/** 一条发信记录的状态；没有为 null */
export async function outboundState(db: DbExecutor, id: string): Promise<OutboundState | null> {
  const [row] = await db.select(columns).from(outbound).where(eq(outbound.id, id));
  return row ? stateOf(row) : null;
}

/** 工单最近一条发信记录（since 及之后提交的）；没有为 null */
export async function latestOutboundOf(
  db: DbExecutor,
  ticketId: string,
  since: Date,
): Promise<OutboundState | null> {
  const [row] = await db
    .select(columns)
    .from(outbound)
    .where(and(eq(outbound.ticketId, ticketId), gte(outbound.createdAt, since)))
    .orderBy(desc(outbound.createdAt))
    .limit(1);
  return row ? stateOf(row) : null;
}
