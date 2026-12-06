-- 合并期第 8 片 ②（待办 11）：发出前复核、结果不明与发信看门狗——
-- 按需同步的等待标记 mailbox_sync.sync_requested_at（规格 3.5 写在 store_mailbox，编辑店铺时进线邮箱整行替换，落在按地址的同步记录上）；
-- 发信记录加每次尝试的时刻、结果不明的时刻、拦下它的新来信、重新发送的去向；工单一侧已处理过的发信结果 ticket.outbound_notice。
-- 末尾：已有的失败发信记录在待办 09 已通知过发送人，补记 failed 免得对账再发一次；已有的结果不明记录补上结果不明的时刻（之前没订阅方，交对账补标记与通知）
CREATE TABLE "ticket"."outbound_notice" (
	"outbound_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"ticket_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "outbound_notice_outbound_id_kind_pk" PRIMARY KEY("outbound_id","kind")
);
--> statement-breakpoint
ALTER TABLE "channel"."mailbox_sync" ADD COLUMN "sync_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "channel"."outbound" ADD COLUMN "attempt_times" timestamp with time zone[] DEFAULT '{}'::timestamptz[] NOT NULL;--> statement-breakpoint
ALTER TABLE "channel"."outbound" ADD COLUMN "result_unknown_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "channel"."outbound" ADD COLUMN "held_message_id" uuid;--> statement-breakpoint
ALTER TABLE "channel"."outbound" ADD COLUMN "resent_as_id" uuid;--> statement-breakpoint
ALTER TABLE "ticket"."outbound_notice" ADD CONSTRAINT "outbound_notice_ticket_id_ticket_id_fk" FOREIGN KEY ("ticket_id") REFERENCES "ticket"."ticket"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel"."outbound" ADD CONSTRAINT "outbound_held_message_id_message_id_fk" FOREIGN KEY ("held_message_id") REFERENCES "channel"."message"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel"."outbound" ADD CONSTRAINT "outbound_resent_as_id_outbound_id_fk" FOREIGN KEY ("resent_as_id") REFERENCES "channel"."outbound"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
INSERT INTO "ticket"."outbound_notice" ("outbound_id", "kind", "ticket_id", "created_at")
  SELECT "id", 'failed', "ticket_id", now() FROM "channel"."outbound" WHERE "status" = 'failed'
  ON CONFLICT DO NOTHING;--> statement-breakpoint
UPDATE "channel"."outbound" SET "result_unknown_at" = "updated_at" WHERE "status" = 'unknown' AND "result_unknown_at" IS NULL;
