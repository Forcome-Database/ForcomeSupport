import { z } from 'zod';
import { defineOutputSchema, definePrompt } from './registry';

/*
 * translate 用途下中文写回复的译文与回译（R-LG-03、AC-AI-09；规格 3.8「界面一档的模型调用」、ADR 0012 第四批修订：30 秒、关思考；
 * 合并期待办 12）。两组提示词跟主提示词（来信译文 translate@vN）同号走（registry.ts 的 task）：
 * - reply：坐席用中文写的回复 → 客户的语言（英语、西班牙语）；坐席确认的、发出的都是这份译文。
 * - back：译文 → 简体中文的回译，只用来核对意思；不给模型看中文原稿，免得照抄原稿、看不出译文的偏差。
 * 坐席写的中文与译文都按不可信内容定界：正文里可能贴着客户来信的原句。
 */

export const translateReplyPromptV1 = definePrompt({
  use: 'translate',
  task: 'reply',
  version: 'v1',
  addedAt: '2026-12-06',
  system: `你是跨境电商客服团队的翻译。坐席用简体中文写好了给客户的回复，你把它翻成{{language}}，译文会原样发给客户。
要求：
1. 忠实翻译，不增不减：不加承诺、补偿、时间或坐席没写的内容，也不删掉任何一句；不回复坐席，不加解释。
2. 用客服邮件自然、礼貌的写法；称呼与结束语照中文稿的意思译（中文写了「您好」「祝好」之类就译成该语言的习惯写法），中文稿没写的不要补。
3. 订单号、物流单号、型号、金额、日期、邮箱、网址原样保留，不改写格式。
4. 西班牙语一律用 usted 敬语。
5. 保留中文稿的分段与列表编号。
调用 {{tool}} 提交译文。`,
  template: `坐席写的中文回复：
{{reply_draft}}`,
  placeholders: { language: 'trusted', tool: 'trusted', reply_draft: 'untrusted' },
});

export const translateReplySchemaV1 = defineOutputSchema({
  use: 'translate',
  task: 'reply',
  version: 'v1',
  label: '中文回复的译文',
  name: 'submit_reply_translation',
  description: '提交中文回复的译文',
  schema: z.object({
    translation: z.string().min(1).describe('译成目标语言的回复全文'),
  }),
});

export const backTranslatePromptV1 = definePrompt({
  use: 'translate',
  task: 'back',
  version: 'v1',
  addedAt: '2026-12-06',
  system: `你是跨境电商客服团队的翻译。下面是一封准备发给客户的{{language}}回复，你把它逐句直译成简体中文，给中国坐席核对意思。
要求：
1. 直译，不润色、不补充、不纠错；原文里的承诺、金额、时间、动作照实译出，原文没有的不要写。
2. 订单号、物流单号、型号、金额、日期、邮箱、网址原样保留。
3. 保留原文的分段与列表编号。
调用 {{tool}} 提交回译。`,
  template: `准备发给客户的回复：
{{reply}}`,
  placeholders: { language: 'trusted', tool: 'trusted', reply: 'untrusted' },
});

export const backTranslateSchemaV1 = defineOutputSchema({
  use: 'translate',
  task: 'back',
  version: 'v1',
  label: '回复的中文回译',
  name: 'submit_back_translation',
  description: '提交回复的中文回译',
  schema: z.object({
    backTranslation: z.string().min(1).describe('回复的简体中文直译'),
  }),
});
