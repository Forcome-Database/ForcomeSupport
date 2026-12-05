-- 合并期第 7 片（待办 08）：外部写动作与发信的意图记录（规格 1.2、3.2）、积加与 17TRACK 的连接状态（规格 3.2、6.2），
-- 调用记录加幂等键、工单、审批项（K26）与按时间的索引（90 天清理、K26 翻页）
CREATE TABLE "integration"."action_attempt" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"idempotency_key" text NOT NULL,
	"action" text NOT NULL,
	"subject_type" text NOT NULL,
	"subject_id" uuid NOT NULL,
	"store_id" uuid,
	"ticket_id" uuid,
	"actor_id" uuid,
	"request" jsonb NOT NULL,
	"input_digest" text NOT NULL,
	"status" text NOT NULL,
	"tries" integer NOT NULL,
	"submitted_at" timestamp with time zone NOT NULL,
	"completed_at" timestamp with time zone,
	"receipt" jsonb,
	"last_error" text,
	"reconcile_result" text,
	"reconciled_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "action_attempt_idempotency_key_key" UNIQUE("idempotency_key"),
	CONSTRAINT "action_attempt_status_check" CHECK ("integration"."action_attempt"."status" IN ('submitting', 'accepted', 'succeeded', 'pending', 'failed_retryable', 'failed_permanent', 'unknown')),
	CONSTRAINT "action_attempt_subject_type_check" CHECK ("integration"."action_attempt"."subject_type" IN ('approval_item', 'outbound', 'post_send')),
	CONSTRAINT "action_attempt_tries_check" CHECK ("integration"."action_attempt"."tries" >= 1)
);
--> statement-breakpoint
CREATE TABLE "integration"."connection_health" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"platform" text NOT NULL,
	"store_id" uuid,
	"last_success_at" timestamp with time zone,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"failing_since" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "connection_health_platform_store_key" UNIQUE NULLS NOT DISTINCT("platform","store_id"),
	CONSTRAINT "connection_health_platform_check" CHECK ("integration"."connection_health"."platform" IN ('jijia', 'track17'))
);
--> statement-breakpoint
ALTER TABLE "integration"."call_record" ADD COLUMN "idempotency_key" text;--> statement-breakpoint
ALTER TABLE "integration"."call_record" ADD COLUMN "ticket_id" uuid;--> statement-breakpoint
ALTER TABLE "integration"."call_record" ADD COLUMN "approval_item_id" uuid;--> statement-breakpoint
CREATE INDEX "action_attempt_subject_idx" ON "integration"."action_attempt" USING btree ("subject_type","subject_id");--> statement-breakpoint
CREATE INDEX "action_attempt_open_idx" ON "integration"."action_attempt" USING btree ("status","updated_at") WHERE "integration"."action_attempt"."status" IN ('submitting', 'accepted', 'pending', 'unknown');--> statement-breakpoint
CREATE INDEX "call_record_started_idx" ON "integration"."call_record" USING btree ("started_at");