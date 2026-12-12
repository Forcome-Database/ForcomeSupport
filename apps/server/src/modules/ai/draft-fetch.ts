import { knowledgeChannelOf } from '@forcome/contracts';
import { findOrderStore, producerPatterns } from '../channel';
import { SYSTEM_STORE_SCOPE } from '../core';
import { knowledgeManifest, searchKnowledge, whitelistDomainsFor } from '../knowledge';
import {
  findOrder,
  findOrdersByEmail,
  getOrderFacts,
  orderNumberOf,
  storesOfOrderNumbers,
  type MirroredOrder,
  type OrderFacts,
  type OrderFactsResult,
  type OrderStore,
} from '../order';
import { riskFactsOf, sendGuardFactsOf, type TicketRiskFacts } from '../ticket';
import type { LetterContext } from './context';
import {
  lookupFactsOf,
  replyLanguageOf,
  siteCurrency,
  SUPPLEMENT_TYPES,
  type DraftLookups,
  type DraftSnapshot,
  type LookupFact,
} from './draft-compute';
import { buildFacts, noOrderPreconditions } from './draft-facts';
import { adoptionStatsOf } from './draft-store';
import { needsOf } from './intent-flow';
import type { PipelineComputeContext } from './pipeline';
import { orderNumbersIn } from './reply-rules';
import type { RiskAssessment } from './risk-signals';
import type { TriageDecision } from './triage-decide';

/*
 * 取数（规格 4.0 N-S5、4.1 ③c ③d ③f；合并期待办 21）：两段计算中间的那一步，只读——库、订单镜像与订单事实（order.getOrderFacts，
 * asOf = 来信到达时刻）、知识检索（embed、rerank 经网关）；不写业务表。
 * - ③c 预取：意图「需要的信息」（主次意图的并集，ai/intent-flow.ts）要订单或物流的，取工单关联的订单；没关联的，按 ③a 列的缺少的事实
 *   （订单号、下单邮箱）找；物流随订单事实一起取（17TRACK 取不到的按缺依据处理，E-33）。
 * - ③f 补查：只查 ③e 新列出的（draft-compute.ts 的 supplementItems），每封最多一次。
 * - 预取与补查一样先校验（规格 4.2 左列，R-ST-07）：类型属于能查的（订单号、下单邮箱）、订单在本工单的店铺、订单的下单邮箱是本工单客户的
 *   渠道身份之一；下单邮箱也要是客户自己的。校验不过的不查（不调 getOrderFacts）、按缺依据处理，记在 lookups.rejected。
 * - ③d 知识：一律检索（意图不要知识的也给，政策是检查「不越政策」的依据）；embed 或 rerank 不可用时只用过滤结果，降级与检索清单写进
 *   调用记录（manifest）。
 * - 检查规则项要读库的（生产厂邮箱、来信与往来里出现的订单号在哪些店铺、链接白名单）也在这里备好，计算 ② 只算。
 */

/** 取订单事实的那一下（测试换成计数的，核对「别的客户的订单号不查」） */
export type OrderFactsGetter = typeof getOrderFacts;

export interface DraftFetchDeps {
  readonly orderFacts?: OrderFactsGetter;
}

/** 一条要查的缺少的事实：校验过的要查的订单，或不查的原因 */
type Resolved =
  | { readonly ok: true; readonly value: string; readonly number: string }
  | {
      readonly ok: false;
      readonly value: string;
      readonly reason: DraftLookups['rejected'][number]['reason'];
    };

const EMAIL = /[^\s@<>()"',;:]+@[^\s@<>()"',;:]+\.[a-z]{2,}/i;

/** 片段里的订单号：亚马逊 3-7-7、#1063；客户只写数字的「1063」按 Shopify 订单名补 # */
function orderNumberIn(excerpt: string): string | null {
  const found = orderNumbersIn(excerpt)[0];
  if (found) return found;
  const bare = /^#?\s*(\d{3,})$/.exec(excerpt.trim());
  return bare ? `#${bare[1]}` : null;
}

/** 校验一条（见文件头）：只读镜像，不取订单事实 */
async function resolveLookup(
  context: PipelineComputeContext,
  fact: LookupFact,
  ticket: TicketRiskFacts,
  store: OrderStore,
): Promise<Resolved> {
  const { db } = context.runtime;
  if (!SUPPLEMENT_TYPES.includes(fact.type)) {
    return { ok: false, value: fact.excerpt, reason: 'type' };
  }
  const identities = new Set(ticket.identities.map((a) => a.toLowerCase()));
  if (fact.type === 'order_email') {
    const email = EMAIL.exec(fact.excerpt)?.[0]?.toLowerCase();
    if (!email) return { ok: false, value: fact.excerpt, reason: 'not_found' };
    if (!identities.has(email)) return { ok: false, value: email, reason: 'other_customer' };
    const orders = await findOrdersByEmail(db, SYSTEM_STORE_SCOPE, { storeId: store.id, email });
    if (orders.length === 0) return { ok: false, value: email, reason: 'not_found' };
    if (orders.length > 1) return { ok: false, value: email, reason: 'ambiguous' };
    return { ok: true, value: email, number: orderNumberOf(orders[0]!) };
  }
  const number = orderNumberIn(fact.excerpt);
  if (!number) return { ok: false, value: fact.excerpt, reason: 'not_found' };
  // 先在本工单的店铺里找（镜像没有时按需补拉，与归并同一个 findOrder；Shopify 的订单名各店铺会重复，只能按店铺找）
  let own: MirroredOrder | null;
  try {
    own = await findOrder(context.runtime, context.clients, SYSTEM_STORE_SCOPE, store, {
      name: number,
    });
  } catch {
    return { ok: false, value: number, reason: 'unavailable' };
  }
  if (!own) {
    const elsewhere = (await storesOfOrderNumbers(db, [number])).get(number);
    return { ok: false, value: number, reason: elsewhere?.size ? 'other_store' : 'not_found' };
  }
  const email = own.customerEmail?.toLowerCase() ?? null;
  if (!email || !identities.has(email))
    return { ok: false, value: number, reason: 'other_customer' };
  return { ok: true, value: number, number: orderNumberOf(own) };
}

/** 按缺少的事实找订单：逐条校验，第一条校验过、取得到的就是 */
async function lookupOrder(
  context: PipelineComputeContext,
  deps: DraftFetchDeps,
  letter: LetterContext,
  facts: readonly LookupFact[],
  stage: 'prefetch' | 'supplement',
  ticket: TicketRiskFacts,
  store: OrderStore,
): Promise<{ readonly result: OrderFactsResult | null; readonly lookups: DraftLookups }> {
  const requested: DraftLookups['requested'][number][] = facts.map((f) => ({ ...f, stage }));
  const queried: string[] = [];
  const rejected: DraftLookups['rejected'][number][] = [];
  let result: OrderFactsResult | null = null;
  for (const fact of facts) {
    if (result?.status === 'ok') break;
    const resolved = await resolveLookup(context, fact, ticket, store);
    if (!resolved.ok) {
      rejected.push({ type: fact.type, value: resolved.value, reason: resolved.reason });
      continue;
    }
    queried.push(resolved.number);
    result = await getFacts(context, deps, letter, store, resolved.number);
  }
  return { result, lookups: { requested, queried, rejected } };
}

function getFacts(
  context: PipelineComputeContext,
  deps: DraftFetchDeps,
  letter: LetterContext,
  store: OrderStore,
  number: string,
): Promise<OrderFactsResult> {
  const { runtime, clients } = context;
  return (deps.orderFacts ?? getOrderFacts)(
    { db: runtime.db, clients, now: runtime.clock.now() },
    { store, ref: { name: number } },
    { asOf: letter.letter.receivedAt },
  );
}

function mergeLookups(a: DraftLookups, b: DraftLookups): DraftLookups {
  return {
    requested: [...a.requested, ...b.requested],
    queried: [...a.queried, ...b.queried],
    rejected: [...a.rejected, ...b.rejected],
  };
}

const NO_LOOKUPS: DraftLookups = { requested: [], queried: [], rejected: [] };

/** 订单事实 → 快照里订单那几项（事实段、前置条件、物流取到没有） */
function orderPart(
  letter: LetterContext,
  decision: TriageDecision,
  result: OrderFactsResult | null,
  options: { readonly from: number; readonly supplementary: boolean },
): Pick<DraftSnapshot, 'facts' | 'preconditions' | 'order' | 'tracking' | 'currency'> {
  const currency = siteCurrency(letter.store.site);
  if (!result || result.status !== 'ok') {
    return {
      facts: [],
      preconditions: noOrderPreconditions(letter.store.platform),
      order: { ok: false, reason: result ? 'order_unrecoverable' : 'order_unlinked' },
      tracking: null,
      currency,
    };
  }
  const built = buildFacts(result.facts, {
    timeZone: letter.timeZone,
    from: options.from,
    supplementary: options.supplementary,
    reportsNotReceived: decision.reportsNotReceived,
  });
  return {
    facts: built.facts,
    preconditions: built.preconditions,
    order: { ok: true },
    tracking: built.tracking,
    currency: result.facts.order.total?.currency ?? currency,
  };
}

/** 来信、往来与摘要里出现的订单号（「不泄露内部信息」要知道它们在哪些店铺） */
function mentionedOrderNumbers(letter: LetterContext): string[] {
  const texts = [
    letter.letter.subject,
    letter.letter.body,
    letter.summary ?? '',
    ...letter.history.map((m) => `${m.subject}\n${m.body}`),
  ];
  return [...new Set(texts.flatMap((text) => orderNumbersIn(text)))];
}

export interface DraftFetchInput {
  readonly letter: LetterContext;
  readonly decision: TriageDecision;
  readonly risk: RiskAssessment;
  /** 分诊判物流时已取的关联订单的事实（同一封、同一 asOf，不再取一次） */
  readonly prefetched: OrderFacts | null;
}

/** ③c ③d：预取与知识（见文件头） */
export async function fetchDraftSnapshot(
  context: PipelineComputeContext,
  input: DraftFetchInput,
  deps: DraftFetchDeps = {},
): Promise<DraftSnapshot> {
  const { runtime, run } = context;
  const { db } = runtime;
  const { letter, decision } = input;
  // 逐项取：计算段每个任务只占一个连接（M-07）
  const ticket = await riskFactsOf(db, run.ticketId);
  const guard = await sendGuardFactsOf(db, run.ticketId);
  const store = await findOrderStore(db, SYSTEM_STORE_SCOPE, letter.store.id);
  if (!ticket || !guard || !store) throw new Error(`工单 ${run.ticketId} 或店铺不在，起草不了`);
  const needs = needsOf(decision.intent, decision.secondaryIntent);

  let result: OrderFactsResult | null = null;
  let lookups = NO_LOOKUPS;
  if (needs.includes('order') || needs.includes('tracking')) {
    if (letter.orderNumber) {
      result = input.prefetched
        ? { status: 'ok', facts: input.prefetched }
        : await getFacts(context, deps, letter, store, letter.orderNumber);
    } else {
      const wanted = lookupFactsOf(decision.missingFacts);
      if (wanted.length > 0) {
        const found = await lookupOrder(context, deps, letter, wanted, 'prefetch', ticket, store);
        result = found.result;
        lookups = found.lookups;
      }
    }
  }

  const language = replyLanguageOf(decision.language);
  const knowledge = await searchKnowledge(
    { runtime, clients: context.clients, logger: context.logger },
    {
      storeId: letter.store.id,
      language,
      channel: knowledgeChannelOf(letter.letter.channel),
      intents: [decision.intent, decision.secondaryIntent].filter(
        (intent): intent is NonNullable<typeof intent> => intent !== null,
      ),
      asOf: letter.letter.receivedAt,
      query: `${letter.letter.subject}\n${letter.letter.body}`,
    },
    {
      signal: context.signal,
      context: { ticketId: run.ticketId, messageId: run.messageId, pipelineRunId: run.id },
    },
  );

  const producers = await producerPatterns(db);
  const orderStores = await storesOfOrderNumbers(db, mentionedOrderNumbers(letter));
  const whitelist =
    letter.letter.channel === 'amazon' ? [] : await whitelistDomainsFor(db, letter.store.id);
  const adoption = decision.intent
    ? await adoptionStatsOf(db, decision.intent, runtime.clock.now())
    : { samples: 0, adopted: 0 };

  return {
    needs,
    ...orderPart(letter, decision, result, { from: 1, supplementary: false }),
    knowledge: knowledge.entries,
    knowledgeManifest: knowledgeManifest(knowledge),
    rules: {
      channel: letter.letter.channel,
      site: letter.store.site,
      storeId: letter.store.id,
      language: decision.language,
      letterText: letter.letter.body,
      producers,
      orderStores: new Map([...orderStores].map(([n, stores]) => [n, [...stores]])),
      whitelist,
      internalNotes: [],
    },
    guard: {
      injectionSuspected: guard.injectionSuspected,
      otherOpenTickets: guard.otherOpenTickets,
      repeatContactCount: input.risk.repeatContactCount,
    },
    adoption,
    lookups,
  };
}

/**
 * ③f 补查（每封最多一次）：校验后取订单；取到了换掉快照里订单那几项（补查取到的事实另起编号、标「补查」，计入依据齐全度），
 * 返回 obtained；什么都没取到的快照只多记一笔 lookups
 */
export async function fetchSupplement(
  context: PipelineComputeContext,
  input: Pick<DraftFetchInput, 'letter' | 'decision'>,
  snapshot: DraftSnapshot,
  items: readonly LookupFact[],
  deps: DraftFetchDeps = {},
): Promise<{ readonly snapshot: DraftSnapshot; readonly obtained: boolean }> {
  const { db } = context.runtime;
  const ticket = await riskFactsOf(db, context.run.ticketId);
  const store = await findOrderStore(db, SYSTEM_STORE_SCOPE, input.letter.store.id);
  if (!ticket || !store) throw new Error(`工单 ${context.run.ticketId} 或店铺不在，补查不了`);
  const found = await lookupOrder(context, deps, input.letter, items, 'supplement', ticket, store);
  const lookups = mergeLookups(snapshot.lookups, found.lookups);
  if (found.result?.status !== 'ok') return { snapshot: { ...snapshot, lookups }, obtained: false };
  return {
    snapshot: {
      ...snapshot,
      ...orderPart(input.letter, input.decision, found.result, {
        from: snapshot.facts.length + 1,
        supplementary: true,
      }),
      lookups,
    },
    obtained: true,
  };
}
