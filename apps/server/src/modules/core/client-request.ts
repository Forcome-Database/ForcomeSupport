import { clientRequestMessages } from '@forcome/contracts';
import { and, eq } from 'drizzle-orm';
import type { z } from 'zod';
import { transaction, type Runtime, type Tx } from './runtime';
import { clientRequest } from './schema';

/*
 * 客户端提交类请求的幂等（规格 1.2「客户端提交类带 request_id，服务端对 (操作, request_id) 唯一」、1.3 不留痕迹的撤销窗口；
 * 合并期待办 04）：前端在 5 秒撤销窗口结束后才发请求，离开页面时 keepalive 立即发出、收不到响应，下次打开时用同一个 request_id 补交；
 * 失败浮层的「重试」也带同一个 request_id。服务端在操作的同一个事务里先插 (操作, request_id) 占住键，做完把结果存进来：
 * - 同一个 request_id 再来（含并发的两次：后到的插入等先到的事务提交后冲突）直接返回第一次的结果，不再做一遍；
 * - 操作抛错时整个事务回滚、这一行也不留，再来照常做；
 * - 请求里点下时的成员与会话的成员不一致时拒绝（MemberMismatchError，403 member_mismatch）：另一个标签页换了人登录（会话 Cookie 共用），
 *   不拿别人的会话提交。
 */

/** 请求里点下时的成员与会话不一致（接口统一返回 403 member_mismatch） */
export class MemberMismatchError extends Error {
  override name = 'MemberMismatchError';

  constructor() {
    super(clientRequestMessages.memberMismatch);
  }
}

/**
 * 先核对成员（提交类接口的中间件用，排在能力与店铺范围的检查之前）：请求体里点下时的成员 id 与会话的成员不一致时抛
 * MemberMismatchError。换上来的成员可能没有这项能力、店铺在他的范围外——拒绝的原因是「登录的成员已更换」，不拿他的能力与范围去判，
 * 也不以他的名义记越权访问。请求体读不出或没有成员 id 的不在这里拦，交给接口的请求校验（400）
 */
export function assertSameMember(body: unknown, sessionMemberId: string): void {
  const memberId =
    typeof body === 'object' && body !== null && 'memberId' in body ? body.memberId : undefined;
  if (typeof memberId === 'string' && memberId !== sessionMemberId) throw new MemberMismatchError();
}

export interface ClientRequestKey {
  /** 操作名（模块.操作，如 channel.assign_store） */
  readonly operation: string;
  readonly requestId: string;
  /** 请求体里点下时的成员 id */
  readonly memberId: string;
  /** 会话的成员 id */
  readonly sessionMemberId: string;
}

/**
 * 按 (操作, request_id) 幂等地做一次操作：fn 在同一个事务里做事并返回结果（要能存成 JSON；schema 用来读回第一次的结果）。
 * 返回结果与是否是重放（replayed：第一次已经做过，这次直接返回了存下的结果）
 */
export async function runClientRequest<T>(
  runtime: Runtime,
  key: ClientRequestKey,
  schema: z.ZodType<T>,
  fn: (tx: Tx) => Promise<T>,
): Promise<{ readonly result: T; readonly replayed: boolean }> {
  if (key.memberId !== key.sessionMemberId) throw new MemberMismatchError();
  return transaction(runtime, async (tx) => {
    const where = and(
      eq(clientRequest.operation, key.operation),
      eq(clientRequest.requestId, key.requestId),
    );
    const claimed = await tx.db
      .insert(clientRequest)
      .values({
        operation: key.operation,
        requestId: key.requestId,
        memberId: key.memberId,
        result: null,
        createdAt: tx.now,
      })
      .onConflictDoNothing()
      .returning({ requestId: clientRequest.requestId });
    if (claimed.length === 0) {
      const [first] = await tx.db.select().from(clientRequest).where(where);
      if (!first) throw new Error(`请求 ${key.operation} ${key.requestId} 的幂等记录不见了`);
      if (first.memberId !== key.memberId) throw new MemberMismatchError();
      return { result: schema.parse(first.result), replayed: true };
    }
    const result = await fn(tx);
    await tx.db
      .update(clientRequest)
      .set({ result: schema.parse(result) })
      .where(where);
    return { result, replayed: false };
  });
}
