import { businessDateTime } from '@forcome/calendar';
import { z } from 'zod';
import {
  riskHitSourceLabels,
  riskSignalHitSchema,
  riskSignalLabels,
  UNPROCESSABLE_SIGNAL,
  type RiskSignalHit,
} from './risk-signals';
import type { HandoffReason } from './ticket';

/*
 * P03 中栏顶部的转人工原因横幅（原型 StatesInboxAI I29 ①「每种系统原因一种写法」，TicketEscalated）：合并期待办 15 做短路的几种
 * （生产厂来信、其他供应商来信、无法处理的内容），第 16 张补风险信号的几种；意图规则等其余系统原因随第 18 张补进 handoffBanner。
 * 写法逐字照原型；原型没画的（乱码、英西以外的语言、其他供应商；按订单金额判的高价值）协调者 2026-12-06 定，登记在
 * docs/agents/prototype.md。来信上的风险信号只有一种写法（risk-signals.ts 的 riskSignalHitSchema，两张合并时统一）。
 */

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
  /** 那封来信的到达时刻（平台风险的原因行写「09-10 11:15」）；工单里没有来信为空 */
  at: z.iso.datetime({ offset: true }).nullable(),
  /** 命中的风险信号，已按优先级排好（第一条写在标题，其余写在原因行末尾） */
  signals: z.array(riskSignalHitSchema),
  /**
   * 那封来信命中重复联系时：它之前我方最近一封结论性回复的发出时刻（I29 ① 原因行括注「（上次结论性回复 09-08）」，合并期待办 14）；
   * 没命中重复联系不给
   */
  lastConclusiveReplyAt: z.iso.datetime({ offset: true }).optional(),
});
export type InboxHandoff = z.infer<typeof inboxHandoffSchema>;

export interface HandoffBanner {
  readonly tone: BannerTone;
  readonly title: string;
  readonly detail: string;
  /** detail 里要加粗的一段 [起, 止)（原文片段里命中的词）；没有为空 */
  readonly strong?: readonly [number, number];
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
function unprocessableDetail(signal: RiskSignalHit | undefined): string {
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

/** 美元金额：整数不带小数（$386），有角分的照写（$350.50） */
export function usdText(amount: string | number): string {
  const value = typeof amount === 'number' ? amount.toFixed(2) : amount;
  return `$${value.endsWith('.00') ? value.slice(0, -3) : value}`;
}

/** 原因行：几段文字依次拼起来，记下加粗的那段的位置 */
class DetailLine {
  private text = '';
  private range: readonly [number, number] | undefined;

  add(text: string): this {
    this.text += text;
    return this;
  }

  bold(text: string): this {
    this.range = [this.text.length, this.text.length + text.length];
    this.text += text;
    return this;
  }

  done(): Pick<HandoffBanner, 'detail' | 'strong'> {
    return { detail: this.text, ...(this.range ? { strong: this.range } : {}) };
  }
}

/**
 * 「原文「…」· 来源 · 其余几项」：命中的词加粗；来源为代码或规则判的不写；片段后面紧跟「· 」，其余之间「 · 」
 * （TicketEscalated「原文「…<b>dejar una reseña negativa</b>」· 关键词规则与模型 · 09-10 11:15」）
 */
function quotedLine(hit: RiskSignalHit, rest: readonly (string | null)[]): DetailLine {
  const line = new DetailLine().add('原文「');
  if (hit.highlight) {
    const [start, end] = hit.highlight;
    line
      .add(hit.excerpt.slice(0, start))
      .bold(hit.excerpt.slice(start, end))
      .add(hit.excerpt.slice(end));
  } else {
    line.add(hit.excerpt);
  }
  line.add('」');
  const parts = [riskHitSourceLabels[hit.source], ...rest].filter((part): part is string =>
    Boolean(part),
  );
  return parts.length > 0 ? line.add(`· ${parts.join(' · ')}`) : line;
}

/** 「另：」里一条命中的写法 */
function otherWords(hit: RiskSignalHit): string {
  if (hit.code === 'platform_risk' && hit.topic) return `平台风险 · ${hit.topic}`;
  if (hit.code === 'repeat_contact') return `重复联系 ${hit.repeatCount ?? 2} 次`;
  return riskSignalLabels[hit.code];
}

/** 到达时刻的「09-10 11:15」（北京时间） */
const dayClock = (at: string) => businessDateTime(new Date(at)).slice(5, 16);

/** 日期的「09-08」（北京时间） */
const monthDay = (at: string) => businessDateTime(new Date(at)).slice(5, 10);

/** 标题那一条的色调、标题与原因行 */
function riskHead(
  hit: RiskSignalHit,
  handoff: InboxHandoff,
): { tone: BannerTone; title: string; line: DetailLine } {
  const at = handoff.at;
  switch (hit.code) {
    case 'platform_risk':
      return {
        tone: 'danger',
        title: `命中风险信号：平台风险${hit.topic ? ` · ${hit.topic}` : ''} · 已转人工`,
        line: quotedLine(hit, [at ? dayClock(at) : null]),
      };
    case 'safety_incident':
      return {
        tone: 'danger',
        title: '安全事故 · 已转人工，已通知客服主管与售后负责人',
        line: quotedLine(hit, ['已打系统标签「安全事故」，坐席不能去掉；不起草']),
      };
    case 'injection_suspected':
      return {
        tone: 'danger',
        title: '疑似提示注入 · 已转人工',
        line: quotedLine(hit, ['原文片段已写入审计；不起草']),
      };
    case 'human_requested':
      return { tone: 'warning', title: '要求真人 · 已转人工', line: quotedLine(hit, []) };
    case 'repeat_contact': {
      const count = hit.repeatCount ?? 2;
      const last = handoff.lastConclusiveReplyAt;
      return {
        tone: 'warning',
        title: `重复联系 ${count} 次 · 已转人工`,
        line: new DetailLine().add(
          `同一问题第 ${count + 1} 次来信${last ? `（上次结论性回复 ${monthDay(last)}）` : ''}`,
        ),
      };
    }
    case 'high_value': {
      const value = hit.highValue;
      const basis = value?.basis === 'order' ? '订单金额' : '累计消费';
      return {
        tone: 'warning',
        title: '高价值 · 已转人工',
        line: new DetailLine().add(
          value
            ? `${basis} ${usdText(value.amountUsd)}，超过阈值 ${usdText(value.thresholdUsd)}`
            : '',
        ),
      };
    }
    case UNPROCESSABLE_SIGNAL:
      return {
        tone: 'info',
        title: '无法处理的内容 · 已转人工',
        line: new DetailLine().add(unprocessableDetail(hit)),
      };
  }
}

/**
 * 因风险信号转人工的横幅（I29 ①、TicketEscalated；第 16 张）：标题一行 + 原因一行。同一封命中几条时，优先级最高的一条（服务端已排好，
 * 第一条）写在标题，其余写在原因行末尾「；另：……」；工单的重复联系次数为 1（只升了一级、没有拦截）时也写进「另：」（原型「另：重复联系
 * 1 次」）。平台风险照 P03 画板，其余照 I29 ①：安全事故、疑似提示注入为危险色，要求真人、重复联系、高价值为警示色，无法处理的内容为
 * 信息色。重复联系的原因行括注「（上次结论性回复 09-08）」（第 14 张接上；那封之前我方最近一封结论性回复，服务端给出）；
 * 「· 已预先起草参考草稿」「查看参考草稿」随第 21 张，接上之前不写
 */
function riskSignalBanner(handoff: InboxHandoff, repeatContactCount: number): HandoffBanner | null {
  if (handoff.reason !== 'risk_signal') return null;
  const [top, ...rest] = handoff.signals;
  if (!top) return null;
  const head = riskHead(top, handoff);
  const others = rest.map(otherWords);
  if (!handoff.signals.some((hit) => hit.code === 'repeat_contact') && repeatContactCount >= 1) {
    others.push(`重复联系 ${repeatContactCount} 次`);
  }
  if (others.length > 0) head.line.add(`；另：${others.join('、')}`);
  return { tone: head.tone, title: head.title, ...head.line.done() };
}

/**
 * P03 中栏顶部的转人工原因横幅（I29 ①）：每种系统原因一种写法，共用组件 HandoffBanner 只调这一个入口。
 * 短路的几种（第 15 张）先判，其余风险信号（第 16 张）其次；意图规则等其余写法随第 18 张补进这里。不显示横幅的为 null。
 * repeatContactCount：工单的重复联系次数（P03 工单头，第 14 张接上真实计数）
 */
export function handoffBanner(
  handoff: InboxHandoff,
  options: { readonly repeatContactCount?: number } = {},
): HandoffBanner | null {
  return shortCircuitBanner(handoff) ?? riskSignalBanner(handoff, options.repeatContactCount ?? 0);
}
