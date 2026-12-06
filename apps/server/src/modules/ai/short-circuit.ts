import type { TicketSource, UnprocessableKind } from '@forcome/contracts';
import EmailReplyParser from 'email-reply-parser';
import { detectLetterLanguage, SUPPORTED_LETTER_LANGUAGES } from './language';

/*
 * 流水线 ① 短路的判定（规格 4.1 ①、PRD 7.3 表下「非业务消息与规则短路」，合并期待办 15）：纯函数，计算 ① 用，不进模型。
 * 只判建了工单、进了流水线的来信：
 * - 生产厂与其他供应商的来信（channel 按来源规则表识别的来源）→ 转人工，原因写来源（R-FT-06、E-27、AC-TK-20）；
 * - 致谢与确认（AC-TK-31）：去掉引用与签名后不超过 15 个词、全由致谢确认词组成、没有问号与附件 → 标记无需回复、工单转已解决。
 *   工单里还有别的未回复来信（例如先问了问题、几分钟后又补一句谢谢）时不短路：转已解决会把前一封的问题漏掉，交给后面的步骤；
 * - 无法处理的内容（E-16、R-LG-02、AC-AI-42）：只有附件没有正文、正文乱码、英西以外且语言检测把握高 → 按风险信号转人工，不起草。
 * 平台通知、营销、退信在入库时归档，客户的自动回复在归并时追加（channel、ticket），都不会走到这里。
 * 引用与签名用 email-reply-parser 剥（crisp-oss，MIT，没有依赖，3.0 起正则都是线性的；选型见待办 15 Comments）：它认「On … wrote:」
 * 「El … escribió:」等引用头、「>」引用、Outlook 的原信分隔线、「--」与「Sent from my iPhone」类签名；末尾单独一行的署名
 * （发件人自己的名字）它认不出，判致谢时按发件人显示名去掉。
 */

/** 致谢与确认最多几个词（AC-TK-31） */
export const THANKS_MAX_WORDS = 15;

/**
 * 致谢与确认词（英语、西班牙语，小写、去掉撇号）：致谢、确认收到、礼貌的收尾，以及「for your help」「por la información」这类
 * 致谢句里的虚词。不收否定词与疑问词：夹着别的词（「wrong」「not」「cuándo」）就交给模型判
 */
const THANKS_WORDS = new Set(
  [
    // 英语
    'thanks thank thankyou thx tks ty tysm you u so very much many a lot lots million again',
    'got it its ok okay k kk great perfect received appreciate appreciated cheers awesome cool',
    'noted understood will do sounds good alright all right fine sure yes yep yeah excellent',
    'wonderful nice lovely brilliant super gotcha roger confirmed confirm i we have that thats',
    'works set the info information for your help support quick fast reply response kind kindly',
    'regards best sincerely warm wishes day all received this',
    // 西班牙语
    'gracias muchas muchísimas muchisimas mil muy amable amables ok vale perfecto perfecta',
    'recibido recibida recibí recibi entendido entendida de acuerdo excelente genial listo lista',
    'bien bueno buena buenísimo buenisimo todo claro sí si por su tu la el lo información',
    'informacion ayuda respuesta rápida rapida saludos saludo un quedo atento atenta enterado',
    'enterada confirmado estupendo buen día dia agradezco agradecido agradecida mucho súper',
    'igualmente ya llegó llego atentamente cordialmente',
  ]
    .join(' ')
    .split(/\s+/),
);

const QUESTION = /[?¿？]/;
const WORD = /[\p{L}\p{N}]+(?:['’][\p{L}]+)*/gu;

/** 正文去掉引用与签名后客户这次写的部分（去掉首尾空白） */
export function visibleReply(body: string): string {
  const text = body.replace(/\r\n?/g, '\n');
  return new EmailReplyParser().read(text).getVisibleText().trim();
}

function wordsOf(text: string): string[] {
  return (text.normalize('NFC').toLowerCase().match(WORD) ?? []).map((w) => w.replace(/['’]/g, ''));
}

/**
 * 去掉引用与签名后的文字是不是只有致谢与确认（AC-TK-31 的词数、用词、问号三条；附件由调用方判）。
 * 发件人显示名里的词（末尾的署名）不算词
 */
export function isThanksOnly(visible: string, senderName: string): boolean {
  if (QUESTION.test(visible)) return false;
  const name = new Set(wordsOf(senderName));
  const words = wordsOf(visible).filter((w) => !name.has(w));
  if (words.length === 0 || words.length > THANKS_MAX_WORDS) return false;
  return words.every((w) => THANKS_WORDS.has(w));
}

/** 编码错位（UTF-8 按 Latin-1 或 Windows-1252 读）常见的两三个字符的组合 */
const MOJIBAKE = /[ÃÂ][\u0080-¿¡-¿]|â€[\u0080-¿‘-›™œ]|ï¿½/g;
/** 控制字符（C0、C1）；制表、换行、回车是空白，判之前已去掉 */
const CONTROL = /\p{Cc}/u;
const BASE64_RUN = /^[A-Za-z0-9+/=]{40,}$/;

/**
 * 正文是不是乱码：替换字符（U+FFFD）与控制字符占比高，或编码错位（「dÃ³nde」）多处，或大半是没解开的 base64 大段。
 * 自写：npm 上没有维护中的「乱码判定」库，规则只有几条
 */
export function isGarbled(text: string): boolean {
  const chars = [...text.replace(/\s+/g, '')];
  if (chars.length < 8) return false;
  const replacement = chars.filter((ch) => ch === '�').length;
  const control = chars.filter((ch) => CONTROL.test(ch)).length;
  const mojibake = text.match(MOJIBAKE)?.length ?? 0;
  if (replacement >= 5 || mojibake >= 3) return true;
  if ((replacement + control + mojibake * 2) / chars.length >= 0.1) return true;
  const base64 = text
    .split(/\s+/)
    .filter((token) => BASE64_RUN.test(token))
    .reduce((sum, token) => sum + token.length, 0);
  return base64 / chars.length >= 0.5;
}

/** 片段取正文开头这么多个字符（横幅与审计里的原文片段） */
const EXCERPT_CHARS = 60;

function excerptOf(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > EXCERPT_CHARS ? `${flat.slice(0, EXCERPT_CHARS)}…` : flat;
}

/** 计算 ① 判短路要看的一封来信（流水线的前置快照里取） */
export interface ShortCircuitLetter {
  /** 来源（channel 识别）：客户 / 生产厂 / 其他供应商 */
  readonly source: TicketSource;
  /** 显示的正文（channel 的 displayBody：纯文本优先，经平台中转的只取客户的留言） */
  readonly body: string;
  /** 发件人显示名（客户渠道身份的名字）：判致谢时去掉署名 */
  readonly senderName: string;
  /** 附件个数（含内嵌图片） */
  readonly attachmentCount: number;
  /** 工单里除这封以外还有未回复来信（1.4） */
  readonly otherUnreplied: boolean;
}

export type ShortCircuit =
  | { readonly kind: 'supplier'; readonly reason: 'producer' | 'other_supplier' }
  | { readonly kind: 'thanks' }
  | {
      readonly kind: 'unprocessable';
      readonly detail: UnprocessableKind;
      /** 英西以外的语言（把握高时）；其余为 null */
      readonly language: string | null;
      /** 原文片段（正文开头）；只有附件的为空串 */
      readonly excerpt: string;
    };

/** 一封来信在 ① 短路的结果；不短路（进 ②）为 null */
export function shortCircuitOf(letter: ShortCircuitLetter): ShortCircuit | null {
  if (letter.source !== 'customer') return { kind: 'supplier', reason: letter.source };
  const visible = visibleReply(letter.body);
  if (isGarbled(visible)) {
    return {
      kind: 'unprocessable',
      detail: 'garbled',
      language: null,
      excerpt: excerptOf(visible),
    };
  }
  if (!/[\p{L}\p{N}]/u.test(visible)) {
    return letter.attachmentCount > 0
      ? { kind: 'unprocessable', detail: 'attachments_only', language: null, excerpt: '' }
      : null;
  }
  if (
    letter.attachmentCount === 0 &&
    !letter.otherUnreplied &&
    isThanksOnly(visible, letter.senderName)
  ) {
    return { kind: 'thanks' };
  }
  const detected = detectLetterLanguage(visible);
  if (
    detected.confident &&
    detected.language &&
    !SUPPORTED_LETTER_LANGUAGES.includes(detected.language)
  ) {
    return {
      kind: 'unprocessable',
      detail: 'unsupported_language',
      language: detected.language,
      excerpt: excerptOf(visible),
    };
  }
  return null;
}
