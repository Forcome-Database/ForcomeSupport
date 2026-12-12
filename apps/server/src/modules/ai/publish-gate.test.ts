import {
  GLOBAL_INSTRUCTION_SCOPE,
  instructionMessages,
  publishBlockedReason,
} from '@forcome/contracts';
import { describe, expect, it } from 'vitest';
import type { DbExecutor } from '../core';
import { IntegrationClients } from '../integration';
import { defaultPublishGate, FakePublishGate, UNAVAILABLE_PUBLISH_GATE } from './publish-gate';

/*
 * 发布门的接口（合并期待办 43 只留接口，真实的门在第 44 张）：组装根按环境选门——模型为 Fake 的非生产环境用 Fake（默认通过），
 * 其余（生产、接真模型的环境）判「还没接上」，不能发布
 */

const db = {} as DbExecutor;
const input = {
  intent: 'order_status',
  scope: GLOBAL_INSTRUCTION_SCOPE,
  versionId: '00000000-0000-4000-8000-000000000001',
  versionNo: 2,
  rollback: false,
} as const;

describe('defaultPublishGate', () => {
  it('模型为 Fake 的开发、e2e 与测试环境：Fake 门，默认通过', async () => {
    for (const appEnv of ['development', 'test'] as const) {
      const gate = defaultPublishGate(new IntegrationClients({ appEnv }), appEnv);
      expect(gate).toBeInstanceOf(FakePublishGate);
      expect(await gate.check(db, input)).toMatchObject({ outcome: 'passed', reason: null });
    }
  });

  it('生产环境、接真模型的环境：门还没接上，判 unavailable', async () => {
    const production = defaultPublishGate(
      new IntegrationClients({ appEnv: 'production' }),
      'production',
    );
    const realModel = defaultPublishGate(
      new IntegrationClients({ appEnv: 'development', clientModes: { newapi: 'real' } }),
      'development',
    );
    for (const gate of [production, realModel]) {
      expect(gate).toBe(UNAVAILABLE_PUBLISH_GATE);
      expect(await gate.check(db, input)).toMatchObject({
        outcome: 'unavailable',
        reason: instructionMessages.gateUnavailable,
      });
    }
  });

  it('登记清单里没有模型客户端时也判没接上', () => {
    expect(
      defaultPublishGate(new IntegrationClients({ appEnv: 'test', definitions: [] }), 'test'),
    ).toBe(UNAVAILABLE_PUBLISH_GATE);
  });
});

describe('FakePublishGate', () => {
  it('failWith(n) 判不过、悬停写还有 n 条没过；passAgain() 恢复；查过的输入记下', async () => {
    const gate = new FakePublishGate().failWith(2);
    const failed = await gate.check(db, input);
    expect(failed).toMatchObject({
      outcome: 'failed',
      failedCases: 2,
      reason: publishBlockedReason(2),
    });
    expect(failed.items.map((item) => item.key)).toEqual([
      'intent',
      'scheme_items',
      'send_mode',
      'hard_rules',
    ]);
    expect((await gate.passAgain().check(db, { ...input, rollback: true })).outcome).toBe('passed');
    expect(gate.checked.map((c) => c.rollback)).toEqual([false, true]);
  });
});
