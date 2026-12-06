import { describe, expect, it } from 'vitest';
import { FakeModels } from './model-client';
import type { ChatRequest } from './model-types';

/* Fake 模型的进程级默认应答（组装根装上，开发、e2e 与测试共用；合并期待办 12） */

function request(tool: string | null): ChatRequest {
  return {
    model: 'm',
    messages: [{ role: 'user', content: 'hola' }],
    ...(tool
      ? {
          tool: {
            name: tool,
            description: '',
            inputSchema: {
              type: 'object',
              properties: { value: { type: 'string' } },
              required: ['value'],
            },
          },
        }
      : {}),
    thinking: 'default',
    maxOutputTokens: null,
    signal: new AbortController().signal,
  };
}

async function outputOf(fake: FakeModels, tool = 'submit_value'): Promise<unknown> {
  const response = await fake.client().chat(request(tool));
  return response.toolInput?.ok ? response.toolInput.value : response.toolInput;
}

describe('Fake 模型的默认应答（answerByDefault）', () => {
  it('没排脚本、没设 respondWith 时用它；它不管的请求（返回 undefined）照旧按 JSON Schema 造值', async () => {
    const fake = new FakeModels().answerByDefault((r) =>
      r.tool?.name === 'submit_value' ? { output: { value: '默认应答' } } : undefined,
    );
    expect(await outputOf(fake)).toEqual({ value: '默认应答' });
    expect(await outputOf(fake, 'submit_other')).toEqual({ value: '（模拟）' });
  });

  it('排的脚本与测试的 respondWith 优先', async () => {
    const fake = new FakeModels().answerByDefault(() => ({ output: { value: '默认应答' } }));
    fake.script('m', { output: { value: '脚本' } });
    expect(await outputOf(fake)).toEqual({ value: '脚本' });
    fake.respondWith(() => ({ output: { value: '测试' } }));
    expect(await outputOf(fake)).toEqual({ value: '测试' });
    fake.respondWith(() => undefined);
    expect(await outputOf(fake)).toEqual({ value: '默认应答' });
  });

  it('reset 不清默认应答（它是进程的配置，不是测试留下的状态）', async () => {
    const fake = new FakeModels().answerByDefault(() => ({ output: { value: '默认应答' } }));
    fake.respondWith(() => ({ output: { value: '测试' } }));
    fake.reset();
    expect(await outputOf(fake)).toEqual({ value: '默认应答' });
  });
});
