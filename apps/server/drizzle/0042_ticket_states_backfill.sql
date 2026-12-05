-- 待办 02 工单状态机换代（ADR 0006「加列分三步」的第二步）：第一期数据按「第一期数据迁移映射表」（合并期规格 2.5，待办 02 Comments）改写。
-- 只有开发测试库有数据（生产没有一期数据，D-36）；改完按需 reset-inbound 与 db:seed 重建来信。重跑无害（都按旧值匹配或只补空值）。
-- 工单与状态变更记录同时改：提交时的守卫（0007）要求工单状态、关闭原因等于最近一条状态变更记录的目标状态与关闭原因。
-- 1. 状态「待回复」→ 转人工，原因「流水线未接入」（pipeline_stub）；状态变更记录与「标记无需回复」的事件行里的待回复一并改为转人工
UPDATE "ticket"."status_change" SET "from_status" = 'handoff' WHERE "from_status" = 'awaiting_reply';--> statement-breakpoint
UPDATE "ticket"."status_change" SET "to_status" = 'handoff' WHERE "to_status" = 'awaiting_reply';--> statement-breakpoint
UPDATE "ticket"."no_reply_event" SET "to_status" = 'handoff' WHERE "to_status" = 'awaiting_reply';--> statement-breakpoint
UPDATE "ticket"."ticket" SET "status" = 'handoff', "handoff_reason" = 'pipeline_stub' WHERE "status" = 'awaiting_reply';--> statement-breakpoint
-- 2. 14 天「未识别到回复」的关闭 → 等客户 7 天的关闭，关闭原因「客户未回复」（第一期这条规则关的单，客户都没再来信）；到期时刻保留原值
UPDATE "ticket"."status_change" SET "event" = 'idle_7_days', "close_reason" = 'customer_no_reply' WHERE "event" = 'idle_14_days';--> statement-breakpoint
UPDATE "ticket"."status_change" SET "close_reason" = 'customer_no_reply' WHERE "close_reason" = 'reply_not_detected';--> statement-breakpoint
UPDATE "ticket"."ticket" SET "close_reason" = 'customer_no_reply' WHERE "close_reason" = 'reply_not_detected';--> statement-breakpoint
-- 3. 等客户、已解决的 7 天自动关闭按迁移时刻 + 7 天起算（第一期从最近来信起算，没有进入时刻可沿用）
UPDATE "ticket"."ticket" SET "status_change_due_at" = now() + interval '7 days'
  WHERE "status" IN ('awaiting_customer', 'resolved') AND "status_change_due_at" IS NULL;--> statement-breakpoint
-- 4. 消息的归入时刻：第一期已有的消息按入库时刻（created_at）回填
UPDATE "ticket"."ticket_message" SET "attached_at" = "created_at" WHERE "attached_at" IS NULL;--> statement-breakpoint
-- 5. 当场核对守卫（0007 的延迟触发器）：drizzle 把待执行的迁移放在同一个事务里，改过工单的行留着待触发的检查时，0042 不能在工单表上
--    建索引（cannot CREATE INDEX ... pending trigger events）。先当场核对清掉，再恢复延迟，后面的迁移照常在提交时核对。
SET CONSTRAINTS "ticket"."ticket_status_matches_log" IMMEDIATE;--> statement-breakpoint
SET CONSTRAINTS "ticket"."ticket_status_matches_log" DEFERRED;
