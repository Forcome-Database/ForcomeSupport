import type { PlaceholderTrust } from './registry';

/*
 * 流水线各步提示词共用的 7 段上下文的排法（规格 4.1 ③a、③e「7 段上下文」，ADR 0014；合并期待办 18）：
 * ① 系统提示 ② 店铺层 ③ 意图层 —— 在 system，都是代码与配置给的，逐字稳定，前缀缓存吃得到；
 * ④ 客户与工单 ⑤ 事实 ⑥ 本封来信 —— 在 user，客户能控制的内容一律放进 untrusted_json 段（定界 + JSON 编码）；
 * ⑦ 任务指令与当前时间 —— 在 user 的最后，时间每次都变，放在最后不打断前缀。
 * 分诊（triage）用 ④ ⑥；起草与检查（draft、check，第 21 张）在同一处加段（facts、knowledge、draft……），不各拼各的。值由
 * ai/context.ts 备好。
 *
 * 已发布的提示词版本会引用这里的文字：改这里等于改了已发布的正文，prompt-hashes.test.ts 会失败，要新增一个版本。
 */

/** user 消息里的一段：段名（同时是定界的标签名）与它上面那行说明 */
export interface ContextSegment<N extends string = string> {
  readonly name: N;
  readonly heading: string;
}

/** ④ 客户与工单：客户、渠道、已关联的订单号、对话摘要与最近几封往来 */
export const TICKET_SEGMENT = { name: 'ticket', heading: '④ 客户与工单' } as const;
/** ⑥ 本封来信：主题与正文（剥掉引用与签名）；到达时刻、附件的类型与个数由代码给，不在不可信段里 */
export const LETTER_SEGMENT = {
  name: 'letter',
  heading: '⑥ 本封来信（到达时刻 {{received_at}}；附件：{{attachments}}）',
} as const;

/** 每个流水线提示词都有的占位（各段之外） */
export const CONTEXT_PLACEHOLDERS = {
  tool: 'trusted',
  store_layer: 'trusted',
  intent_layer: 'trusted',
  received_at: 'trusted',
  attachments: 'trusted',
  now: 'trusted',
} as const satisfies Record<string, PlaceholderTrust>;

export interface ContextPromptSpec<N extends string> {
  /** ① 系统提示：角色与规则 */
  readonly instructions: string;
  /** ③ 意图层上面那行说明 */
  readonly intentHeading: string;
  /** ④–⑥：按先后 */
  readonly segments: readonly ContextSegment<N>[];
  /** ⑦ 任务指令 */
  readonly task: string;
}

/** 拼成 definePrompt 要的 system、template 与占位声明 */
export function contextPrompt<N extends string>(spec: ContextPromptSpec<N>) {
  const segments = spec.segments.map(({ name, heading }) => `${heading}：\n{{${name}}}`);
  return {
    system: `${spec.instructions.trimEnd()}

② 店铺：
{{store_layer}}

③ ${spec.intentHeading}：
{{intent_layer}}`,
    template: `${segments.join('\n\n')}

⑦ 任务：${spec.task.trim()}
现在是 {{now}}。`,
    placeholders: {
      ...CONTEXT_PLACEHOLDERS,
      ...(Object.fromEntries(spec.segments.map(({ name }) => [name, 'untrusted_json'])) as Record<
        N,
        'untrusted_json'
      >),
    },
  };
}
