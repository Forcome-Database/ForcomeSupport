import type { Site } from '@forcome/contracts';
import { findOrderStore } from '../channel';
import { SYSTEM_STORE_SCOPE, type DbExecutor } from '../core';
import { findMirroredOrder } from '../order';
import type { KnowledgeTicket } from '../ticket';
import { orderNumbersIn, phoneNumbersIn } from './reply-rules';

/*
 * 沉淀进知识库的问答里不许带客户的个人信息（R-KB-03 的 FAQ 候选；合并期待办 20，协调者 2026-12-11 定）：姓名、订单号、地址、邮箱，
 * 另加电话、物流单号与工单号。两路一起查：
 * - 这位客户的：姓名、写信的地址、订单号，与订单镜像里的收件人、地址、邮编、电话、物流单号，原样出现就算；
 * - 看样子像的：邮箱、平台订单号（亚马逊 3-7-7、Shopify #数字）、有效电话号码（libphonenumber-js，同回复检查）、街道地址、物流单号。
 * 模型起草的查出来就让它重写一次，还有就不提议；坐席提交的写在字段下，请他们去掉。
 */

/** 这位客户已知的个人信息 */
export interface KnownPersonalInfo {
  readonly site: Site;
  readonly names: readonly string[];
  readonly emails: readonly string[];
  readonly orderNumbers: readonly string[];
  readonly trackingNumbers: readonly string[];
  /** 收件地址的街道、邮编 */
  readonly addresses: readonly string[];
  readonly phones: readonly string[];
}

/**
 * 模型交来的问答带个人信息时带回去的理由开头，后接 personalInfoWords（「姓名「Oliver」、订单号「…」」）；Fake 模型照这段找出要去掉的词
 * （fake-model.ts），与真实模型收到理由后改写的做法一致
 */
export const PERSONAL_INFO_RETRY = '问答里有客户的个人信息：';

export const personalInfoKinds = [
  '姓名',
  '订单号',
  '工单号',
  '邮箱',
  '电话',
  '地址',
  '物流单号',
] as const;
export type PersonalInfoKind = (typeof personalInfoKinds)[number];

export interface PersonalInfoHit {
  readonly kind: PersonalInfoKind;
  readonly text: string;
}

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const TICKET_NUMBER = /\bT-\d{8}-\d{4}\b/gi;
/** UPS、邮政小包与 12 位以上的纯数字单号 */
const TRACKING = /\b1Z[0-9A-Z]{16}\b|\b[A-Z]{2}\d{9}[A-Z]{2}\b|\b\d{12,}\b/g;
/** 门牌号 + 街名 + 路型（美加），与 Calle / Avenida（墨）、邮政信箱 */
const STREET =
  /\b\d{1,6}\s+(?:[A-Z][\w.'-]*\s+){1,4}(?:St|Street|Ave|Avenue|Rd|Road|Blvd|Boulevard|Dr|Drive|Ln|Lane|Ct|Court|Pl|Place|Pkwy|Parkway|Hwy|Highway|Cir|Circle|Ter|Terrace)\b\.?|\b(?:Calle|Avenida|Av\.)\s+\S+(?:\s+\S+){0,3}\s+\d+|\bP\.?\s?O\.?\s?Box\s+\d+/g;

/** 平台代写的、不是真人名字的客户名 */
const PLACEHOLDER_NAMES = new Set([
  'amazon',
  'customer',
  'buyer',
  'guest',
  'cliente',
  'shopify',
  'forcome',
  'support',
  'service',
  'store',
]);

function occursIn(text: string, value: string): boolean {
  const needle = value.trim();
  return needle !== '' && text.toLowerCase().includes(needle.toLowerCase());
}

/** 名字里可以单独认出人的那几段：拉丁字母 3 个以上、首字母大写，逐段按整词、分大小写找 */
function nameParts(name: string): string[] {
  return name
    .split(/\s+/)
    .filter((part) => /^\p{Lu}[\p{L}'’-]{2,}$/u.test(part))
    .filter((part) => !PLACEHOLDER_NAMES.has(part.toLowerCase()));
}

function wholeWord(text: string, word: string): boolean {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'u').test(text);
}

function matches(text: string, pattern: RegExp): string[] {
  return [...text.matchAll(pattern)].map((match) => match[0]);
}

/** 一段文字里的客户个人信息，各列一次；空数组为没有 */
export function personalInfoIn(text: string, known: KnownPersonalInfo): PersonalInfoHit[] {
  const hits = new Map<string, PersonalInfoHit>();
  const add = (kind: PersonalInfoKind, found: readonly string[]) => {
    for (const value of found) {
      // 同一段文字只按先认出的那一种列（订单号里的长数字不再算物流单号）
      const key = value.toLowerCase();
      if (![...hits.keys()].some((k) => k === key || k.includes(key))) {
        hits.set(key, { kind, text: value });
      }
    }
  };
  add('订单号', [
    ...orderNumbersIn(text),
    ...known.orderNumbers.filter((value) => occursIn(text, value)),
  ]);
  add('工单号', matches(text, TICKET_NUMBER));
  add('邮箱', [...matches(text, EMAIL), ...known.emails.filter((value) => occursIn(text, value))]);
  add('物流单号', [
    ...known.trackingNumbers.filter((value) => occursIn(text, value)),
    ...matches(text, TRACKING),
  ]);
  add('电话', [
    ...phoneNumbersIn(text, known.site),
    ...known.phones.filter((value) => occursIn(text, value)),
  ]);
  add('地址', [
    ...known.addresses.filter((value) => occursIn(text, value)),
    ...matches(text, STREET),
  ]);
  for (const name of known.names) {
    const whole = name.trim();
    const placeholder = whole
      .split(/\s+/)
      .every((part) => PLACEHOLDER_NAMES.has(part.toLowerCase()));
    if (placeholder) continue;
    if (whole.length >= 2 && (/\s/.test(whole) || !/^[\p{Script=Latin}]+$/u.test(whole))) {
      if (occursIn(text, whole)) {
        add('姓名', [whole]);
        continue;
      }
    }
    add(
      '姓名',
      nameParts(whole).filter((part) => wholeWord(text, part)),
    );
  }
  return [...hits.values()];
}

/** 「订单号「113-…」、姓名「Frank」」 */
export function personalInfoWords(hits: readonly PersonalInfoHit[]): string {
  return hits.map((hit) => `${hit.kind}「${hit.text}」`).join('、');
}

/** 收件地址里太短的一段（门牌 12、邮编缺失）不拿来比，免得处处误中 */
const MIN_ADDRESS_PART = 5;

/** 这张工单的客户已知的个人信息（订单镜像里没有那张订单的，只有工单上的） */
export async function knownPersonalInfo(
  db: DbExecutor,
  ticket: KnowledgeTicket,
): Promise<KnownPersonalInfo> {
  const store = ticket.orderNumber
    ? await findOrderStore(db, SYSTEM_STORE_SCOPE, ticket.storeId)
    : null;
  const order =
    store && ticket.orderNumber
      ? await findMirroredOrder(db, SYSTEM_STORE_SCOPE, store, { name: ticket.orderNumber })
      : null;
  const address = order?.shipAddress ?? null;
  const present = (values: readonly (string | null | undefined)[]) =>
    values.filter((value): value is string => !!value && value.trim() !== '');
  return {
    site: ticket.site,
    names: present([ticket.customerName, address?.name]),
    emails: present([...ticket.customerAddresses, order?.customerEmail]),
    orderNumbers: present([ticket.orderNumber]),
    trackingNumbers: present(order?.tracking.map((t) => t.number) ?? []),
    addresses: present([address?.address1, address?.address2, address?.zip]).filter(
      (part) => part.trim().length >= MIN_ADDRESS_PART,
    ),
    phones: present([address?.phone]),
  };
}
