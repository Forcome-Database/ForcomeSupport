CREATE TABLE "order"."platform_order_event" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"store_id" uuid NOT NULL,
	"platform_order_id" text NOT NULL,
	"kind" text NOT NULL,
	"key" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"time_source" text NOT NULL,
	"detail" jsonb NOT NULL,
	"platform_updated_at" timestamp with time zone NOT NULL,
	"recorded_at" timestamp with time zone NOT NULL,
	CONSTRAINT "platform_order_event_key" UNIQUE("store_id","platform_order_id","kind","key")
);
--> statement-breakpoint
CREATE TABLE "order"."tracking" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"number" text NOT NULL,
	"carrier" text,
	"carrier_code" integer,
	"registration" text NOT NULL,
	"registered_at" timestamp with time zone,
	"rejected_reason" text,
	"track_status" text,
	"delivered_at" timestamp with time zone,
	"estimated_delivery_from" timestamp with time zone,
	"estimated_delivery_to" timestamp with time zone,
	"last_event_at" timestamp with time zone,
	"last_event_location" text,
	"last_event_description" text,
	"last_queried_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "tracking_number_key" UNIQUE("number")
);
--> statement-breakpoint
CREATE TABLE "order"."tracking_event" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"tracking_id" uuid NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"description" text NOT NULL,
	"location" text,
	"stage" text,
	"recorded_at" timestamp with time zone NOT NULL,
	CONSTRAINT "tracking_event_key" UNIQUE("tracking_id","at","description")
);
--> statement-breakpoint
ALTER TABLE "integration"."connection_health" ADD COLUMN "quota" jsonb;--> statement-breakpoint
-- 合并期第 11 片（待办 17）：已有的订单历史从当时的平台更新时间起算（之前的变化镜像没见过，getOrderFacts 截不出），先加可空列、补值、再改非空
ALTER TABLE "order"."platform_order" ADD COLUMN "history_since" timestamp with time zone;--> statement-breakpoint
UPDATE "order"."platform_order" SET "history_since" = "platform_updated_at";--> statement-breakpoint
ALTER TABLE "order"."platform_order" ALTER COLUMN "history_since" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "order"."tracking_event" ADD CONSTRAINT "tracking_event_tracking_id_tracking_id_fk" FOREIGN KEY ("tracking_id") REFERENCES "order"."tracking"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "platform_order_event_order_idx" ON "order"."platform_order_event" USING btree ("store_id","platform_order_id","occurred_at");