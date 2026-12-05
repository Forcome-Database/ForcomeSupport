import type { LoginFailureReason, loginMethodLabels } from '@forcome/contracts';
import type { Logger, Runtime } from '../core';
import {
  dingtalkClient,
  DingtalkAuthCodeError,
  type DingtalkClient,
  type DingtalkLoginIdentity,
  type IntegrationClients,
} from '../integration';
import { applyFetchedUser, fetchUser } from './dingtalk-sync';
import { loadDepartmentTree } from './directory';
import { findMemberByDingtalkUnionId, findMemberByDingtalkUserId } from './members';
import type { MemberRow } from './session';

/** 钉钉认出的人在成员表里是谁：钉钉的调用出错时为失败的原因；成员表里没有时 member 为 null */
export type DingtalkMemberResolution =
  | { readonly kind: 'failed'; readonly reason: LoginFailureReason }
  | { readonly kind: 'resolved'; readonly member: MemberRow | null };

/** 找到的成员是不是另一个人：他记着的 unionid 与扫码人的不同（用户 ID 给了别人时会这样） */
function isSomeoneElse(found: MemberRow | null, unionId: string): boolean {
  return found?.dingtalkUnionId != null && found.dingtalkUnionId !== unionId;
}

/**
 * 钉钉认出是谁、再在成员表里找到他（扫码登录、主应用的钉钉内免登与公网入口的钉钉内免登共用，待办 05、36）：
 * 钉钉的调用出错按「授权码已失效 / 连不上钉钉」回答，查库出错照常抛出（统一的错误处理记日志、回 500）；
 * 成员表还没跟上钉钉的当场向钉钉取这个人补同步；unionid 与扫码人对不上的成员一律不认。
 * 能不能进入（G12）与进哪种会话由调用方判断
 */
export function dingtalkMemberResolver(deps: {
  runtime: Runtime;
  clients: IntegrationClients;
  logger: Logger;
}) {
  const { runtime, clients, logger } = deps;
  return async function resolveDingtalkMember(
    identify: (dingtalk: DingtalkClient) => Promise<DingtalkLoginIdentity>,
    method: keyof typeof loginMethodLabels,
  ): Promise<DingtalkMemberResolution> {
    const dingtalk = clients.global(dingtalkClient);
    const callDingtalk = async <T>(call: () => Promise<T>): Promise<T | LoginFailureReason> => {
      try {
        return await call();
      } catch (error) {
        if (error instanceof DingtalkAuthCodeError) {
          logger.info({ err: error, method }, '钉钉登录：授权码或免登码无效、过期或已使用');
          return 'code_invalid';
        }
        logger.error({ err: error, method }, '钉钉登录：调用钉钉失败');
        return 'dingtalk_unavailable';
      }
    };
    const identity = await callDingtalk(() => identify(dingtalk));
    if (typeof identity === 'string') return { kind: 'failed', reason: identity };
    // 在本组织：按用户 ID 找；已离职（换不到用户 ID）：按 unionid 认出是谁
    let found = identity.userId
      ? await findMemberByDingtalkUserId(runtime.db, identity.userId)
      : await findMemberByDingtalkUnionId(runtime.db, identity.unionId);
    // 成员表还没跟上钉钉时，当场向钉钉取这个人再判断：刚入职（还没同步进来）、钉钉离职停用后又回来、已离职但还没停用、
    // 用户 ID 换了人（对上了用户 ID、unionid 却不同：这个用户 ID 已给了另一个人，旧成员的离职还没同步到）
    const anotherPerson = isSomeoneElse(found, identity.unionId);
    const stale = identity.userId
      ? !found ||
        anotherPerson ||
        (found.status === 'disabled' && found.disabledReason === 'dingtalk_left')
      : found?.status === 'active';
    const userId = identity.userId ?? found?.dingtalkUserId;
    if (stale && userId) {
      const fetchedAt = runtime.clock.now();
      const tree = await loadDepartmentTree(runtime.db);
      const fetched = await callDingtalk(() => fetchUser(dingtalk, tree, userId, fetchedAt));
      if (typeof fetched === 'string') return { kind: 'failed', reason: 'dingtalk_unavailable' };
      await applyFetchedUser(runtime, fetched);
      found = await findMemberByDingtalkUnionId(runtime.db, identity.unionId);
      found ??= await findMemberByDingtalkUserId(runtime.db, userId);
    }
    // 兜底：unionid 与扫码人对不上的成员一律不认，扫码人不能顶替别人
    if (isSomeoneElse(found, identity.unionId)) found = null;
    return { kind: 'resolved', member: found };
  };
}
