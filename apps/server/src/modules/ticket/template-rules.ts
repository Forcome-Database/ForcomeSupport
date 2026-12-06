import {
  hostAllowed,
  linkHost,
  parseLinkUrl,
  TEMPLATE_BODY_MAX,
  TEMPLATE_NAME_MAX,
  templateMessages,
  templateVariables,
  linkMessages,
  type FieldErrors,
  type TemplateInput,
} from '@forcome/contracts';

/*
 * 模板保存时的检查（PRD 设置 · 模板「校验」、K24；合并期待办 12）：
 * - 名称与正文必填（有长度上限）；正文里的变量只能是 {客户名} {订单号} {店铺名}；
 * - 进展回复不得含承诺、金额与具体时刻（R-SL-05、R-LG-04「进展回复不写具体时刻」；K24 本例「by Friday」报「进展回复不得含具体时刻：
 *   「by Friday」」）：按英语、西班牙语的常见写法判（星期、今天明天、几小时几天内、钟点与日期；货币符号与币种；退款、补发、保证一类的承诺），
 *   标出第一处；判不了的交第 22、24 张起草进展回复时的回复检查；
 * - 渠道含亚马逊时只允许纯文字（K24「渠道含亚马逊时按纯文字保存，插入链接置灰。」）：正文不能有链接；
 * - 只发邮件的模板（渠道为 Shopify）里的链接要在白名单里（对模板适用的每个店铺都生效的域名，E-22）。
 * 错误按字段（name、body）一次列全，写在字段下方。
 */

/** 具体时刻（R-SL-05、R-LG-04） */
const TIME_PATTERNS: readonly RegExp[] = [
  /\b(?:by|on|before|until|till|this|next|coming)\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|weekend|week|tomorrow|tonight|today|end of (?:the )?(?:day|week))\b/i,
  /\b(?:today|tonight|tomorrow)\b/i,
  /\b(?:within|in)\s+(?:\d+|one|two|three|a few|24|48|72)\s+(?:business\s+|working\s+)?(?:hours?|days?|weeks?)\b/i,
  /\b\d{1,2}(?::\d{2})?\s?(?:am|pm)\b/i,
  /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2}\b/i,
  /\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/,
  /\b(?:el|para el|antes del?|hasta el|este|próximo)\s+(?:lunes|martes|miércoles|jueves|viernes|sábado|domingo|fin de semana)\b/iu,
  /\b(?:hoy|esta noche|mañana)\b/iu,
  /\b(?:en|dentro de)\s+(?:\d+|uno|una|dos|tres|unas?\s+pocas?)\s+(?:horas?|días?|semanas?)(?:\s+hábiles)?\b/iu,
];

/** 金额（R-SL-05） */
const AMOUNT_PATTERNS: readonly RegExp[] = [
  /(?:US|MX|CA|C)?\$\s?\d[\d,]*(?:\.\d+)?/i,
  /\b\d[\d,]*(?:\.\d+)?\s?(?:usd|mxn|cad|dollars?|pesos?|d[oó]lares)\b/iu,
  /\b\d+(?:\.\d+)?\s?%/,
];

/** 承诺（R-SL-05）：退款、补发、赔偿、保证这一类 */
const PROMISE_PATTERNS: readonly RegExp[] = [
  /\b(?:we|i)(?:'ll| will| shall)\s+(?:refund|replace|reimburse|compensate|ship|send you a (?:replacement|new)|cover)\b/i,
  /\b(?:guarantee[ds]?|promise[ds]?|full refund|free replacement)\b/i,
  /\b(?:le\s+)?(?:reembolsaremos|reemplazaremos|enviaremos|compensaremos|garantizamos|prometemos)\b/iu,
];

const VARIABLE_PATTERN = /\{[^{}\s]{1,20}\}/g;
const URL_IN_TEXT =
  /\b(?:https?:\/\/|www\.)[^\s<>()]+|\b(?:[a-z0-9-]+\.)+(?:com|net|org|io|co|us|mx|ca|info|shop|store|me|ly|link)\b(?:\/[^\s<>()]*)?/gi;

function firstMatch(text: string, patterns: readonly RegExp[]): string | null {
  let best: { index: number; text: string } | null = null;
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (match && (!best || match.index < best.index)) best = { index: match.index, text: match[0] };
  }
  return best?.text.trim() ?? null;
}

/** 进展回复的正文：标出第一处具体时刻、金额或承诺；没有为 null */
export function progressBodyError(body: string): string | null {
  const time = firstMatch(body, TIME_PATTERNS);
  if (time) return templateMessages.progressTime(time);
  const amount = firstMatch(body, AMOUNT_PATTERNS);
  if (amount) return templateMessages.progressAmount(amount);
  const promise = firstMatch(body, PROMISE_PATTERNS);
  if (promise) return templateMessages.progressPromise(promise);
  return null;
}

/** 正文里的链接（含裸域名） */
export function linksInText(text: string): string[] {
  return [...text.matchAll(URL_IN_TEXT)].map((match) => match[0]);
}

/** 模板的字段错误（见文件头）；domains 为对模板适用的每个店铺都生效的白名单域名 */
export function templateInputErrors(input: TemplateInput, domains: readonly string[]): FieldErrors {
  const errors: FieldErrors = {};
  const name = input.name.trim();
  const body = input.body.trim();
  if (!name) errors.name = templateMessages.nameRequired;
  else if (name.length > TEMPLATE_NAME_MAX) errors.name = templateMessages.nameTooLong;
  if (!body) {
    errors.body = templateMessages.bodyRequired;
    return errors;
  }
  if (body.length > TEMPLATE_BODY_MAX) {
    errors.body = templateMessages.bodyTooLong;
    return errors;
  }
  const unknown = [...body.matchAll(VARIABLE_PATTERN)]
    .map((match) => match[0])
    .find((variable) => !(templateVariables as readonly string[]).includes(variable));
  if (unknown) {
    errors.body = templateMessages.unknownVariable(unknown);
    return errors;
  }
  const links = linksInText(body);
  if (links.length > 0 && input.scope.platform !== 'shopify') {
    errors.body = templateMessages.plainTextOnly(links[0]!);
    return errors;
  }
  const outside = links.find((link) => {
    const url = parseLinkUrl(link);
    return !url || !hostAllowed(url.hostname, domains);
  });
  if (outside) {
    const url = parseLinkUrl(outside);
    errors.body = url ? linkMessages.notWhitelisted(linkHost(url)) : linkMessages.invalidUrl;
    return errors;
  }
  if (input.purpose === 'progress') {
    const error = progressBodyError(body);
    if (error) errors.body = error;
  }
  return errors;
}

/** 代入变量：{客户名} {订单号} {店铺名}；没有订单号的留着变量，坐席自己改 */
export function fillTemplate(
  body: string,
  values: {
    readonly customerName: string;
    readonly orderNumber: string | null;
    readonly storeName: string;
  },
): string {
  return body
    .replaceAll('{客户名}', values.customerName)
    .replaceAll('{店铺名}', values.storeName)
    .replaceAll('{订单号}', values.orderNumber ?? '{订单号}');
}
