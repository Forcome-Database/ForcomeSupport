import { fakeTriage } from '../src/modules/ai/fake-triage';
import { triageSchemaV1 } from '../src/modules/ai/prompts/triage';
import { modelClient, type FakeModelResponder } from '../src/modules/integration';
import type { TestHarness } from './harness';

/**
 * 让流水线把新来信转人工（合并期待办 21 删掉 N-C4 过渡之后）：分诊照 Fake 判，只把主意图换成「不确定」，流水线按「无法识别意图」
 * 转人工（真实流程，事件 triage_handoff，另记一条 intent_unknown 知识缺口）。
 * 给测转人工工单上的操作的用例用（标记解决、标记无需回复与撤销、转人工不按时关闭等）：默认流程下新来信起草后落待审草稿，迁移表里
 * 这些操作不从待审草稿出发。只关心来信、归并、SLA 的用例不用它，断言照真实流程写待审草稿。
 * others：本用例对分诊以外请求的应答（回复检查等）；不管的返回 undefined，交给 Fake 的默认应答。之后再调 respondWith 会把它换掉。
 */
export function handOffAsUnknownIntent(t: TestHarness, others?: FakeModelResponder): void {
  t.clients.fake(modelClient).respondWith((request) => {
    if (request.tool?.name !== triageSchemaV1.name) return others?.(request);
    const user = [...request.messages].reverse().find((m) => m.role === 'user')?.content ?? '';
    return { output: { ...fakeTriage(user), primaryIntent: 'none', primaryExcerpt: '' } };
  });
}
