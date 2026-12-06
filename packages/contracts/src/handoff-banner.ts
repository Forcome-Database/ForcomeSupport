import { z } from 'zod';
import type { HandoffReason } from './ticket';

/*
 * P03 中栏顶部的转人工原因横幅（原型 StatesInboxAI I29 ①「每种系统原因一种写法」，TicketEscalated；合并期待办 15 先做短路的几种：
 * 生产厂来信、其他供应商来信、无法处理的内容）。风险信号与其余系统原因的写法随第 16、18 张补进 handoffBanner。
 * 写法逐字照原型；原型没画的（乱码、英西以外的语言、其他供应商）协调者 2026-12-06 定，登记在 docs/agents/prototype.md。
 */

/** 「无法处理的内容」的三种情形（PRD 7.4、E-16、R-LG-02） */
export const unprocessableKinds = ['attachments_only', 'garbled', 'unsupported_language'] as const;
export const unprocessableKindSchema = z.enum(unprocessableKinds);
export type UnprocessableKind = z.infer<typeof unprocessableKindSchema>;

/** 风险信号「无法处理的内容」的信号码（ticket_message.risk_signals 的 code） */
export const UNPROCESSABLE_SIGNAL = 'unprocessable';

/**
 * 来信命中的一条风险信号（ticket_message.risk_signals 的一项）：信号码、原文片段；「无法处理的内容」另带是哪种情形与
 * 判出的语言（英西以外的语言时）
 */
export const letterRiskSignalSchema = z.object({
  code: z.string(),
  excerpt: z.string(),
  detail: unprocessableKindSchema.optional(),
  language: z.string().optional(),
});
export type LetterRiskSignal = z.infer<typeof letterRiskSignalSchema>;

/** 横幅的色调（I29：危险红、警示橙、信息蓝） */
export const bannerTones = ['danger', 'warning', 'info'] as const;
export type BannerTone = (typeof bannerTones)[number];

/**
 * P03 横幅要的数据（GET /api/inbox/tickets/{number} 的 handoff）：工单的转人工原因，引起转人工的那封来信的发件人显示名
 * （没有时为地址）与命中的风险信号
 */
export const inboxHandoffSchema = z.object({
  reason: z.string(),
  sender: z.string(),
  signals: z.array(letterRiskSignalSchema),
});
export type InboxHandoff = z.infer<typeof inboxHandoffSchema>;

export interface HandoffBanner {
  readonly tone: BannerTone;
  readonly title: string;
  readonly detail: string;
}

/**
 * 语言的中文名（横幅「来信为法语」；ISO 639-1，eld 的 small 数据集里常见的几种）。没有列的写代码本身
 */
export const languageNames: Readonly<Record<string, string>> = {
  en: '英语',
  es: '西班牙语',
  fr: '法语',
  de: '德语',
  it: '意大利语',
  pt: '葡萄牙语',
  nl: '荷兰语',
  ca: '加泰罗尼亚语',
  ro: '罗马尼亚语',
  pl: '波兰语',
  sv: '瑞典语',
  da: '丹麦语',
  no: '挪威语',
  fi: '芬兰语',
  cs: '捷克语',
  hu: '匈牙利语',
  tr: '土耳其语',
  el: '希腊语',
  ru: '俄语',
  uk: '乌克兰语',
  ar: '阿拉伯语',
  he: '希伯来语',
  hi: '印地语',
  zh: '中文',
  ja: '日语',
  ko: '韩语',
  vi: '越南语',
  th: '泰语',
  id: '印尼语',
  tl: '他加禄语',
};

export function languageName(code: string): string {
  return languageNames[code] ?? code;
}

/** 无法处理的内容那一行的原因（I29：「只有附件、没有正文 · 不起草」；乱码与英西以外的语言协调者 2026-12-06 定） */
function unprocessableDetail(signal: LetterRiskSignal | undefined): string {
  switch (signal?.detail) {
    case 'garbled':
      return '正文无法识别（疑似乱码）· 不起草';
    case 'unsupported_language':
      return `来信为${languageName(signal.language ?? '')}，只支持英语与西班牙语 · 不起草`;
    case 'attachments_only':
    default:
      return '只有附件、没有正文 · 不起草';
  }
}

/**
 * 短路转人工的横幅（I29 ①）；不是本张负责的原因返回 null（风险信号的其余信号与别的系统原因随第 16、18 张）
 */
export function shortCircuitBanner(handoff: InboxHandoff): HandoffBanner | null {
  const reason = handoff.reason as HandoffReason;
  if (reason === 'producer') {
    return {
      tone: 'info',
      title: `生产厂来信 · ${handoff.sender}`,
      detail: '已登记生产厂的邮件，请提醒对方改用工厂工作台；不解析其中的报价与单号',
    };
  }
  if (reason === 'other_supplier') {
    return {
      tone: 'info',
      title: `其他供应商来信 · ${handoff.sender}`,
      detail: '已登记其他供应商的邮件，由人工处理',
    };
  }
  const unprocessable = handoff.signals.find((s) => s.code === UNPROCESSABLE_SIGNAL);
  if (reason === 'risk_signal' && unprocessable && handoff.signals.length === 1) {
    return {
      tone: 'info',
      title: '无法处理的内容 · 已转人工',
      detail: unprocessableDetail(unprocessable),
    };
  }
  return null;
}

/**
 * P03 中栏顶部的转人工原因横幅（I29 ①）：每种系统原因一种写法，共用组件 HandoffBanner 只调这一个入口。
 * 本张先接短路的几种；风险信号、意图规则等其余写法随第 16、18 张补进这里。不显示横幅的为 null
 */
export function handoffBanner(handoff: InboxHandoff): HandoffBanner | null {
  return shortCircuitBanner(handoff);
}
