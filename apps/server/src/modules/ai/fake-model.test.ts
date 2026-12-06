import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { ChatRequest } from '../integration';
import { fakeModelDefaults } from './fake-model';
import { promptFrom } from './model-jobs';
import { translatePromptV1, translateSchemaV1 } from './prompts/translate';
import { summarizeSchemaV1 } from './prompts/summarize';

/*
 * 开发、e2e 与测试里 Fake 模型的 translate 默认应答（协调者 2026-12-06 定）：原文语言按正文检测（与回复检查的 detectLanguage
 * 同一个函数），判不准时回 en。请求照 translate 任务的真实写法拼（提示词、主题与正文、工具）
 */

function translateRequest(subject: string, body: string): ChatRequest {
  const prompt = promptFrom(
    [translatePromptV1],
    [translateSchemaV1],
    'translate',
    { promptVersion: translatePromptV1.version, schemaVersion: translateSchemaV1.version },
    (tool) => ({ tool, subject, customer_message: body }),
  );
  const output = prompt.output!;
  return {
    model: 'm',
    messages: prompt.messages,
    tool: {
      name: output.name,
      description: output.description,
      inputSchema: z.toJSONSchema(output.schema, { target: 'draft-07' }) as never,
    },
    thinking: 'default',
    maxOutputTokens: null,
    signal: new AbortController().signal,
  };
}

function sourceLanguageOf(request: ChatRequest): string {
  const step = fakeModelDefaults(request);
  const output = translateSchemaV1.schema.parse(step && 'output' in step ? step.output : null);
  return output.sourceLanguage;
}

describe('Fake 模型的 translate 默认应答', () => {
  it('西班牙语来信 → es（只看正文：主题与提示词里的中文不算）', () => {
    expect(
      sourceLanguageOf(
        translateRequest(
          'Order #1057',
          'Hola, compré una aspiradora hace dos semanas y todavía no ha llegado. ¿Pueden revisar el estado del envío, por favor?',
        ),
      ),
    ).toBe('es');
  });

  it('英语来信 → en', () => {
    expect(
      sourceLanguageOf(
        translateRequest(
          'Pedido 1057',
          "Hi, my vacuum hasn't arrived yet and the tracking has not updated since Sep 5. Could you check?",
        ),
      ),
    ).toBe('en');
  });

  it('太短判不准的 → en', () => {
    expect(sourceLanguageOf(translateRequest('Re: pedido', '¡Gracias!'))).toBe('en');
  });

  it('不是 translate 的请求不管（交给 Fake 按 JSON Schema 造值）', () => {
    expect(
      fakeModelDefaults({
        ...translateRequest('s', 'b'),
        tool: { name: summarizeSchemaV1.name, description: '', inputSchema: {} },
      }),
    ).toBeUndefined();
  });
});
