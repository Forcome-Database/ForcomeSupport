import {
  defaultReplyLanguage,
  type ReplyLanguage,
  type Site,
  type TicketChannel,
  type TicketStatus,
} from '@forcome/contracts';
import { asc, eq } from 'drizzle-orm';
import type { DbExecutor } from '../core';
import { conversationForAi, type AiMessage } from './ai-records';
import { replyLetterOf } from './reply-composer';
import { customer, customerIdentity, ticket, ticketMessage } from './schema';

/*
 * 交给 ai 沉淀知识的工单（合并期待办 20；PRD R-KB-03、R-KB-04）：知识缺口的来源、FAQ 候选的起草都从这里取——工单是哪家店、客户说哪种
 * 语言、整段对话，以及客户的名字、地址与订单号（问答里不许出现，起草完拿它们核对）。后台任务读，不受店铺范围限制。
 */

export interface KnowledgeTicketMessage extends AiMessage {
  /** 标着「无需回复」（第 15 张短路判的致谢、自动回复，或坐席标的）：不算客户追问 */
  readonly noReply: boolean;
}

export interface KnowledgeTicket {
  readonly id: string;
  readonly number: string;
  readonly storeId: string;
  readonly site: Site;
  readonly channel: TicketChannel;
  readonly status: TicketStatus;
  readonly customerName: string;
  /** 客户写信用的地址 */
  readonly customerAddresses: readonly string[];
  readonly orderNumber: string | null;
  /** 客户的语言（最近一封客户来信的；判不出按站点） */
  readonly language: ReplyLanguage;
  /** 最近一封客户来信（缺口的来信片段取它）；没有为 null */
  readonly letter: KnowledgeTicketMessage | null;
  /** 来信与归到这里的我方回复，按到达先后 */
  readonly messages: readonly KnowledgeTicketMessage[];
}

/** 一张工单；没有为 null */
export async function ticketForKnowledge(
  db: DbExecutor,
  ticketId: string,
): Promise<KnowledgeTicket | null> {
  const [row] = await db
    .select({
      id: ticket.id,
      number: ticket.number,
      storeId: ticket.storeId,
      site: ticket.site,
      channel: ticket.channel,
      status: ticket.status,
      orderNumber: ticket.orderNumber,
      customerId: ticket.customerId,
      customerName: customer.name,
    })
    .from(ticket)
    .innerJoin(customer, eq(customer.id, ticket.customerId))
    .where(eq(ticket.id, ticketId));
  if (!row) return null;
  const [identities, links, letter, conversation] = await Promise.all([
    db
      .select({ address: customerIdentity.address })
      .from(customerIdentity)
      .where(eq(customerIdentity.customerId, row.customerId))
      .orderBy(asc(customerIdentity.createdAt)),
    db
      .select({ id: ticketMessage.channelMessageId, noReplyAt: ticketMessage.noReplyAt })
      .from(ticketMessage)
      .where(eq(ticketMessage.ticketId, ticketId)),
    replyLetterOf(db, ticketId),
    conversationForAi(db, ticketId),
  ]);
  const noReply = new Set(links.filter((l) => l.noReplyAt !== null).map((l) => l.id));
  const messages = (conversation?.messages ?? []).map((message) => ({
    ...message,
    noReply: noReply.has(message.id),
  }));
  const { customerId: _, ...facts } = row;
  return {
    ...facts,
    customerAddresses: identities.map((i) => i.address),
    language: defaultReplyLanguage(letter?.language ?? null, row.site),
    letter: messages.find((message) => message.id === letter?.channelMessageId) ?? null,
    messages,
  };
}
