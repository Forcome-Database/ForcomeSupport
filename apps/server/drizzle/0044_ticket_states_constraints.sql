-- 待办 02 工单状态机换代（ADR 0006「加列分三步」的第三步）：归入时刻改必填；两个「开着的工单」部分索引随终态集合（已关闭、已合并，isOpenStatus）
-- 重建；7 天自动关闭按工单的到期时刻扫描（部分索引）；状态变更的到期时刻约束去掉 idle_14_days；工单加到期时刻、合并到、等外部三条一致性约束；
-- 工单量的视图与索引把回放的新建与重开一并计入（replay_inbound 从「无」迁出、replay_reopen）。
DROP VIEW "ticket"."customer_trigger_event";--> statement-breakpoint
ALTER TABLE "ticket"."status_change" DROP CONSTRAINT "status_change_due_at";--> statement-breakpoint
DROP INDEX "ticket"."status_change_trigger_message_idx";--> statement-breakpoint
DROP INDEX "ticket"."ticket_open_without_order_idx";--> statement-breakpoint
DROP INDEX "ticket"."ticket_open_last_inbound_idx";--> statement-breakpoint
ALTER TABLE "ticket"."ticket_message" ALTER COLUMN "attached_at" SET NOT NULL;--> statement-breakpoint
CREATE INDEX "ticket_status_change_due_idx" ON "ticket"."ticket" USING btree ("status_change_due_at") WHERE "ticket"."ticket"."status" IN ('awaiting_customer', 'resolved');--> statement-breakpoint
CREATE INDEX "status_change_trigger_message_idx" ON "ticket"."status_change" USING btree ("channel_message_id") WHERE "ticket"."status_change"."event" IN ('inbound_reopen', 'replay_reopen') OR ("ticket"."status_change"."event" IN ('inbound', 'replay_inbound') AND "ticket"."status_change"."from_status" IS NULL);--> statement-breakpoint
CREATE INDEX "ticket_open_without_order_idx" ON "ticket"."ticket" USING btree ("store_id","customer_id") WHERE "ticket"."ticket"."order_number" IS NULL AND "ticket"."ticket"."status" NOT IN ('closed', 'merged');--> statement-breakpoint
CREATE INDEX "ticket_open_last_inbound_idx" ON "ticket"."ticket" USING btree ("status","last_inbound_at") WHERE "ticket"."ticket"."status" NOT IN ('closed', 'merged');--> statement-breakpoint
ALTER TABLE "ticket"."status_change" ADD CONSTRAINT "status_change_due_at" CHECK (("ticket"."status_change"."event" = 'idle_7_days') = ("ticket"."status_change"."due_at" IS NOT NULL) AND "ticket"."status_change"."due_at" <= "ticket"."status_change"."occurred_at");--> statement-breakpoint
ALTER TABLE "ticket"."ticket" ADD CONSTRAINT "ticket_status_change_due_at" CHECK (("ticket"."ticket"."status" IN ('awaiting_customer', 'resolved')) = ("ticket"."ticket"."status_change_due_at" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "ticket"."ticket" ADD CONSTRAINT "ticket_merged_into" CHECK (("ticket"."ticket"."status" = 'merged') = ("ticket"."ticket"."merged_into_id" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "ticket"."ticket" ADD CONSTRAINT "ticket_waiting_on" CHECK (("ticket"."ticket"."status" <> 'awaiting_external' OR "ticket"."ticket"."waiting_on" IS NOT NULL)
        AND ("ticket"."ticket"."waiting_on" IS NULL) = ("ticket"."ticket"."waiting_since" IS NULL));--> statement-breakpoint
CREATE VIEW "ticket"."customer_trigger_event" AS (SELECT "ticket"."status_change"."id" AS status_change_id, "ticket"."status_change"."ticket_id" AS ticket_id,
  "ticket"."ticket"."store_id" AS store_id, "ticket"."ticket"."site" AS site,
  "ticket"."ticket_message"."received_at" AS received_at, "ticket"."ticket_message"."channel" AS channel
FROM "ticket"."status_change"
JOIN "ticket"."ticket_message" ON "ticket"."ticket_message"."channel_message_id" = "ticket"."status_change"."channel_message_id"
JOIN "ticket"."ticket" ON "ticket"."ticket"."id" = "ticket"."status_change"."ticket_id"
WHERE ("ticket"."status_change"."event" IN ('inbound_reopen', 'replay_reopen') OR ("ticket"."status_change"."event" IN ('inbound', 'replay_inbound') AND "ticket"."status_change"."from_status" IS NULL))
  AND "ticket"."ticket_message"."direction" = 'inbound' AND "ticket"."ticket_message"."source" = 'customer');