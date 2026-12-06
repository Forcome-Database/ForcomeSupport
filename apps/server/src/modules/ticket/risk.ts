import {
  safetyTagMessages,
  type RiskSignalCode,
  type RiskSignalHit,
  type SystemTagCode,
  type TicketPriority,
} from '@forcome/contracts';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { lockForUpdate, recordAudit, type Actor, type DbExecutor, type Tx } from '../core';
import { ticketsChanged } from './changes';
import { customer, customerIdentity, tag, ticket, ticketMessage, ticketTag } from './schema';

/*
 * 风险信号在 ticket 一侧的读写（规格 3.6、4.1 ②，PRD 7.4、R-TK-03；合并期待办 16）：
 * - getRepeatContactCount：与第 14 张约定的接口（review-05 第二档 ②），返回工单当前的重复联系次数（已含本封）。计数在第 14 张写，
 *   本张先合入时函数体返回 0（待第 14 张接上）；签名以待办 16「约定的接口」为准。
 * - riskFactsOf：计算 ① 前置快照要的工单事实（店铺、客户、订单号、客户的渠道身份与客户名下工单关联的订单）。
 * - recordRiskAnalysis：流水线提交段写本封的风险信号、工单优先级（调用方按只升不降算好）与注入嫌疑（S-12）。
 * - 系统标签「安全事故」：命中时由系统打（不占 5 个名额，18-7）；误报时只有客服主管能去掉，原因必填、记审计（AC-AI-36）。
 * - countInjectionHits：同一发件人 24 小时内命中疑似提示注入的封数（按来信的风险信号计数，不另建表，规格 3.6）。
 */

/**
 * 工单当前的重复联系次数（R-TK-03：我方上一封是结论性回复时客户再来信 +1，只增不减；计数在来信归入的同一事务里加，流水线取数时
 * 读到的已含本封）。待第 14 张接上：计数列与加一的逻辑在第 14 张，接上之前一律为 0
 */
export function getRepeatContactCount(tx: Tx, ticketId: string): Promise<number> {
  void tx;
  void ticketId;
  return Promise.resolve(0);
}

/** 计算 ① 要的工单事实 */
export interface TicketRiskFacts {
  readonly ticketId: string;
  readonly number: string;
  readonly storeId: string;
  readonly priority: TicketPriority;
  readonly customerId: string;
  readonly customerName: string;
  /** 工单关联的订单号（亚马逊订单号或 Shopify 订单名）；没关联为空 */
  readonly orderNumber: string | null;
  /** 客户的渠道身份（邮箱或亚马逊中转地址，小写） */
  readonly identities: readonly string[];
  /** 客户名下各工单关联的订单（店铺 + 订单号，去重；含本工单的） */
  readonly customerOrders: readonly { readonly storeId: string; readonly orderNumber: string }[];
}

export async function riskFactsOf(
  db: DbExecutor,
  ticketId: string,
): Promise<TicketRiskFacts | null> {
  const [row] = await db
    .select({
      id: ticket.id,
      number: ticket.number,
      storeId: ticket.storeId,
      priority: ticket.priority,
      customerId: ticket.customerId,
      orderNumber: ticket.orderNumber,
    })
    .from(ticket)
    .where(eq(ticket.id, ticketId));
  if (!row) return null;
  // 逐条查：提交段在事务里调（同一个连接上不能并发），计算段里也只占一个连接（流水线每个任务一个连接的预算，M-07）
  const identities = await db
    .select({ address: customerIdentity.address })
    .from(customerIdentity)
    .where(eq(customerIdentity.customerId, row.customerId));
  const orders = await db
    .selectDistinct({ storeId: ticket.storeId, orderNumber: ticket.orderNumber })
    .from(ticket)
    .where(and(eq(ticket.customerId, row.customerId), sql`${ticket.orderNumber} IS NOT NULL`));
  const customerRow = await db
    .select({ name: customer.name })
    .from(customer)
    .where(eq(customer.id, row.customerId));
  return {
    ticketId: row.id,
    number: row.number,
    storeId: row.storeId,
    priority: row.priority,
    customerId: row.customerId,
    customerName: customerRow[0]?.name ?? '',
    orderNumber: row.orderNumber,
    identities: identities.map((i) => i.address),
    customerOrders: orders.flatMap((o) =>
      o.orderNumber ? [{ storeId: o.storeId, orderNumber: o.orderNumber }] : [],
    ),
  };
}

/**
 * 写本封的风险信号（提交段，调用方已锁工单行）：来信上记命中（空数组表示「判过、没有命中」）与哪一次运行判的；工单优先级写成调用方
 * 算好的值（只升不降、重开按这封重算，ai 的 nextPriority），有疑似提示注入的把工单标注入嫌疑（之后不自动发送，S-12，不会自动清掉）。
 * 返回这封来信之前记的命中（没判过为 null）：同一封重跑时，调用方只对新命中的信号做一次性的事（通知、审计）
 */
export async function recordRiskAnalysis(
  tx: Tx,
  input: {
    readonly ticketId: string;
    readonly messageId: string;
    readonly runId: string;
    readonly hits: readonly RiskSignalHit[];
    readonly priority: TicketPriority;
  },
): Promise<readonly RiskSignalHit[] | null> {
  const [before] = await tx.db
    .select({ riskSignals: ticketMessage.riskSignals })
    .from(ticketMessage)
    .where(
      and(
        eq(ticketMessage.ticketId, input.ticketId),
        eq(ticketMessage.channelMessageId, input.messageId),
      ),
    );
  await tx.db
    .update(ticketMessage)
    .set({ riskSignals: [...input.hits], analysisRunId: input.runId })
    .where(
      and(
        eq(ticketMessage.ticketId, input.ticketId),
        eq(ticketMessage.channelMessageId, input.messageId),
      ),
    );
  const injection = input.hits.some((hit) => hit.code === 'injection_suspected');
  const [current] = await tx.db
    .select({ priority: ticket.priority, injectionSuspected: ticket.injectionSuspected })
    .from(ticket)
    .where(eq(ticket.id, input.ticketId));
  if (!current) throw new Error(`工单 ${input.ticketId} 不在`);
  const changes = {
    ...(current.priority !== input.priority ? { priority: input.priority } : {}),
    ...(injection && !current.injectionSuspected ? { injectionSuspected: true } : {}),
  };
  if (Object.keys(changes).length > 0) {
    await tx.db
      .update(ticket)
      .set({ ...changes, version: sql`${ticket.version} + 1` })
      .where(eq(ticket.id, input.ticketId));
  }
  await ticketsChanged(tx);
  return before?.riskSignals ?? null;
}

/** 同一发件人这几封来信里命中疑似提示注入的封数（按来信上记的风险信号） */
export async function countInjectionHits(
  db: DbExecutor,
  channelMessageIds: readonly string[],
): Promise<number> {
  if (channelMessageIds.length === 0) return 0;
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(ticketMessage)
    .where(
      and(
        inArray(ticketMessage.channelMessageId, [...channelMessageIds]),
        sql`${ticketMessage.riskSignals} @> ${JSON.stringify([{ code: 'injection_suspected' satisfies RiskSignalCode }])}::jsonb`,
      ),
    );
  return row?.count ?? 0;
}

// ---------------------------------------------------------------- 系统标签

async function systemTagId(db: DbExecutor, code: SystemTagCode): Promise<string> {
  const [row] = await db.select({ id: tag.id }).from(tag).where(eq(tag.systemCode, code));
  if (!row) throw new Error(`系统标签 ${code} 没有登记（迁移 0059 写入）`);
  return row.id;
}

/** 给工单打系统标签（系统打，已有的不重复打）；返回这次是否新打上 */
export async function addSystemTag(
  tx: Tx,
  ticketId: string,
  code: SystemTagCode,
): Promise<boolean> {
  const tagId = await systemTagId(tx.db, code);
  const inserted = await tx.db
    .insert(ticketTag)
    .values({ ticketId, tagId, addedById: null, addedAt: tx.now })
    .onConflictDoNothing()
    .returning({ id: ticketTag.id });
  if (inserted.length > 0) await ticketsChanged(tx);
  return inserted.length > 0;
}

/** 几张工单上的系统标签（P03 / P05 标签行） */
export async function systemTagsOf(
  db: DbExecutor,
  ticketIds: readonly string[],
): Promise<Map<string, SystemTagCode[]>> {
  const result = new Map<string, SystemTagCode[]>();
  if (ticketIds.length === 0) return result;
  const rows = await db
    .select({ ticketId: ticketTag.ticketId, code: tag.systemCode })
    .from(ticketTag)
    .innerJoin(tag, eq(tag.id, ticketTag.tagId))
    .where(and(inArray(ticketTag.ticketId, [...ticketIds]), sql`${tag.systemCode} IS NOT NULL`));
  for (const row of rows) {
    if (!row.code) continue;
    result.set(row.ticketId, [...(result.get(row.ticketId) ?? []), row.code]);
  }
  return result;
}

/** 去掉安全事故标签被拒：这张工单没有这个标签 */
export class SafetyTagNotFoundError extends Error {
  constructor() {
    super(safetyTagMessages.notTagged);
    this.name = 'SafetyTagNotFoundError';
  }
}

/**
 * 客服主管去掉系统标签「安全事故」（18-7、AC-AI-36）：能力由路由把关（ticket.supervise），原因由契约校验必填；锁工单行、删标签、
 * 记审计「去掉安全事故标签」（前值标签在，后值标签不在与原因）。工单上没有这个标签时抛 SafetyTagNotFoundError
 */
export async function removeSafetyTag(
  tx: Tx,
  actor: Actor,
  input: { readonly ticketId: string; readonly reason: string },
): Promise<void> {
  const [row] = await lockForUpdate(tx, 'ticket', ticket, input.ticketId);
  if (!row) throw new SafetyTagNotFoundError();
  const tagId = await systemTagId(tx.db, 'safety_incident');
  const removed = await tx.db
    .delete(ticketTag)
    .where(and(eq(ticketTag.ticketId, input.ticketId), eq(ticketTag.tagId, tagId)))
    .returning({ id: ticketTag.id });
  if (removed.length === 0) throw new SafetyTagNotFoundError();
  await recordAudit(tx, actor, {
    action: 'ticket.remove_safety_tag',
    objectType: 'ticket',
    objectId: input.ticketId,
    objectLabel: row.number,
    storeId: row.storeId,
    before: { tagged: true, reason: null },
    after: { tagged: false, reason: input.reason },
  });
  await ticketsChanged(tx);
}

// ---------------------------------------------------------------- 收件箱工单头

/**
 * 收件箱工单头里风险信号的那几项（P03 转人工原因横幅，合并期待办 16）：工单因风险信号转人工时，按归入顺序最近一封有命中的来信的命中
 * 与到达时刻；重复联系次数（横幅「另：重复联系 1 次」）。系统标签在工单详情里（ticketDetail 的 systemTags）
 */
export async function inboxRiskHead(
  tx: Tx,
  row: { readonly id: string; readonly status: string; readonly handoffReason: string | null },
): Promise<{
  readonly riskHandoff: {
    readonly messageId: string;
    readonly at: string;
    readonly hits: RiskSignalHit[];
  } | null;
  readonly repeatContactCount: number;
}> {
  const repeatContactCount = await getRepeatContactCount(tx, row.id);
  let riskHandoff = null;
  if (row.status === 'handoff' && row.handoffReason === 'risk_signal') {
    const [letter] = await tx.db
      .select({
        messageId: ticketMessage.channelMessageId,
        receivedAt: ticketMessage.receivedAt,
        hits: ticketMessage.riskSignals,
      })
      .from(ticketMessage)
      .where(
        and(
          eq(ticketMessage.ticketId, row.id),
          eq(ticketMessage.direction, 'inbound'),
          sql`jsonb_array_length(coalesce(${ticketMessage.riskSignals}, '[]'::jsonb)) > 0`,
        ),
      )
      .orderBy(desc(ticketMessage.attachedAt), desc(ticketMessage.receivedAt))
      .limit(1);
    if (letter?.hits && letter.hits.length > 0) {
      riskHandoff = {
        messageId: letter.messageId,
        at: letter.receivedAt.toISOString(),
        hits: [...letter.hits],
      };
    }
  }
  return { riskHandoff, repeatContactCount };
}
