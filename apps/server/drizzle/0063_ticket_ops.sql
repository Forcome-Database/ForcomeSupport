-- 合并期第 9 片 ③（待办 14）：工单操作——负责人变更（认领、改派、转客服主管与撤销，I22）、发信记录的后续事项（发送后转「等外部」
-- 与在等谁，I24 ②）、等外部的下一次跟进提醒时刻（R-SL-09，每满 3 个工作日；ticket.time_limits 对还没算的现有等外部工单按进入时刻补算）、
-- 来信计了一次重复联系（R-TK-03；工单的次数由它数出来）
CREATE TABLE "ticket"."outbound_follow_up" (
	"outbound_id" uuid PRIMARY KEY NOT NULL,
	"ticket_id" uuid NOT NULL,
	"waiting_on" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ticket"."owner_change" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"ticket_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"from_owner_id" uuid,
	"to_owner_id" uuid,
	"actor_id" uuid NOT NULL,
	"actor_name" text NOT NULL,
	"undoes_id" uuid,
	"undone_at" timestamp with time zone,
	"occurred_at" timestamp with time zone NOT NULL,
	CONSTRAINT "owner_change_undoes" CHECK (("ticket"."owner_change"."kind" = 'undo') = ("ticket"."owner_change"."undoes_id" IS NOT NULL)),
	CONSTRAINT "owner_change_claim_to" CHECK ("ticket"."owner_change"."kind" <> 'claim' OR "ticket"."owner_change"."to_owner_id" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "ticket"."ticket" ADD COLUMN "waiting_remind_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ticket"."ticket_message" ADD COLUMN "repeat_contact" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ticket"."outbound_follow_up" ADD CONSTRAINT "outbound_follow_up_ticket_id_ticket_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "ticket"."ticket"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket"."owner_change" ADD CONSTRAINT "owner_change_ticket_id_ticket_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "ticket"."ticket"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket"."owner_change" ADD CONSTRAINT "owner_change_undoes_id_fkey" FOREIGN KEY ("undoes_id") REFERENCES "ticket"."owner_change"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "owner_change_ticket_idx" ON "ticket"."owner_change" USING btree ("ticket_id","occurred_at");--> statement-breakpoint
CREATE INDEX "ticket_waiting_remind_idx" ON "ticket"."ticket" USING btree ("waiting_remind_at") WHERE "ticket"."ticket"."status" = 'awaiting_external';--> statement-breakpoint
CREATE INDEX "ticket_message_repeat_contact_idx" ON "ticket"."ticket_message" USING btree ("ticket_id") WHERE "ticket"."ticket_message"."repeat_contact";--> statement-breakpoint
ALTER TABLE "ticket"."ticket_message" ADD CONSTRAINT "ticket_message_repeat_contact_inbound" CHECK (NOT "ticket"."ticket_message"."repeat_contact" OR "ticket"."ticket_message"."direction" = 'inbound');