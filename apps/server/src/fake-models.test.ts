import { describe, expect, it } from 'vitest';
import { installFakeModelDefaults } from './fake-models';
import { IntegrationClients, modelClient, type ChatRequest } from './modules/integration';

/* 组装根给 Fake 模型装默认应答（合并期待办 12；ADR 0014 修订） */

/**
 * translate 输出模式的工具名（ai/prompts/translate.ts 的 translateSchemaV1）。入口文件只能经 ai/index.ts 使用模块（ADR 0005），
 * 这里不引模块内部；改了名这条测试会因判不出 es 而失败。请求照 translate 任务的写法拼见 ai/fake-model.test.ts
 */
const TRANSLATE_TOOL = 'submit_translation';

function translateRequest(body: string): ChatRequest {
  return {
    model: 'm',
    messages: [{ role: 'user', content: `<customer_message>\n${body}\n</customer_message>` }],
    tool: { name: TRANSLATE_TOOL, description: '', inputSchema: {} },
    thinking: 'default',
    maxOutputTokens: null,
    signal: new AbortController().signal,
  };
}

describe('installFakeModelDefaults', () => {
  it('模型网关接 Fake 时装上：translate 的原文语言按正文检测', async () => {
    const clients = new IntegrationClients({ appEnv: 'test' });
    installFakeModelDefaults(clients);
    const response = await clients
      .global(modelClient)
      .chat(
        translateRequest(
          'Hola, compré una aspiradora hace dos semanas y todavía no ha llegado. ¿Pueden revisar el estado del envío?',
        ),
      );
    expect(response.toolInput).toMatchObject({ ok: true, value: { sourceLanguage: 'es' } });
  });

  it('登记清单里没有模型客户端（测试工具只登记示范客户端）时不装，也不报错', () => {
    const clients = new IntegrationClients({ appEnv: 'test', definitions: [] });
    expect(() => installFakeModelDefaults(clients)).not.toThrow();
  });
});
