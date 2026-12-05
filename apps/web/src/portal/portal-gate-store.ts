import type { LoginDenialReason, PortalSession } from '@forcome/contracts';
import { openPortal, signInPortal, type PortalAuthDeps, type PortalOutcome } from './portal-auth';

/**
 * 公网入口的门（待办 36）：opening 时整页「正在登录…」；ready 时显示这一组的页面；其余是各自的卡
 * （不在钉钉里、失败卡 b、G12、G2）
 */
export type PortalGateState =
  | { readonly phase: 'opening' }
  | { readonly phase: 'ready'; readonly session: PortalSession; readonly landing: string }
  | { readonly phase: 'not_in_dingtalk' }
  | { readonly phase: 'failed' }
  | { readonly phase: 'denied'; readonly reason: LoginDenialReason; readonly message: string }
  | { readonly phase: 'forbidden'; readonly message: string };

function stateOf(outcome: PortalOutcome): PortalGateState {
  switch (outcome.kind) {
    case 'signed_in':
      return { phase: 'ready', session: outcome.session, landing: outcome.landing };
    case 'not_in_dingtalk':
      return { phase: 'not_in_dingtalk' };
    case 'failed':
      return { phase: 'failed' };
    case 'denied':
      return { phase: 'denied', reason: outcome.reason, message: outcome.message };
    case 'forbidden':
      return { phase: 'forbidden', message: outcome.message };
  }
}

/**
 * 门的状态（React 经 useSyncExternalStore 订阅，portal-gate.tsx）。不放在组件里：页面遇到 401 时由请求客户端（portal-client.ts）
 * 调 relogin 静默重新免登，成功时门一直是 ready——页面不被「正在登录…」换掉，已填的内容还在；失败时才换成相应的卡。
 * target 取当前地址（要打开的页面），交给服务端定组
 */
export class PortalGateStore {
  readonly #deps: PortalAuthDeps;
  readonly #target: () => string;
  #state: PortalGateState = { phase: 'opening' };
  readonly #listeners = new Set<() => void>();

  constructor(deps: PortalAuthDeps, target: () => string) {
    this.#deps = deps;
    this.#target = target;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getState = (): PortalGateState => this.#state;

  #set(state: PortalGateState): void {
    this.#state = state;
    for (const listener of this.#listeners) listener();
  }

  /** 打开（页面载入、失败卡上的「立即重试」）：已有这一组的会话直接进，否则免登 */
  async open(): Promise<void> {
    if (this.#state.phase !== 'opening') this.#set({ phase: 'opening' });
    this.#set(stateOf(await openPortal(this.#deps, this.#target())));
  }

  /** 应用内去了另一组的页面：按新目标重新免登、换会话（整页「正在登录…」） */
  async switchGroup(): Promise<void> {
    this.#set({ phase: 'opening' });
    this.#set(stateOf(await signInPortal(this.#deps, this.#target())));
  }

  /**
   * 页面遇到 401 时静默重新免登：成功换上新会话、仍是 ready（留在当前页面，不跳落点），返回 true；
   * 失败换成相应的卡，返回 false
   */
  async relogin(): Promise<boolean> {
    const outcome = await signInPortal(this.#deps, this.#target());
    if (outcome.kind === 'signed_in') {
      const landing = this.#state.phase === 'ready' ? this.#state.landing : outcome.landing;
      this.#set({ phase: 'ready', session: outcome.session, landing });
      return true;
    }
    this.#set(stateOf(outcome));
    return false;
  }
}
