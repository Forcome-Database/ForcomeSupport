CREATE TABLE "knowledge"."asset" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"code" text NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"content_hash" text,
	"content_type" text,
	"size" integer,
	"url" text,
	"text_steps" text[] DEFAULT '{}'::text[] NOT NULL,
	"topic" text,
	"keywords" text[] DEFAULT '{}'::text[] NOT NULL,
	"intents" text[] DEFAULT '{}'::text[] NOT NULL,
	"platform" text,
	"store_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "asset_kind_check" CHECK (("knowledge"."asset"."kind" = 'image' AND "knowledge"."asset"."content_hash" IS NOT NULL AND "knowledge"."asset"."content_type" IS NOT NULL AND "knowledge"."asset"."size" IS NOT NULL AND "knowledge"."asset"."url" IS NULL)
        OR ("knowledge"."asset"."kind" = 'link' AND "knowledge"."asset"."url" IS NOT NULL AND "knowledge"."asset"."content_hash" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "knowledge"."link_whitelist" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"domain" text NOT NULL,
	"store_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"created_by_name" text,
	CONSTRAINT "link_whitelist_domain_check" CHECK ("knowledge"."link_whitelist"."domain" = lower("knowledge"."link_whitelist"."domain"))
);
--> statement-breakpoint
CREATE TABLE "ticket"."template" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"name" text NOT NULL,
	"purpose" text NOT NULL,
	"language" text NOT NULL,
	"platform" text,
	"store_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"updated_by_name" text,
	"version" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "channel"."outbound" ADD COLUMN "content" jsonb;--> statement-breakpoint
ALTER TABLE "channel"."outbound" ADD COLUMN "inline_images" jsonb;--> statement-breakpoint
ALTER TABLE "channel"."store" ADD COLUMN "signature" text;--> statement-breakpoint
CREATE UNIQUE INDEX "asset_code_key" ON "knowledge"."asset" USING btree ("code");--> statement-breakpoint
CREATE UNIQUE INDEX "link_whitelist_domain_key" ON "knowledge"."link_whitelist" USING btree ("domain");--> statement-breakpoint
CREATE INDEX "link_whitelist_created_idx" ON "knowledge"."link_whitelist" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "template_purpose_language_idx" ON "ticket"."template" USING btree ("purpose","language");