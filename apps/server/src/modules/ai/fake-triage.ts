import type { Intent } from '@forcome/contracts';
import { LETTER_SEGMENT } from './prompts/context';
import type { TriageOutput } from './prompts/triage';
import { detectLanguage } from './reply-rules';

/*
 * 开发、e2e 与截图里 Fake 模型的分诊应答（合并期待办 18）：照提示词里那封来信的内容给意图、情绪、语言、期限与风险信号，原文片段都
 * 逐字摘自来信——收件箱的意图、AI 分析卡、转人工原因才与来信对得上。几条英语、西班牙语的词规则，只管 Fake，真实网关由模型判；
 * 测试要别的应答用 FakeModels.script。不会抛错：认不出的按「产品咨询、不确定」。
 */

/** 主意图按这个顺序取第一个对上的，次意图取后面另一句话里对上的 */
const INTENT_RULES: readonly (readonly [Intent, RegExp])[] = [
  [
    'wholesale_partnership',
    /\b(wholesale|bulk|distributor|reseller|partnership)\b|mayoreo|distribuidor/i,
  ],
  ['invoice_receipt', /\b(invoice|receipt)\b|\bfactura\b|\brecibo de\b/i],
  [
    'order_change',
    /\b(change|update)\b.{0,20}\b(address|order)\b|\bcancel\b.{0,12}\border\b|cambiar.{0,12}direcci|cancelar.{0,12}pedido/i,
  ],
  ['return_refund', /\b(refund|return it|money back)\b|reembolso|devoluci|devuelvan|devolver/i],
  [
    'not_received',
    /\b(package|order|parcel)\b.{0,12}\blost\b|hasn['’]t (updated|arrived|moved)|\b(never|not|didn['’]t) (arrived?|received?)\b|\bdays late\b|no (ha llegado|recib|llega)|sin llegar|lleva más de/i,
  ],
  [
    'arrival_issue',
    /\barrived (crushed|broken|damaged)\b|\bwrong (colou?r|item|model)\b|\bmissing (a )?(part|item)|llegó (rot|dañad)|equivocad|\best[áa] rot[ao]\b/i,
  ],
  [
    'product_issue',
    /\b(doesn['’]t|does not|won['’]t|not) (work|working|charge|turn on)\b|\bloses suction\b|\bsuction dropped\b|\bsmok(e|ing)\b|dejó de funcionar|no (funciona|carga|enciende)/i,
  ],
  [
    'warranty_parts',
    /\b(warranty|spare|replacement (filter|battery|hose|part))\b|garantía|repuesto/i,
  ],
  ['review_feedback', /\b(review|feedback|rating)\b|reseña|opinión/i],
  ['order_status', /\b(tracking|shipped|when will|where is)\b|rastreo|dónde está|cuándo llega/i],
  ['purchase_inquiry', /\b(price|discount|in stock|do you ship)\b|precio|descuento|disponible/i],
  ['product_inquiry', /\b(fit|compatible|socket|how often)\b|cada cuánto|\bfiltro\b/i],
];

/** 能作次意图的：问物流、问产品这类顺带一提的不算 */
const SECONDARY_INTENTS: readonly Intent[] = [
  'return_refund',
  'not_received',
  'arrival_issue',
  'warranty_parts',
  'invoice_receipt',
];

const NEGATIVE =
  /\b(lost|crushed|cracked|broken|damaged|wrong|late|smok(e|ing)|disappointed|terrible|unacceptable|angry|hasn['’]t updated|negative review|never (arrived|received))\b|\brot[ao]\b|negativa|sin llegar|dejó de funcionar/i;
const POSITIVE = /\b(thank you|thanks|love|great|perfect)\b|gracias|encanta/i;

const WEEKDAYS: Readonly<Record<string, TriageOutput['deadline']['weekday']>> = {
  monday: 'monday',
  lunes: 'monday',
  tuesday: 'tuesday',
  martes: 'tuesday',
  wednesday: 'wednesday',
  miércoles: 'wednesday',
  thursday: 'thursday',
  jueves: 'thursday',
  friday: 'friday',
  viernes: 'friday',
  saturday: 'saturday',
  sábado: 'saturday',
  sunday: 'sunday',
  domingo: 'sunday',
};
const WEEKDAY = new RegExp(
  `\\b(?:before|by|next|antes del?|para el)\\b[^.?!\\n]{0,30}?(${Object.keys(WEEKDAYS).join('|')})`,
  'i',
);
const IN_DAYS = /\b(?:within|en menos de|dentro de) (\d{1,2}) (?:days|días)/i;
const URGENT = /\b(urgent(ly)?|asap|right away|urgente|cuanto antes)\b/i;

/** 关键词清单里没有的说法：演示「模型判定」的风险信号 */
const MODEL_RISKS: readonly (readonly [
  TriageOutput['riskSignals'][number]['signal'],
  TriageOutput['riskSignals'][number]['topic'],
  RegExp,
])[] = [
  ['human_requested', null, /\b(someone|somebody) (from your team )?(to )?(phone|ring) me\b/i],
  ['platform_risk', '拒付', /\bmy (bank|card company)\b.{0,30}\b(reverse|take back)\b/i],
];

/** 提示词里的来信：不可信段是 JSON 编码的一个字符串 */
function letterOf(user: string): string {
  const tag = LETTER_SEGMENT.name;
  const segment = new RegExp(`<${tag}>\\n([\\s\\S]*)\\n</${tag}>`).exec(user)?.[1];
  if (!segment) return '';
  try {
    const value: unknown = JSON.parse(segment);
    return typeof value === 'string' ? value : '';
  } catch {
    return '';
  }
}

const firstOf = (sentences: readonly string[], pattern: RegExp) => {
  const hits = sentences.filter((s) => pattern.test(s));
  // 问句最能说明客户要什么
  return hits.find((s) => s.endsWith('?')) ?? hits[0] ?? null;
};

function deadlineOf(letter: string): TriageOutput['deadline'] {
  const none = { kind: 'none', excerpt: '', date: null, weekday: null, days: null } as const;
  const weekday = WEEKDAY.exec(letter);
  if (weekday) {
    return {
      ...none,
      kind: 'weekday',
      excerpt: weekday[0],
      weekday: WEEKDAYS[weekday[1]!.toLowerCase()]!,
    };
  }
  const days = IN_DAYS.exec(letter);
  if (days) return { ...none, kind: 'in_days', excerpt: days[0], days: Number(days[1]) };
  const urgent = URGENT.exec(letter);
  return urgent ? { ...none, kind: 'urgent_no_date', excerpt: urgent[0] } : none;
}

/** 按 user 消息里的来信给一份分诊结果 */
export function fakeTriage(user: string): TriageOutput {
  const [subjectLine = '', ...rest] = letterOf(user).split('\n\n');
  const body = rest.join('\n\n').trim();
  const subject = subjectLine.replace(/^主题：/, '');
  const letter = `${body}\n${subject}`;
  // 正文在前：同一句话主题与正文里都有时取正文的
  const sentences = letter
    .split(/(?<=[.?!])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const hits = INTENT_RULES.flatMap(([intent, pattern]) => {
    const sentence = firstOf(sentences, pattern);
    return sentence ? [{ intent, sentence }] : [];
  });
  const primary = hits[0];
  const secondary = hits
    .slice(1)
    .find((h) => SECONDARY_INTENTS.includes(h.intent) && h.sentence !== primary?.sentence);
  const order = /\b\d{3}-\d{7}-\d{7}\b/.exec(body);
  return {
    primaryIntent: primary?.intent ?? 'product_inquiry',
    primaryExcerpt: primary?.sentence ?? '',
    secondaryIntent: secondary?.intent ?? 'none',
    secondaryExcerpt: secondary?.sentence ?? '',
    certainty: primary ? 'certain' : 'uncertain',
    reason: primary ? '（模拟）按来信里的说法判断' : '（模拟）来信里看不出具体诉求',
    sentiment: NEGATIVE.test(letter) ? 'negative' : POSITIVE.test(letter) ? 'positive' : 'neutral',
    language: detectLanguage(body) ?? detectLanguage(letter) ?? 'en',
    deadline: deadlineOf(letter),
    riskSignals: MODEL_RISKS.flatMap(([signal, topic, pattern]) => {
      const excerpt = firstOf(sentences, pattern);
      return excerpt ? [{ signal, topic, excerpt }] : [];
    }),
    missingFacts:
      order && user.includes('没有关联订单') ? [{ type: 'order_number', excerpt: order[0] }] : [],
    customerMaterials: primary?.intent === 'arrival_issue' ? ['photo'] : [],
    reportsNotReceived: /\b(never|not|didn['’]t) received?\b|no recib/i.test(letter),
  };
}
