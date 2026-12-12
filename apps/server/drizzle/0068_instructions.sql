-- 合并期待办 43「处理说明与版本」（第 32 片）：处理说明的版本 ai.intent_flow_version（按「意图 × 范围」编号：全局带五段与正反例，
-- 平台与店铺只带四段覆盖；草稿 → 发布 → 被取代，每个「意图 × 范围」至多一个发布中、一个草稿，由部分唯一索引保证），本周修改建议
-- ai.weekly_suggestion_batch 与 ai.weekly_suggestion（R-KB-05）。不加跨模块外键（与 ai 的其他表一样）。末尾是「版本只增不改」的触发器
CREATE TABLE "ai"."intent_flow_version" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"intent" text NOT NULL,
	"platform" text,
	"store_id" uuid,
	"version_no" integer NOT NULL,
	"status" text NOT NULL,
	"source" text NOT NULL,
	"sections" jsonb,
	"overrides" jsonb,
	"examples" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"rolled_back_from_id" uuid,
	"rolled_back_from_no" integer,
	"created_at" timestamp with time zone NOT NULL,
	"created_by_id" uuid,
	"created_by_name" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"updated_by_id" uuid,
	"updated_by_name" text NOT NULL,
	"published_at" timestamp with time zone,
	"published_by_id" uuid,
	"published_by_name" text,
	"superseded_at" timestamp with time zone,
	"regression_run_id" text,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "intent_flow_version_no_check" CHECK ("ai"."intent_flow_version"."version_no" >= 1),
	CONSTRAINT "intent_flow_version_status_check" CHECK ("ai"."intent_flow_version"."status" IN ('draft', 'published', 'superseded')),
	CONSTRAINT "intent_flow_version_source_check" CHECK ("ai"."intent_flow_version"."source" IN ('edit', 'rollback', 'suggestion')),
	CONSTRAINT "intent_flow_version_scope_check" CHECK ("ai"."intent_flow_version"."platform" IS NULL OR "ai"."intent_flow_version"."store_id" IS NULL),
	CONSTRAINT "intent_flow_version_content_check" CHECK (CASE WHEN "ai"."intent_flow_version"."platform" IS NULL AND "ai"."intent_flow_version"."store_id" IS NULL
          THEN "ai"."intent_flow_version"."sections" IS NOT NULL AND "ai"."intent_flow_version"."overrides" IS NULL
          ELSE "ai"."intent_flow_version"."sections" IS NULL AND "ai"."intent_flow_version"."overrides" IS NOT NULL AND "ai"."intent_flow_version"."examples" = '[]'::jsonb END),
	CONSTRAINT "intent_flow_version_lifecycle_check" CHECK (CASE "ai"."intent_flow_version"."status"
          WHEN 'draft' THEN "ai"."intent_flow_version"."published_at" IS NULL AND "ai"."intent_flow_version"."superseded_at" IS NULL
          WHEN 'published' THEN "ai"."intent_flow_version"."published_at" IS NOT NULL AND "ai"."intent_flow_version"."published_by_name" IS NOT NULL AND "ai"."intent_flow_version"."superseded_at" IS NULL
          ELSE "ai"."intent_flow_version"."published_at" IS NOT NULL AND "ai"."intent_flow_version"."superseded_at" >= "ai"."intent_flow_version"."published_at" END),
	CONSTRAINT "intent_flow_version_rollback_check" CHECK (("ai"."intent_flow_version"."source" = 'rollback') = ("ai"."intent_flow_version"."rolled_back_from_id" IS NOT NULL AND "ai"."intent_flow_version"."rolled_back_from_no" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "ai"."weekly_suggestion" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"batch_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"section" text NOT NULL,
	"category" text NOT NULL,
	"change" text NOT NULL,
	"revised_text" text NOT NULL,
	"base_text" text NOT NULL,
	"tickets" text[] NOT NULL,
	"status" text NOT NULL,
	"decided_at" timestamp with time zone,
	"decided_by_id" uuid,
	"decided_by_name" text,
	"draft_version_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "weekly_suggestion_position_key" UNIQUE("batch_id","position"),
	CONSTRAINT "weekly_suggestion_status_check" CHECK ("ai"."weekly_suggestion"."status" IN ('pending', 'adopted', 'ignored')),
	CONSTRAINT "weekly_suggestion_section_check" CHECK ("ai"."weekly_suggestion"."section" IN ('applicability', 'steps', 'schemes', 'versions', 'tone')),
	CONSTRAINT "weekly_suggestion_category_check" CHECK ("ai"."weekly_suggestion"."category" IN ('fact', 'commitment', 'tone', 'action', 'language', 'rejection', 'intent_correction')),
	CONSTRAINT "weekly_suggestion_decided_check" CHECK (("ai"."weekly_suggestion"."status" = 'pending') = ("ai"."weekly_suggestion"."decided_at" IS NULL)
        AND ("ai"."weekly_suggestion"."status" = 'adopted') = ("ai"."weekly_suggestion"."draft_version_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "ai"."weekly_suggestion_batch" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"week" text NOT NULL,
	"intent" text NOT NULL,
	"basis" jsonb NOT NULL,
	"generated_at" timestamp with time zone,
	"failed_at" timestamp with time zone,
	"model_call_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "weekly_suggestion_batch_week_intent_key" UNIQUE("week","intent"),
	CONSTRAINT "weekly_suggestion_batch_done_check" CHECK ("ai"."weekly_suggestion_batch"."generated_at" IS NULL OR "ai"."weekly_suggestion_batch"."failed_at" IS NULL)
);
--> statement-breakpoint
ALTER TABLE "ai"."weekly_suggestion" ADD CONSTRAINT "weekly_suggestion_batch_id_weekly_suggestion_batch_id_fk" FOREIGN KEY ("batch_id") REFERENCES "ai"."weekly_suggestion_batch"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "intent_flow_version_no_key" ON "ai"."intent_flow_version" USING btree ("intent",coalesce("platform", ''),coalesce("store_id"::text, ''),"version_no");--> statement-breakpoint
CREATE UNIQUE INDEX "intent_flow_version_published_key" ON "ai"."intent_flow_version" USING btree ("intent",coalesce("platform", ''),coalesce("store_id"::text, '')) WHERE "ai"."intent_flow_version"."status" = 'published';--> statement-breakpoint
CREATE UNIQUE INDEX "intent_flow_version_draft_key" ON "ai"."intent_flow_version" USING btree ("intent",coalesce("platform", ''),coalesce("store_id"::text, '')) WHERE "ai"."intent_flow_version"."status" = 'draft';--> statement-breakpoint
CREATE INDEX "intent_flow_version_effective_idx" ON "ai"."intent_flow_version" USING btree ("intent","published_at");--> statement-breakpoint
CREATE INDEX "intent_flow_version_store_idx" ON "ai"."intent_flow_version" USING btree ("store_id") WHERE "ai"."intent_flow_version"."status" = 'published';
--> statement-breakpoint
-- 版本只增不改（ADR 0014 修订「第 32 片落地」）：已发布、已取代的行只许 published → superseded 那一下（同时写取代时刻、version 加一），
-- 其余列一概不能改，也不能删；草稿可改（存草稿、回滚让号）。绕过 instruction-store.ts 直接改库的写入因此无法生效
CREATE FUNCTION "ai"."intent_flow_version_frozen"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION '处理说明 % 的 v% 已发布过，不能删除（版本只增不改）', OLD.intent, OLD.version_no
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status <> 'draft' AND NOT (
    OLD.status = 'published' AND NEW.status = 'superseded'
    AND (to_jsonb(NEW) - ARRAY['status', 'superseded_at', 'version'])
      = (to_jsonb(OLD) - ARRAY['status', 'superseded_at', 'version'])
  ) THEN
    RAISE EXCEPTION '处理说明 % 的 v% 已发布过，不能修改（版本只增不改，回滚请发布新版本）', OLD.intent, OLD.version_no
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER "intent_flow_version_frozen"
  BEFORE UPDATE OR DELETE ON "ai"."intent_flow_version"
  FOR EACH ROW EXECUTE FUNCTION "ai"."intent_flow_version_frozen"();
