-- 待办 02 工单状态机换代（合并期规格 2.5、3.6；ADR 0006「加列分三步」的第一步）：工单加负责人、转人工原因与说明、优先级、紧急度与截止日期、
-- 执行失败、等外部、挂着的审批单、售后两个标记、AI 未处理、注入嫌疑、发送结果不明的那封、7 天自动关闭的到期时刻、合并到；来信加分析结果、
-- 归档与归入时刻（可空，0043 回填第一期数据，0044 改必填、重建部分索引、加约束）。
ALTER TABLE "ticket"."ticket" ADD COLUMN "owner_id" uuid;--> statement-breakpoint
ALTER TABLE "ticket"."ticket" ADD COLUMN "handoff_reason" text;--> statement-breakpoint
ALTER TABLE "ticket"."ticket" ADD COLUMN "handoff_note" text;--> statement-breakpoint
ALTER TABLE "ticket"."ticket" ADD COLUMN "priority" text DEFAULT 'normal' NOT NULL;--> statement-breakpoint
ALTER TABLE "ticket"."ticket" ADD COLUMN "urgency" text;--> statement-breakpoint
ALTER TABLE "ticket"."ticket" ADD COLUMN "due_date" date;--> statement-breakpoint
ALTER TABLE "ticket"."ticket" ADD COLUMN "execution_failed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ticket"."ticket" ADD COLUMN "waiting_on" text;--> statement-breakpoint
ALTER TABLE "ticket"."ticket" ADD COLUMN "waiting_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ticket"."ticket" ADD COLUMN "open_approval_id" uuid;--> statement-breakpoint
ALTER TABLE "ticket"."ticket" ADD COLUMN "has_open_aftersales" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ticket"."ticket" ADD COLUMN "aftersales_reply_stage" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ticket"."ticket" ADD COLUMN "ai_unprocessed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ticket"."ticket" ADD COLUMN "injection_suspected" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ticket"."ticket" ADD COLUMN "send_unknown_outbound_id" uuid;--> statement-breakpoint
ALTER TABLE "ticket"."ticket" ADD COLUMN "status_change_due_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ticket"."ticket" ADD COLUMN "merged_into_id" uuid;--> statement-breakpoint
ALTER TABLE "ticket"."ticket_message" ADD COLUMN "intent" text;--> statement-breakpoint
ALTER TABLE "ticket"."ticket_message" ADD COLUMN "secondary_intent" text;--> statement-breakpoint
ALTER TABLE "ticket"."ticket_message" ADD COLUMN "sentiment" text;--> statement-breakpoint
ALTER TABLE "ticket"."ticket_message" ADD COLUMN "language" text;--> statement-breakpoint
ALTER TABLE "ticket"."ticket_message" ADD COLUMN "urgency" text;--> statement-breakpoint
ALTER TABLE "ticket"."ticket_message" ADD COLUMN "due_date" date;--> statement-breakpoint
ALTER TABLE "ticket"."ticket_message" ADD COLUMN "risk_signals" jsonb;--> statement-breakpoint
ALTER TABLE "ticket"."ticket_message" ADD COLUMN "analysis_certain" boolean;--> statement-breakpoint
ALTER TABLE "ticket"."ticket_message" ADD COLUMN "analysis_run_id" uuid;--> statement-breakpoint
ALTER TABLE "ticket"."ticket_message" ADD COLUMN "archived_reason" text;--> statement-breakpoint
ALTER TABLE "ticket"."ticket_message" ADD COLUMN "archived_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ticket"."ticket_message" ADD COLUMN "attached_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ticket"."ticket" ADD CONSTRAINT "ticket_merged_into_id_fkey" FOREIGN KEY ("merged_into_id") REFERENCES "ticket"."ticket"("id") ON DELETE no action ON UPDATE no action;