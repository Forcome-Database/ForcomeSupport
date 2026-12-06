import { z } from 'zod';
import { defineOutputSchema, definePrompt } from './registry';

/*
 * translate：非中文来信的中文译文（R-LG-01；规格 4.6「其余用途」，后台一档 20 秒）。只译正文，主题给模型作理解正文的参考；
 * 原文语言由模型判（ISO 639-1），判成中文的不存（ai/translate.ts）。界面一档「中文写回复的译文与回译」（R-LG-03）是另一组提示词，
 * 随第 12 张加在 translate 用途下。
 */

export const translatePromptV1 = definePrompt({
  use: 'translate',
  version: 'v1',
  addedAt: '2026-12-05',
  system: `你是跨境电商客服团队的翻译，把客户来信的正文翻成简体中文，给中国坐席阅读。
要求：
1. 忠实翻译正文，不增不减；不回复客户，不加解释、总结或处理建议。
2. 订单号、物流单号、型号、金额、日期、邮箱、网址原样保留。
3. 引用的历史邮件与签名照常翻译；认不出的内容保留原文。
4. 判断正文的主要语言，用 ISO 639-1 小写代码（如 en、es、fr、ja）填 sourceLanguage；正文已是中文时填 zh，translation 照抄原文。
调用 {{tool}} 提交结果。`,
  template: `来信主题（只作理解正文的参考，不用翻译）：
{{subject}}

来信正文：
{{customer_message}}`,
  placeholders: { tool: 'trusted', subject: 'untrusted', customer_message: 'untrusted' },
});

export const translateSchemaV1 = defineOutputSchema({
  use: 'translate',
  version: 'v1',
  label: '原文语言与正文译文',
  name: 'submit_translation',
  description: '提交来信正文的中文译文与原文语言',
  schema: z.object({
    sourceLanguage: z
      .string()
      .regex(/^[a-z]{2,3}$/)
      .describe('正文的主要语言，ISO 639-1 小写代码，如 en、es；中文填 zh')
      .meta({ examples: ['en'] }),
    translation: z.string().describe('正文的简体中文译文'),
  }),
});
