-- 合并期第 17 片（待办 23）：P22 动作映射（规格 3.2 integration.action_mapping，只存改过的格，默认值在 contracts）、
-- 人工操作清单框架（规格 3.9 approval.manual_task：四种类型、截止时刻落行、到时提醒一次）
CREATE TABLE "approval"."manual_task" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"action" text NOT NULL,
	"title" text NOT NULL,
	"approval_id" uuid,
	"approval_item_id" uuid,
	"outbound_id" uuid,
	"ticket_id" uuid,
	"source_no" text,
	"customer" text,
	"store_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"site" text,
	"order_id" text,
	"steps" jsonb NOT NULL,
	"assignee_id" uuid NOT NULL,
	"original_approver_id" uuid,
	"reconcile" jsonb,
	"external_ref" text,
	"filled_amount" text,
	"filled_currency" text,
	"screenshots" jsonb,
	"discrepancy_note" text,
	"not_needed_reason" text,
	"filled_by" uuid,
	"filled_at" timestamp with time zone,
	"due_at" timestamp with time zone NOT NULL,
	"overdue_notified_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "manual_task_kind_check" CHECK ("approval"."manual_task"."kind" IN ('fallback', 'unmapped', 'tracking', 'reconcile')),
	CONSTRAINT "manual_task_status_check" CHECK ("approval"."manual_task"."status" IN ('open', 'filled', 'not_needed', 'discrepancy')),
	CONSTRAINT "manual_task_platform_check" CHECK ("approval"."manual_task"."platform" IN ('amazon', 'shopify'))
);
--> statement-breakpoint
CREATE TABLE "integration"."action_mapping" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"action" text NOT NULL,
	"platform" text NOT NULL,
	"executor" text NOT NULL,
	"risk_level" text NOT NULL,
	"version" integer NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "action_mapping_action_platform_key" UNIQUE("action","platform"),
	CONSTRAINT "action_mapping_platform_check" CHECK ("integration"."action_mapping"."platform" IN ('amazon', 'shopify')),
	CONSTRAINT "action_mapping_executor_check" CHECK ("integration"."action_mapping"."executor" IN ('sp_api', 'shopify_admin', 'jijia', 'track17', 'mailbox', 'system', 'manual_task', 'unsupported')),
	CONSTRAINT "action_mapping_version_check" CHECK ("integration"."action_mapping"."version" >= 1)
);
--> statement-breakpoint
CREATE INDEX "manual_task_assignee_idx" ON "approval"."manual_task" USING btree ("assignee_id","due_at") WHERE "approval"."manual_task"."status" IN ('open', 'discrepancy');--> statement-breakpoint
CREATE INDEX "manual_task_due_idx" ON "approval"."manual_task" USING btree ("due_at") WHERE "approval"."manual_task"."status" IN ('open', 'discrepancy') AND "approval"."manual_task"."overdue_notified_at" IS NULL;--> statement-breakpoint
CREATE INDEX "manual_task_approval_item_idx" ON "approval"."manual_task" USING btree ("approval_item_id");