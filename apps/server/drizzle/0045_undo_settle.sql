-- 合并期待办 04 撤销窗口与留痕迹操作的 settle（规格 1.2、1.3；ADR 0006「加列分三步」，这几列都可空，回填在 0046，约束对空值成立所以一起加）：
-- core.client_request 记客户端提交类请求的 (操作, request_id) 与第一次的结果（不留痕迹的撤销窗口：离开页面时 keepalive 发出、下次打开补交、重试都带同一个 request_id）；
-- 留痕迹的操作加 settle 时刻——工单状态变更记录的 settled_at（ticket.status_changed 发出的时刻）与 undone_at（被撤销）、来信「标记无需回复」的
-- no_reply_settled_at、售后单「设为已完成」的 settled_at，各配一条部分索引给每分钟的 settle 扫描。
CREATE TABLE "core"."client_request" (
	"operation" text NOT NULL,
	"request_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"result" jsonb,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "client_request_operation_request_id_pk" PRIMARY KEY("operation","request_id")
);
--> statement-breakpoint
ALTER TABLE "aftersales"."aftersales" ADD COLUMN "settled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ticket"."status_change" ADD COLUMN "settled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ticket"."status_change" ADD COLUMN "undone_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ticket"."ticket_message" ADD COLUMN "no_reply_settled_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "aftersales_unsettled_completion_idx" ON "aftersales"."aftersales" USING btree ("completed_at") WHERE "aftersales"."aftersales"."status" = 'completed' AND "aftersales"."aftersales"."settled_at" IS NULL;--> statement-breakpoint
CREATE INDEX "status_change_unsettled_idx" ON "ticket"."status_change" USING btree ("occurred_at") WHERE "ticket"."status_change"."settled_at" IS NULL AND "ticket"."status_change"."undone_at" IS NULL;--> statement-breakpoint
CREATE INDEX "ticket_message_no_reply_unsettled_idx" ON "ticket"."ticket_message" USING btree ("no_reply_at") WHERE "ticket"."ticket_message"."no_reply_at" IS NOT NULL AND "ticket"."ticket_message"."no_reply_settled_at" IS NULL;--> statement-breakpoint
ALTER TABLE "aftersales"."aftersales" ADD CONSTRAINT "aftersales_settled_at_check" CHECK ("aftersales"."aftersales"."settled_at" IS NULL OR ("aftersales"."aftersales"."status" = 'completed' AND "aftersales"."aftersales"."settled_at" >= "aftersales"."aftersales"."completed_at"));--> statement-breakpoint
ALTER TABLE "ticket"."status_change" ADD CONSTRAINT "status_change_settled_or_undone" CHECK ("ticket"."status_change"."settled_at" IS NULL OR "ticket"."status_change"."undone_at" IS NULL);--> statement-breakpoint
ALTER TABLE "ticket"."ticket_message" ADD CONSTRAINT "ticket_message_no_reply_settled" CHECK ("ticket"."ticket_message"."no_reply_settled_at" IS NULL OR ("ticket"."ticket_message"."no_reply_at" IS NOT NULL AND "ticket"."ticket_message"."no_reply_settled_at" >= "ticket"."ticket_message"."no_reply_at"));