-- 合并期第 10 片（待办 15）：已归档来信的两列从 ticket.ticket_message 挪到 channel.message（0060）——被规则直接归档的来信没有工单，
-- 放不进工单消息表；0042 加的这两列一直没有写过，直接删掉（ADR 0014 修订（第 10 片落地））
ALTER TABLE "ticket"."ticket_message" DROP COLUMN "archived_reason";--> statement-breakpoint
ALTER TABLE "ticket"."ticket_message" DROP COLUMN "archived_until";