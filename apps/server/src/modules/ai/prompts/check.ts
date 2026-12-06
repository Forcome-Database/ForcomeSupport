import { z } from 'zod';
import { defineOutputSchema, definePrompt } from './registry';

/*
 * check：回复检查的模型项（PRD 7.5 R-CK「不越政策」「事实有来源」；规格 4.1 ④、4.2「交给模型」）。v1 是坐席手写回复的检查
 * （合并期待办 10；界面一档：关思考、15 秒、流式，超时按模型不可用）：只判两项，逐句给出可疑的句子与理由，verdict 由代码按有没有
 * 可疑句推出。流水线草稿的检查（事实编号、动作声明标注、改写）随第 21 张加新版本；手写回复改用新版本时，按新版本的占位调用。
 */

export const checkPromptV1 = definePrompt({
  use: 'check',
  version: 'v1',
  addedAt: '2026-12-05',
  system: `你是跨境电商客服团队的回复审核员。坐席手写了一封准备发给客户的回复，请只检查两项：
1. policy（不越政策）：有没有承诺政策以外的补偿、时限或退款。例如：同时给全额退款又补发新品；承诺没有依据的到货日期；主动加赔现金、优惠券或礼品；答应超出保修期的免费维修。
2. facts（事实有来源）：回复里的事实（订单状态、物流、金额、日期、型号、保修期限）能不能从客户来信与对话里找到依据；回复里说「已经做了」或「会做」的动作，时态要与实际一致——还没做的事只能写「会做」，不能写成已经做了。
要求：
- 每项给出 verdict：没有问题填 pass，有可疑之处填 suspicious。
- suspicious 时在 findings 里逐条列出可疑的句子：sentence 逐字摘自回复原文（不改写、不翻译），reason 用简体中文写一句理由。
- 拿不准的判 pass，不为凑数标句子；语气、措辞、语言、格式不在这两项里，不要标。
店铺：{{store}}；渠道：{{channel}}。
调用 {{tool}} 提交结果。`,
  template: `客户来信与此前的往来（按时间先后）：
{{conversation}}

坐席准备发出的回复：
{{reply}}`,
  placeholders: {
    store: 'trusted',
    channel: 'trusted',
    tool: 'trusted',
    conversation: 'untrusted',
    reply: 'untrusted',
  },
});

export const checkSchemaV1 = defineOutputSchema({
  use: 'check',
  version: 'v1',
  label: '手写回复的两项模型检查',
  name: 'submit_reply_check',
  description: '提交回复检查的结果：不越政策与事实有来源两项，可疑的逐句列出',
  schema: z.object({
    items: z
      .array(
        z.object({
          code: z.enum(['policy', 'facts']).describe('检查项：policy 不越政策，facts 事实有来源'),
          verdict: z.enum(['pass', 'suspicious']).describe('pass 没有问题，suspicious 有可疑之处'),
          findings: z
            .array(
              z.object({
                sentence: z.string().describe('可疑的句子，逐字摘自回复原文'),
                reason: z.string().describe('理由，简体中文一句话'),
              }),
            )
            .describe('可疑的句子与理由；pass 时为空数组'),
        }),
      )
      .describe('两项各一条'),
  }),
});
