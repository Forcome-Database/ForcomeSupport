import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { ChatRequest } from '../integration';
import { fakeModelDefaults } from './fake-model';
import { promptFrom } from './model-jobs';
import {
  knowledgeClusterPromptV1,
  knowledgeClusterSchemaV1,
  knowledgeDraftPromptV1,
  knowledgeDraftSchemaV1,
  knowledgeFaqPromptV1,
  knowledgeFaqSchemaV1,
  knowledgeMergePromptV1,
  knowledgeMergeSchemaV1,
} from './prompts/knowledge';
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

/*
 * knowledge 用途四个工具的默认应答（合并期待办 20）：开发环境与 e2e 里周任务的聚类与起草、系统提议的 FAQ、相近合并都走得通，
 * 输出照请求里的内容写，过得了各自的输出模式。请求照真实写法拼（knowledge-gaps.ts、knowledge-faq.ts、knowledge-merge.ts）
 */
function knowledgeRequest<P extends string, T>(
  prompt: Parameters<typeof promptFrom<P, T>>[0][number],
  schema: Parameters<typeof promptFrom<P, T>>[1][number],
  values: (tool: string) => Readonly<Record<P, string>>,
): ChatRequest {
  const rendered = promptFrom(
    [prompt],
    [schema],
    'knowledge',
    { promptVersion: 'v1', schemaVersion: 'v1' },
    values,
  );
  const output = rendered.output!;
  return {
    model: 'm',
    messages: rendered.messages,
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

function outputOf(request: ChatRequest): unknown {
  const step = fakeModelDefaults(request);
  return step && 'output' in step ? step.output : null;
}

describe('Fake 模型的 knowledge 默认应答', () => {
  it('聚类：每个候选组自成一类、名字取第一条片段；片段与已有类一样的并进那一类', () => {
    const request = knowledgeRequest(
      knowledgeClusterPromptV1,
      knowledgeClusterSchemaV1,
      (tool) => ({
        site: 'Amazon MX',
        language: '西班牙语',
        tool,
        candidates: JSON.stringify([
          { no: 1, excerpts: ['¿Pueden enviar baterías a Monterrey?', '¿Envían baterías?'] },
          { no: 2, excerpts: ['¿El cargador sirve para un camión de 24V?'] },
        ]),
        existing: JSON.stringify([
          { no: 1, name: '24V 车型兼容', excerpts: ['¿El cargador sirve para un camión de 24V?'] },
        ]),
      }),
    );
    expect(knowledgeClusterSchemaV1.schema.parse(outputOf(request))).toEqual({
      groups: [
        { name: '¿Pueden enviar bater', candidates: [1], existing: null },
        { name: '24V 车型兼容', candidates: [2], existing: 1 },
      ],
    });
  });

  it('起草：类名作标题、来信与我方回复分条作正文，归沉淀问答', () => {
    const request = knowledgeRequest(knowledgeDraftPromptV1, knowledgeDraftSchemaV1, (tool) => ({
      intents: 'product_inquiry',
      stores: 'Forcome Direct',
      site: 'Amazon US',
      language: '英语',
      tool,
      cluster_name: '车载吸尘器 24V 兼容',
      questions: JSON.stringify(['Does it work in a 24V truck?']),
      replies: JSON.stringify([{ ticket: 'T-1', reply: 'It is designed for 12V sockets only.' }]),
      entries: JSON.stringify([]),
    }));
    expect(knowledgeDraftSchemaV1.schema.parse(outputOf(request))).toEqual({
      layer: 'faq',
      title: '车载吸尘器 24V 兼容',
      body: '1. 客户问：Does it work in a 24V truck?\n2. 我方回复过：It is designed for 12V sockets only.',
      intents: [],
      usedEntries: [],
    });
  });

  it('FAQ：客户第一封来信作问题、我方最后一封回复作答案', () => {
    const conversation = [
      '【客户 · 2026-09-10 09:00】\n主题：Hose\nHow do I clean the hose?',
      '【我方 · 2026-09-10 10:00】\n主题：Re: Hose\nRinse it under running water.',
      '【客户 · 2026-09-10 11:00】\n主题：Re: Hose\nThanks, that works!',
    ].join('\n\n');
    const request = knowledgeRequest(knowledgeFaqPromptV1, knowledgeFaqSchemaV1, (tool) => ({
      intents: 'product_inquiry',
      tool,
      conversation,
    }));
    expect(knowledgeFaqSchemaV1.schema.parse(outputOf(request))).toMatchObject({
      generalizable: true,
      question: 'How do I clean the hose?',
      answer: 'Rinse it under running water.',
    });
  });

  it('FAQ 重写：网关带回「问答里有客户的个人信息」时，照真实模型那样去掉列出的姓名、订单号再交', () => {
    const conversation = [
      '【客户 · 2026-09-10 09:00】\n主题：Charger\nHi, this is Oliver Grant. The charger cable for order 204-5566778-9900112 does nothing when plugged in.',
      '【我方 · 2026-09-10 10:00】\n主题：Re: Charger\nHi Oliver, please try another 12V socket and check the fuse.',
    ].join('\n\n');
    const request = knowledgeRequest(knowledgeFaqPromptV1, knowledgeFaqSchemaV1, (tool) => ({
      intents: 'product_issue',
      tool,
      conversation,
    }));
    const retried: ChatRequest = {
      ...request,
      messages: [
        ...request.messages,
        {
          role: 'user',
          content: `上一次调用 ${request.tool!.name} 的参数没有通过校验：answer：问答里有客户的个人信息：姓名「Oliver」、订单号「204-5566778-9900112」、姓名「Oliver Grant」。去掉后改成通用的写法。请按工具参数的要求重新调用 ${request.tool!.name}，枚举值逐字取给定的值。`,
        },
      ],
    };
    expect(knowledgeFaqSchemaV1.schema.parse(outputOf(retried))).toMatchObject({
      question: 'Hi, this is . The charger cable for order does nothing when plugged in.',
      answer: 'Hi , please try another 12V socket and check the fuse.',
    });
  });

  it('合并：沿用已有条目的标题，正文后接上新内容', () => {
    const request = knowledgeRequest(knowledgeMergePromptV1, knowledgeMergeSchemaV1, (tool) => ({
      tool,
      existing: JSON.stringify({
        layer: '产品事实表',
        title: '充电线长度',
        body: '1. 线长 3 米。',
      }),
      draft: JSON.stringify({ title: '充电线', body: '1. 接口为 12V 点烟器。' }),
    }));
    expect(knowledgeMergeSchemaV1.schema.parse(outputOf(request))).toEqual({
      title: '充电线长度',
      body: '1. 线长 3 米。\n\n1. 接口为 12V 点烟器。',
    });
  });
});
