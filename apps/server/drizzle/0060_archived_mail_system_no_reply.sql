-- 合并期第 10 片（待办 15）：
-- - channel.message 加已归档来信的归档原因、保留至与恢复时刻（PRD 7.3 表下、I33 ②；保留至只决定 P04「已归档来信」能不能查到与恢复，
--   原文长期保留，规格 1.6、ADR 0004），并回填之前入库的平台通知与营销；
-- - ticket.ticket_message 加 no_reply_rule：系统按规则标记无需回复（致谢与确认、客户的自动回复），标记人 id 为空 ⇔ 系统标记
ALTER TABLE "ticket"."ticket_message" DROP CONSTRAINT "ticket_message_no_reply";--> statement-breakpoint
ALTER TABLE "channel"."message" ADD COLUMN "archived_reason" text;--> statement-breakpoint
ALTER TABLE "channel"."message" ADD COLUMN "archived_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "channel"."message" ADD COLUMN "restored_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ticket"."ticket_message" ADD COLUMN "no_reply_rule" text;--> statement-breakpoint
-- 回填：之前入库就归档的平台通知与营销（来信、不是别的邮箱收到的副本），归档原因取来源，保留至按入库时刻 + 30 天
UPDATE "channel"."message" SET "archived_reason" = "source", "archived_until" = "created_at" + interval '30 days'
WHERE "direction" = 'inbound' AND "duplicate_of_id" IS NULL AND "source" IN ('platform_notification', 'marketing');--> statement-breakpoint
CREATE INDEX "message_archived_idx" ON "channel"."message" USING btree ("archived_until") WHERE "channel"."message"."archived_reason" IS NOT NULL AND "channel"."message"."restored_at" IS NULL;--> statement-breakpoint
ALTER TABLE "channel"."message" ADD CONSTRAINT "message_archived_pair" CHECK (("channel"."message"."archived_reason" IS NULL) = ("channel"."message"."archived_until" IS NULL) AND ("channel"."message"."restored_at" IS NULL OR "channel"."message"."archived_reason" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "ticket"."ticket_message" ADD CONSTRAINT "ticket_message_no_reply" CHECK (("ticket"."ticket_message"."no_reply_by_id" IS NULL AND "ticket"."ticket_message"."no_reply_by_name" IS NULL AND "ticket"."ticket_message"."no_reply_at" IS NULL AND "ticket"."ticket_message"."no_reply_rule" IS NULL)
        OR ("ticket"."ticket_message"."no_reply_by_name" IS NOT NULL AND "ticket"."ticket_message"."no_reply_at" IS NOT NULL AND "ticket"."ticket_message"."direction" = 'inbound'
          AND ("ticket"."ticket_message"."no_reply_by_id" IS NULL) = ("ticket"."ticket_message"."no_reply_rule" IS NOT NULL)));