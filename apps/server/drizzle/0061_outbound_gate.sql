-- 合并期第 8 片 ②（待办 11）：发出前复核、结果不明与发信看门狗。两部分合成一张（还没有任何环境跑过，协调者 2026-12-06 定）：
-- 一、开发时写的（原迁移 0057，两次合主线先后改号 0059、0061）：
--   按需同步的等待标记 mailbox_sync.sync_requested_at（规格 3.5 写在 store_mailbox，编辑店铺时进线邮箱整行替换，落在按地址的同步记录上）；
--   发信记录加每次尝试的时刻、结果不明的时刻、拦下它的新来信、重新发送的去向；工单一侧已处理过的发信结果 ticket.outbound_notice。
--   已有的失败发信记录在待办 09 已通知过发送人，补记 failed 免得对账再发一次；已有的结果不明记录补上结果不明的时刻（之前没订阅方，交对账补标记与通知）。
-- 二、验收后加的（原为单独一张 outbound_failure_cause，放在最后两句）：发信记录记下失败的种类 failure_cause——E-04 自动重试用尽为 exhausted，
--   不可重试的（统一动作 failed_permanent：发信白名单拦下、发件邮箱已不在店铺或缺服务器配置）为 permanent；不可重试的不给「立即重试」，写原因与怎么办。
--   已有的失败记录（不含退信）按记下的错误补上种类，认不出的算重试用尽（与之前一样可以「立即重试」）。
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
UPDATE "channel"."outbound" SET "result_unknown_at" = "updated_at" WHERE "status" = 'unknown' AND "result_unknown_at" IS NULL;--> statement-breakpoint
ALTER TABLE "channel"."outbound" ADD COLUMN "failure_cause" text;--> statement-breakpoint
UPDATE "channel"."outbound" SET "failure_cause" = CASE
    WHEN "last_error" LIKE '收件人不在发信白名单里%'
      OR "last_error" LIKE '%已不是这个店铺的进线邮箱%'
      OR "last_error" LIKE '%缺 IMAP 或 SMTP 的服务器配置%' THEN 'permanent'
    ELSE 'exhausted'
  END
  WHERE "status" = 'failed' AND "bounced_at" IS NULL;
