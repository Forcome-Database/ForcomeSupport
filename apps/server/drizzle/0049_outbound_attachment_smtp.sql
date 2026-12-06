-- 合并期第 8 片（待办 09「发信通道 ①」）：发信记录 channel.outbound、来信附件 channel.attachment 与来信的对应 message_attachment
-- （规格 3.5）；163 企业邮箱的 SMTP 服务器与端口（K8 完整版，先加可空的列，0050 回填、0051 并进表约束，ADR 0006 三步迁移）；
-- 调用记录带店铺邮箱（K26 按邮箱筛）
CREATE TABLE "channel"."attachment" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"content_hash" text NOT NULL,
	"content_type" text NOT NULL,
	"size" integer NOT NULL,
	"storage_path" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "attachment_content_hash_key" UNIQUE("content_hash"),
	CONSTRAINT "attachment_size_check" CHECK ("channel"."attachment"."size" >= 0)
);
--> statement-breakpoint
CREATE TABLE "channel"."message_attachment" (
	"message_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"attachment_id" uuid NOT NULL,
	"filename" text NOT NULL,
	"content_type" text NOT NULL,
	"inline" boolean DEFAULT false NOT NULL,
	"content_id" text,
	CONSTRAINT "message_attachment_message_id_position_pk" PRIMARY KEY("message_id","position")
);
--> statement-breakpoint
CREATE TABLE "channel"."outbound" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"ticket_id" uuid NOT NULL,
	"inbound_message_id" uuid NOT NULL,
	"sender_id" uuid,
	"reply_type" text,
	"store_id" uuid NOT NULL,
	"mailbox" text NOT NULL,
	"from_name" text,
	"thread_id" text,
	"to_addresses" text[] NOT NULL,
	"subject" text NOT NULL,
	"text_body" text NOT NULL,
	"html_body" text,
	"message_id" text NOT NULL,
	"in_reply_to" text,
	"references" text[] DEFAULT '{}'::text[] NOT NULL,
	"idempotency_key" text NOT NULL,
	"status" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"first_deferred_at" timestamp with time zone,
	"sync_ref_at" timestamp with time zone,
	"approval_id" uuid,
	"draft_id" uuid,
	"auto_send_id" uuid,
	"post_send_actions" jsonb,
	"last_error" text,
	"sent_at" timestamp with time zone,
	"sent_message_id" uuid,
	"bounced_at" timestamp with time zone,
	"bounce_reason" text,
	"bounce_message_id" uuid,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "outbound_idempotency_key" UNIQUE("idempotency_key"),
	CONSTRAINT "outbound_message_id_key" UNIQUE("message_id")
);
--> statement-breakpoint
ALTER TABLE "channel"."store_mailbox" ADD COLUMN "smtp_host" text;--> statement-breakpoint
ALTER TABLE "channel"."store_mailbox" ADD COLUMN "smtp_port" integer;--> statement-breakpoint
ALTER TABLE "integration"."call_record" ADD COLUMN "mailbox" text;--> statement-breakpoint
ALTER TABLE "channel"."message_attachment" ADD CONSTRAINT "message_attachment_message_id_message_id_fk" FOREIGN KEY ("message_id") REFERENCES "channel"."message"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel"."message_attachment" ADD CONSTRAINT "message_attachment_attachment_id_attachment_id_fk" FOREIGN KEY ("attachment_id") REFERENCES "channel"."attachment"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel"."outbound" ADD CONSTRAINT "outbound_inbound_message_id_message_id_fk" FOREIGN KEY ("inbound_message_id") REFERENCES "channel"."message"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel"."outbound" ADD CONSTRAINT "outbound_store_id_store_id_fk" FOREIGN KEY ("store_id") REFERENCES "channel"."store"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel"."outbound" ADD CONSTRAINT "outbound_sent_message_id_message_id_fk" FOREIGN KEY ("sent_message_id") REFERENCES "channel"."message"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel"."outbound" ADD CONSTRAINT "outbound_bounce_message_id_message_id_fk" FOREIGN KEY ("bounce_message_id") REFERENCES "channel"."message"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "message_attachment_attachment_idx" ON "channel"."message_attachment" USING btree ("attachment_id");--> statement-breakpoint
CREATE INDEX "outbound_ticket_idx" ON "channel"."outbound" USING btree ("ticket_id");--> statement-breakpoint
CREATE INDEX "outbound_held_idx" ON "channel"."outbound" USING btree ("mailbox","created_at") WHERE "channel"."outbound"."status" = 'queued' AND "channel"."outbound"."next_attempt_at" IS NULL;--> statement-breakpoint
CREATE INDEX "outbound_status_next_idx" ON "channel"."outbound" USING btree ("status","next_attempt_at");--> statement-breakpoint
CREATE INDEX "call_record_mailbox_started_idx" ON "integration"."call_record" USING btree ("mailbox","started_at");