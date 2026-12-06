-- 合并期第 6 片（待办 07）：模型网关（规格 3.2、4.6）——用途配置、「用途 × 模型」的熔断与状态变化、模型调用的元数据（长期）与正文
-- （30 天）、实际型号、AI 起草的可用；来信的中文译文（R-LG-01）与工单的对话摘要。末尾写入 11 个用途的起点配置（规格 4.6「映射」）
CREATE TABLE "integration"."model_availability" (
	"id" text PRIMARY KEY NOT NULL,
	"unavailable_since" timestamp with time zone,
	"announced_at" timestamp with time zone,
	"uses" text[] DEFAULT ARRAY[]::text[] NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "integration"."model_breaker" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"use" text NOT NULL,
	"model" text NOT NULL,
	"state" text NOT NULL,
	"opened_at" timestamp with time zone,
	"probe_at" timestamp with time zone,
	"probe_started_at" timestamp with time zone,
	"open_reason" jsonb,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "model_breaker_use_model_key" UNIQUE("use","model"),
	CONSTRAINT "model_breaker_state_check" CHECK ("integration"."model_breaker"."state" IN ('closed', 'open', 'half_open'))
);
--> statement-breakpoint
CREATE TABLE "integration"."model_breaker_change" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"use" text NOT NULL,
	"model" text NOT NULL,
	"from_state" text NOT NULL,
	"to_state" text NOT NULL,
	"at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "integration"."model_call" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"use" text NOT NULL,
	"tier" text NOT NULL,
	"requested_model" text NOT NULL,
	"actual_model" text,
	"fallback" boolean NOT NULL,
	"attempt" integer,
	"retry_kind" text,
	"prompt_version" text,
	"schema_version" text,
	"thinking" text,
	"started_at" timestamp with time zone NOT NULL,
	"first_token_ms" integer,
	"duration_ms" integer NOT NULL,
	"input_tokens" integer,
	"output_tokens" integer,
	"reasoning_tokens" integer,
	"cached_input_tokens" integer,
	"cost_usd" numeric(14, 8),
	"finish_reason" text,
	"outcome" text NOT NULL,
	"http_status" integer,
	"error" text,
	"validation" text,
	"breaker_sample" boolean NOT NULL,
	"manifest" jsonb,
	"flags" text[] DEFAULT ARRAY[]::text[] NOT NULL,
	"trial_side" text,
	"ticket_id" uuid,
	"message_id" uuid,
	"draft_id" uuid,
	"aftersales_id" uuid,
	"pipeline_run_id" uuid
);
--> statement-breakpoint
CREATE TABLE "integration"."model_call_body" (
	"call_id" uuid PRIMARY KEY NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"request" jsonb NOT NULL,
	"response" jsonb
);
--> statement-breakpoint
CREATE TABLE "integration"."model_observed" (
	"use" text NOT NULL,
	"requested_model" text NOT NULL,
	"actual_model" text NOT NULL,
	"first_seen_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	CONSTRAINT "model_observed_use_requested_model_pk" PRIMARY KEY("use","requested_model")
);
--> statement-breakpoint
CREATE TABLE "integration"."model_use" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"use" text NOT NULL,
	"primary_model" text NOT NULL,
	"fallback_model" text,
	"thinking" text,
	"max_output_tokens" integer,
	"timeout_seconds" integer NOT NULL,
	"prompt_version" text,
	"schema_version" text,
	"prompt_version_set_at" timestamp with time zone,
	"prompt_version_set_by" uuid,
	"prompt_version_set_by_name" text,
	"prices" jsonb NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"fallback_hard_rule" text,
	"fallback_hard_rule_at" timestamp with time zone,
	"fallback_hard_rule_model" text,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"updated_by" uuid,
	CONSTRAINT "model_use_use_key" UNIQUE("use"),
	CONSTRAINT "model_use_timeout_check" CHECK ("integration"."model_use"."timeout_seconds" > 0),
	CONSTRAINT "model_use_hard_rule_check" CHECK ("integration"."model_use"."fallback_hard_rule" IS NULL OR "integration"."model_use"."fallback_hard_rule" IN ('passed', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "ticket"."ticket" ADD COLUMN "summary" text;--> statement-breakpoint
ALTER TABLE "ticket"."ticket" ADD COLUMN "summary_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ticket"."ticket" ADD COLUMN "summary_message_id" uuid;--> statement-breakpoint
ALTER TABLE "ticket"."ticket_message" ADD COLUMN "translation" text;--> statement-breakpoint
ALTER TABLE "ticket"."ticket_message" ADD COLUMN "translation_source_language" text;--> statement-breakpoint
ALTER TABLE "ticket"."ticket_message" ADD COLUMN "translated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ticket"."ticket_message" ADD COLUMN "translation_failed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "integration"."model_call_body" ADD CONSTRAINT "model_call_body_call_id_model_call_id_fk" FOREIGN KEY ("call_id") REFERENCES "integration"."model_call"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "model_breaker_change_at_idx" ON "integration"."model_breaker_change" USING btree ("at");--> statement-breakpoint
CREATE INDEX "model_call_started_idx" ON "integration"."model_call" USING btree ("started_at");--> statement-breakpoint
CREATE INDEX "model_call_use_model_started_idx" ON "integration"."model_call" USING btree ("use","requested_model","started_at");--> statement-breakpoint
CREATE INDEX "model_call_message_idx" ON "integration"."model_call" USING btree ("message_id");--> statement-breakpoint
CREATE INDEX "model_call_body_started_idx" ON "integration"."model_call_body" USING btree ("started_at");--> statement-breakpoint
-- 11 个用途的起点配置（规格 4.6、P25）：对话类主模型 deepseek-v4.1-flash、备用 gemini-3.5-flash（judge 主模型即它，不设备用）；
-- draft 先关思考（ADR 0012 修订 2026-12-04：比较出结果前按关思考联调），其余模型默认；时限照 P25。提示词与模式版本只给已有提示词的用途
-- （translate、summarize 随本片；其余由各自的待办随提示词写入）。triage、draft、check 的备用硬规则层没跑过（为空，按未过处理，第 48 张写回）。
-- 单价是起点值（美元 / 百万 token，进真实环境验收矩阵按 NewAPI 后台的价格核对）
INSERT INTO "integration"."model_use"
  ("use", "primary_model", "fallback_model", "thinking", "max_output_tokens", "timeout_seconds", "prompt_version", "schema_version", "prices", "updated_at")
SELECT u.use, u.primary_model, u.fallback_model, u.thinking, u.max_output_tokens, u.timeout_seconds, u.prompt_version, u.schema_version,
  '{"deepseek-v4.1-flash": {"input": 0.27, "cachedInput": 0.07, "output": 1.1}, "gemini-3.5-flash": {"input": 0.3, "cachedInput": 0.075, "output": 2.5}, "Qwen3.5-27B": {"input": 0.2, "cachedInput": 0.2, "output": 0.6}, "text-embedding-3-small": {"input": 0.02, "cachedInput": 0.02, "output": 0}, "Qwen/Qwen3-Reranker-8B": {"input": 0.04, "cachedInput": 0.04, "output": 0}}'::jsonb,
  now()
FROM (VALUES
  ('translate', 'deepseek-v4.1-flash', 'gemini-3.5-flash', 'default', 8000, 20, 'v1', 'v1'),
  ('summarize', 'deepseek-v4.1-flash', 'gemini-3.5-flash', 'default', 8000, 30, 'v1', 'v1'),
  ('extract', 'deepseek-v4.1-flash', 'gemini-3.5-flash', 'default', 8000, 15, NULL, NULL),
  ('assess', 'deepseek-v4.1-flash', 'gemini-3.5-flash', 'default', 8000, 60, NULL, NULL),
  ('triage', 'deepseek-v4.1-flash', 'gemini-3.5-flash', 'default', 8000, 30, NULL, NULL),
  ('draft', 'deepseek-v4.1-flash', 'gemini-3.5-flash', 'off', 4000, 120, NULL, NULL),
  ('check', 'deepseek-v4.1-flash', 'gemini-3.5-flash', 'default', 8000, 45, NULL, NULL),
  ('knowledge', 'deepseek-v4.1-flash', 'gemini-3.5-flash', 'default', 8000, 60, NULL, NULL),
  ('judge', 'gemini-3.5-flash', NULL, 'default', 8000, 120, NULL, NULL),
  ('embed', 'text-embedding-3-small', NULL, NULL, NULL, 10, NULL, NULL),
  ('rerank', 'Qwen/Qwen3-Reranker-8B', NULL, NULL, NULL, 10, NULL, NULL)
) AS u(use, primary_model, fallback_model, thinking, max_output_tokens, timeout_seconds, prompt_version, schema_version)
ON CONFLICT ("use") DO NOTHING;--> statement-breakpoint
INSERT INTO "integration"."model_availability" ("id", "updated_at") VALUES ('ai_drafting', now()) ON CONFLICT DO NOTHING;
