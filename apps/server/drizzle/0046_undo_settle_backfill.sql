-- 合并期待办 04（ADR 0006「加列分三步」的回填）：已有的数据都早过了撤销窗口，按生效时刻记为已 settle，不补发事件——
-- 状态变更记录按发生时刻；被「标记无需回复」的来信按标记时刻；已完成的售后单按完成时间。重跑无害（只补空值）。
UPDATE "ticket"."status_change" SET "settled_at" = "occurred_at" WHERE "settled_at" IS NULL AND "undone_at" IS NULL;--> statement-breakpoint
UPDATE "ticket"."ticket_message" SET "no_reply_settled_at" = "no_reply_at" WHERE "no_reply_at" IS NOT NULL AND "no_reply_settled_at" IS NULL;--> statement-breakpoint
UPDATE "aftersales"."aftersales" SET "settled_at" = "completed_at" WHERE "status" = 'completed' AND "settled_at" IS NULL;
