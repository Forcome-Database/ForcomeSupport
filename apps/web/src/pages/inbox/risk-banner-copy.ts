import {
  riskHitSourceLabels,
  riskSignalLabels,
  type InboxRiskHandoff,
  type RiskSignalHit,
} from '@forcome/contracts';
import { formatDayClock } from '@/lib/channel';

/*
 * P03 转人工原因横幅的风险信号部分（原型 TicketEscalated 中栏顶部、StatesInboxAI I29 ①；合并期待办 16，协调者 2026-12-06 定写法）：
 * 标题一行 + 原因一行。同一封命中几条时，优先级最高的一条（服务端已排好，第一条）写在标题，其余写在原因行末尾「；另：……」；
 * 工单的重复联系次数为 1（只升了一级、没有拦截）时也写进「另：」（原型「另：重复联系 1 次」）。
 * - 平台风险照 P03 画板：「命中风险信号：平台风险 · 差评威胁 · 已转人工」/「原文「…<b>…</b>」· 关键词规则与模型 · 09-10 11:15」；
 * - 其余照 I29 ①：安全事故、疑似提示注入为危险色，要求真人、重复联系、高价值为警示色；无法处理的内容（第 15 张判）为信息色。
 * 「· 已预先起草参考草稿」「查看参考草稿」随第 21 张、「（上次结论性回复 09-08）」随第 14 张，接上之前不写；按订单金额判的高价值
 * 「订单金额 $X，超过阈值 $300」原型没画，登记在 docs/agents/prototype.md。
 * 原文片段里命中的词加粗（segments 里 strong），来源为代码或规则判的不写来源。
 */

export type RiskBannerTone = 'danger' | 'warning' | 'info';

/** 原因行的一段文字；strong 为命中的词（加粗） */
export interface RiskBannerSegment {
  readonly text: string;
  readonly strong?: boolean;
}

export interface RiskBannerCopy {
  readonly tone: RiskBannerTone;
  readonly title: string;
  readonly description: readonly RiskBannerSegment[];
}

/** 美元金额：整数不带小数（$386），有角分的照写（$350.50） */
export function usdText(amount: string | number): string {
  const value = typeof amount === 'number' ? amount.toFixed(2) : amount;
  return `$${value.endsWith('.00') ? value.slice(0, -3) : value}`;
}

/** 「原文「…」」：命中的词加粗 */
function quoted(hit: RiskSignalHit): RiskBannerSegment[] {
  const { excerpt, highlight } = hit;
  if (!highlight) return [{ text: `原文「${excerpt}」` }];
  const [start, end] = highlight;
  return [
    { text: `原文「${excerpt.slice(0, start)}` },
    { text: excerpt.slice(start, end), strong: true },
    { text: `${excerpt.slice(end)}」` },
  ];
}

/** 来源（关键词规则 / 模型 / 关键词规则与模型）；代码或规则判的为 null */
function sourceOf(hit: RiskSignalHit): string | null {
  return riskHitSourceLabels[hit.source];
}

/** 原文片段之后的几项：「」· 关键词规则 · 09-10 11:15」（片段后面紧跟「· 」，其余之间「 · 」） */
function afterQuote(hit: RiskSignalHit, rest: readonly (string | null)[]): RiskBannerSegment[] {
  const parts = [sourceOf(hit), ...rest].filter((part): part is string => Boolean(part));
  return [...quoted(hit), ...(parts.length > 0 ? [{ text: `· ${parts.join(' · ')}` }] : [])];
}

/** 「另：」里一条命中的写法 */
function otherWords(hit: RiskSignalHit): string {
  if (hit.code === 'platform_risk' && hit.topic) return `平台风险 · ${hit.topic}`;
  if (hit.code === 'repeat_contact') return `重复联系 ${hit.repeatCount ?? 2} 次`;
  return riskSignalLabels[hit.code];
}

/** 标题那一条的标题、色调与原因行 */
function headOf(hit: RiskSignalHit, at: string): RiskBannerCopy {
  switch (hit.code) {
    case 'platform_risk':
      return {
        tone: 'danger',
        title: `命中风险信号：平台风险${hit.topic ? ` · ${hit.topic}` : ''} · 已转人工`,
        description: afterQuote(hit, [formatDayClock(at)]),
      };
    case 'safety_incident':
      return {
        tone: 'danger',
        title: '安全事故 · 已转人工，已通知客服主管与售后负责人',
        description: afterQuote(hit, ['已打系统标签「安全事故」，坐席不能去掉；不起草']),
      };
    case 'injection_suspected':
      return {
        tone: 'danger',
        title: '疑似提示注入 · 已转人工',
        description: afterQuote(hit, ['原文片段已写入审计；不起草']),
      };
    case 'human_requested':
      return { tone: 'warning', title: '要求真人 · 已转人工', description: afterQuote(hit, []) };
    case 'repeat_contact': {
      const count = hit.repeatCount ?? 2;
      return {
        tone: 'warning',
        title: `重复联系 ${count} 次 · 已转人工`,
        description: [{ text: `同一问题第 ${count + 1} 次来信` }],
      };
    }
    case 'high_value': {
      const value = hit.highValue;
      const basis = value?.basis === 'order' ? '订单金额' : '累计消费';
      return {
        tone: 'warning',
        title: '高价值 · 已转人工',
        description: value
          ? [
              {
                text: `${basis} ${usdText(value.amountUsd)}，超过阈值 ${usdText(value.thresholdUsd)}`,
              },
            ]
          : [],
      };
    }
    case 'unprocessable_content':
      return {
        tone: 'info',
        title: '无法处理的内容 · 已转人工',
        description: [{ text: '不起草' }],
      };
  }
}

/** 横幅的写法；没有命中为 null */
export function riskBannerCopy(
  handoff: InboxRiskHandoff,
  repeatContactCount: number,
): RiskBannerCopy | null {
  const [top, ...rest] = handoff.hits;
  if (!top) return null;
  const head = headOf(top, handoff.at);
  const others = rest.map(otherWords);
  const repeatHit = handoff.hits.some((hit) => hit.code === 'repeat_contact');
  if (!repeatHit && repeatContactCount >= 1) others.push(`重复联系 ${repeatContactCount} 次`);
  if (others.length === 0) return head;
  return {
    ...head,
    description: [...head.description, { text: `；另：${others.join('、')}` }],
  };
}
