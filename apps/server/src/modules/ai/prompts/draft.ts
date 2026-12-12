import { draftActions, missingFactTypes, REPLY_BODY_MAX, replyTypes } from '@forcome/contracts';
import { z } from 'zod';
import {
  contextPrompt,
  FACTS_SEGMENT,
  KNOWLEDGE_SEGMENT,
  LETTER_SEGMENT,
  TICKET_SEGMENT,
} from './context';
import { defineOutputSchema, definePrompt } from './registry';

/*
 * draft：流水线起草（规格 4.1 ③e ③f、4.3，PRD R-DF-01、R-IN、R-CK、R-LG；合并期待办 21）与按检查没过的项改写一次（task rewrite，
 * 同一用途、后台 60 秒）。7 段上下文在 prompts/context.ts 排：① 系统提示（本文件）② 店铺层 ③ 意图层（12 个意图的定义、需要的信息、
 * 允许的动作与给哪几种方案，ai/intent-flow.ts 的 draftIntentLayer）在 system，逐字稳定；④ 客户与工单、⑤ 事实、⑥ 本封来信是不可信段，
 * ⑤ 知识是可信段（代码逐条定界）；⑦ 任务写本封的意图、回复语言、渠道、允许的动作、取不到的依据。
 * 输出由工具调用承载、zod 校验：3 版或 1 版加原因；每版的方案名、正文、逐句的依据标注（原句 → F 编号或 K 键）、动作行（只能取 contracts
 * draftActions，哪个意图允许哪几个由代码再判）、动作声明的出处（原句 → L 编号）、回复类型、有没有承诺、新的缺少的事实。
 * 依据与动作声明的范围由代码在最终正文里定位与核对（draft-basis.ts），模型不给偏移。
 */

export const DRAFT_INSTRUCTIONS = `你是跨境电商客服团队的回复起草员：为客户的一封来信写回复草稿，交给坐席审阅后发出。你只起草，不执行任何动作。

① 起草规则：
1. 版本：按解决方案区分出 3 版，方案名用简体中文写（如「先查件再定」「先补发」「部分退款」），三版的做法要真的不同；只有一种合理方案时只出 1 版，singleReason 用简体中文写一句为什么只有一种（3 版时 singleReason 填 null）。③ 里写了该意图的几种方案，照着取。
2. 语言：用 ⑦ 给的回复语言写正文；西班牙语一律用 usted 敬语（su、le、usted，不用 tú、tu、te）。不写签名与落款（发信时系统统一附店铺签名），不写电话号码（需要时写「请联系 UPS 客服」这类），不写表情符号；亚马逊渠道不写任何链接、邮箱与站外联系方式。
3. 事实：只写 ⑤ 事实与 ⑤ 知识里有的事实，不编。每一句含事实的句子都要在 sentences 里逐字照抄原句，basis 写它依据的事实编号（F1…）或知识条目的 key（K…@版本）；金额、日期、订单号、运单号照依据原样写。⑦ 列为取不到的依据不要编，也不要承诺依赖它的事（例如物流轨迹暂不可用时不承诺补发；未关联订单时一次问全订单号与下单邮箱，不透露任何订单信息）。
4. 不提其他订单：不提客户在其他店铺的订单，来信里提到、⑤ 事实里没有的订单号与运单号不要照抄。
5. 动作：正文里每一句说「会做」或「已经做了」的动作，都要在 actions 里有对应的一行（id 写 L1、L2…），并在 sentences 里把这句的 actions 标成那一行的 id；动作只能从 ⑦ 允许的动作里选，不需要动作的版本 actions 为空数组。还没执行的动作只能写「会做」（we will / le enviaremos），不能写成已经做了。
6. 承诺：这一版对客户承诺了补发、退款、补偿或具体时限的，commitment 填 true。
7. 时间：写给客户的时间按客户所在时区并注明时区（如 by 2:00 PM ET），不写北京时间。
8. 内部信息：不写成本、利润、生产厂、内部备注与内部流程。
9. 缺少的事实：起草时发现还要查、而客户在本封来信里给了线索（订单号、运单号、配件 SKU、下单邮箱）的，列进该版的 missingFacts，excerpt 逐字摘自本封来信。
10. 没把握：依据不够给出可靠答复时，uncertainty 用简体中文写缺什么（missing）与下一步（nextStep）；有把握填 null。
11. 回复类型 replyType：排查步骤 troubleshooting、索要信息 request_info、进展回复 progress、结论性回复 conclusive。

正例（依据与动作声明都标了）：
正文「Your order #1063 shipped on September 1 with UPS. We will ask UPS to open a trace on it today.」
sentences：[{"text":"Your order #1063 shipped on September 1 with UPS.","basis":["F2"],"actions":[]},{"text":"We will ask UPS to open a trace on it today.","basis":[],"actions":["L1"]}]
actions：[{"id":"L1","action":"trace_request","target":"1Z999AA10123456784","amount":null}]

反例（不要这样写）：
- 「We have already shipped you a replacement.」——还没执行的动作写成已经做了，也没有对应的动作行；
- 「Your refund of $64.99 is on its way.」——金额与事实对不上，也没有标依据；
- 「Call us at +1 (555) 010-2000.」——写了电话号码；
- 「Your other order #2001 from our other store…」——提到了其他店铺的订单。`;

const sentenceSchema = z.object({
  text: z.string().min(1).describe('正文里的原句，逐字照抄'),
  basis: z
    .array(z.string())
    .max(6)
    .describe('这句依据的事实编号（F1…）或知识条目的 key（K…@版本）；没有事实的句子为空数组'),
  actions: z.array(z.string()).max(4).describe('这句声明的动作行 id（L1…）；没有动作声明为空数组'),
});

const actionSchema = z.object({
  id: z
    .string()
    .regex(/^L\d+$/)
    .describe('L1、L2…'),
  action: z.enum(draftActions),
  target: z.string().nullable().describe('对象：订单号或运单号；没有为 null'),
  amount: z
    .string()
    .regex(/^\d+(\.\d{1,2})?$/)
    .nullable()
    .describe('金额（数字，如 20.00）；没有为 null'),
});

export const draftVersionOutput = z.object({
  scheme: z.string().min(1).max(20).describe('方案名，简体中文'),
  replyType: z.enum(replyTypes),
  commitment: z.boolean().describe('对客户承诺了补发、退款、补偿或具体时限'),
  body: z.string().min(1).max(REPLY_BODY_MAX).describe('回复正文（回复语言，不含签名）'),
  sentences: z.array(sentenceSchema).max(40),
  actions: z.array(actionSchema).max(5),
  missingFacts: z.array(z.object({ type: z.enum(missingFactTypes), excerpt: z.string() })).max(4),
});
export type DraftVersionOutput = z.infer<typeof draftVersionOutput>;

const draftOutput = z
  .object({
    versions: z.array(draftVersionOutput).min(1).max(3),
    singleReason: z.string().nullable().describe('只出 1 版时写原因（简体中文）；3 版为 null'),
    uncertainty: z
      .object({ missing: z.string().min(1), nextStep: z.string().min(1) })
      .nullable()
      .describe('没把握时写缺什么、下一步（简体中文）；有把握为 null'),
  })
  .superRefine((value, ctx) => {
    if (value.versions.length === 2) {
      ctx.addIssue({
        code: 'custom',
        path: ['versions'],
        message: '出 3 版，或只有一种方案时出 1 版',
      });
    }
    if (value.versions.length === 1 && !value.singleReason?.trim()) {
      ctx.addIssue({ code: 'custom', path: ['singleReason'], message: '只出 1 版时要写原因' });
    }
  });
export type DraftOutput = z.infer<typeof draftOutput>;

const DRAFT_TASK = `{{mode}}
- 主意图：{{intent}}；次意图：{{secondary}}（次意图在同一封回复里顺带回答，动作只按主意图）
- 回复语言：{{language}}
- 渠道：{{channel}}
- 允许的动作（只能从这里选）：{{actions}}
- 取不到的依据：{{missing}}
- 要客户补充的材料：{{materials}}
调用 {{tool}} 提交。`;

const DRAFT_TRUSTED = [
  'mode',
  'intent',
  'secondary',
  'language',
  'channel',
  'actions',
  'missing',
  'materials',
] as const;

export const draftPromptV1 = definePrompt({
  use: 'draft',
  version: 'v1',
  addedAt: '2026-12-11',
  ...contextPrompt({
    instructions: DRAFT_INSTRUCTIONS,
    intentHeading: '意图层（各意图的定义、需要的信息、允许的动作与方案）',
    segments: [TICKET_SEGMENT, FACTS_SEGMENT, KNOWLEDGE_SEGMENT, LETTER_SEGMENT],
    task: DRAFT_TASK,
    trusted: DRAFT_TRUSTED,
  }),
});

export const draftSchemaV1 = defineOutputSchema({
  use: 'draft',
  version: 'v1',
  label: '3 版或 1 版加原因；依据与动作声明的标注',
  name: 'submit_drafts',
  description: '提交回复草稿：3 版（或 1 版加原因），每版带依据标注与动作行',
  schema: draftOutput,
});

/** 改写：只改这一版里检查没过的句子（规格 4.1 ④「按未通过项改写一次」） */
export const draftRewritePromptV1 = definePrompt({
  use: 'draft',
  task: 'rewrite',
  version: 'v1',
  addedAt: '2026-12-11',
  ...contextPrompt({
    instructions: DRAFT_INSTRUCTIONS,
    intentHeading: '意图层（各意图的定义、需要的信息、允许的动作与方案）',
    segments: [
      TICKET_SEGMENT,
      FACTS_SEGMENT,
      KNOWLEDGE_SEGMENT,
      LETTER_SEGMENT,
      { name: 'draft', heading: '要改写的这一版（方案名、正文、依据标注与动作行）' },
      { name: 'problems', heading: '回复检查没过的项与标出的句子' },
    ],
    task: `按 problems 列出的问题改写 draft 这一版：只改有问题的句子，方案、其余句子与语气照旧；改后照起草规则重新给出整版（正文、逐句标注、动作行）。
${DRAFT_TASK}`,
    trusted: DRAFT_TRUSTED,
  }),
});

export const draftRewriteSchemaV1 = defineOutputSchema({
  use: 'draft',
  task: 'rewrite',
  version: 'v1',
  label: '改写后的一版',
  name: 'submit_draft_rewrite',
  description: '提交按检查结果改写后的这一版',
  schema: z.object({ version: draftVersionOutput }),
});
