-- 合并期第 10 片（待办 13）：流水线运行记录 ai.pipeline_run（规格 3.8、4.0、4.1 ⓪）——每封需处理的来信每触发一次一行，
-- 「来信 + 触发原因 + trigger_ref」唯一（NULLS NOT DISTINCT）；看门狗判死、补跑让出实时只看这张表
CREATE TABLE "ai"."pipeline_run" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"message_id" uuid NOT NULL,
	"ticket_id" uuid NOT NULL,
	"trigger" text NOT NULL,
	"trigger_ref" uuid,
	"status" text NOT NULL,
	"discarded_premise" text,
	"compute_started_at" timestamp with time zone,
	"seen_inbound" integer,
	"seen_replies" integer,
	"steps" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"degradation" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"result" jsonb,
	"model_attempt" integer DEFAULT 1 NOT NULL,
	"first_failure_at" timestamp with time zone,
	"next_attempt_at" timestamp with time zone,
	"last_activity_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "pipeline_run_trigger_key" UNIQUE NULLS NOT DISTINCT("message_id","trigger","trigger_ref"),
	CONSTRAINT "pipeline_run_trigger_check" CHECK ("ai"."pipeline_run"."trigger" IN ('inbound', 'merged_inbound', 'stuck_retrigger', 'recovery_rerun', 'launch_rerun')),
	CONSTRAINT "pipeline_run_status_check" CHECK ("ai"."pipeline_run"."status" IN ('running', 'waiting_model', 'done', 'degraded', 'discarded')),
	CONSTRAINT "pipeline_run_premise_check" CHECK (("ai"."pipeline_run"."status" = 'discarded') = ("ai"."pipeline_run"."discarded_premise" IS NOT NULL) AND ("ai"."pipeline_run"."discarded_premise" IS NULL OR "ai"."pipeline_run"."discarded_premise" IN ('not_in_triage', 'new_inbound', 'reply_sent'))),
	CONSTRAINT "pipeline_run_waiting_check" CHECK ("ai"."pipeline_run"."status" <> 'waiting_model' OR "ai"."pipeline_run"."next_attempt_at" IS NOT NULL)
);
--> statement-breakpoint
CREATE INDEX "pipeline_run_ticket_idx" ON "ai"."pipeline_run" USING btree ("ticket_id","created_at");--> statement-breakpoint
CREATE INDEX "pipeline_run_live_idx" ON "ai"."pipeline_run" USING btree ("status","ticket_id") WHERE "ai"."pipeline_run"."status" IN ('running', 'waiting_model');