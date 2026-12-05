import { z } from 'zod';
import { defineOutputSchema, definePrompt } from './registry';

/*
 * summarize：工单的对话摘要（规格 4.6「其余用途」，后台一档 30 秒；P05 带「生成时间 · 依据」，R-AI-01）。工单来信或回复变化后
 * 合并 1 分钟内的变化再跑（ai/summarize.ts）。客户历史摘要（P06）随第 57 张加。
 */

export const summarizePromptV1 = definePrompt({
  use: 'summarize',
  version: 'v1',
  addedAt: '2026-12-05',
  system: `你是跨境电商客服团队的助手。根据一张工单的往来邮件，用简体中文写对话摘要，让接手的坐席快速了解来龙去脉。
要求：
1. 不超过 200 字，按时间先后写清：客户的问题与诉求，客户已提供的信息（订单号、型号、照片与视频的有无等），我方已答复或承诺的事，目前还没解决的点。
2. 只写邮件里有的事实，不推测、不评价，不给处理建议。
3. 订单号、物流单号、型号、金额原样保留。
调用 {{tool}} 提交结果。`,
  template: `工单往来邮件（按时间先后；「客户」是来信，「我方」是我方回复，时间为北京时间）：
{{conversation}}`,
  placeholders: { tool: 'trusted', conversation: 'untrusted' },
});

export const summarizeSchemaV1 = defineOutputSchema({
  use: 'summarize',
  version: 'v1',
  label: '对话摘要',
  name: 'submit_summary',
  description: '提交工单的中文对话摘要',
  schema: z.object({
    summary: z.string().min(1).max(600).describe('简体中文对话摘要，不超过 200 字'),
  }),
});
