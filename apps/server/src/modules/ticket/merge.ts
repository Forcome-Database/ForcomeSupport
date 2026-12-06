import { addDays, businessDate } from '@forcome/calendar';
import {
  isOpenStatus,
  isTicketSource,
  siteSchema,
  ticketTerminalStatuses,
  unassignedNotificationCopy,
  type Site,
} from '@forcome/contracts';
import { and, desc, eq, isNull, notInArray } from 'drizzle-orm';
import {
  archiveInboundMail,
  findInboundMessage,
  findOrderStore,
  type InboundMessage,
} from '../channel';
import {
  advisoryLock,
  nextBusinessNumber,
  storeScopeCondition,
  SYSTEM_STORE_SCOPE,
  systemActor,
  transaction,
  updateWithVersion,
  type JobContext,
  type Logger,
  type Runtime,
  type StoreScope,
  type Tx,
} from '../core';
import { ExternalServiceError, type IntegrationClients } from '../integration';
import { notifyByRule } from '../org';
import {
  findOrder,
  findOrdersByEmail,
  orderNumberOf,
  requestTrackingRegistration,
  type MirroredOrder,
  type OrderStore,
} from '../order';
import { ticketsChanged } from './changes';
import { ticketInboundReadyEvent } from './events';
import { countsAsRepeatContact } from './repeat-contact';
import { lockReplyLinks, retryWaitingReplies } from './replies';
import { markNoReplyByRule } from './short-circuit';
import { customer, customerIdentity, ticket, ticketMessage } from './schema';
import { firstReplyAfter, inboundSlaColumns } from './sla';
import { applyTransition, closedTimes, createTicket } from './ticket-status';

/*
 * 归并（规格 ticket「归并」，PRD R-TK-01、R-TK-02、R-ST-02、6.1；合并期规格 2.5；处理 channel 的「来信已接收」）：
 * 1. 关联订单（事务外，可能要去平台补拉）：channel 按店铺平台从主题与正文抽出候选订单号（亚马逊 3-7-7、Shopify 订单名），
 *    逐个交 order 在该店铺内校验，镜像没有时按需补拉；第一个查得到的即这封信的订单。查不到的候选不算，按抽不到处理
 *    （协调者 2026-10-07 决定）。抽不到时 Shopify 店铺按客户渠道身份（邮箱）在该店铺反查镜像，唯一命中才关联；亚马逊读不到买家邮箱，不反查。
 * 2. 有订单（R-TK-01）：同店铺同订单有开着的工单（isOpenStatus：不是已关闭、已合并）则追加；有 30 天内关闭的则重开（取最近关闭的那张）；
 *    否则新建。无订单（R-TK-02）：同店铺同客户渠道身份有开着的无订单工单则追加，否则新建。
 *    命中的是已合并的工单（M-08）时改投它的合并目标：沿合并链找到第一张没合并的（链最长 10 层，再长记错误日志、按没找到新建）；
 *    目标开着就追加，已关闭照 R-TK-01 的关闭规则重开或新建。
 * 3. 新建的工单站点：Shopify 店铺关联到订单时按订单收件国家（不是 US / CA / MX 时取识别出的站点，即店铺默认站点）；
 *    其余取 channel 识别出的站点（亚马逊按发件域）。工单的来源取首封来信，追加与重开都不改（11.1 Ticket）。
 * 4. 重复联系（R-TK-03，合并期待办 14）：追加与重开的客户来信在同一事务里判，它之前我方最近一封回复是结论性回复就记在这封来信上
 *    （repeat-contact.ts）。致谢与确认（流水线提交段）、客户的自动回复（5a）不计：系统按规则标记无需回复时同一事务里撤出（short-circuit.ts）。
 * 5. 回复与 SLA（R-SL-08，16）：来信记来源、渠道与首次回复，应回复来信（来源为客户）另记 SLA 截止与结果（sla.ts）。
 *    晚到的来信若早于工单里已归属的系统外回复，按 internalDate 判为已被该回复结束计时：它不是未回复来信，追加时状态不变；
 *    经本系统发出的回复（「已发送」副本，对上发信记录）不算——它只覆盖提交时已归入本工单的来信（M-2），晚归并的照新来信处理
 *    （待办 13 核对、协调者 2026-12-06 定）。其余新建、追加与重开按迁移表进分诊中。状态变更记下触发的来信（工单量只计客户来信触发的新建与重开）。
 *    归并后找等着这封来信的我方回复（回复先于来信入库），排任务重新识别（replies.ts）。
 * 5a. 客户的自动回复（PRD 7.3 表下、AC-TK-29，合并期待办 15；channel 的 isCustomerAutoReply 认）：追加到原工单、系统标记无需回复
 *    （no_reply_rule = auto_reply），状态不变、不重开、不计 SLA 与重复联系，不发 ticket.inbound_ready。原工单开着的追加；只有 30 天内
 *    关闭的归进那张、不重开（同「已被回复的晚到来信」；没有订单号的已关闭工单也算，同店铺同客户、按 R-TK-01 的 30 天）；都没有（或没见过这位客户）的不建工单、按原因「自动回复」归档（channel，
 *    P04「已归档来信」可恢复；协调者 2026-12-06 定），也不为它建客户。回放不走这条（回放来信一律按显式行处理）；从「已归档来信」
 *    恢复过的照普通来信归并。放在归并而不是流水线：流水线在来信进了分诊中之后才跑，那时已经迁移过、重开过了（ADR 0014 第 10 片修订）。
 * 6. 历史回放（tx.replay，D-36、14 节）：新建、追加与重开都按回放的显式行进「转人工 · 上线前来信」（replay_inbound、replay_reopen），
 *    回放期间不跑 AI、不发 ticket.inbound_ready。实时归并进分诊中后在同一事务里发 ticket.inbound_ready（ai 订阅启动流水线；
 *    流水线接上之前由 ai 的流水线桩直接转人工，原因 pipeline_stub）。
 * 在事务内先取客户身份锁（建客户），再按「店铺 + 订单号」或「店铺 + 客户渠道身份」取 pg_advisory_xact_lock，再取回复识别的
 * 咨询锁（这封信的 Message-ID 与线程，与回复识别互斥），最后锁工单行，加锁后再查再写；顺序固定、不会互相等死；
 * 同一订单或同一客户的几封信同时归并只建一张工单。
 * 任务幂等：一封信只归并一次（工单消息按邮件 id 唯一），重跑结果不变。补拉的外部调用失败时任务失败、稍后重试；
 * 最后一次尝试仍失败就不再等这个候选（按查不到处理），照常归并——来信不能因订单平台连不上而一直不成工单。
 * 未归属店铺的来信（E-13）由 channel 留在队列里、不发「来信已接收」；客服主管指定店铺或登记新店铺自动归位后（待办 15），channel
 * 已按所归店铺重新识别并发出「来信已接收」，这里照常归并（R-ST-02），SLA 按来信原到达时间。自动归位的（autoPlaced）归并后在同一事务里
 * 通知所归店铺范围内的客服主管（11.4「登记新店铺后来信自动归位」，只发站内），任务重跑时已归并的直接返回、不会重复通知。
 */

/** R-TK-01、R-TK-05：关闭后 30 天内（按北京时间的日期，关闭日之后的第 30 天整天都算）同一订单来信重开，超过新建 */
const REOPEN_WITHIN_DAYS = 30;

type TicketRow = typeof ticket.$inferSelect;

async function alreadyMerged(tx: Tx, channelMessageId: string): Promise<boolean> {
  const [row] = await tx.db
    .select({ id: ticketMessage.id })
    .from(ticketMessage)
    .where(eq(ticketMessage.channelMessageId, channelMessageId))
    .limit(1);
  return Boolean(row);
}

/** 客户渠道身份已有的客户（不新建；客户的自动回复用：找不到原工单的归档，不为它建客户） */
async function existingCustomerOf(tx: Tx, address: string): Promise<string | null> {
  await advisoryLock(tx, `ticket.customer:${address}`);
  const [identity] = await tx.db
    .select({ customerId: customerIdentity.customerId })
    .from(customerIdentity)
    .where(eq(customerIdentity.address, address))
    .limit(1);
  return identity?.customerId ?? null;
}

/**
 * 客户渠道身份对应的客户，没有就建（第一期一个身份就是一个客户）。按身份地址加锁后再查再写：
 * 同一个新客户的几封信同时归并时只建一个客户。
 */
async function customerOf(tx: Tx, sender: { address: string; name: string }): Promise<string> {
  const { address } = sender;
  await advisoryLock(tx, `ticket.customer:${address}`);
  const [identity] = await tx.db
    .select({ customerId: customerIdentity.customerId })
    .from(customerIdentity)
    .where(eq(customerIdentity.address, address))
    .limit(1);
  if (identity) return identity.customerId;
  const [created] = await tx.db
    .insert(customer)
    .values({ name: sender.name || address, createdAt: tx.now })
    .returning({ id: customer.id });
  if (!created) throw new Error('客户创建失败');
  await tx.db
    .insert(customerIdentity)
    .values({ customerId: created.id, address, createdAt: tx.now });
  return created.id;
}

/** 新建工单的站点（R-ST-02）：Shopify 店铺按订单收件国家，收件国家不是我们的站点时取识别出的站点 */
function siteOf(store: OrderStore, order: MirroredOrder | null, recognized: Site): Site {
  if (store.platform !== 'shopify' || !order?.shipCountry) return recognized;
  const country = siteSchema.safeParse(order.shipCountry.toUpperCase());
  return country.success ? country.data : recognized;
}

/**
 * 在该店铺内按一个候选订单号找订单（order 的 findOrder：先查镜像，没有时按需补拉）。补拉的外部调用失败照常抛出、任务稍后重试；
 * 最后一次尝试时不再抛，记日志后按查不到处理
 */
async function verifiedOrder(
  runtime: Runtime,
  clients: IntegrationClients,
  store: OrderStore,
  candidate: string,
  { lastAttempt, logger }: Pick<JobContext, 'lastAttempt' | 'logger'>,
): Promise<MirroredOrder | null> {
  try {
    return await findOrder(runtime, clients, SYSTEM_STORE_SCOPE, store, { name: candidate });
  } catch (error) {
    if (!(error instanceof ExternalServiceError) || !lastAttempt) throw error;
    logger.warn(
      { err: error, store: store.name, candidate },
      '订单平台一直连不上，最后一次尝试不再等这个订单号，按查不到处理',
    );
    return null;
  }
}

/** 这封信关联的订单（见文件头第 1 点）；没有为 null */
async function linkedOrder(
  runtime: Runtime,
  clients: IntegrationClients,
  store: OrderStore,
  mail: InboundMessage & { readonly recognition: NonNullable<InboundMessage['recognition']> },
  context: Pick<JobContext, 'lastAttempt' | 'logger'>,
): Promise<MirroredOrder | null> {
  for (const candidate of mail.orderNumbers) {
    const order = await verifiedOrder(runtime, clients, store, candidate, context);
    if (order) return order;
  }
  if (store.platform !== 'shopify') return null;
  const byEmail = await findOrdersByEmail(runtime.db, SYSTEM_STORE_SCOPE, {
    storeId: store.id,
    email: mail.recognition.sender.address,
  });
  return byEmail.length === 1 ? byEmail[0]! : null;
}

/** 归并到哪：追加到开着的工单、重开 30 天内关闭的工单，或新建 */
type Target =
  | { readonly kind: 'append'; readonly ticket: TicketRow }
  | { readonly kind: 'reopen'; readonly ticket: TicketRow }
  | { readonly kind: 'create' };

/** 合并链最长几层（M-08）：再长说明数据有环或异常，记错误日志、按没找到处理 */
const MERGE_CHAIN_LIMIT = 10;

/** 沿合并链找到第一张没合并的工单（锁住）；链过长为 null */
async function mergeTargetOf(tx: Tx, merged: TicketRow, logger: Logger): Promise<TicketRow | null> {
  let current = merged;
  for (let depth = 0; depth < MERGE_CHAIN_LIMIT; depth += 1) {
    if (!current.mergedIntoId) break;
    const [next] = await tx.db
      .select()
      .from(ticket)
      .where(eq(ticket.id, current.mergedIntoId))
      .for('update');
    if (!next) break;
    if (next.status !== 'merged') return next;
    current = next;
  }
  logger.error(
    { ticket: merged.number, last: current.number },
    `合并链超过 ${MERGE_CHAIN_LIMIT} 层或断了，来信按没找到工单处理`,
  );
  return null;
}

/** R-TK-01 的关闭规则：最近关闭的那张在 30 天内（按北京时间的日期）就重开，否则新建 */
async function reopenOrCreate(
  tx: Tx,
  closed: readonly TicketRow[],
  receivedAt: Date,
): Promise<Target> {
  const closedAt = await closedTimes(tx, closed);
  let latest: { row: TicketRow; at: Date } | null = null;
  for (const row of closed) {
    const at = closedAt.get(row.id)!;
    if (!latest || at > latest.at) latest = { row, at };
  }
  // 按到达日期与关闭日期（北京时间，规格「日界按 Asia/Shanghai」）比：关闭日之后第 30 天当天任何时刻到的都重开。
  // 来信也可能在关闭前到达、晚于关闭才同步进来，同样重开
  if (latest && businessDate(receivedAt) <= addDays(businessDate(latest.at), REOPEN_WITHIN_DAYS)) {
    return { kind: 'reopen', ticket: latest.row };
  }
  return { kind: 'create' };
}

/** 命中已合并的工单：改投合并目标（开着追加，已关闭照关闭规则重开或新建） */
async function redirectMerged(
  tx: Tx,
  merged: TicketRow,
  receivedAt: Date,
  logger: Logger,
): Promise<Target> {
  const target = await mergeTargetOf(tx, merged, logger);
  if (!target) return { kind: 'create' };
  if (isOpenStatus(target.status)) return { kind: 'append', ticket: target };
  return reopenOrCreate(tx, [target], receivedAt);
}

/** R-TK-01：同店铺同订单的工单（锁住）→ 追加、重开、改投合并目标或新建 */
async function targetForOrder(
  tx: Tx,
  scope: StoreScope,
  storeId: string,
  orderNumber: string,
  receivedAt: Date,
  logger: Logger,
): Promise<Target> {
  const rows = await tx.db
    .select()
    .from(ticket)
    .where(
      and(
        storeScopeCondition(scope, ticket.storeId),
        eq(ticket.storeId, storeId),
        eq(ticket.orderNumber, orderNumber),
      ),
    )
    .orderBy(desc(ticket.lastInboundAt), desc(ticket.number))
    .for('update');
  const open = rows.find((row) => isOpenStatus(row.status));
  if (open) return { kind: 'append', ticket: open };
  // 没有开着的：最近来信的一张是已合并的就改投合并目标，否则按关闭的几张走 30 天规则
  const [latest] = rows;
  if (latest?.status === 'merged') return redirectMerged(tx, latest, receivedAt, logger);
  return reopenOrCreate(
    tx,
    rows.filter((row) => row.status === 'closed'),
    receivedAt,
  );
}

/** R-TK-02：同店铺同客户的开着的无订单工单（取最近来信的一张，锁住）→ 追加、改投合并目标或新建 */
async function targetForCustomer(
  tx: Tx,
  scope: StoreScope,
  storeId: string,
  customerId: string,
  receivedAt: Date,
  logger: Logger,
): Promise<Target> {
  const sameCustomer = and(
    storeScopeCondition(scope, ticket.storeId),
    eq(ticket.storeId, storeId),
    eq(ticket.customerId, customerId),
    isNull(ticket.orderNumber),
  );
  const [open] = await tx.db
    .select()
    .from(ticket)
    .where(and(sameCustomer, notInArray(ticket.status, [...ticketTerminalStatuses])))
    .orderBy(desc(ticket.lastInboundAt))
    .limit(1)
    .for('update');
  if (open) return { kind: 'append', ticket: open };
  const [latest] = await tx.db
    .select()
    .from(ticket)
    .where(sameCustomer)
    .orderBy(desc(ticket.lastInboundAt), desc(ticket.number))
    .limit(1)
    .for('update');
  if (latest?.status === 'merged') return redirectMerged(tx, latest, receivedAt, logger);
  return { kind: 'create' };
}

/**
 * 客户的自动回复找原工单的最后一步（5a）：回的是我方最近发的信，没有订单号的已关闭工单（R-TK-02 本来新建、不重开）也算原工单——
 * 同店铺同客户 30 天内关闭的（同 R-TK-01 的 30 天）归进去、不重开；都没有为新建（调用方改为归档）
 */
async function closedTargetForAutoReply(
  tx: Tx,
  storeId: string,
  customerId: string,
  receivedAt: Date,
): Promise<Target> {
  const closed = await tx.db
    .select()
    .from(ticket)
    .where(
      and(
        eq(ticket.storeId, storeId),
        eq(ticket.customerId, customerId),
        eq(ticket.status, 'closed'),
      ),
    )
    .for('update');
  return reopenOrCreate(tx, closed, receivedAt);
}

const MERGED_LOG: Record<Target['kind'], string> = {
  append: '来信已追加到工单',
  reopen: '来信已重开工单',
  create: '来信已新建工单',
};

/** 把一封来信归并成工单（「来信已接收」的处理器；系统操作，不受店铺范围限制） */
export async function mergeInbound(
  clients: IntegrationClients,
  { messageId, autoPlaced }: { messageId: string; autoPlaced?: { address: string } | undefined },
  context: JobContext,
): Promise<void> {
  const { runtime, logger } = context;
  const mail = await findInboundMessage(runtime.db, SYSTEM_STORE_SCOPE, messageId);
  if (!mail) throw new Error(`没有这封来信：${messageId}`);
  if (mail.direction !== 'inbound' || mail.duplicateOfId) {
    logger.warn({ messageId }, '不是要归并的来信，跳过');
    return;
  }
  const { storeId, recognition } = mail;
  if (!storeId || !recognition) {
    // 未归属店铺的来信留在队列里（channel 不会为它发「来信已接收」），指定店铺或自动归位后才归并
    logger.warn({ messageId }, '来信没有识别出店铺，暂不归并');
    return;
  }
  // 以上与下面的识别结果、客户渠道身份几条，是 channel 的 listMergeableInboundIds 的条件（按时关闭等「要归并的来信」，待办 33），改一处要改另一处
  const { channel, site, source, sender } = recognition;
  if (!isTicketSource(source) || mail.archived) {
    // channel 不会为归档的来信发「来信已接收」；万一收到（或按时关闭前补归并、客户自动回复已归档后重投）也不建工单
    logger.warn({ messageId, source }, '来信已归档，不归并');
    return;
  }
  // 客户渠道身份：亚马逊中转地址、Shopify 联系表单的回复邮箱，其余为发件地址（channel 识别，R-TK-08）
  if (!sender.address) {
    logger.warn({ messageId }, '来信没有客户渠道身份（发件地址），无法确定客户，暂不归并');
    return;
  }
  const store = await findOrderStore(runtime.db, SYSTEM_STORE_SCOPE, storeId);
  if (!store) throw new Error(`来信 ${messageId} 的店铺 ${storeId} 不在了`);
  // 已归并过的（任务重跑）不再去查订单、补拉
  if (await transaction(runtime, (tx) => alreadyMerged(tx, messageId))) return;

  const order = await linkedOrder(runtime, clients, store, { ...mail, recognition }, context);
  const orderNumber = order ? orderNumberOf(order) : null;

  await transaction(runtime, async (tx) => {
    if (await alreadyMerged(tx, messageId)) return;
    // 客户的自动回复（见文件头 5a）：回放不走，恢复过的照普通来信
    const autoReply = mail.autoReply && !mail.restored && !tx.replay;
    const customerId = autoReply
      ? await existingCustomerOf(tx, sender.address)
      : await customerOf(tx, sender);
    await advisoryLock(
      tx,
      orderNumber
        ? `ticket.merge:${storeId}:order:${orderNumber}`
        : `ticket.merge:${storeId}:customer:${sender.address}`,
    );
    // 加锁后再查一次：同一封信的归并任务可能被重复执行
    if (await alreadyMerged(tx, messageId)) return;
    // 与回复识别互斥（回复先于来信入库时它在等这封信），要在锁工单行之前取
    await lockReplyLinks(tx, {
      messageIds: [mail.rfcMessageId],
      mailbox: mail.mailbox,
      threadId: mail.threadId,
    });

    let target: Target = orderNumber
      ? await targetForOrder(tx, SYSTEM_STORE_SCOPE, storeId, orderNumber, mail.receivedAt, logger)
      : customerId
        ? await targetForCustomer(
            tx,
            SYSTEM_STORE_SCOPE,
            storeId,
            customerId,
            mail.receivedAt,
            logger,
          )
        : { kind: 'create' };
    if (autoReply && target.kind === 'create' && customerId) {
      target = await closedTargetForAutoReply(tx, storeId, customerId, mail.receivedAt);
    }
    if (autoReply && target.kind === 'create') {
      // 找不到原工单的客户自动回复：不建工单，归档（P04「已归档来信」可恢复）
      await archiveInboundMail(tx, messageId, 'auto_reply');
      logger.info({ messageId }, '客户的自动回复找不到原工单，已归档，不建工单（PRD 7.3）');
      return;
    }
    const options = { actor: systemActor, cause: { messageId } };
    let merged: { id: string; number: string };
    // 工单里已有、晚于这封信的第一封系统外回复（乱序时才有，系统发出的不算，见文件头第 5 点）：有就说明它已被回复，不是未回复来信
    let firstReplyAt: Date | null = null;
    if (target.kind === 'create') {
      if (!customerId) throw new Error(`来信 ${messageId} 没有客户，不能新建工单`);
      merged = await createTicket(
        tx,
        {
          number: await nextBusinessNumber(tx, 'ticket', mail.receivedAt),
          storeId,
          channel,
          site: siteOf(store, order, site),
          source,
          customerId,
          subject: mail.subject,
          orderNumber,
          firstInboundAt: mail.receivedAt,
          lastInboundAt: mail.receivedAt,
        },
        tx.replay ? 'replay_inbound' : 'inbound',
        options,
      );
    } else {
      // 追加（开着的工单进分诊中，分诊中的为追加、状态不变）或重开（已关闭 → 分诊中）：状态按迁移表变化；回放里按回放的显式行
      // 进「转人工 · 上线前来信」。已被回复的晚到来信不是未回复来信（1.4），状态不变——追加不迁移，已关闭的也不重开、只归进这张工单。
      // 最近来信取较晚的一封（来信可能乱序到达）
      firstReplyAt = await firstReplyAfter(tx, target.ticket.id, mail.receivedAt);
      const reopen = target.kind === 'reopen';
      const event = tx.replay
        ? reopen
          ? 'replay_reopen'
          : 'replay_inbound'
        : reopen
          ? 'inbound_reopen'
          : 'inbound';
      // 客户的自动回复同样不迁移：追加不变、已关闭的不重开（5a）
      const current =
        firstReplyAt || autoReply
          ? target.ticket
          : await applyTransition(tx, target.ticket.id, event, options);
      const latest =
        mail.receivedAt > current.lastInboundAt ? mail.receivedAt : current.lastInboundAt;
      merged = await updateWithVersion(tx, ticket, current, {
        lastInboundAt: latest,
        updatedAt: tx.now,
      });
    }

    // 重复联系（R-TK-03，repeat-contact.ts）：追加与重开的客户来信，它之前我方最近一封回复是结论性回复就计一次
    const repeatContact =
      target.kind !== 'create' &&
      source === 'customer' &&
      (await countsAsRepeatContact(tx, merged.id, mail.receivedAt));
    await tx.db.insert(ticketMessage).values({
      ticketId: merged.id,
      channelMessageId: messageId,
      direction: 'inbound',
      receivedAt: mail.receivedAt,
      source,
      channel,
      ...inboundSlaColumns({
        source,
        receivedAt: mail.receivedAt,
        firstReplyAt,
        now: tx.now,
      }),
      attachedAt: tx.now,
      repeatContact,
      createdAt: tx.now,
    });
    if (autoReply) {
      await markNoReplyByRule(tx, { ticketId: merged.id, messageId, rule: 'auto_reply' });
    }
    await ticketsChanged(tx);
    await retryWaitingReplies(tx, mail);
    // 来信已归并到工单（新建、重开或追加）：ai 订阅启动流水线；回放期间不发，已被回复的晚到来信、客户的自动回复不用处理
    if (!tx.replay && !firstReplyAt && !autoReply) {
      // 关联到了订单：没注册过的单号按需注册 17TRACK（排在流水线之前；还没取回的轨迹事实写「轨迹查询中」，第 17 张，协调者 Q1）
      if (order) await requestTrackingRegistration(tx, order);
      await tx.publish(ticketInboundReadyEvent, { ticketId: merged.id, messageId });
    }
    if (autoPlaced) {
      const copy = unassignedNotificationCopy.placed;
      await notifyByRule(
        tx,
        'unassigned_mail_placed',
        { storeId },
        {
          title: copy.title,
          body: copy.body(sender.name || sender.address, autoPlaced.address, store.name),
          object: { type: 'ticket', id: merged.number, label: merged.number },
        },
      );
    }
    logger.info(
      {
        messageId,
        ticket: merged.number,
        orderNumber,
        merged: target.kind,
        answered: !!firstReplyAt,
        autoReply,
      },
      autoReply
        ? '客户的自动回复归进工单，标记无需回复，状态不变（PRD 7.3）'
        : firstReplyAt
          ? '已被回复的晚到来信归进工单，状态不变'
          : MERGED_LOG[target.kind],
    );
  });
}
