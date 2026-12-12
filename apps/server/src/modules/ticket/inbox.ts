import {
  inboxNoSlaStatusOrder,
  inboxSegments,
  inboxSegmentStatuses,
  inboxStatuses,
  orderAdminUrl,
  slaTargetOf,
  ticketPriorities,
  ticketUrgencies,
  type AiAttempt,
  type InboxHandoff,
  type InboxOwner,
  type InboxQueue,
  type InboxQueueItem,
  type InboxSegment,
  type InboxSegmentCounts,
  type MailProvider,
  type TicketDetail,
} from '@forcome/contracts';
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  not,
  sql,
  type AnyColumn,
  type SQL,
} from 'drizzle-orm';
import { findOrderStore, mailProvidersByAddress, storeNamesById } from '../channel';
import { storeScopeCondition, type DbExecutor, type StoreScope } from '../core';
import { findMirroredOrder } from '../order';
import { memberNamesById } from '../org';
import { ANALYZED_LETTER } from './analysis';
import { ticketDetail } from './detail';
import { earliestPendingLetters, type TicketRow } from './queries';
import { lastConclusiveReplyBefore } from './repeat-contact';
import { customer, ticket, ticketMessage } from './schema';
import { enteredCurrentStatusAt } from './ticket-status';

/*
 * 收件箱 P01–P03 的左栏队列（合并期规格第 5 片、3.6「ticket 的队列查询」，待办 06；PRD P01「左栏 · 工单队列」、R-SL-04、4.1 角标表）。
 * 分段的取法只写在这里一遍（segmentCondition），列表、各分段计数与导航角标的收件箱数都用它，保证同一口径（规格 2.6）。
 * 一律带店铺范围（ADR 0010）；顶栏收窄与「只看我的」由调用方给范围与成员。
 */

/**
 * 收件箱里由 ai 给的几项（合并期待办 18；ticket 不依赖 ai，由组装根 app.ts 注入 ai 的实现）：
 * - unavailable：AI 暂不可用（主备都不可用连续超过 10 分钟，AC-AI-15 的黄色横幅）；
 * - retryAt：这些工单里在等模型重试的，下一次重试的时刻（I4 ①「分诊中 · 16:25 重试」）；
 * - attempts：这封来信后台起草失败的每一次（I4 ① 横幅明细）；
 * - referenceDraft：这封来信有没有风险工单的参考草稿（P03 横幅「· 已预先起草参考草稿」与「查看参考草稿」，合并期待办 21）。
 */
export interface InboxAi {
  unavailable(db: DbExecutor): Promise<boolean>;
  retryAt(db: DbExecutor, ticketIds: readonly string[]): Promise<ReadonlyMap<string, Date>>;
  attempts(
    db: DbExecutor,
    letter: { readonly ticketId: string; readonly messageId: string },
  ): Promise<AiAttempt[]>;
  /** 这封来信有风险工单的参考草稿（P03 横幅「已预先起草参考草稿」，合并期待办 21） */
  referenceDraft(db: DbExecutor, messageId: string): Promise<boolean>;
}

/** 没有注入时（只测 ticket 的地方）：AI 一侧什么都没有 */
export const NO_INBOX_AI: InboxAi = {
  unavailable: () => Promise.resolve(false),
  retryAt: () => Promise.resolve(new Map()),
  attempts: () => Promise.resolve([]),
  referenceDraft: () => Promise.resolve(false),
};

/** 谁在看：店铺范围（已按顶栏收窄）与「只看我的」时的成员 */
export interface InboxViewer {
  readonly stores: StoreScope;
  /** 「只看我的」：只算负责人是这位成员的；为空即团队队列 */
  readonly mineOf: string | null;
}

/** 这张工单还有未回复来信（不论来源：来信、没有首次回复、没被标记无需回复；与 sla.ts hasUnrepliedInbound 同一口径） */
const hasUnrepliedInbound = sql`EXISTS (
  SELECT 1 FROM ${ticketMessage}
   WHERE ${ticketMessage.ticketId} = ${ticket.id}
     AND ${ticketMessage.direction} = 'inbound'
     AND ${ticketMessage.firstReplyAt} IS NULL
     AND ${ticketMessage.noReplyAt} IS NULL)`;

/**
 * 一个分段的条件：分段包含的状态（contracts inboxSegmentStatuses）；需处理另去掉「审批单在审、且已没有未回复来信」的转人工
 * （PRD 4.1 角标表、P01，v2.50 D-41 ⑧：审批单在审由 approval 维护的 open_approval_id 判断，不反查 approval）
 */
function segmentCondition(segment: InboxSegment): SQL {
  const inStatuses = inArray(ticket.status, [...inboxSegmentStatuses[segment]]);
  if (segment !== 'needs_action') return inStatuses;
  return and(
    inStatuses,
    not(
      and(
        eq(ticket.status, 'handoff'),
        isNotNull(ticket.openApprovalId),
        not(hasUnrepliedInbound),
      )!,
    ),
  )!;
}

/** 收件箱里的工单（团队队列，或「只看我的」）在这个店铺范围内 */
function viewerCondition(viewer: InboxViewer): SQL {
  return and(
    inArray(ticket.status, [...inboxStatuses]),
    storeScopeCondition(viewer.stores, ticket.storeId),
    viewer.mineOf ? eq(ticket.ownerId, viewer.mineOf) : undefined,
  )!;
}

/** 各分段的计数：一条查询，每个分段一个 count(*) FILTER */
export async function inboxSegmentCounts(
  db: DbExecutor,
  viewer: InboxViewer,
): Promise<InboxSegmentCounts> {
  const columns = Object.fromEntries(
    inboxSegments.map((segment) => [
      segment,
      sql<number>`count(*) FILTER (WHERE ${segmentCondition(segment)})`.mapWith(Number),
    ]),
  ) as Record<InboxSegment, SQL.Aliased<number> | SQL<number>>;
  const [row] = await db.select(columns).from(ticket).where(viewerCondition(viewer));
  return row as unknown as InboxSegmentCounts;
}

/**
 * 导航角标的收件箱数（PRD 4.1：当前店铺范围内团队队列的「待审草稿 + 转人工」，转人工不含审批单在审且已没有未回复来信的）：
 * 与 P01 默认分段「需处理」同一口径，不随「只看我的」。由 app.ts 挂到 org 的角标（NavBadgeCounter）
 */
export async function countInboxNeedsAction(
  db: DbExecutor,
  viewer: { readonly stores: StoreScope },
): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(ticket)
    .where(
      and(
        viewerCondition({ stores: viewer.stores, mineOf: null }),
        segmentCondition('needs_action'),
      ),
    );
  return row?.n ?? 0;
}

/** CASE 列 WHEN 值 THEN 序号 …（按数组的先后）；不在其中的排最后 */
function rankOf(column: AnyColumn, values: readonly string[]): SQL<number> {
  const cases = values.map((value, i) => sql`WHEN ${value} THEN ${i}`);
  return sql<number>`CASE ${column} ${sql.join(cases, sql` `)} ELSE ${values.length} END`;
}

/**
 * 队列的排序（R-SL-04、7.4「优先级与紧急度」）：
 * ① 有 SLA 计时的（最早一封未回复的应回复来信，与 P04、P05 同一口径）在前，按截止升序（即剩余升序，已超时的在最前）；
 *    截止在同一分钟（界面上剩余写得一样）时依次按优先级（紧急 → 高 → 普通）、紧急度（高 → 中 → 低 → 没分析过）、负面情绪在前；
 * ② 没有 SLA 计时的排在其后，按 转人工 → 待审草稿 → 待审批 → 分诊中 → 等内部 → 等外部 → 等客户 分组（PRD v2.59），
 * 组内（以及 ① 里以上都相同的）按最近来信倒序，最后按 id 保证稳定
 */
function queueOrder(dueAt: SQL, sentiment: SQL) {
  const hasSla = sql`${dueAt} IS NOT NULL`;
  return [
    sql`(${dueAt} IS NULL)`,
    sql`date_trunc('minute', ${dueAt}) ASC NULLS LAST`,
    sql`CASE WHEN ${hasSla} THEN ${rankOf(ticket.priority, ticketPriorities)} END`,
    sql`CASE WHEN ${hasSla} THEN ${rankOf(ticket.urgency, ticketUrgencies)} END`,
    sql`CASE WHEN ${hasSla} AND ${sentiment} = 'negative' THEN 0 ELSE 1 END`,
    sql`${dueAt} ASC NULLS LAST`,
    sql`CASE WHEN NOT ${hasSla} THEN ${rankOf(ticket.status, inboxNoSlaStatusOrder)} END`,
    desc(ticket.lastInboundAt),
    asc(ticket.id),
  ];
}

/** 负责人的名字（org 的成员表；跨模块不设外键，取不到名字的当作未分配） */
async function ownersOf(
  db: DbExecutor,
  ownerIds: readonly (string | null)[],
): Promise<(id: string | null) => InboxOwner | null> {
  const names = await memberNamesById(
    db,
    ownerIds.filter((id): id is string => id !== null),
  );
  return (id) => {
    const name = id ? names.get(id) : undefined;
    return id && name !== undefined ? { id, name } : null;
  };
}

/** 一张工单的负责人（中栏工单头） */
export async function inboxOwnerOf(db: DbExecutor, row: TicketRow): Promise<InboxOwner | null> {
  return (await ownersOf(db, [row.ownerId]))(row.ownerId);
}

/**
 * 右栏订单卡标题右侧的卖家后台外链（PRD P01、P02 右栏「订单」，协调者 2026-12-05）：亚马逊用工单站点与 AmazonOrderId，
 * Shopify 用店铺平台标识（myshopify 域名）与订单全局 ID；拼法只在 contracts orderAdminUrl 一处。没有关联订单或拼不出来为空
 */
export async function inboxOrderAdminUrl(
  db: DbExecutor,
  scope: StoreScope,
  row: TicketRow,
): Promise<string | null> {
  if (!row.orderNumber) return null;
  const store = await findOrderStore(db, scope, row.storeId);
  if (!store) return null;
  const order = await findMirroredOrder(db, scope, store, { name: row.orderNumber });
  if (!order) return null;
  return store.platform === 'amazon'
    ? orderAdminUrl({ platform: 'amazon', site: row.site, platformOrderId: order.platformOrderId })
    : orderAdminUrl({
        platform: 'shopify',
        shopDomain: store.platformId,
        platformOrderId: order.platformOrderId,
      });
}

/**
 * 中栏工单：P05 的工单详情，另带来信卡头的邮件服务商（PRD P02「Gmail · support@forcome.com · 09-11 09:12」）——
 * 消息涉及的进线邮箱 → 服务商（channel 的店铺邮箱）；不是店铺邮箱的（如亚马逊买家消息的中转地址）不在其中
 */
export async function inboxTicketDetail(
  db: DbExecutor,
  scope: StoreScope,
  row: TicketRow,
  now: Date,
): Promise<TicketDetail & { mailboxProviders: Record<string, MailProvider> }> {
  const detail = await ticketDetail(db, scope, row, now);
  const providers = await mailProvidersByAddress(
    db,
    detail.messages.map((message) => message.mailbox),
  );
  return { ...detail, mailboxProviders: Object.fromEntries(providers) };
}

/**
 * 中栏顶部的转人工原因横幅要的数据（I29 ①，合并期待办 15、16）：工单在转人工时，转人工原因、引起它的来信的发件人（客户渠道身份的
 * 显示名，没有时为地址）、到达时刻与命中的风险信号。引起它的来信：转人工时工单最后归入的一封（流水线只为最后一封提交，之后再来信工单
 * 就回到分诊中）；因风险信号转人工的取最后一封有命中的来信——晚到、状态不变的来信（R-SL-08）归在它后面时横幅照样引判它转人工的那封。
 * 那封命中重复联系时另给它之前我方最近一封结论性回复的发出时刻（原因行括注「（上次结论性回复 09-08）」，判断同计数，合并期待办 14）。
 * 转人工的说明（意图规则是哪个意图）、AI 未处理的每一次失败与转人工的时刻（I4 ①，合并期待办 18）、风险信号转人工的有没有参考草稿
 * （合并期待办 21）。其余状态为空
 */
export async function inboxHandoffOf(
  db: DbExecutor,
  row: TicketRow,
  detail: Pick<TicketDetail, 'messages'>,
  ai: InboxAi,
): Promise<InboxHandoff | null> {
  if (row.status !== 'handoff' || !row.handoffReason) return null;
  const [latest] = await db
    .select({
      messageId: ticketMessage.channelMessageId,
      receivedAt: ticketMessage.receivedAt,
      riskSignals: ticketMessage.riskSignals,
    })
    .from(ticketMessage)
    .where(
      and(
        eq(ticketMessage.ticketId, row.id),
        eq(ticketMessage.direction, 'inbound'),
        ...(row.handoffReason === 'risk_signal'
          ? [sql`jsonb_array_length(coalesce(${ticketMessage.riskSignals}, '[]'::jsonb)) > 0`]
          : []),
      ),
    )
    .orderBy(desc(ticketMessage.attachedAt), desc(ticketMessage.receivedAt))
    .limit(1);
  const letter = latest && detail.messages.find((message) => message.id === latest.messageId);
  const signals = [...(latest?.riskSignals ?? [])];
  const lastConclusive =
    latest && signals.some((hit) => hit.code === 'repeat_contact')
      ? await lastConclusiveReplyBefore(db, row.id, latest.receivedAt)
      : null;
  const referenceDraft =
    row.handoffReason === 'risk_signal' && latest
      ? await ai.referenceDraft(db, latest.messageId)
      : false;
  const since =
    row.handoffReason === 'ai_unprocessed'
      ? (await enteredCurrentStatusAt(db, [row.id])).get(row.id)
      : undefined;
  return {
    reason: row.handoffReason,
    sender: letter ? letter.from.name || letter.from.address : '',
    at: latest ? latest.receivedAt.toISOString() : null,
    signals,
    ...(lastConclusive ? { lastConclusiveReplyAt: lastConclusive.toISOString() } : {}),
    ...(row.handoffNote ? { note: row.handoffNote } : {}),
    ...(referenceDraft ? { referenceDraft: true } : {}),
    ...(since
      ? {
          ai: {
            attempts: latest
              ? await ai.attempts(db, { ticketId: row.id, messageId: latest.messageId })
              : [],
            since: since.toISOString(),
          },
        }
      : {}),
  };
}

/** 左栏队列：当前分段的全部行（已排好）、各分段计数与服务端当前时刻 */
export async function inboxQueue(
  db: DbExecutor,
  viewer: InboxViewer,
  segment: InboxSegment,
  now: Date,
  ai: InboxAi,
): Promise<InboxQueue> {
  const pending = earliestPendingLetters(db);
  const dueAt = sql`${pending.dueAt}`;
  // 意图与情绪取最近一封客户来信的分析（合并期待办 18）
  const analyzed = db
    .select({ intent: ticketMessage.intent, sentiment: ticketMessage.sentiment })
    .from(ticketMessage)
    .where(and(eq(ticketMessage.ticketId, ticket.id), ANALYZED_LETTER))
    .orderBy(desc(ticketMessage.attachedAt), desc(ticketMessage.receivedAt), desc(ticketMessage.id))
    .limit(1)
    .as('analyzed_letter');
  const [rows, counts] = await Promise.all([
    db
      .select({
        id: ticket.id,
        number: ticket.number,
        subject: ticket.subject,
        channel: ticket.channel,
        site: ticket.site,
        storeId: ticket.storeId,
        customerName: customer.name,
        status: ticket.status,
        ownerId: ticket.ownerId,
        lastInboundAt: ticket.lastInboundAt,
        waitingOn: ticket.waitingOn,
        executionFailed: ticket.executionFailed,
        aiUnprocessed: ticket.aiUnprocessed,
        intent: analyzed.intent,
        sentiment: analyzed.sentiment,
        dueAt: pending.dueAt,
        letterChannel: pending.channel,
      })
      .from(ticket)
      .innerJoin(customer, eq(customer.id, ticket.customerId))
      .leftJoin(pending, eq(pending.ticketId, ticket.id))
      .leftJoinLateral(analyzed, sql`true`)
      .where(and(viewerCondition(viewer), segmentCondition(segment)))
      .orderBy(...queueOrder(dueAt, sql`${analyzed.sentiment}`)),
    inboxSegmentCounts(db, viewer),
  ]);
  const [storeNames, ownerOf, retryAt, aiUnavailable] = await Promise.all([
    storeNamesById(db, [...new Set(rows.map((row) => row.storeId))]),
    ownersOf(
      db,
      rows.map((row) => row.ownerId),
    ),
    ai.retryAt(
      db,
      rows.filter((row) => row.status === 'triage').map((row) => row.id),
    ),
    ai.unavailable(db),
  ]);
  const items: InboxQueueItem[] = rows.map((row) => ({
    id: row.id,
    number: row.number,
    subject: row.subject,
    channel: row.channel,
    site: row.site,
    store: { id: row.storeId, name: storeNames.get(row.storeId) ?? '' },
    customer: { name: row.customerName },
    status: row.status,
    owner: ownerOf(row.ownerId),
    lastInboundAt: row.lastInboundAt.toISOString(),
    sla:
      row.dueAt !== null && row.letterChannel !== null
        ? { target: slaTargetOf(row.letterChannel), dueAt: new Date(row.dueAt).toISOString() }
        : null,
    waitingOn: row.status === 'awaiting_external' ? row.waitingOn : null,
    executionFailed: row.executionFailed,
    intent: row.intent,
    sentiment: row.sentiment,
    aiUnprocessed: row.status === 'handoff' && row.aiUnprocessed,
    aiRetryAt: retryAt.get(row.id)?.toISOString() ?? null,
  }));
  return {
    segment,
    mine: viewer.mineOf !== null,
    counts,
    items,
    aiUnavailable,
    now: now.toISOString(),
  };
}
