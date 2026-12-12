import {
  instructionMessages,
  publishBlockedReason,
  publishGateItemKeys,
  type InstructionScope,
  type Intent,
  type PublishGateVerdict,
  type PublishImpact,
} from '@forcome/contracts';
import type { AppEnv, DbExecutor } from '../core';
import { modelClient, type IntegrationClients } from '../integration';

/*
 * 发布门（规格 4.4「发布门」，原型 K21；合并期待办 43 只留接口，回归样例与回归运行在第 44 张）：发布或回滚一版处理说明之前，
 * 跑该意图的回归样例 1 次，意图、方案与审批项、发送方式、硬规则四项由代码逐条判定，全部通过才能发布；judge 质量分只显示与上一版
 * 的对比、不拦。门给 passed 才能发布；failed 时「发布」置灰，悬停写还有几条没过（publishBlockedReason）。
 * - 第 44 张接上真实的门（runRegression 的 checks: 'publish'、regressionOutcome），由组装根换掉 defaultPublishGate；
 * - 接上之前：开发、e2e 与测试（模型为 Fake）用 FakePublishGate，默认通过、测试里可设成不过；生产等非 Fake 环境用
 *   UNAVAILABLE_PUBLISH_GATE，判 unavailable、不能发布（宁可不发，不让没过回归的处理说明生效；合并期整体上线时 44 已接上）。
 * 发布的影响（发布后自动发送暂停、已升档的格转审批，发布确认弹窗的警示框）由第 45、47、51 张给，接上之前没有（publishImpactOf）。
 */

export interface PublishGateInput {
  readonly intent: Intent;
  readonly scope: InstructionScope;
  /** 要发布的那一版：发布时是草稿，回滚时是取内容的那一版 */
  readonly versionId: string;
  readonly versionNo: number;
  /** 回滚 */
  readonly rollback: boolean;
}

export interface PublishGate {
  check(db: DbExecutor, input: PublishGateInput): Promise<PublishGateVerdict>;
}

const ALL_PASSED = publishGateItemKeys.map((key) => ({ key, passed: 0, total: 0 }));

/** 门还没接上（非 Fake 环境，第 44 张之前） */
export const UNAVAILABLE_PUBLISH_GATE: PublishGate = {
  check: () =>
    Promise.resolve({
      outcome: 'unavailable',
      runId: null,
      items: [],
      failedCases: 0,
      judge: null,
      reason: instructionMessages.gateUnavailable,
    }),
};

/**
 * Fake 的发布门：默认通过；测试里 failWith(n) 设成「还有 n 条没过」，passAgain() 恢复。每个测试各建一个，经 startTestHarness 的
 * publishGate 传给接口（不改模块级状态）。查过的输入记在 checked 里
 */
export class FakePublishGate implements PublishGate {
  private failedCases = 0;
  readonly checked: PublishGateInput[] = [];

  failWith(failedCases: number): this {
    this.failedCases = failedCases;
    return this;
  }

  passAgain(): this {
    this.failedCases = 0;
    return this;
  }

  check(_db: DbExecutor, input: PublishGateInput): Promise<PublishGateVerdict> {
    this.checked.push(input);
    return Promise.resolve(this.verdict());
  }

  private verdict(): PublishGateVerdict {
    if (this.failedCases === 0) {
      return {
        outcome: 'passed',
        runId: null,
        items: ALL_PASSED,
        failedCases: 0,
        judge: null,
        reason: null,
      };
    }
    return {
      outcome: 'failed',
      runId: null,
      items: publishGateItemKeys.map((key, i) => ({
        key,
        passed: i === 1 ? 0 : this.failedCases,
        total: this.failedCases,
      })),
      failedCases: this.failedCases,
      judge: null,
      reason: publishBlockedReason(this.failedCases),
    };
  }
}

/** 组装根默认用的门：模型为 Fake 的非生产环境用 Fake（默认通过），其余为「还没接上」 */
export function defaultPublishGate(clients: IntegrationClients, appEnv: AppEnv): PublishGate {
  const fake =
    appEnv !== 'production' &&
    clients.registered(modelClient) &&
    clients.globalMode(modelClient.system) === 'fake';
  return fake ? new FakePublishGate() : UNAVAILABLE_PUBLISH_GATE;
}

/** 发布的影响（发布确认弹窗的警示框）：发送配置（第 47 张）与一步确认（第 51 张）接上之前一律没有 */
export function publishImpactOf(
  _db: DbExecutor,
  _input: { readonly intent: Intent; readonly scope: InstructionScope },
): Promise<PublishImpact> {
  return Promise.resolve(null);
}
