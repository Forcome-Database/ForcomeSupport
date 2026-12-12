-- 首次上线第 15 片「起草与检查」（待办 21）：AI 草稿 ai.draft——一封来信一批 1 或 3 版（换一版、改写、进展回复接着排版本号，至多 5 版），
-- 每版带方案、正文、依据（事实与知识的快照、逐句标注）、动作行、检查结果、置信度、依据齐全度、发送方式判定与模型调用；风险工单的参考
-- 草稿也在这里（来源 risk_ticket）。不加跨模块外键（与 ai 的其他表一样）。末尾两条回填
CREATE TABLE "ai"."draft" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"message_id" uuid NOT NULL,
	"ticket_id" uuid NOT NULL,
	"batch_id" uuid NOT NULL,
	"version_no" integer NOT NULL,
	"source" text NOT NULL,
	"status" text NOT NULL,
	"intent" text,
	"fallback_model" boolean DEFAULT false NOT NULL,
	"scheme" text NOT NULL,
	"body" text NOT NULL,
	"asset_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"links" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"language" text NOT NULL,
	"reply_type" text NOT NULL,
	"recommended" boolean NOT NULL,
	"recommend_reason" text NOT NULL,
	"single_version_reason" text,
	"uncertainty" jsonb,
	"facts" jsonb NOT NULL,
	"knowledge" jsonb NOT NULL,
	"missing_basis" jsonb NOT NULL,
	"basis" jsonb NOT NULL,
	"unsupported" jsonb NOT NULL,
	"action_lines" jsonb NOT NULL,
	"commitment" boolean NOT NULL,
	"check_result" jsonb NOT NULL,
	"check_rule_version" text NOT NULL,
	"items_hash" text NOT NULL,
	"confidence" integer NOT NULL,
	"basis_completeness" integer NOT NULL,
	"send_decision" jsonb NOT NULL,
	"model_call_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"adoption" jsonb,
	"translation" jsonb,
	"pipeline_run_id" uuid,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "draft_message_version_key" UNIQUE("message_id","version_no"),
	CONSTRAINT "draft_version_no_check" CHECK ("ai"."draft"."version_no" BETWEEN 1 AND 5),
	CONSTRAINT "draft_source_check" CHECK ("ai"."draft"."source" IN ('pipeline', 'tracking_return', 'progress_fallback', 'progress_with_approval', 'agent_requested', 'recovery_rerun', 'launch_rerun', 'risk_ticket', 'fallback_model')),
	CONSTRAINT "draft_status_check" CHECK ("ai"."draft"."status" IN ('generating', 'pending_review', 'submitted', 'adopted', 'not_adopted', 'rejected', 'invalidated')),
	CONSTRAINT "draft_confidence_check" CHECK ("ai"."draft"."confidence" BETWEEN 0 AND 100),
	CONSTRAINT "draft_completeness_check" CHECK ("ai"."draft"."basis_completeness" BETWEEN 0 AND 100)
);
--> statement-breakpoint
CREATE INDEX "draft_ticket_idx" ON "ai"."draft" USING btree ("ticket_id","created_at");--> statement-breakpoint
CREATE INDEX "draft_batch_idx" ON "ai"."draft" USING btree ("batch_id");--> statement-breakpoint
-- 起草 draft 用途写上提示词与输出模式的在用版本 v1（迁移 0053 只给了已有提示词的用途；草稿检查是 check 主提示词同号的 task，不用写）
UPDATE "integration"."model_use" SET "prompt_version" = 'v1', "schema_version" = 'v1', "updated_at" = now()
  WHERE "use" = 'draft' AND "prompt_version" IS NULL AND "schema_version" IS NULL;--> statement-breakpoint
-- 过渡用的转人工原因 triage_result（分诊后、起草前，0065 由 pipeline_stub 改来）删掉：只有开发、测试库里有（分诊上线前的流水线只在
-- 开发测试环境跑过），一律改成「上线前来信」pre_launch
UPDATE "ticket"."ticket" SET "handoff_reason" = 'pre_launch' WHERE "handoff_reason" = 'triage_result';
