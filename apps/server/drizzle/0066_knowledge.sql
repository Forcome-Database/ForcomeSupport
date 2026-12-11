-- 知识库（合并期待办 20，规格 3.7）：条目与版本、待审核、引用记录、知识缺口与簇、每周聚类的结果、上传的素材图；素材改成一列 steps
-- （每步一张图加一句文字，协调者 2026-12-11 定）。素材表里只有原型示例数据（还没上线），旧列直接换掉：图片素材的示例行先删掉，
-- 重新加载示例数据时按新写法写回（id 不变）。knowledge 用途的提示词与模式版本由空改成 v1（第 07 张留的待接）。
CREATE TABLE "knowledge"."asset_image" (
	"content_hash" text PRIMARY KEY NOT NULL,
	"content_type" text NOT NULL,
	"size" integer NOT NULL,
	"uploaded_at" timestamp with time zone NOT NULL,
	"uploaded_by_name" text
);
--> statement-breakpoint
CREATE TABLE "knowledge"."entry" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"layer" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"store_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"languages" text[] DEFAULT '{}'::text[] NOT NULL,
	"channels" text[] DEFAULT '{}'::text[] NOT NULL,
	"intents" text[] DEFAULT '{}'::text[] NOT NULL,
	"owner_id" uuid,
	"valid_until" date,
	"status" text NOT NULL,
	"source" text NOT NULL,
	"embedding" vector(1536),
	"embedding_model" text,
	"embedding_hash" text,
	"expiry_reminded_for" date,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "entry_policy_valid_until_check" CHECK ("knowledge"."entry"."layer" <> 'policy' OR "knowledge"."entry"."valid_until" IS NOT NULL OR "knowledge"."entry"."status" IN ('pending_review', 'returned')),
	CONSTRAINT "entry_active_owner_check" CHECK ("knowledge"."entry"."status" IN ('pending_review', 'returned') OR "knowledge"."entry"."owner_id" IS NOT NULL),
	CONSTRAINT "entry_embedding_check" CHECK (("knowledge"."entry"."embedding" IS NULL) = ("knowledge"."entry"."embedding_model" IS NULL) AND ("knowledge"."entry"."embedding" IS NULL) = ("knowledge"."entry"."embedding_hash" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "knowledge"."entry_citation" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"entry_id" uuid NOT NULL,
	"entry_version" integer NOT NULL,
	"ticket_number" text NOT NULL,
	"draft_ref" text NOT NULL,
	"cited_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "knowledge"."entry_version" (
	"entry_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"content" jsonb NOT NULL,
	"status" text NOT NULL,
	"changed_at" timestamp with time zone NOT NULL,
	"changed_by_name" text NOT NULL,
	CONSTRAINT "entry_version_entry_id_version_pk" PRIMARY KEY("entry_id","version")
);
--> statement-breakpoint
CREATE TABLE "knowledge"."gap" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"reason" text NOT NULL,
	"source_ref" text NOT NULL,
	"ticket_id" uuid NOT NULL,
	"ticket_number" text NOT NULL,
	"store_id" uuid NOT NULL,
	"site" text NOT NULL,
	"language" text NOT NULL,
	"excerpt" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"cluster_id" uuid,
	"withdrawn_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "knowledge"."gap_cluster" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"name" text NOT NULL,
	"site" text NOT NULL,
	"language" text NOT NULL,
	"week" date NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"linked_entry_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"draft_status" text DEFAULT 'none' NOT NULL,
	"draft_round" integer DEFAULT 0 NOT NULL,
	"draft_started_at" timestamp with time zone,
	"resolved_at" timestamp with time zone,
	"resolved_by_name" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "gap_cluster_linked_check" CHECK ("knowledge"."gap_cluster"."status" <> 'linked' OR cardinality("knowledge"."gap_cluster"."linked_entry_ids") > 0)
);
--> statement-breakpoint
CREATE TABLE "knowledge"."gap_week" (
	"week" date PRIMARY KEY NOT NULL,
	"gaps" integer NOT NULL,
	"clusters" integer NOT NULL,
	"drafted" integer NOT NULL,
	"clustered_at" timestamp with time zone NOT NULL,
	"notified_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "knowledge"."review" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"entry_id" uuid NOT NULL,
	"base_version" integer,
	"source" text NOT NULL,
	"system_proposed" boolean DEFAULT false NOT NULL,
	"layer" text NOT NULL,
	"draft" jsonb NOT NULL,
	"ai" jsonb,
	"ticket_id" uuid,
	"ticket_number" text,
	"cluster_id" uuid,
	"source_note" text,
	"source_ref" text,
	"submitter_id" uuid,
	"submitter_name" text,
	"submitted_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"reviewer_id" uuid,
	"reviewer_name" text,
	"reviewed_at" timestamp with time zone,
	"reason" text,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "review_returned_check" CHECK ("knowledge"."review"."status" <> 'returned' OR "knowledge"."review"."reason" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "knowledge"."asset" DROP CONSTRAINT "asset_kind_check";--> statement-breakpoint
DELETE FROM "knowledge"."asset" WHERE "kind" = 'image';--> statement-breakpoint
ALTER TABLE "knowledge"."asset" ADD COLUMN "steps" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "knowledge"."entry_citation" ADD CONSTRAINT "entry_citation_entry_id_entry_id_fk" FOREIGN KEY ("entry_id") REFERENCES "knowledge"."entry"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge"."entry_version" ADD CONSTRAINT "entry_version_entry_id_entry_id_fk" FOREIGN KEY ("entry_id") REFERENCES "knowledge"."entry"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge"."gap" ADD CONSTRAINT "gap_cluster_id_gap_cluster_id_fk" FOREIGN KEY ("cluster_id") REFERENCES "knowledge"."gap_cluster"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge"."review" ADD CONSTRAINT "review_entry_id_entry_id_fk" FOREIGN KEY ("entry_id") REFERENCES "knowledge"."entry"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "entry_status_layer_idx" ON "knowledge"."entry" USING btree ("status","layer");--> statement-breakpoint
CREATE UNIQUE INDEX "entry_citation_draft_key" ON "knowledge"."entry_citation" USING btree ("entry_id","draft_ref");--> statement-breakpoint
CREATE INDEX "entry_citation_cited_idx" ON "knowledge"."entry_citation" USING btree ("cited_at");--> statement-breakpoint
CREATE UNIQUE INDEX "gap_source_key" ON "knowledge"."gap" USING btree ("reason","source_ref");--> statement-breakpoint
CREATE INDEX "gap_cluster_idx" ON "knowledge"."gap" USING btree ("cluster_id");--> statement-breakpoint
CREATE INDEX "gap_occurred_idx" ON "knowledge"."gap" USING btree ("occurred_at");--> statement-breakpoint
CREATE INDEX "gap_cluster_status_idx" ON "knowledge"."gap_cluster" USING btree ("status","site","language");--> statement-breakpoint
CREATE INDEX "review_status_layer_idx" ON "knowledge"."review" USING btree ("status","layer","submitted_at");--> statement-breakpoint
CREATE INDEX "review_ticket_idx" ON "knowledge"."review" USING btree ("ticket_id");--> statement-breakpoint
CREATE INDEX "review_cluster_idx" ON "knowledge"."review" USING btree ("cluster_id");--> statement-breakpoint
CREATE UNIQUE INDEX "review_source_ref_key" ON "knowledge"."review" USING btree ("source_ref");--> statement-breakpoint
ALTER TABLE "knowledge"."asset" DROP COLUMN "content_hash";--> statement-breakpoint
ALTER TABLE "knowledge"."asset" DROP COLUMN "content_type";--> statement-breakpoint
ALTER TABLE "knowledge"."asset" DROP COLUMN "size";--> statement-breakpoint
ALTER TABLE "knowledge"."asset" DROP COLUMN "text_steps";--> statement-breakpoint
ALTER TABLE "knowledge"."asset" ADD CONSTRAINT "asset_kind_check" CHECK (("knowledge"."asset"."kind" = 'image' AND "knowledge"."asset"."url" IS NULL AND jsonb_array_length("knowledge"."asset"."steps") >= 1
          AND jsonb_array_length(jsonb_path_query_array("knowledge"."asset"."steps", '$[*] ? (@.contentHash like_regex "^[0-9a-f]{64}$" && @.contentType like_regex "^image/" && @.size > 0 && @.text like_regex "[^ ]")')) = jsonb_array_length("knowledge"."asset"."steps"))
        OR ("knowledge"."asset"."kind" = 'link' AND "knowledge"."asset"."url" IS NOT NULL AND "knowledge"."asset"."steps" = '[]'::jsonb));--> statement-breakpoint
UPDATE "integration"."model_use" SET "prompt_version" = 'v1', "schema_version" = 'v1', "updated_at" = now()
WHERE "use" = 'knowledge' AND "prompt_version" IS NULL;--> statement-breakpoint
ALTER TABLE "knowledge"."asset" ADD COLUMN "updated_by_name" text;
